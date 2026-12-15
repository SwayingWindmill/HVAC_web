import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { SeverityMark } from '@/components/severity-mark';
import { Badge } from '@/components/ui/badge';
import { DeltaBadge } from '@/components/ui/delta-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { formatEnergyKWh, type Breakdown } from '@/features/breakdown/breakdown-model';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  computeLayeredEfficiency,
  computeMeterBalance,
  isLayeredWindowMismatch,
  METER_BALANCE_LABEL,
  type LayeredEfficiency,
  type MeterBalance,
  type MeterBalanceStatus,
} from '../layered-efficiency';
import { relativeChange, type EnergySummary } from '../model';

type Category = Breakdown['categories'][number]['category'];

/** Quiet when the meters agree; a mismatch is a warning to check, never a red fault. */
const BALANCE_BADGE: Readonly<Record<MeterBalanceStatus, { readonly text: string; readonly variant: 'outline' | 'warning' }>> = {
  BALANCED: { text: '● 平衡', variant: 'outline' },
  UNMETERED_GAP: { text: '■ 未计量差额偏大', variant: 'warning' },
  SUBMETER_EXCEEDS_MAIN: { text: '▲ 设备电表合计高于总电表', variant: 'warning' },
  NO_MAIN_METER: { text: '○ 暂无空调总电表读数', variant: 'outline' },
};

const signed = (text: string, value: number) => (value > 0 ? `+${text}` : text);

interface Layer {
  readonly key: keyof Omit<LayeredEfficiency, 'plantCop'>;
  readonly category: Category;
  readonly label: string;
  readonly hint: string;
  readonly unit?: string;
  readonly digits: number;
  readonly swatch: string;
  /** Lower is better: a falling share is good news. */
  readonly lowerIsBetter?: boolean;
}

const WTF_HINT = '输送系数：每 1 kWh 水泵用电输送的冷量，越高越省电。';

const LAYERS: readonly Layer[] = [
  { key: 'chillerCop', category: 'CHILLER', label: '冷机 COP', hint: '供冷量 ÷ 冷水机组用电', unit: 'COP', digits: 2, swatch: 'var(--chart-1)' },
  { key: 'chilledPumpWtf', category: 'CHILLED_WATER_PUMP', label: '冷冻泵输送系数', hint: `${WTF_HINT}供冷量 ÷ 冷冻水泵用电`, digits: 1, swatch: 'var(--chart-2)' },
  { key: 'coolingPumpWtf', category: 'COOLING_WATER_PUMP', label: '冷却泵输送系数', hint: `${WTF_HINT}供冷量 ÷ 冷却水泵用电`, digits: 1, swatch: 'var(--chart-3)' },
  { key: 'towerPowerShare', category: 'COOLING_TOWER', label: '冷却塔电耗占比', hint: '冷却塔用电 ÷ 整站空调用电，越低越好', unit: '%', digits: 1, swatch: 'var(--chart-4)', lowerIsBetter: true },
];

/** Why a layer has no figure, in the operator's words. */
function missingReason(layer: Layer, summary: EnergySummary, breakdown: Breakdown | null | undefined): { readonly label: string; readonly detail?: string } {
  if (!breakdown) return { label: '暂无设备电表数据' };
  if ((breakdown.categories.find((entry) => entry.category === layer.category)?.metered ?? 0) <= 0) return { label: '未单独计量' };
  if (layer.category !== 'COOLING_TOWER' && isLayeredWindowMismatch(summary.electricityKWh, breakdown.totalKWh)) {
    return { label: '统计时段不一致', detail: '总电表与设备电表统计时段不一致' };
  }
  if (summary.coolingKWh === null || summary.coolingKWh < 1) return { label: '无供冷量读数' };
  return { label: '读数超出合理范围' };
}

const shown = (layer: Layer, value: number | null) => (value === null ? null : layer.key === 'towerPowerShare' ? value * 100 : value);

/**
 * 分层能效: how well each layer of the plant turns electricity into cooling, against the same span before.
 * The swatches match the 用电构成 colours, so a weak layer reads straight across to the machines that draw it.
 */
export function EfficiencyLayersPanel({ summary, breakdown, previousSummary, previousBreakdown, previousLabel, isPending }: {
  readonly summary: EnergySummary | null;
  readonly breakdown: Breakdown | null | undefined;
  readonly previousSummary: EnergySummary | null;
  readonly previousBreakdown: Breakdown | null | undefined;
  readonly previousLabel: string;
  readonly isPending: boolean;
}) {
  const current = summary ? computeLayeredEfficiency({ summary, breakdown }) : null;
  const before = previousSummary && previousBreakdown ? computeLayeredEfficiency({ summary: previousSummary, breakdown: previousBreakdown }) : null;
  return (
    <Panel role="region" aria-label="分层能效">
      <PanelHeader title="分层能效" caption={`比${previousLabel}`} />
      {isPending || !summary || !current ? (
        <div className="flex flex-col gap-3 p-4">
          {LAYERS.map((layer) => <Skeleton key={layer.key} className="h-6 rounded-md" />)}
        </div>
      ) : (
        <dl className="flex flex-col py-1.5">
          {LAYERS.map((layer) => {
            const value = shown(layer, current[layer.key]);
            const prior = before ? shown(layer, before[layer.key]) : null;
            const pointsChange = layer.lowerIsBetter && value !== null && prior !== null ? value - prior : null;
            const reason = value === null ? missingReason(layer, summary, breakdown) : null;
            return (
              <div key={layer.key} className="flex min-h-10 items-center justify-between gap-2 px-4 py-1.5">
                <dt className="flex shrink-0 items-center gap-1.5 text-xs text-secondary-foreground">
                  <span className="size-2 shrink-0 rounded-xs" style={{ background: layer.swatch }} aria-hidden="true" />
                  <span>{layer.label}</span>
                  <InfoTip>{layer.hint}</InfoTip>
                </dt>
                <dd className="flex min-w-0 items-baseline justify-end gap-2">
                  {reason ? (
                    <span className="text-right text-xs text-muted-foreground" title={reason.detail}>{reason.label}</span>
                  ) : (
                    <span className="text-sm font-semibold tabular-nums">
                      {formatDecimal(value!, layer.digits)}
                      {layer.unit ? <span className="ml-1 text-xs font-medium text-subtle-foreground">{layer.unit}</span> : null}
                    </span>
                  )}
                  <span className="w-12 shrink-0 text-right text-xs">
                    {pointsChange !== null ? (
                      <span className={cn('tabular-nums', Math.abs(pointsChange) < 0.05 ? 'text-muted-foreground' : pointsChange < 0 ? 'text-success-text' : 'text-warning-text')}>
                        {signed(formatDecimal(pointsChange, 1), pointsChange)}pt
                      </span>
                    ) : !layer.lowerIsBetter && relativeChange(value, prior) !== null ? (
                      <DeltaBadge delta={relativeChange(value, prior)!} variant="text" showIcon={false} />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </span>
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </Panel>
  );
}

function BalanceDiff({ balance }: { readonly balance: MeterBalance }) {
  if (balance.diffKWh === null || balance.diffRatio === null) {
    return <span className="text-muted-foreground">总电表有读数后核对</span>;
  }
  const diff = Math.abs(balance.diffKWh) < 0.5 ? 0 : balance.diffKWh;
  const ratio = Math.abs(balance.diffRatio) < 0.0005 ? 0 : balance.diffRatio;
  const off = balance.status === 'UNMETERED_GAP' || balance.status === 'SUBMETER_EXCEEDS_MAIN';
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-medium tabular-nums', off ? 'text-warning-text' : 'text-foreground')}>
      {off ? <SeverityMark level={balance.status === 'SUBMETER_EXCEEDS_MAIN' ? 'major' : 'warning'} label="" /> : null}
      {signed(formatEnergyKWh(diff), diff)}（{signed(`${formatDecimal(ratio * 100, 1)}%`, ratio)}）
    </span>
  );
}

/**
 * 计量校核: whether the machines' sub-meters add up to the plant's total meter, so the split above it can be
 * trusted. A footer of the 用电构成 panel: quiet when the meters agree.
 */
export function MeterBalanceRow({ breakdown }: { readonly breakdown: Breakdown | null | undefined }) {
  const balance = computeMeterBalance({ breakdown });
  const badge = BALANCE_BADGE[balance.status];
  return (
    <div role="region" aria-label="计量校核" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-divider bg-muted/40 px-4 py-2.5 text-xs">
      <span className="flex items-center gap-1.5 font-medium">
        计量校核
        <InfoTip>核对空调总电表与各设备电表合计，偏差超过 ±5% 时提示到现场核对电表</InfoTip>
        <Badge variant={badge.variant} title={METER_BALANCE_LABEL[balance.status]}>{badge.text}</Badge>
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
        <span>总电表 <span className="font-medium text-foreground">{balance.mainMeterKWh === null ? '—' : formatEnergyKWh(balance.mainMeterKWh)}</span></span>
        <span>设备电表合计 <span className="font-medium text-foreground">{breakdown ? formatEnergyKWh(balance.subMeteredKWh) : '—'}</span></span>
        <span className="inline-flex items-center gap-1">差额 <BalanceDiff balance={balance} /></span>
      </span>
    </div>
  );
}
