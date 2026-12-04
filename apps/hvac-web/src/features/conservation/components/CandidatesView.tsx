import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { ArrowLeft, ChevronRight, Lightbulb, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { notifySuccess } from '@/lib/toast';
import { GatewayRequestError } from '@/api/gateway-client';
import type { AutoControlConfirmationMode } from '@/api/generated/platformGateway.gen';
import { Panel } from '@/blocks/panel';
import { MainWithAside, PageSkeleton, type BigNumber } from '@/components/hvac/page-skeleton';
import { StatusBadge } from '@/components/status-badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { TabsContent } from '@/components/ui/tabs';
import { SETTLED, siteCommandsQuery } from '@/features/control/command-api';
import { ConfirmCommand, type PendingCommand } from '@/features/control/components/CommandConfirmation';
import { controlTargets, type ControlSetting, type ControlTarget } from '@/features/control/control-model';
import { activeLocks, siteControlStateQuery, type SiteControlMode } from '@/features/control/control-state';
import { useRealtimePlant } from '@/features/operations/realtime/use-realtime-plant';
import { siteAutoControlLeaseQuery } from '@/features/optimization/auto-control-api';
import { resolveAutoControlExecutionMode } from '@/features/optimization/auto-control-model';
import { AutoControlPanel } from '@/features/optimization/components/AutoControlPanel';
import { OptimizationAnalysisTab } from '@/features/optimization/components/OptimizationAnalysisTab';
import { OptimizationProposalPanel, type AuxiliaryControlBinding } from '@/features/optimization/components/OptimizationProposalPanel';
import { ReadinessDisclosure } from '@/features/optimization/components/OptimizationReadinessDisclosure';
import { PlantChangePreview } from '@/features/optimization/components/PlantChangePreview';
import { StagingPanel, stagingCommandFor } from '@/features/optimization/components/StagingPanel';
import {
  buildOptimizationWorkOrderDraft,
  buildReadinessSummary,
  changesSupply,
  findActiveRecommendationWorkOrder,
  formatAuxiliaryCapabilityLabel,
  formatAuxiliaryLoopLabel,
  formatCelsius as celsius,
  isUnscheduledReady,
  matchAuxiliaryControlTarget,
  preparationProblem,
  preparationReadinessReasons,
  recommendedAuxiliaryValue,
  recommendedSetpoint,
} from '@/features/optimization/optimization-model';
import { formatKW, plantChangeView, stopsLead } from '@/features/optimization/plant-change-model';
import {
  latestPreparationQuery,
  latestRecommendationQuery,
  latestStagingQuery,
  recommendationWorkOrdersQuery,
  requestRecommendation,
} from '@/features/optimization/query';
import { KIND_LABEL as STAGING_KIND_LABEL, stagingView } from '@/features/optimization/staging-model';
import type { MeasurePrefill } from '@/features/savings/components/RegisterMeasureDialog';
import type { Measure } from '@/features/savings/savings-model';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { useNow } from '@/hooks/use-now';
import { formatCompactTime, formatDecimal, formatTime } from '@/lib/operator-format';
import { candidateStatus } from '../conservation-model';
import { CandidateRail, CandidateTable, executedId, type CandidateRow } from './CandidateList';

const siteRoute = getRouteApi('/_app/_site');

// A requested run publishes within seconds; past this the page stops waiting and says so.
const RUN_PATIENCE_MS = 90_000;

function supplySetpoint(targets: readonly ControlTarget[]): { target: ControlTarget; setting: ControlSetting } | null {
  for (const target of targets) {
    const setting = target.settings.find((candidate) => candidate.capability === 'SET_CHILLED_WATER_TEMPERATURE_SETPOINT');
    if (setting) return { target, setting };
  }
  return null;
}

/**
 * 候选建议: what the optimization service proposes now — the supply temperature change and the stops — with the plant
 * they would change, each one's own confirmation, and the way to register it as a measure. Estimates stay estimates.
 */
export function CandidatesView({ tabs, registerButton, measures, analysis, selectedId, canManage, onSelect, onAnalysis, onRegister, onOpenMeasure }: {
  readonly tabs: ReactNode;
  readonly registerButton: ReactNode;
  readonly measures: readonly Measure[];
  readonly analysis: boolean;
  readonly selectedId: string | undefined;
  readonly canManage: boolean;
  readonly onSelect: (id: string) => void;
  readonly onAnalysis: (open: boolean) => void;
  readonly onRegister: (prefill: MeasurePrefill) => void;
  readonly onOpenMeasure: (measureId: string) => void;
}) {
  const { site, principal } = siteRoute.useRouteContext();
  const queryClient = useQueryClient();
  const capabilities = principal.authorization.capabilities;
  const canReadSite = capabilities.includes('site.read');
  const canManageLease = capabilities.includes('schedule.manage');
  const canListWorkOrders = capabilities.includes('work-order.list');
  const canCreateWorkOrder = capabilities.includes('work-order.create');
  const now = useNow(30_000);
  const [waiting, setWaiting] = useState<{ readonly runId: string; readonly since: number } | null>(null);
  const [notice, setNotice] = useState<{ readonly title: string; readonly detail: string } | null>(null);
  const [pending, setPending] = useState<PendingCommand | null>(null);
  const [creatingWorkOrder, setCreatingWorkOrder] = useState(false);
  const latest = useQuery(latestRecommendationQuery(site.id, waiting?.runId ?? null));
  const commands = useQuery({ ...siteCommandsQuery(site.id), enabled: canReadSite });
  const autoControlLease = useQuery({ ...siteAutoControlLeaseQuery(site.id), enabled: canReadSite });
  const confirmationMode: AutoControlConfirmationMode = autoControlLease.data?.confirmationMode ?? 'MANUAL_CONFIRM';
  const { plant, registry } = useRealtimePlant();
  const staging = useQuery(latestStagingQuery(site.id));
  const controlState = useQuery(siteControlStateQuery(site.id));
  const recommendation = latest.data ?? null;
  // How the hourly schedule last fired, so a page with no new recommendation says which input was missing.
  const preparation = useQuery(latestPreparationQuery(site.id));
  const scheduleProblem = preparationProblem(preparation.data ?? null);
  const readinessReasons = preparationReadinessReasons(preparation.data ?? null);
  const unscheduledReady = isUnscheduledReady(preparation.data ?? null);
  const firedAt = preparation.data?.firedAt ? formatTime(preparation.data.firedAt, site.timezone) : '';
  const staleRecommendation = recommendation !== null && scheduleProblem !== null && preparation.data !== null && preparation.data !== undefined
    && preparation.data.firedAt !== null
    && Date.parse(preparation.data.firedAt) > Date.parse(recommendation.createdAt);

  const request = useMutation({
    mutationFn: () => requestRecommendation(site.id, principal.session.csrfToken),
    onMutate: () => setNotice(null),
    onSuccess: ({ runId }) => setWaiting({ runId, since: Date.now() }),
    onError: (error) => setNotice({
      title: '没有生成建议',
      detail: error instanceof GatewayRequestError ? error.message : '优化服务暂时不可用',
    }),
  });

  useEffect(() => {
    if (!waiting) return;
    if (recommendation?.runId === waiting.runId) {
      setWaiting(null);
      notifySuccess('已生成新的优化建议');
      return;
    }
    const timer = window.setTimeout(() => {
      setWaiting(null);
      setNotice({ title: '暂无需调整的建议', detail: '在安全与舒适约束内没有找到更优的供水温度，或计算未能完成。稍后可以再试一次。' });
    }, Math.max(0, waiting.since + RUN_PATIENCE_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [waiting, recommendation?.runId]);

  const targets = useMemo(() => (registry.data ? controlTargets(registry.data.assetModel, new Date(now)) : []), [registry.data, now]);
  const supply = useMemo(() => (registry.data ? supplySetpoint(targets) : null), [registry.data, targets]);
  const stagingResult = useMemo(() => {
    if (!staging.data) return null;
    const names = new Map(registry.data?.assetModel.assets.map((asset) => [asset.id, asset.displayName]) ?? []);
    return stagingView(staging.data, (assetId) => names.get(assetId));
  }, [staging.data, registry.data]);
  const manualWorkOrderMode = registry.isSuccess && supply === null && recommendation !== null && changesSupply(recommendation);
  const recommendationWorkOrders = useQuery(
    recommendationWorkOrdersQuery(site.id, recommendation?.id ?? null, manualWorkOrderMode && canListWorkOrders),
  );
  const activeWorkOrder = useMemo(
    () =>
      recommendation && recommendationWorkOrders.data
        ? findActiveRecommendationWorkOrder(recommendationWorkOrders.data.items, recommendation.id)
        : null,
    [recommendation, recommendationWorkOrders.data],
  );
  const workOrderDraft = useMemo(
    () => (recommendation ? buildOptimizationWorkOrderDraft(recommendation) : null),
    [recommendation],
  );
  const readiness = useMemo(
    () => buildReadinessSummary({
      recommendation,
      preparation: preparation.data ?? null,
      hasWritableSetpoint: registry.isSuccess ? supply !== null : null,
      timeZone: site.timezone,
    }),
    [recommendation, preparation.data, registry.isSuccess, supply, site.timezone],
  );
  const setpoint = recommendation && supply ? recommendedSetpoint(recommendation, supply.setting) : null;
  const supplyReading = supply?.setting.feedbackSourceKey
    ? plant.devices.find((device) => device.deviceId === supply.target.deviceId)?.reading(supply.setting.feedbackSourceKey) ?? null
    : null;
  const auxiliaryControls = useMemo<readonly AuxiliaryControlBinding[]>(() => {
    if (!recommendation) return [];
    const createdAfter = Date.parse(recommendation.createdAt);
    return recommendation.auxiliaryTargets.map((aux) => {
      const matched = registry.data ? matchAuxiliaryControlTarget(aux, targets) : null;
      const dispatchedValue = matched ? recommendedAuxiliaryValue(aux.targetValue, matched.setting) : null;
      const sent = matched
        ? commands.data?.find((command) => command.pointId === matched.setting.pointId && Date.parse(command.createdAt) >= createdAfter)
        : undefined;
      return { aux, matched, dispatchedValue, sent };
    });
  }, [recommendation, registry.data, targets, commands.data]);
  // The supply setpoint command sent since this recommendation was made, newest first.
  const sent = recommendation && supply
    ? commands.data?.find((command) => command.pointId === supply.setting.pointId && Date.parse(command.createdAt) >= Date.parse(recommendation.createdAt))
    : undefined;
  const controlMode: SiteControlMode = controlState.data?.controlMode ?? staging.data?.siteControlMode ?? 'REMOTE_AUTO';

  const dispatch = () => {
    if (!recommendation || !supply || setpoint === null || controlMode !== 'REMOTE_AUTO') return;
    setPending({
      target: supply.target, label: supply.setting.label, pointId: supply.setting.pointId,
      parameters: { [supply.setting.parameterKey]: setpoint },
      change: { from: supplyReading, to: setpoint, unit: supply.setting.unit },
      acknowledgement: '我已核实当前冷机负荷与运行状态，确认按此建议下发',
      facts: [
        {
          label: '观察与回退',
          value: `下发后观察 ${recommendation.verificationMinutes} 分钟；任一条件不满足时恢复至 ${celsius(recommendation.restoreSupplyTempC)}`,
        },
      ],
    });
  };
  const dispatchAuxiliary = (binding: AuxiliaryControlBinding) => {
    if (!recommendation || !binding.matched || binding.dispatchedValue === null || controlMode !== 'REMOTE_AUTO') return;
    const { aux, matched, dispatchedValue } = binding;
    const reading = matched.setting.feedbackSourceKey
      ? plant.devices.find((device) => device.deviceId === matched.target.deviceId)?.reading(matched.setting.feedbackSourceKey) ?? null
      : null;
    setPending({
      target: matched.target,
      label: matched.setting.label,
      pointId: matched.setting.pointId,
      parameters: { [matched.setting.parameterKey]: dispatchedValue },
      change: { from: reading, to: dispatchedValue, unit: matched.setting.unit },
      acknowledgement: '我已核实当前辅机回路运行状态，确认按此建议下发',
      facts: [
        {
          label: '协同回路',
          value: `${formatAuxiliaryLoopLabel(aux.loopKey)} · ${formatAuxiliaryCapabilityLabel(aux.capability)}`,
        },
        {
          label: '观察窗口',
          value: `下发后观察 ${recommendation.verificationMinutes} 分钟，确认压差、频率与供水温度平稳`,
        },
      ],
    });
  };

  const busy = request.isPending || waiting !== null;
  const generateButton = (variant: 'default' | 'outline') => (
    <Button variant={variant} size="sm" disabled={busy} onClick={() => request.mutate()}>
      {busy ? <Spinner data-icon="inline-start" /> : <Lightbulb data-icon="inline-start" />}
      {busy ? '正在计算' : recommendation ? '重新计算' : '生成建议'}
    </Button>
  );

  // The plant as it runs, with every recommended change marked on it and all savings on one scale (kW).
  const locks = useMemo(() => activeLocks(controlState.data), [controlState.data]);
  const lockedAssetIds = useMemo(() => new Set(locks.keys()), [locks]);
  const pendingDeviceIds = useMemo(
    () => new Set((commands.data ?? []).filter((command) => !SETTLED.has(command.status)).map((command) => command.deviceId)),
    [commands.data],
  );
  const supplyChange = recommendation !== null && changesSupply(recommendation);
  const plantPower = plant.totalPower?.current && plant.totalPower.numeric !== null ? plant.totalPower.numeric : null;
  const changes = useMemo(() => plantChangeView({
    units: plant.units,
    lockedAssetIds,
    pendingDeviceIds,
    stops: stagingResult?.cards ?? [],
    auxiliary: recommendation?.auxiliaryTargets ?? [],
    supply: supplyChange && recommendation ? { dailySavingKWh: recommendation.saving.energyKWhPerDay } : null,
    plantPowerKW: plantPower ?? stagingResult?.totals?.powerBeforeKW ?? null,
  }), [plant.units, lockedAssetIds, pendingDeviceIds, stagingResult, recommendation, supplyChange, plantPower]);

  // Every candidate as one row: the supply temperature change, then each stop in the service's order.
  const rows = useMemo((): readonly CandidateRow[] => {
    const list: CandidateRow[] = [];
    if (recommendation && supplyChange) {
      const title = `冷冻水供水温度 ${celsius(recommendation.baseline.supplyTempC)} → ${celsius(recommendation.candidate.supplyTempC)}`;
      const proposed = formatCompactTime(recommendation.createdAt, site.timezone);
      list.push({
        id: `supply:${recommendation.id}`,
        source: 'supply',
        title,
        kind: '供水温度',
        estimate: `日省约 ${formatDecimal(recommendation.saving.energyKWhPerDay, 0)} kWh`,
        proposedAt: recommendation.createdAt,
        origin: '优化计算',
        proposer: `优化计算 · ${proposed}`,
        command: sent,
        ...candidateStatus(sent?.commandId ?? null, measures),
        prefill: {
          name: title, kind: 'SETPOINT_RESET',
          description: `按 ${proposed} 的优化建议调整冷冻水供水温度`,
          evidence: `${proposed} 优化建议`,
          evidenceCommandId: executedId(sent),
        },
      });
    }
    const evaluatedAt = staging.data?.evaluatedAt ?? null;
    for (const card of stagingResult?.cards ?? []) {
      const command = stagingCommandFor(card, commands.data ?? [], evaluatedAt);
      const proposed = evaluatedAt ? formatCompactTime(evaluatedAt, site.timezone) : '';
      list.push({
        id: `staging:${card.id}`,
        source: 'staging',
        title: `停 ${card.assetName}`,
        kind: STAGING_KIND_LABEL[card.kind],
        estimate: `−${formatKW(card.savingKW)} kW`,
        proposedAt: evaluatedAt ?? '',
        origin: '减台评估',
        proposer: `减台评估 · ${proposed}`,
        command,
        ...candidateStatus(command?.commandId ?? null, measures),
        prefill: {
          name: `停 ${card.assetName}`, kind: 'CONTROL_SEQUENCE',
          description: `按 ${proposed} 的减台评估停 ${card.assetName}`,
          evidence: `${proposed} 减台评估`,
          evidenceCommandId: executedId(command),
        },
      });
    }
    return list;
  }, [recommendation, supplyChange, sent, measures, stagingResult, staging.data?.evaluatedAt, commands.data, site.timezone]);
  const selected = rows.find((row) => row.id === selectedId) ?? rows[0];

  const stagingPanel = (
    <StagingPanel
      siteId={site.id}
      timeZone={site.timezone}
      state={staging.isPending ? 'pending' : staging.isError ? 'error' : 'ready'}
      view={stagingResult}
      evaluatedAt={staging.data?.evaluatedAt ?? null}
      mode={controlMode}
      targets={targets}
      commands={commands.data ?? []}
      onConfirm={setPending}
      onRetry={() => void staging.refetch()}
    />
  );

  const supplyCard = latest.isPending ? (
    <Skeleton className="h-56 rounded-xl" />
  ) : latest.isError ? (
    <Panel aria-label="当前建议">
      <div className="flex flex-col items-start gap-2 px-4 py-4">
        <h2 className="text-sm font-semibold">优化建议暂时无法读取</h2>
        <Button variant="outline" size="sm" onClick={() => void latest.refetch()}>重试</Button>
      </div>
    </Panel>
  ) : !recommendation ? (
    <Panel aria-label="当前建议">
      <div className="flex flex-col items-start gap-2 px-4 py-4">
        <h2 className="text-sm font-semibold">还没有优化建议</h2>
        {scheduleProblem ? (
          <p className="text-xs text-secondary-foreground">
            最近一次定时计算{firedAt ? <>（<span className="font-mono">{firedAt}</span>）</> : null}没有生成建议：{scheduleProblem}。
          </p>
        ) : preparation.isSuccess && unscheduledReady ? (
          <p className="text-xs text-secondary-foreground">站点还没有配置定时优化，建议只能手动生成。</p>
        ) : null}
        {readinessReasons.length > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-divider bg-muted px-3 py-2.5 text-xs text-secondary-foreground">
            <span className="font-semibold text-foreground">供水温度优化暂未启用：</span>
            <ul className="list-inside list-disc space-y-1">
              {preparation.data?.responseCoefficient.status === 'NOT_CALIBRATED' ? (
                <li>响应系数尚未标定：尚未完成供水温度变化对能耗与室温影响的站点标定</li>
              ) : null}
              {preparation.data?.tenantStrategy.status === 'PENDING' ? (
                <li>平台统一策略尚未确认：适用策略、必填点位映射或模型部署尚未确认启用</li>
              ) : null}
            </ul>
            <span className="text-muted-foreground">
              {preparation.data?.status === 'NOT_SCHEDULED' ? '站点也还没有配置定时优化任务；' : ''}减台与辅机停机不受影响。
            </span>
          </div>
        ) : null}
        <div className="pt-1">{generateButton('default')}</div>
      </div>
    </Panel>
  ) : (
    <OptimizationProposalPanel
      recommendation={recommendation}
      timeZone={site.timezone}
      siteId={site.id}
      controlMode={controlMode}
      setpoint={setpoint}
      setting={supply?.setting ?? null}
      confirmationMode={confirmationMode}
      registryState={registry.isPending ? 'pending' : registry.isError ? 'error' : 'ready'}
      workOrdersState={
        !manualWorkOrderMode || !canListWorkOrders
          ? 'ready'
          : recommendationWorkOrders.isPending
            ? 'pending'
            : recommendationWorkOrders.isError
              ? 'error'
              : 'ready'
      }
      sent={sent}
      auxiliaryControls={auxiliaryControls}
      activeWorkOrder={activeWorkOrder}
      canCreateWorkOrder={canCreateWorkOrder}
      onDispatch={dispatch}
      onDispatchAuxiliary={dispatchAuxiliary}
      onCreateWorkOrder={() => setCreatingWorkOrder(true)}
      onRetryWorkOrders={() => void recommendationWorkOrders.refetch()}
    />
  );

  const notices = (
    <>
      {notice ? (
        <Alert>
          <TriangleAlert />
          <AlertTitle>{notice.title}</AlertTitle>
          <AlertDescription>{notice.detail}</AlertDescription>
        </Alert>
      ) : null}
      {staleRecommendation ? (
        <Alert>
          <TriangleAlert />
          <AlertTitle>最近一次定时计算没有生成新建议</AlertTitle>
          <AlertDescription>{firedAt ? `${firedAt}：` : ''}{scheduleProblem}。下面是上一条建议。</AlertDescription>
        </Alert>
      ) : null}
      {recommendation !== null && readinessReasons.length > 0 ? (
        <Alert>
          <TriangleAlert />
          <AlertTitle>供水温度优化条件尚未完全就绪</AlertTitle>
          <AlertDescription>{readinessReasons.join('、')}。</AlertDescription>
        </Alert>
      ) : null}
    </>
  );

  const shiftKWh = stagingResult?.totals?.shiftKWh ?? null;
  const metrics: readonly BigNumber[] = [
    {
      key: 'now',
      label: '冷站功率 · 现在',
      value: changes.nowKW === null ? null : formatKW(changes.nowKW),
      unit: 'kW',
      missingReason: '无法读取冷站总电表',
      compare: plant.plantCop !== null ? `冷站能效 ${formatDecimal(plant.plantCop, 2)}` : undefined,
    },
    {
      key: 'after',
      label: '全部采纳后 · 预计',
      value: changes.afterKW === null ? null : `约 ${formatKW(changes.afterKW)}`,
      unit: 'kW',
      missingReason: changes.savingKW > 0 ? '无法读取冷站总电表' : '没有能降功率的建议',
      compare: `按 ${changes.changeCount} 处改动估算`,
    },
    {
      key: 'saving',
      label: '可降功率 · 预计',
      value: changes.savingKW > 0 ? `−${formatKW(changes.savingKW)}` : null,
      unit: 'kW',
      missingReason: '没有能降功率的建议',
      compare: [
        shiftKWh !== null && changes.stopKW > 0 ? `停机本班约 ${formatDecimal(shiftKWh, 0)} kWh` : null,
        changes.supplyKW !== null && recommendation ? `调温日省 ${formatDecimal(recommendation.saving.energyKWhPerDay, 0)} kWh` : null,
      ].filter(Boolean).join(' · ') || undefined,
    },
    {
      key: 'readiness',
      label: '供水温度优化条件',
      value: `${readiness.readyCount} / ${readiness.totalCount}`,
      compare: recommendation && supplyChange
        ? `室温预计 ${celsius(recommendation.candidate.projectedZoneTempC)}，余量 ${celsius(recommendation.comfortMarginC)}`
        : '明细见下方',
    },
  ];

  const lease = autoControlLease.data;
  const leaseActive = lease?.confirmationMode === 'AUTO_WITH_LEASE' && lease.activeLease !== null;
  const executionBadge = lease ? (
    <StatusBadge
      tone={leaseActive ? (resolveAutoControlExecutionMode(lease.activeLease) === 'SHADOW' ? 'info' : 'success') : 'neutral'}
      label={leaseActive
        ? resolveAutoControlExecutionMode(lease.activeLease) === 'SHADOW' ? '只记录模式运行中' : '限时自动控制生效中'
        : '人工确认下发'}
    />
  ) : null;

  const proposedAt = recommendation ? formatCompactTime(recommendation.createdAt, site.timezone) : null;
  const caption = proposedAt ? <>来源：优化服务 · <span className="font-mono">{proposedAt}</span> · 预计数字不计入节电</> : '来源：优化服务 · 预计数字不计入节电';
  const aside = (
    <>
      {selected ? (
        <CandidateRail
          row={selected}
          siteId={site.id}
          timeZone={site.timezone}
          canManage={canManage}
          onRegister={() => onRegister(selected.prefill)}
          onOpenMeasure={onOpenMeasure}
          onAnalysis={() => onAnalysis(true)}
        />
      ) : null}
      {selected?.source === 'staging' || stopsLead(changes) ? <>{stagingPanel}{supplyCard}</> : <>{supplyCard}{stagingPanel}</>}
    </>
  );

  return (
    <>
      <PageSkeleton
        header={{
          title: '节能',
          description: site.displayName,
          meta: executionBadge,
          actions: <>{tabs}{recommendation ? generateButton('outline') : null}{registerButton}</>,
        }}
        metrics={analysis ? undefined : metrics}
        main={(
          <TabsContent value="candidates" className="flex min-w-0 flex-1 flex-col gap-4">
            {analysis ? (
              <section aria-label="模型与负荷分析" className="flex flex-col gap-4">
                <div>
                  <Button variant="ghost" size="sm" onClick={() => onAnalysis(false)}><ArrowLeft data-icon="inline-start" />返回候选建议</Button>
                </div>
                <OptimizationAnalysisTab
                  siteId={site.id}
                  timeZone={site.timezone}
                  recommendation={recommendation}
                  active
                  canManageControl={canManageLease}
                />
              </section>
            ) : (
              <MainWithAside
                main={<>{notices}<CandidateTable rows={rows} selectedId={selected?.id} caption={caption} onSelect={onSelect} onAnalysis={() => onAnalysis(true)} /><PlantChangePreview view={changes} recommendation={recommendation} loading={registry.isPending} /></>}
                aside={aside}
              />
            )}
          </TabsContent>
        )}
        breakdown={analysis ? undefined : <ReadinessDisclosure readiness={readiness} recommendation={recommendation} />}
        detail={analysis ? undefined : (
          <Collapsible>
            <Panel>
              <CollapsibleTrigger asChild>
                <button type="button" className="group flex h-12 items-center gap-2 px-4 text-left text-title font-semibold outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft">
                  <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" aria-hidden="true" />
                  设置
                  <span className="text-xs font-normal text-muted-foreground">自动控制授权、执行后 30 分钟跟踪</span>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div id="auto-control" className="border-t border-divider p-4">
                  <AutoControlPanel
                    siteId={site.id}
                    timeZone={site.timezone}
                    csrfToken={principal.session.csrfToken}
                    canRead={canReadSite}
                    canManage={canManageLease}
                  />
                </div>
              </CollapsibleContent>
            </Panel>
          </Collapsible>
        )}
      />

      {workOrderDraft && recommendation ? (
        <CreateWorkOrderDialog
          open={creatingWorkOrder}
          onOpenChange={setCreatingWorkOrder}
          title="创建人工调温工单"
          initial={workOrderDraft.initial}
          sourceReferences={workOrderDraft.sourceReferences}
          onCreated={(created) => {
            const sourceKey = workOrderKeys.source(site.id, 'EXTERNAL', workOrderDraft.sourceReferences[0].resourceId);
            queryClient.setQueryData(sourceKey, {
              schemaVersion: 1,
              items: [created, ...(recommendationWorkOrders.data?.items ?? [])],
              nextCursor: null,
              hasMore: false,
            });
            void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) });
          }}
        />
      ) : null}

      <ConfirmCommand pending={pending} siteId={site.id} csrfToken={principal.session.csrfToken} onClose={() => setPending(null)} />
    </>
  );
}
