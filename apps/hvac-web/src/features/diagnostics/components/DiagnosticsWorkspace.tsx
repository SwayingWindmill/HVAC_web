import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { notifyError, notifyInfo, notifySuccess, notifyWarning } from '@/lib/toast';
import { GatewayRequestError } from '@/api/gateway-client';
import { Panel } from '@/blocks/panel';
import { PageSkeleton } from '@/components/hvac/page-skeleton';
import { Skeleton } from '@/components/ui/skeleton';
import { plantReading } from '@/features/operations/realtime/plant-model';
import { useRealtimePlant } from '@/features/operations/realtime/use-realtime-plant';
import { deviceRecentHistoryQuery, recentHistoryWindow } from '@/features/operations/systems-devices/device-history';
import { CreateWorkOrderDialog } from '@/features/work-orders/CreateWorkOrderDialog';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { LOW_DELTA_T, lowDeltaTTarget, meterOf, METER_IMBALANCE_RULE, ruleFor, severity } from '../diagnostics-model';
import { groupByDay, lastDays } from '../diagnostics-overview';
import { SEVERITY } from '../finding-presentation';
import { diagnosticsKeys, evaluateRule, lowDeltaTRuleQuery, siteFindingsQuery, type EvaluationOutcome } from '../query';
import { DiagnosticsViewToggle } from './DiagnosticsViewToggle';
import { FindingDetail } from './FindingDetail';
import { FindingsList, type FindingsRange } from './FindingsList';
import { LowDeltaTCard, MeterImbalanceCard, type DeltaTHistory } from './RuleCards';
import { WaveformCapturePanel } from './WaveformCapturePanel';

const DAY_MS = 86_400_000;
const DELTA_T_KEY = 'btu_meter.temperature_difference';

const siteRoute = getRouteApi('/_app/_site');
const pageRoute = getRouteApi('/_app/_site/operations/diagnostics');

/**
 * The diagnosis page answers one question (DESIGN.md §5.3, 工作队列): has the plant drifted into a fault
 * pattern, and which finding needs a look first? One card per rule says where it stands now and lately; the
 * findings it recorded sit below, the selected one open beside the list.
 */
export function DiagnosticsWorkspace() {
  const { site, principal } = siteRoute.useRouteContext();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/diagnostics' });
  const queryClient = useQueryClient();
  const findings = useQuery(siteFindingsQuery(site.id));
  const currentRule = useQuery(lowDeltaTRuleQuery(site.id));
  const { plant, registry } = useRealtimePlant();
  const [outcome, setOutcome] = useState<EvaluationOutcome | null>(null);
  const [creating, setCreating] = useState(false);

  const model = registry.data?.assetModel;
  const target = useMemo(() => (model ? lowDeltaTTarget(model) : null), [model]);
  const assetName = (assetId: string) => model?.assets.find((asset) => asset.id === assetId)?.displayName ?? '未登记设备';
  const setSearch = (next: { range?: FindingsRange; inspect?: string; view?: 'findings' | 'waveforms' }) => void navigate({ search: (previous) => ({ ...previous, ...next }), replace: true });
  const view = search.view ?? 'findings';
  const now = Date.now();

  // The loop's delta-T over the last day, for the rule card's curve.
  const canReadHistory = principal.authorization.capabilities.includes('telemetry.history.read');
  const pointCode = target
    ? plant.devices.find((device) => device.deviceId === target.deviceId)?.row.telemetryPoints
      .find((point) => point.sourceKey === DELTA_T_KEY && point.status === 'ACTIVE')?.pointCode
    : undefined;
  const dayWindow = recentHistoryWindow(24, now);
  const dayHistory = useQuery({
    ...deviceRecentHistoryQuery({
      siteId: site.id,
      deviceId: target?.deviceId ?? '',
      keys: pointCode ? [pointCode] : [],
      hours: 24,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
      window: dayWindow,
    }),
    enabled: view === 'findings' && canReadHistory && Boolean(target && pointCode),
  });
  const history: DeltaTHistory = !target ? { state: 'none', reason: '没有登记冷量表' }
    : !canReadHistory ? { state: 'none', reason: '没有查看历史记录的权限' }
      : !pointCode ? { state: 'none', reason: '冷量表没有温差点位' }
        : dayHistory.isPending ? { state: 'pending' }
          : dayHistory.isError ? { state: 'error' }
            : { state: 'ready', points: dayHistory.data.get(pointCode) ?? [], from: dayWindow.fromMs, to: dayWindow.toMs };

  const run = useMutation({
    mutationFn: () => evaluateRule(site.id, principal.session.csrfToken, target!),
    onSuccess: (result) => {
      setOutcome(result);
      if (result.status === 'FINDING') {
        notifyWarning(`发现问题：${LOW_DELTA_T.title}`);
        void queryClient.invalidateQueries({ queryKey: diagnosticsKeys.findings(site.id) });
      } else if (result.status === 'ONGOING') notifyWarning(`问题仍在持续：${LOW_DELTA_T.title}`);
      else if (result.status === 'NOT_OPERATING') notifyInfo('冷站运行时间不足，本次不判断温差');
      else notifySuccess('诊断完成，未发现问题');
    },
    onError: (error) => notifyError(error instanceof GatewayRequestError ? error.message : '诊断服务暂时不可用'),
  });

  const all = findings.data ?? [];
  const recent = all.filter((finding) => Date.parse(finding.evaluationTo) >= now - 7 * DAY_MS);
  const range: FindingsRange = search.range ?? '7d';
  const shown = range === '7d' ? recent : all;
  const selected = all.find((finding) => finding.id === search.inspect) ?? shown[0];
  const selectedRule = selected ? ruleFor(selected.findingType) : undefined;
  const selectedName = selected ? assetName(selected.assetId) : '';

  const lowDeltaTToday = all.filter((finding) => finding.findingType === LOW_DELTA_T.findingType && Date.parse(finding.evaluationTo) >= now - DAY_MS).length;
  const imbalance = recent.filter((finding) => finding.findingType === METER_IMBALANCE_RULE.findingType);
  const latestImbalance = imbalance[0];
  const live = plantReading(plant, DELTA_T_KEY);

  return (
    <PageSkeleton
      header={{
        title: '故障诊断',
        description: `${site.displayName} · 系统定时自动诊断`,
        actions: <DiagnosticsViewToggle view={view} onChange={(next) => setSearch({ view: next })} />,
      }}
      main={view === 'waveforms' ? (
        <WaveformCapturePanel
          devices={model?.devices ?? []}
          telemetryPoints={model?.telemetryPoints ?? []}
          canRead={principal.authorization.capabilities.includes('device.read')}
          canWrite={principal.authorization.capabilities.includes('device.write')}
          csrfToken={principal.session.csrfToken}
          timeZone={site.timezone}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 @4xl/main:grid-cols-2">
            {registry.isPending ? <Skeleton className="h-44 rounded-xl" /> : (
              <LowDeltaTCard
                revision={currentRule.data}
                revisionPending={currentRule.isPending}
                live={live?.state === 'PRESENT' && live.numeric !== null ? live.numeric : null}
                history={history}
                recentFindings={lowDeltaTToday}
                meterName={target?.assetName ?? null}
                outcome={outcome}
                canRun={target !== null}
                running={run.isPending}
                onRun={() => run.mutate()}
              />
            )}
            <MeterImbalanceCard
              days={lastDays(imbalance, now, site.timezone)}
              latest={latestImbalance}
              latestDay={latestImbalance ? groupByDay([latestImbalance], site.timezone, now)[0]!.label : ''}
              assetName={latestImbalance ? assetName(latestImbalance.assetId) : null}
            />
          </div>

          {/* A fixed height only while there is a finding to read; an empty list stays short. */}
          <Panel aria-label="诊断结论" className={cn('grid grid-cols-1 @4xl/main:grid-cols-[340px_minmax(0,1fr)]', selected && '@4xl/main:h-160')}>
            <FindingsList
              range={range}
              counts={findings.isSuccess ? { '7d': recent.length, all: all.length } : null}
              findings={shown}
              olderCount={all.length - recent.length}
              state={findings.isPending ? 'pending' : findings.isError ? 'error' : 'ready'}
              selectedId={selected?.id}
              timeZone={site.timezone}
              now={now}
              assetName={assetName}
              onRangeChange={(next) => setSearch({ range: next, inspect: undefined })}
              onSelect={(id) => setSearch({ inspect: id })}
              onRetry={() => void findings.refetch()}
            />
            {selected ? (
              <FindingDetail
                key={selected.id}
                finding={selected}
                assetName={selectedName}
                plant={plant}
                meterId={model ? meterOf(model, selected.assetId) : undefined}
                onCreate={() => setCreating(true)}
              />
            ) : (
              <div className="flex min-h-48 items-center justify-center p-10 text-sm text-muted-foreground">
                {findings.isPending ? null : all.length === 0 ? '没有可查看的诊断结论' : '选中的诊断结论会显示在这里'}
              </div>
            )}
          </Panel>

          {selected ? (
            <CreateWorkOrderDialog
              open={creating}
              onOpenChange={setCreating}
              title={`为「${selectedRule?.title ?? '诊断结论'}」创建工单`}
              initial={{
                title: `${selectedName}：${selectedRule?.title ?? '诊断结论'}`,
                priority: SEVERITY[severity(selected)].priority,
                description: `${formatTime(selected.evaluationTo, site.timezone)} 诊断结论：${selected.findingType === 'METER_IMBALANCE' ? '偏差比' : '测量值'} ${formatDecimal(selected.observedValue, 2)} ${selected.valueUnit}，${selected.findingType === 'METER_IMBALANCE' ? '超出阈值' : '低于阈值'} ${formatDecimal(selected.thresholdValue, 1)} ${selected.valueUnit}。${selectedRule ? `\n处理建议：${selectedRule.actions.join('；')}。` : ''}`,
              }}
              sourceReferences={[{ domain: 'ASSET', resourceId: selected.assetId, relationship: 'ORIGIN' }]}
              onCreated={() => {
                void queryClient.invalidateQueries({ queryKey: workOrderKeys.all(site.id) });
              }}
            />
          ) : null}
        </div>
      )}
    />
  );
}
