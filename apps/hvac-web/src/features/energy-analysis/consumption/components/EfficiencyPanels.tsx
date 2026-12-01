import { Panel, PanelHeader } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { SeverityMark } from '@/components/severity-mark';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { formatEnergyKWh, type Breakdown } from '@/features/breakdown/breakdown-model';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  computeLayeredEfficiency,
  computeMeterBalance,
  METER_BALANCE_LABEL,
  type MeterBalance,
  type MeterBalanceStatus,
} from '../layered-efficiency';
import type { EnergySummary } from '../model';

type Category = Breakdown['categories'][number]['category'];

/** Quiet when the meters agree; a mismatch is a warning to check, never a red fault. */
const BALANCE_BADGE: Readonly<Record<MeterBalanceStatus, { readonly text: string; readonly variant: 'outline' | 'warning' }>> = {
  BALANCED: { text: '● 平衡', variant: 'outline' },
  UNMETERED_GAP: { text: '■ 未计量差额偏大', variant: 'warning' },
  SUBMETER_EXCEEDS_MAIN: { text: '▲ 设备电表合计高于总电表', variant: 'warning' },
  NO_MAIN_METER: { text: '○ 暂无空调总电表读数', variant: 'outline' },
};

function signed(text: string, value: number): string {
  return value > 0 ? `+${text}` : text;
}

interface LayerRow {
  readonly key: string;
  readonly label: string;
  readonly hint?: string;
  readonly value: string | null;
  readonly unit?: string;
  readonly note: string;
  readonly swatch: string;
}

function layerRows(summary: EnergySummary, breakdown: Breakdown | null | undefined): LayerRow[] {
  const efficiency = computeLayeredEfficiency({ summary, breakdown });
  const hasCooling = summary.coolingKWh !== null && summary.coolingKWh >= 1;
  const metered = (category: Category) => (breakdown?.categories.find((entry) => entry.category === category)?.metered ?? 0) > 0;
  const note = (category: Category, available: boolean, formula: string) => {
    if (!breakdown) return '暂无设备电表数据';
    if (!metered(category)) return '未单独计量';
    if (hasCooling && !available) return '读数超出合理范围';
    return formula;
  };
  const wtfHint = '输送系数（WTF）：每 1 kWh 水泵用电输送的冷量，越高越省电。';
  return [
    {
      key: 'chillerCop',
      label: '冷机 COP',
      value: efficiency.chillerCop === null ? null : formatDecimal(efficiency.chillerCop, 2),
      unit: 'COP',
      swatch: 'var(--chart-1)',
      note: note('CHILLER', efficiency.chillerCop !== null, '供冷量 ÷ 冷水机组用电'),
    },
    {
      key: 'chilledPumpWtf',
      label: '冷冻泵输送系数',
      hint: wtfHint,
      value: efficiency.chilledPumpWtf === null ? null : formatDecimal(efficiency.chilledPumpWtf, 1),
      swatch: 'var(--chart-2)',
      note: note('CHILLED_WATER_PUMP', efficiency.chilledPumpWtf !== null, '供冷量 ÷ 冷冻水泵用电'),
    },
    {
      key: 'coolingPumpWtf',
      label: '冷却泵输送系数',
      hint: wtfHint,
      value: efficiency.coolingPumpWtf === null ? null : formatDecimal(efficiency.coolingPumpWtf, 1),
      swatch: 'var(--chart-3)',
      note: note('COOLING_WATER_PUMP', efficiency.coolingPumpWtf !== null, '供冷量 ÷ 冷却水泵用电'),
    },
    {
      key: 'towerPowerShare',
      label: '冷却塔电耗占比',
      value: efficiency.towerPowerShare === null ? null : formatDecimal(efficiency.towerPowerShare * 100, 1),
      unit: '%',
      swatch: 'var(--chart-4)',
      note: !breakdown ? '暂无设备电表数据' : !metered('COOLING_TOWER') ? '未单独计量' : '冷却塔用电 ÷ 整站空调用电',
    },
  ];
}

/**
 * 分层能效: how well each layer of the plant turns electricity into cooling. The swatches match the
 * 用电去向 flow beside it, so a weak layer can be traced to the machines that draw its energy.
 */
export function EfficiencyLayersPanel({ summary, breakdown, isPending }: {
  readonly summary: EnergySummary | null;
  readonly breakdown: Breakdown | null | undefined;
  readonly isPending: boolean;
}) {
  return (
    <Panel role="region" aria-label="分层能效">
      <PanelHeader
        title={<span className="flex items-center gap-1.5">分层能效<InfoTip>冷机、水泵、冷却塔各自的能效，颜色与左侧用电去向一致</InfoTip></span>}
      />
      {isPending || !summary ? (
        <div className="flex flex-col gap-3 p-4">
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 rounded-md" />
        </div>
      ) : (
        <dl className="divide-y divide-divider">
          {layerRows(summary, breakdown).map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <dt className="flex items-center gap-1.5 text-xs font-medium text-secondary-foreground">
                  <span className="size-2 shrink-0 rounded-xs" style={{ background: row.swatch }} aria-hidden="true" />
                  <span className="truncate">{row.label}</span>
                  {row.hint ? <InfoTip>{row.hint}</InfoTip> : null}
                </dt>
                <span className="truncate pl-3.5 text-xs text-muted-foreground" title={row.note}>{row.note}</span>
              </div>
              <dd className="shrink-0 text-metric-md font-semibold tabular-nums">
                {row.value === null ? <span className="text-muted-foreground">—</span> : row.value}
                {row.value !== null && row.unit ? <span className="ml-1 text-xs font-medium text-subtle-foreground">{row.unit}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}

function MeterBar({ label, kWh, scale, tone }: { readonly label: string; readonly kWh: number | null; readonly scale: number; readonly tone: 'main' | 'sub' }) {
  const width = kWh === null || scale <= 0 ? 0 : Math.min(100, Math.max(0, (kWh / scale) * 100));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 font-medium text-foreground tabular-nums">{kWh === null ? '—' : formatEnergyKWh(kWh)}</span>
      </div>
      <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className={cn('block h-full rounded-full', tone === 'main' ? 'bg-muted-foreground' : 'bg-subtle-foreground')} style={{ width: `${width}%` }} />
      </span>
    </div>
  );
}

function BalanceDiff({ balance }: { readonly balance: MeterBalance }) {
  if (balance.diffKWh === null || balance.diffRatio === null) {
    return <p className="text-xs text-muted-foreground">空调总电表有读数后核对差额</p>;
  }
  const diff = Math.abs(balance.diffKWh) < 0.5 ? 0 : balance.diffKWh;
  const ratio = Math.abs(balance.diffRatio) < 0.0005 ? 0 : balance.diffRatio;
  const off = balance.status === 'UNMETERED_GAP' || balance.status === 'SUBMETER_EXCEEDS_MAIN';
  return (
    <p className="flex items-center justify-between gap-3 border-t border-divider pt-2.5 text-xs">
      <span className="text-muted-foreground">差额</span>
      <span className={cn('inline-flex items-center gap-1.5 font-medium tabular-nums', off ? 'text-warning-text' : 'text-foreground')}>
        {off ? <SeverityMark level={balance.status === 'SUBMETER_EXCEEDS_MAIN' ? 'major' : 'warning'} label="" /> : null}
        {signed(formatEnergyKWh(diff), diff)}（{signed(`${formatDecimal(ratio * 100, 1)}%`, ratio)}）
      </span>
    </p>
  );
}

/** 计量校核: whether the machines' sub-meters add up to the plant's total meter, so the split beside it can be trusted. */
export function MeterBalancePanel({ breakdown, isPending }: { readonly breakdown: Breakdown | null | undefined; readonly isPending: boolean }) {
  const balance = computeMeterBalance({ breakdown });
  const badge = BALANCE_BADGE[balance.status];
  const scale = Math.max(balance.mainMeterKWh ?? 0, balance.subMeteredKWh);
  return (
    <Panel role="region" aria-label="计量校核">
      <PanelHeader
        title={<span className="flex items-center gap-1.5">计量校核<InfoTip>核对空调总电表与各设备电表合计，偏差超过 ±5% 时提示到现场核对电表</InfoTip></span>}
        badge={isPending ? undefined : <Badge variant={badge.variant} title={METER_BALANCE_LABEL[balance.status]}>{badge.text}</Badge>}
      />
      {isPending ? (
        <div className="flex flex-col gap-3 p-4">
          <Skeleton className="h-8 rounded-md" />
          <Skeleton className="h-8 rounded-md" />
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-4">
          <MeterBar label="空调总电表" kWh={balance.mainMeterKWh} scale={scale} tone="main" />
          <MeterBar label="设备电表合计" kWh={breakdown ? balance.subMeteredKWh : null} scale={scale} tone="sub" />
          <BalanceDiff balance={balance} />
        </div>
      )}
    </Panel>
  );
}
