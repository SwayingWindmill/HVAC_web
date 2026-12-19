import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { ClipboardPlus, LineChart, Link2, SlidersHorizontal } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { notifyError, notifySuccess } from '@/lib/toast';
import { siteAssetModelQuery } from '@/api/site-asset-model';
import { listWorkOrders } from '@/api/work-orders';
import { BrandMark } from '@/components/brand-mark';
import { InfoTip } from '@/components/info-tip';
import { CartesianGrid, ComposedChart as RechartsComposedChart, Line, ReferenceLine, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  HORIZONTAL_GRID,
  type ChartConfig,
} from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { useAssistantPanel } from '@/features/assistant/assistant-panel-store';
import type { PlantView } from '@/features/operations/realtime/plant-model';
import { deviceSpanHistoryQuery } from '@/features/operations/systems-devices/device-history';
import { buildTrendCatalog } from '@/features/operations/trends/trends-model';
import { buildFindingTrendSearch } from '@/features/operations/trends/trends-overlays';
import { STATUS_LABELS } from '@/features/work-orders/work-order-presentation';
import { workOrderKeys } from '@/features/work-orders/work-order-queries';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { LOW_DELTA_T, parseBypassMixingDetail, ruleFor, severity, STOPPED_BRANCH_BYPASS_RULE, type DiagnosticRule, type Finding } from '../diagnostics-model';
import { FindingSeverityBadge, SEVERITY } from '../finding-presentation';

const HOUR_MS = 3_600_000;
const QUARTER_MS = 15 * 60_000;
const DELTA_T_KEY = 'btu_meter.temperature_difference';

const EVIDENCE_CHART_CONFIG = {
  average: { label: '平均温差 (K)', color: 'var(--chart-1)' },
  minimum: { label: '最低温差 (K)', color: 'var(--chart-2)' },
} satisfies ChartConfig;

const siteRoute = getRouteApi('/_app/_site');

function clock(value: string, timeZone: string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}

function ChartNote({ children }: { readonly children: ReactNode }) {
  return <p className="flex h-48 items-center justify-center rounded-lg bg-muted text-sm text-muted-foreground">{children}</p>;
}

function BypassMixingEvidence({ finding }: { readonly finding: Finding }) {
  const detail = parseBypassMixingDetail(finding.diagnosticDetail);
  if (!detail) return <ChartNote>暂无停机冷机支路混水测算明细</ChartNote>;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-divider bg-muted p-4 text-sm">
      <dl className="grid grid-cols-2 gap-3 @3xl/main:grid-cols-4">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">混水比例</dt>
          <dd className="text-base font-semibold tabular-nums">{formatDecimal(detail.meanBypassRatioPct, 1)} %</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">每小时多耗电功率</dt>
          <dd className="text-base font-semibold tabular-nums">{formatDecimal(detail.wastedPowerKw, 2)} kW</dd>
          <dd className="text-xs text-muted-foreground tabular-nums">
            水泵 {formatDecimal(detail.wastedPumpPowerKw, 2)} · 冷机 {formatDecimal(detail.chillerLiftPenaltyKw, 2)} kW
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">预计年化多支电费</dt>
          <dd className="text-base font-semibold tabular-nums">¥{formatDecimal(detail.estimatedAnnualWasteCny, 0)}</dd>
          <dd className="text-xs text-muted-foreground tabular-nums">约 {formatDecimal(detail.estimatedAnnualWasteKwh, 0)} kWh/年</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">加装电动隔离蝶阀预计回本</dt>
          <dd className="text-base font-semibold tabular-nums">
            {detail.estimatedAnnualWasteCny > 0 ? `${formatDecimal(detail.staticPaybackMonths, 1)} 个月` : '无法估算'}
          </dd>
          <dd className="text-xs text-muted-foreground tabular-nums">
            {detail.unisolatedBranchCount} 条未隔离支路 · 估算 ¥{formatDecimal(detail.estimatedRetrofitCostCny, 0)}
          </dd>
        </div>
      </dl>
      <p className="border-t border-divider pt-2.5 text-xs text-secondary-foreground tabular-nums">
        运行冷机 {detail.runningChillerCount} 台、未隔离停机冷机 {detail.stoppedUnisolatedChillerCount} 台；
        平均混水温升 {formatDecimal(detail.meanMixingSpreadK, 2)} K（总供水 {formatDecimal(detail.meanHeaderSupplyTempC, 2)} ℃ / 运行冷机出水 {formatDecimal(detail.meanEvapLeavingTempC, 2)} ℃ / 总回水 {formatDecimal(detail.meanHeaderReturnTempC, 2)} ℃）。
      </p>
    </div>
  );
}

function EvidenceChart({ finding, plant, meterId, rule }: {
  readonly finding: Finding;
  readonly plant: PlantView;
  readonly meterId: string | undefined;
  readonly rule: DiagnosticRule | undefined;
}) {
  const { site, principal } = siteRoute.useRouteContext();
  const isImbalance = finding.findingType === 'METER_IMBALANCE';
  const isBypass = finding.findingType === STOPPED_BRANCH_BYPASS_RULE.findingType;
  const allowed = principal.authorization.capabilities.includes('telemetry.history.read');
  const pointCode = plant.devices.find((device) => device.deviceId === meterId)?.row.telemetryPoints
    .find((point) => point.sourceKey === DELTA_T_KEY && point.status === 'ACTIVE')?.pointCode;
  const end = Date.parse(finding.evaluationTo);
  const nextQuarter = Math.floor(Date.now() / QUARTER_MS) * QUARTER_MS + QUARTER_MS;
  const from = new Date(Math.floor((end - 6 * HOUR_MS) / QUARTER_MS) * QUARTER_MS).toISOString();
  const to = new Date(Math.min(Math.ceil((end + 2 * HOUR_MS) / QUARTER_MS) * QUARTER_MS, nextQuarter)).toISOString();
  const history = useQuery({
    ...deviceSpanHistoryQuery({
      siteId: site.id,
      deviceId: meterId ?? '',
      keys: pointCode ? [pointCode] : [],
      from,
      to,
      timezone: site.timezone,
      csrfToken: principal.session.csrfToken,
    }),
    enabled: !isImbalance && !isBypass && allowed && Boolean(meterId && pointCode),
  });
  const points = (pointCode ? history.data?.get(pointCode) : undefined) ?? [];
  const windowStart = Date.parse(finding.evaluationFrom);
  // The quarter that holds the diagnosis window, marked on the time axis.
  const marked = points.find((point) => Date.parse(point.periodStart) <= windowStart && windowStart < Date.parse(point.periodStart) + QUARTER_MS);
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-sm font-semibold">
        诊断依据
        <span className="text-xs font-normal text-muted-foreground">
          {isBypass ? '停机支路混水与改造回本测算' : isImbalance ? '计量回路偏差比比对结果' : '诊断前 6 小时至后 2 小时 · 每 15 分钟'}
        </span>
      </h3>
      {isBypass ? (
        <BypassMixingEvidence finding={finding} />
      ) : isImbalance ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted px-4 py-3 text-sm">
          <span className="text-secondary-foreground">请对照能耗分析中空调总电表与各设备电表的读数，排查互感器倍率、通信丢包或未接电表的负荷。</span>
          <Button size="sm" variant="outline" asChild>
            <Link to="/energy-analysis/consumption" search={{ site: site.id }}>前往能耗分析核对 ›</Link>
          </Button>
        </div>
      ) : !allowed || !meterId || !pointCode ? (
        <ChartNote>无可用的温差记录</ChartNote>
      ) : history.isPending ? <Skeleton className="h-48" /> : history.isError ? (
        <ChartNote>温差记录暂时无法读取</ChartNote>
      ) : points.length < 2 ? (
        <ChartNote>该时段无温差记录</ChartNote>
      ) : (
        <ChartContainer data-slot="composed-chart" config={EVIDENCE_CHART_CONFIG} className="aspect-auto h-48 w-full">
          <RechartsComposedChart
            data={points.map((point) => ({
              time: clock(point.periodStart, site.timezone),
              average: Number(point.average.toFixed(2)),
              minimum: Number(point.minimum.toFixed(2)),
            }))}
            margin={{ top: 20, right: 16, bottom: 0, left: 0 }}
          >
            <CartesianGrid {...HORIZONTAL_GRID} />
            <XAxis dataKey="time" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} />
            <YAxis
              yAxisId="left"
              domain={[0, Math.ceil(Math.max((rule?.designValue ?? 0) + 1, finding.thresholdValue + 1, ...points.map((point) => point.maximum)))]}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              width={44}
              tickFormatter={(value) => formatDecimal(Number(value), 1)}
            />
            <ChartTooltip
              cursor={false}
              content={(
                <ChartTooltipContent
                  indicator="dot"
                  formatter={(value, name, item) => (
                    <div className="flex w-full items-center gap-2">
                      <span className="size-2 shrink-0 rounded-xs" style={{ backgroundColor: item.color }} />
                      <span className="flex-1 text-muted-foreground">
                        {name === 'average' ? EVIDENCE_CHART_CONFIG.average.label : EVIDENCE_CHART_CONFIG.minimum.label}
                      </span>
                      <span className="font-mono font-medium tabular-nums">
                        {formatDecimal(Number(value), 1)}
                      </span>
                    </div>
                  )}
                />
              )}
            />
            <ChartLegend content={<ChartLegendContent />} />
            <Line
              dataKey="average"
              yAxisId="left"
              type="monotone"
              stroke="var(--color-average)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
              connectNulls={false}
            />
            <Line
              dataKey="minimum"
              yAxisId="left"
              type="monotone"
              stroke="var(--color-minimum)"
              strokeWidth={2}
              strokeDasharray="4 4"
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
              connectNulls={false}
            />
            <ReferenceLine
              y={finding.thresholdValue}
              yAxisId="left"
              stroke="var(--warning)"
              strokeDasharray="4 4"
              label={{ value: '阈值', position: 'insideBottomLeft', fill: 'var(--warning)', fontSize: 11 }}
            />
            {rule ? (
              <ReferenceLine
                y={rule.designValue}
                yAxisId="left"
                stroke="var(--muted-foreground)"
                strokeDasharray="4 4"
                label={{ value: `设计 ${rule.designValue}`, position: 'insideTopLeft', fill: 'var(--muted-foreground)', fontSize: 11 }}
              />
            ) : null}
            {marked ? (
              <ReferenceLine
                x={clock(marked.periodStart, site.timezone)}
                yAxisId="left"
                stroke="var(--foreground)"
                strokeDasharray="4 4"
                label={{ value: '诊断', position: 'top', fill: 'var(--foreground)', fontSize: 11 }}
              />
            ) : null}
          </RechartsComposedChart>
        </ChartContainer>
      )}
    </section>
  );
}

/** One key number at the top of the detail: label over value. */
function KeyFigure({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-base font-semibold break-words tabular-nums">{children}</dd>
    </div>
  );
}

function Steps({ title, items }: { readonly title: string; readonly items: readonly string[] }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-secondary-foreground marker:font-mono marker:text-subtle-foreground">
        {items.map((item) => <li key={item}>{item}</li>)}
      </ol>
    </section>
  );
}

/**
 * The selected finding beside the list: its severity and time, the four numbers that state it, what to do
 * about it, the evidence, and the device with its work orders.
 */
export function FindingDetail({ finding, assetName, plant, meterId, onCreate }: {
  readonly finding: Finding;
  readonly assetName: string;
  readonly plant: PlantView;
  readonly meterId: string | undefined;
  readonly onCreate: () => void;
}) {
  const { site, principal } = siteRoute.useRouteContext();
  const explain = useAssistantPanel((state) => state.explain);
  const rule = ruleFor(finding.findingType);
  const level = SEVERITY[severity(finding)];
  const isImbalance = finding.findingType === 'METER_IMBALANCE';
  const isBypass = finding.findingType === STOPPED_BRANCH_BYPASS_RULE.findingType;
  const isExcess = isImbalance || isBypass;
  const deviationLabel = isExcess ? '超出阈值' : '低于阈值';
  const shortfall = finding.thresholdValue !== 0
    ? Math.round((Math.abs(finding.observedValue - finding.thresholdValue) / Math.abs(finding.thresholdValue)) * 100)
    : 0;
  const windowMinutes = Math.round((Date.parse(finding.evaluationTo) - Date.parse(finding.evaluationFrom)) / 60_000);
  const canCreateWorkOrder = principal.authorization.capabilities.includes('work-order.create');
  const canListWorkOrders = principal.authorization.capabilities.includes('work-order.list');
  const canReadTrends = principal.authorization.capabilities.includes('telemetry.history.read');
  const assetModel = useQuery({ ...siteAssetModelQuery(site.id), enabled: canReadTrends });
  const trendCatalog = useMemo(() => (assetModel.data ? buildTrendCatalog(assetModel.data) : null), [assetModel.data]);
  const workOrders = useQuery({
    queryKey: workOrderKeys.source(site.id, 'ASSET', finding.assetId),
    queryFn: ({ signal }) => listWorkOrders({ sourceDomain: 'ASSET', sourceRef: finding.assetId, limit: 20 }, { siteId: site.id, signal }),
    enabled: canListWorkOrders,
  });
  const copyLink = () => {
    void navigator.clipboard.writeText(window.location.href).then(() => notifySuccess('链接已复制'), () => notifyError('无法复制链接'));
  };
  const metricName = isImbalance ? '偏差比' : isBypass ? '混水比例' : rule ? '供回水温差' : '测量值';
  return (
    <section role="region" aria-label="诊断结论详情" className="flex min-h-0 min-w-0 flex-col gap-5 overflow-y-auto px-6 py-5">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-2.5 text-xs">
          <FindingSeverityBadge finding={finding} />
          <span className="font-mono text-muted-foreground">{formatTime(finding.evaluationTo, site.timezone)}</span>
          <Button variant="ghost" size="icon-sm" className="ml-auto text-muted-foreground" aria-label="复制链接" onClick={copyLink}>
            <Link2 aria-hidden="true" />
          </Button>
        </div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          {rule?.title ?? '诊断结论'}
          <InfoTip>诊断结论由运行数据推断，处理前请到现场核实</InfoTip>
        </h2>
        <dl className="grid grid-cols-2 divide-divider overflow-hidden rounded-lg border border-divider @3xl/main:grid-cols-4 @3xl/main:divide-x">
          <KeyFigure label={isImbalance ? '差额' : isBypass ? '混水比例' : '测量值'}>{formatDecimal(finding.observedValue, 2)} {finding.valueUnit}</KeyFigure>
          <KeyFigure label={isImbalance ? '允许' : isBypass ? '允许上限' : '阈值'}>{formatDecimal(finding.thresholdValue, 1)} {finding.valueUnit}</KeyFigure>
          <KeyFigure label="偏离">{deviationLabel.slice(0, 2)} {shortfall > 999 ? '999%+' : `${shortfall}%`}</KeyFigure>
          <KeyFigure label="诊断窗口"><span className="font-mono">{clock(finding.evaluationFrom, site.timezone)}–{clock(finding.evaluationTo, site.timezone)}</span></KeyFigure>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          {canCreateWorkOrder ? (
            <Button size="sm" onClick={onCreate}>
              <ClipboardPlus data-icon="inline-start" />
              创建工单
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            onClick={() => explain(
              `请分析「${assetName}」的「${rule?.title ?? '诊断结论'}」：${formatTime(finding.evaluationTo, site.timezone)} 时${metricName}为 ${formatDecimal(finding.observedValue, 2)} ${finding.valueUnit}，${deviationLabel} ${formatDecimal(finding.thresholdValue, 1)} ${finding.valueUnit}，可能的原因和排查步骤是什么？`,
            )}
          >
            <BrandMark data-icon="inline-start" className="size-3.5 text-primary" />
            分析原因
          </Button>
          {canReadTrends ? (
            <Button size="sm" variant="outline" asChild>
              <Link to="/operations/trends" search={buildFindingTrendSearch({ siteId: site.id, finding, title: rule?.title ?? '诊断结论', catalog: trendCatalog })}>
                <LineChart data-icon="inline-start" />
                查看当时趋势
              </Link>
            </Button>
          ) : null}
          {rule === LOW_DELTA_T ? (
            <Button size="sm" variant="outline" asChild>
              <Link to="/operations/control" search={{ site: site.id }}>
                <SlidersHorizontal data-icon="inline-start" />
                前往调整水泵
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

      {rule ? (
        <>
          <p className="text-sm text-secondary-foreground">
            最近 {windowMinutes} 分钟{metricName} {formatDecimal(finding.observedValue, 2)} {finding.valueUnit}，{deviationLabel}（{level.label}）。{rule.meaning}
          </p>
          <div className="grid grid-cols-1 gap-6 @3xl/main:grid-cols-2">
            <Steps title="常见原因" items={rule.causes} />
            <Steps title="处理建议" items={rule.actions} />
          </div>
        </>
      ) : null}

      <EvidenceChart finding={finding} plant={plant} meterId={meterId} rule={rule} />

      <section aria-label="设备与工单" className="flex flex-col gap-2 border-t border-divider pt-4 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-xs text-muted-foreground">设备</span>
          {meterId ? (
            <Link to="/operations/systems-devices" search={{ site: site.id, inspect: meterId }} className="font-medium text-primary hover:underline">{assetName} ›</Link>
          ) : <span className="font-medium">{assetName}</span>}
          <span className="text-xs text-muted-foreground">· 可信度 {formatDecimal(finding.confidence * 100, 0)}%</span>
        </div>
        {canListWorkOrders ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">该设备的工单</span>
            {workOrders.isPending ? <Skeleton className="h-5 w-40" /> : workOrders.isError ? <span className="text-muted-foreground">暂时无法读取</span> : workOrders.data.items.length === 0 ? (
              <span className="text-muted-foreground">暂无工单</span>
            ) : (
              <ul className="flex flex-col gap-1">
                {workOrders.data.items.slice(0, 5).map((workOrder) => (
                  <li key={workOrder.workOrderId}>
                    <Link to="/operations/work-center" search={{ site: site.id, view: 'all', inspect: workOrder.workOrderId }} className="flex min-w-0 items-baseline gap-2 hover:underline">
                      <span className="truncate text-primary">{workOrder.title}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{STATUS_LABELS[workOrder.status]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>
    </section>
  );
}
