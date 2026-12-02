import { useMemo } from 'react';
import { Panel } from '@/blocks/panel';
import { FactTile } from '@/blocks/fact-list';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Sparkline } from '@/components/ui/sparkline';
import { formatDecimal, formatTime } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  boundaryLabel, cumulativeCost, expectationRatio, KIND_LABEL, needsBaseline, payback, REASON_TEXT, savingsRate,
  type Measure,
} from '../savings-model';
import { MeasureStatusBadge } from './measure-presentation';
import { money, type MeasureColor } from './savings-presentation';

const shortDate = (value: string, timeZone: string) => formatTime(value, timeZone).slice(0, 5);
const percent = (value: number) => `${formatDecimal(value * 100, value >= 10 ? 0 : 1)}%`;

/** What the money saved has paid back of the investment, and how long the rest takes at the pace so far. */
function PaybackBar({ measure, color }: { readonly measure: Measure; readonly color: MeasureColor | undefined }) {
  const progress = payback(measure);
  if (!progress) return null;
  const left = progress.monthsLeft === 0 ? '已回本' : progress.monthsLeft === null ? '尚未产生节省' : `约 ${progress.monthsLeft} 个月回本`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="text-muted-foreground">投资回本</span>
        <span className="ml-auto font-semibold tabular-nums">{formatDecimal(progress.share * 100, 0)}%</span>
        <span className="truncate text-muted-foreground tabular-nums">¥{money(progress.saved)} / ¥{money(progress.investment)} · {left}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-secondary" role="meter" aria-label="投资回本" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.share * 100)}>
        <div className={cn('h-full rounded-full', color?.fill ?? 'bg-chart-5')} style={{ width: `${progress.share * 100}%` }} />
      </div>
    </div>
  );
}

/**
 * One energy conservation measure as a card: the money it saved and its trend when it is counting, what is wrong and
 * the way to fix it when its baseline failed, what is expected when it is only planned. The whole card opens the measure.
 */
export function MeasureCard({ measure, detail, monthCost, color, timeZone, names, canManage, onInspect }: {
  readonly measure: Measure;
  /** The measure with its published days, once read; the trend line waits for it. */
  readonly detail: Measure | undefined;
  /** What it saved this month, or null when it published no day this month. */
  readonly monthCost: number | null;
  readonly color: MeasureColor | undefined;
  readonly timeZone: string;
  readonly names: ReadonlyMap<string, string> | null;
  readonly canManage: boolean;
  readonly onInspect: () => void;
}) {
  const blocked = needsBaseline(measure);
  const planned = measure.status === 'PLANNED';
  const counted = measure.totals.days > 0;
  const trend = useMemo(() => cumulativeCost(detail?.days ?? []), [detail]);
  const rate = counted ? savingsRate(measure.totals) : null;
  const expected = expectationRatio(measure);

  return (
    <Panel
      aria-label={measure.name}
      className={cn('relative gap-3 p-4 transition-colors duration-100 hover:border-input-hover', blocked && 'border-warning/45', planned && 'border-dashed shadow-none')}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className={cn('size-2 shrink-0 rounded-full', color?.fill ?? 'bg-chart-5')} aria-hidden="true" />
        <span className="min-w-0 truncate">{KIND_LABEL[measure.kind]} · {boundaryLabel(measure.boundaryDeviceId, names)}</span>
        <span className="ml-auto shrink-0"><MeasureStatusBadge measure={measure} /></span>
      </div>
      <h3 className="min-w-0 text-title font-semibold">
        {/* The title's hit area covers the card, so a click anywhere opens the measure; the buttons sit above it. */}
        <button type="button" onClick={onInspect} title={measure.name} className="block max-w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-3 focus-visible:after:ring-ring-soft">
          {measure.name}
        </button>
      </h3>

      {blocked ? (
        <>
          <div className="flex gap-2 rounded-lg bg-warning-soft px-3 py-2.5 text-sm">
            <SeverityMark level="major" className="mt-1.5" label="" />
            <div className="min-w-0">
              <p className="font-medium">对比基线不可靠，暂不统计</p>
              <p className="text-xs text-muted-foreground">{measure.baseline?.reason ? REASON_TEXT[measure.baseline.reason] : '检验未通过'}</p>
            </div>
          </div>
          <div className="relative mt-auto flex gap-2">
            <Button size="sm" onClick={onInspect}>{canManage && measure.totals.days === 0 ? '查看检验并重新计算' : '查看检验结果'}</Button>
          </div>
        </>
      ) : planned ? (
        <>
          <p className="text-xs text-muted-foreground">
            计划 <span className="tabular-nums">{shortDate(measure.plannedAt, timeZone)}</span> 实施
            {measure.expectedAnnualKWh !== null ? <> · 预期年节电 <span className="tabular-nums">{money(measure.expectedAnnualKWh)}</span> kWh</> : null}
            {' · '}确认实施后，用此前 14 天的数据算出对比基线
          </p>
          {canManage ? <div className="relative mt-auto"><Button size="sm" variant="outline" onClick={onInspect}>确认实施…</Button></div> : null}
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-end gap-4">
            <div className="flex shrink-0 flex-col gap-0.5">
              <span className="text-xs text-muted-foreground">{monthCost !== null ? '本月节省' : '累计节省'}</span>
              <span className="text-metric-lg font-semibold tabular-nums">
                {counted ? `¥${money(monthCost ?? measure.totals.avoidedCost)}` : '—'}
              </span>
            </div>
            {trend.length > 1 ? <Sparkline data={trend} color={color?.chart ?? 'var(--chart-5)'} className="h-11 min-w-0 flex-1" /> : (
              <span className="ml-auto self-center text-xs text-muted-foreground">{counted ? '' : '实施满 24 小时的次日出第一天结果'}</span>
            )}
          </div>
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <FactTile label="累计节电">{counted ? `${money(measure.totals.avoidedKWh)} kWh` : '—'}</FactTile>
            <FactTile label="节电率">{rate === null ? '—' : percent(rate)}</FactTile>
            {expected !== null ? (
              <FactTile label="达成预期" valueClassName={expected >= 1 ? 'text-success-text' : undefined}>{percent(expected)}</FactTile>
            ) : (
              <FactTile label="已统计">{counted ? `${measure.totals.days} 天` : '—'}</FactTile>
            )}
          </dl>
          <PaybackBar measure={measure} color={color} />
        </>
      )}
    </Panel>
  );
}
