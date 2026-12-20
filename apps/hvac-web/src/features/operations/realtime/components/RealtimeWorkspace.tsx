import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import { AlertCircle, ChevronRight, Lock, PackageOpen, RefreshCw } from 'lucide-react';
import { PageHeader } from '@/blocks/page-header';
import { Panel, PanelLink } from '@/blocks/panel';
import { StateCard } from '@/blocks/state/state-card';
import { DataFreshness } from '@/components/hvac/data-freshness';
import { PageSkeleton, type BigNumber, type PageSkeletonProps } from '@/components/hvac/page-skeleton';
import type { PageStatusTone } from '@/components/hvac/page-skeleton-model';
import { Main } from '@/components/layout/Main';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Sparkline } from '@/components/ui/sparkline';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { activeAlarmsQuery, type Alarm } from '@/features/alarms/alarm-api';
import { SEVERITY_LEVEL, sortAlarmsForOperators } from '@/features/alarms/alarm-presentation';
import { activeLocks, siteControlStateQuery } from '@/features/control/control-state';
import { DataGapBanner } from '@/features/data-gaps/DataGapBanner';
import { dataGapsKeys } from '@/features/data-gaps/query';
import { formatDecimal } from '@/lib/operator-format';
import { buildHydraulicSchematic } from '../hydraulic-schematic-model';
import { copUncertaintyText, coolingUncertaintyText, equipmentStatus, findPlantUnit, PLANT_CATEGORY_LABELS, plantReading, probeOffsetText, type PlantReading, type PlantView } from '../plant-model';
import { copSeries, COOLING_KEY, POWER_KEY } from '../plant-trend';
import { plantIssues, type PlantIssue } from '../process-flow-model';
import { useRealtimePlant } from '../use-realtime-plant';
import { usePlantHistory } from '../use-plant-history';
import { LiveIndicator } from '../device-presentation';
import { ParallelBranchesPanel } from './ParallelBranchesPanel';
import { PlantProcessFlow } from './PlantProcessFlow';
import { EnergyUseLink, OutdoorCard } from './PlantSideCards';
import { PlantTrendPanel, type TrendWindow } from './PlantTrendPanel';
import { RecentEvents } from './RecentEventsPanel';

const LazyDeviceInspector = lazy(() =>
  import('../../systems-devices/components/DeviceInspector').then((mod) => ({ default: mod.DeviceInspector })),
);
// The 3D stack loads only when someone switches to 三维 (docs/specs/digital-twin.md 性能).
const LazyDigitalTwin = lazy(() =>
  import('../../digital-twin/components/DigitalTwinWorkspace').then((mod) => ({ default: mod.DigitalTwinWorkspace })),
);

const VIEW_SELECTED = 'h-8 px-3 text-xs data-[state=on]:border-primary data-[state=on]:bg-primary-soft data-[state=on]:text-primary';

const pageRoute = getRouteApi('/_app/_site/operations/realtime');
const siteRoute = getRouteApi('/_app/_site');

const PLANT_TREND_KEYS: readonly string[] = [POWER_KEY, COOLING_KEY];
const REFRESH_INTERVAL_MS = 30_000;

/** A headline reading; a stale one is not passed off as current, it says when it stopped. */
function readingNumber(key: string, label: string, reading: PlantReading | null, compare?: React.ReactNode): BigNumber {
  if (!reading || reading.state !== 'PRESENT') return { key, label, value: null, missingReason: '没有读数' };
  if (!reading.current && !reading.lowConfidence) return { key, label, value: null, missingReason: `读数过期，最后一次 ${reading.display}${reading.unit ? ` ${reading.unit}` : ''}` };
  return { key, label, value: reading.display, unit: reading.unit, compare: reading.lowConfidence ? ['低可信', compare].filter(Boolean).join(' · ') : compare };
}

function copNumber(plant: PlantView, values: readonly number[], hours: number): BigNumber {
  if (plant.plantCop === null) return { key: 'cop', label: '冷站 COP', value: null, missingReason: '制冷量或总功率读数不全' };
  const range = values.length > 1 ? `近 ${hours} 小时 ${formatDecimal(Math.min(...values), 2)} – ${formatDecimal(Math.max(...values), 2)}` : '制冷量 ÷ 总功率';
  const notes = [plant.plantCopLowConfidence ? '低可信' : null, copUncertaintyText(plant)].filter(Boolean).join(' · ');
  return {
    key: 'cop',
    label: '冷站 COP',
    value: formatDecimal(plant.plantCop, 2),
    compare: (
      <span className="flex items-center gap-2">
        {values.length > 1 ? <Sparkline data={values} variant="line" animate={false} color="var(--muted-foreground)" className="h-4 w-16 shrink-0" /> : null}
        <span className="truncate">{notes ? `${range} · ${notes}` : range}</span>
      </span>
    ),
  };
}

function waterNumber(supply: PlantReading | null, ret: PlantReading | null, deltaT: PlantReading | null, flow: PlantReading | null): BigNumber {
  const label = '冷冻水 供 / 回';
  const usable = (reading: PlantReading | null) => reading?.state === 'PRESENT' && (reading.current || reading.lowConfidence);
  if (!usable(supply) || !usable(ret)) return { key: 'chilled', label, value: null, missingReason: '供回水温度读数不全或过期' };
  const extra = [
    usable(deltaT) ? `温差 ${deltaT!.display} ${deltaT!.unit ?? ''}`.trim() : null,
    usable(flow) ? `流量 ${flow!.display} ${flow!.unit ?? ''}`.trim() : null,
  ].filter(Boolean).join(' · ');
  return { key: 'chilled', label, value: `${supply!.display} / ${ret!.display}`, unit: supply!.unit, compare: extra || undefined };
}

function formatAlarmBannerTitle(title: string): string {
  return title.replace(/(\d)(探头离线)/g, '$1 $2');
}

function statusRow(
  issues: readonly PlantIssue[],
  activeAlarms: readonly Alarm[],
  alarmsPending: boolean,
  alarmsError: boolean,
  siteId: string,
  onInspect: (deviceId: string) => void,
): { tone: PageStatusTone; text: React.ReactNode; action?: React.ReactNode } | undefined {
  if (issues.length > 0) {
    const shown = issues.slice(0, 2).map((issue) => issue.title).join('；');
    return {
      tone: issues[0].severity,
      text: issues.length > 2 ? `${shown}，另有 ${issues.length - 2} 项` : shown,
      action: (
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onInspect(issues[0].deviceId)}>
          查看设备 <ChevronRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      ),
    };
  }
  if (activeAlarms.length > 0) {
    const top = activeAlarms[0];
    const title = formatAlarmBannerTitle(top.title);
    return {
      tone: SEVERITY_LEVEL[top.currentSeverity],
      text: activeAlarms.length > 1 ? `${title}（共 ${activeAlarms.length} 条活动告警）` : title,
      action: (
        <PanelLink to="/operations/alarms" search={{ site: siteId, inspect: top.alarmId }}>
          前往告警
        </PanelLink>
      ),
    };
  }
  if (alarmsPending) return undefined;
  if (alarmsError) {
    return {
      tone: 'warning',
      text: '活动告警暂时无法读取，仅显示冷站水路状态',
      action: <PanelLink to="/operations/alarms" search={{ site: siteId }}>前往告警</PanelLink>,
    };
  }
  return { tone: 'normal', text: '冷站没有设备故障或水路异常' };
}

type RealtimeView = 'flow' | '3d';

/**
 * 实时运行: one header over two views of the same plant, the 流程图 and the 三维 scene (?view=3d). The page
 * holds the realtime session itself, so switching views reuses the Snapshot instead of fetching it again.
 */
export function RealtimeWorkspace() {
  const { principal } = siteRoute.useRouteContext();
  const { site, plant, mode, refresh } = useRealtimePlant();
  const queryClient = useQueryClient();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/realtime' });
  const equipment = equipmentStatus(plant);
  const controlState = useQuery(siteControlStateQuery(site.id));
  const locks = useMemo(() => activeLocks(controlState.data), [controlState.data]);
  const canSeeScene = principal.authorization.capabilities.includes('asset.read');
  const view: RealtimeView = search.view === '3d' && canSeeScene ? '3d' : 'flow';
  const switchView = (next: RealtimeView) => void navigate({
    search: (previous) => ({ ...previous, view: next === '3d' ? '3d' : undefined, inspect: undefined }),
    replace: true,
  });

  const header: PageSkeletonProps['header'] = {
    title: '实时运行',
    description: (
      <span className="flex flex-wrap items-center gap-x-1.5">
        <DataFreshness observedAt={plant.latestSampleAt} refreshIntervalMs={REFRESH_INTERVAL_MS} timeZone={site.timezone} />
        <span aria-hidden="true">·</span>
        <span>本页只看不控，操作请到</span>
        <Link to="/operations/control" search={{ site: site.id }} className="font-medium text-primary hover:underline">运行控制</Link>
      </span>
    ),
    meta: <LiveIndicator mode={mode} />,
    actions: (
      <>
        {canSeeScene ? (
          <ToggleGroup
            type="single"
            variant="outline"
            value={view}
            onValueChange={(next) => {
              if (next === 'flow' || next === '3d') switchView(next);
            }}
            aria-label="视图"
            spacing={0}
            className="h-8"
          >
            <ToggleGroupItem value="flow" className={VIEW_SELECTED}>流程图</ToggleGroupItem>
            <ToggleGroupItem value="3d" className={VIEW_SELECTED}>三维</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        {equipment.total > 0 ? (
          <Button variant="ghost" asChild className="text-secondary-foreground">
            <Link to="/operations/systems-devices" search={{ site: site.id }}>
              主要设备 {equipment.running} / {equipment.total} 运行
              <ChevronRight className="size-3.5 text-subtle-foreground" aria-hidden="true" />
            </Link>
          </Button>
        ) : null}
        {locks.size > 0 ? (
          <Button variant="ghost" asChild className="text-secondary-foreground">
            <Link to="/operations/control" search={{ site: site.id }}>
              <Lock className="size-3.5 text-subtle-foreground" aria-hidden="true" />
              {locks.size} 台锁定
              <ChevronRight className="size-3.5 text-subtle-foreground" aria-hidden="true" />
            </Link>
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="icon"
          aria-label="刷新"
          title="刷新"
          onClick={() => { refresh(); void queryClient.invalidateQueries({ queryKey: dataGapsKeys.site(site.id) }); }}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </>
    ),
  };

  if (view === '3d') {
    return (
      <Main fixed>
        <PageHeader {...header} />
        <Suspense fallback={<Skeleton className="min-h-[600px] flex-1 rounded-xl" />}>
          <LazyDigitalTwin />
        </Suspense>
      </Main>
    );
  }
  return <PlantFlowView header={header} locks={locks} />;
}

function PlantFlowView({ header, locks }: { readonly header: PageSkeletonProps['header']; readonly locks: ReturnType<typeof activeLocks> }) {
  const { principal } = siteRoute.useRouteContext();
  const { site, plant, registry, current, currentUnavailable } = useRealtimePlant();
  const search = pageRoute.useSearch();
  const navigate = useNavigate({ from: '/operations/realtime' });
  const loading = registry.isPending || (current.isPending && current.fetchStatus !== 'idle');
  const lockedAssetIds = useMemo(() => new Set(locks.keys()), [locks]);
  const inspected = findPlantUnit(plant, search.inspect);
  const [inspectorMounted, setInspectorMounted] = useState(() => Boolean(search.inspect));
  useEffect(() => {
    if (search.inspect) setInspectorMounted(true);
  }, [search.inspect]);
  const setSearch = useCallback(
    (patch: { window?: TrendWindow; inspect?: string }) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  );
  const handleInspect = useCallback((deviceId: string) => setSearch({ inspect: deviceId }), [setSearch]);
  const handleWindow = useCallback((window: TrendWindow) => setSearch({ window }), [setSearch]);
  const handleCloseInspector = useCallback(() => setSearch({ inspect: undefined }), [setSearch]);
  const canListAlarms = principal.authorization.capabilities.includes('alarm.list');
  const alarms = useQuery({ ...activeAlarmsQuery(site.id), enabled: canListAlarms });
  const activeAlarms = useMemo(() => (canListAlarms ? sortAlarmsForOperators(alarms.data?.items ?? []) : []), [alarms.data, canListAlarms]);

  const window = search.window ?? '6h';
  const hours = window === '24h' ? 24 : 6;
  const history = usePlantHistory(plant, PLANT_TREND_KEYS, hours);
  const copValues = useMemo(
    () => copSeries(history.series.get(POWER_KEY) ?? [], history.series.get(COOLING_KEY) ?? []).map((point) => point.value),
    [history.series],
  );
  const schematic = useMemo(() => buildHydraulicSchematic(plant), [plant]);
  const issues = useMemo(() => plantIssues(plant, schematic.anomalies), [plant, schematic.anomalies]);
  const ready = !loading && plant.devices.length > 0;
  const probeNote = probeOffsetText(plant);

  const metrics: readonly BigNumber[] | undefined = ready ? [
    copNumber(plant, copValues, hours),
    readingNumber('cooling', '瞬时制冷量', plant.coolingCapacity, coolingUncertaintyText(plant.coolingCapacity) ?? '冷量表'),
    readingNumber('power', '冷站总功率', plant.totalPower, '空调总电表'),
    waterNumber(schematic.chilled.supplyTemp, schematic.chilled.returnTemp, schematic.chilled.deltaT, schematic.chilled.flowRate),
  ] : undefined;

  return (
    <PageSkeleton
      header={header}
      status={ready ? statusRow(issues, activeAlarms, canListAlarms && alarms.isPending, canListAlarms && alarms.isError, site.id, handleInspect) : undefined}
      metrics={metrics}
      asideFrom="6xl"
      main={(
        <>
          <DataGapBanner siteId={site.id} timeZone={site.timezone} />
          {registry.isError ? (
            <Panel>
              <StateCard
                icon={AlertCircle}
                tone="danger"
                title={<h2 className="text-title font-semibold">设备清单暂时无法读取</h2>}
                description={registry.error.message}
              >
                <Button variant="outline" size="sm" onClick={() => void registry.refetch()}>重试</Button>
              </StateCard>
            </Panel>
          ) : null}
          {currentUnavailable ? (
            <p className="rounded-lg border border-warning-soft bg-warning-soft/50 px-4 py-3 text-sm text-warning-text">当前读数暂时无法读取，恢复连接后会自动更新。</p>
          ) : null}
          {loading ? <Skeleton className="h-96 rounded-xl" /> : null}
          {!loading && registry.isSuccess && plant.devices.length === 0 ? (
            <Panel>
              <StateCard
                icon={PackageOpen}
                title={<h2 className="text-title font-semibold">该站点还没有登记设备</h2>}
                description="在 系统管理 → 设备与点位登记 登记冷站设备和点位后，这里会显示实时运行情况"
              />
            </Panel>
          ) : null}
          {ready && schematic.hasTopology ? (
            <PlantProcessFlow
              schematic={schematic}
              lockedAssetIds={lockedAssetIds}
              siteId={site.id}
              selectedDeviceId={search.inspect}
              onInspect={handleInspect}
            />
          ) : null}
          {ready && probeNote ? <p className="-mt-2 px-1 text-xs text-muted-foreground">{probeNote}</p> : null}
          {inspectorMounted ? (
            <Suspense fallback={null}>
              <LazyDeviceInspector
                device={inspected}
                categoryLabel={inspected ? PLANT_CATEGORY_LABELS[inspected.category] : ''}
                onClose={handleCloseInspector}
              />
            </Suspense>
          ) : null}
        </>
      )}
      aside={ready ? (
        <>
          <EnergyUseLink siteId={site.id} />
          <OutdoorCard
            dryBulb={schematic.ambient.outdoorDryBulb}
            wetBulb={schematic.ambient.outdoorWetBulb}
            humidity={plantReading(plant, 'weather.relative_humidity')}
            weather={schematic.weather}
            onInspect={handleInspect}
          />
          <RecentEvents
            plant={plant}
            siteId={site.id}
            myId={principal.principalId}
            timeZone={site.timezone}
            assetModel={registry.data?.assetModel}
            canListAlarms={canListAlarms}
            refreshIntervalMs={REFRESH_INTERVAL_MS}
            onInspect={handleInspect}
          />
        </>
      ) : undefined}
      breakdown={ready ? <PlantTrendPanel history={history} window={window} onWindow={handleWindow} siteId={site.id} timeZone={site.timezone} /> : undefined}
      detail={ready ? <ParallelBranchesPanel plant={plant} onInspect={handleInspect} /> : undefined}
    />
  );
}
