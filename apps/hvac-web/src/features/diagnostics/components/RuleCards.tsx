import { SearchCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { Panel } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { SeverityMark } from '@/components/severity-mark';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import {
  LOW_DELTA_T,
  METER_IMBALANCE_RULE,
  operatingCondition,
  parseBypassMixingDetail,
  STOPPED_BRANCH_BYPASS_RULE,
  type Finding,
  type RuleRevision,
} from '../diagnostics-model';
import {
  bypassMixingOutcomeSentence,
  bypassMixingState,
  dailyCheckState,
  durationLabel,
  lowDeltaTState,
  minutesBelow,
  outcomeSentence,
  type DayCell,
  type RuleState,
} from '../diagnostics-overview';
import type { BypassMixingOutcome, EvaluationOutcome } from '../query';

const OUTCOME_LABEL = { FINDING: '发现问题', ONGOING: '仍在持续', CLEAR: '正常', NOT_OPERATING: '未运行' } as const;
const BYPASS_OUTCOME_LABEL = { ...OUTCOME_LABEL, NOT_APPLICABLE: '不适用' } as const;
const percent = (share: number) => `${Math.round(share * 100)}%`;

function StatePill({ state, off, unknown }: { readonly state: RuleState; readonly off: string; readonly unknown: string }) {
  if (state === 'unknown') return <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-muted px-2 text-xs whitespace-nowrap text-muted-foreground">{unknown}</span>;
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap',state === 'off' ? 'bg-warning-soft text-warning-text' : 'bg-success-soft text-success-text')}>
      {state === 'off' ? <SeverityMark level="minor" label="" /> : <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {state === 'off' ? off : '正常'}
    </span>
  );
}

/** One rule as a card: its name and state, the reading against the threshold with its recent shape, and a footer. */
function RuleCard({ title, state, off, unknown = '无读数', action, value, unit, caption, chart, extra, footer, footerEnd, className }: {
  readonly title: string;
  readonly state: RuleState;
  readonly off: string;
  readonly unknown?: string;
  readonly action: ReactNode;
  readonly value: string | null;
  readonly unit: string;
  readonly caption: ReactNode;
  readonly chart: ReactNode;
  readonly extra?: ReactNode;
  readonly footer: ReactNode;
  readonly footerEnd: ReactNode;
  readonly className?: string;
}) {
  return (
    <Panel role="region" aria-label={title} className={cn('flex min-w-0 flex-col', className)}>
      <header className="flex min-h-11 items-center gap-2 px-4 pt-3">
        <h2 className="truncate text-sm font-semibold">{title}</h2>
        <StatePill state={state} off={off} unknown={unknown} />
        <span className="ml-auto flex shrink-0 items-center">{action}</span>
      </header>
      {/* Narrow, the chart drops under the number rather than squeezing beside it. */}
      <div className="flex min-w-0 flex-wrap items-end gap-x-5 gap-y-3 px-4 pt-1 pb-4">
        <div className="flex shrink-0 flex-col gap-1">
          <span className={cn('inline-flex items-baseline gap-1 text-metric-lg font-semibold tabular-nums', state === 'off' ? 'text-warning-text' : 'text-foreground')}>
            {value ?? '—'}
            {value !== null ? <span className="text-xs font-medium text-subtle-foreground">{unit}</span> : null}
          </span>
          <span className="text-xs text-muted-foreground">{caption}</span>
        </div>
        <div className="h-14 min-w-0 flex-1 basis-48">{chart}</div>
      </div>
      {extra}
      <footer className="mt-auto flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-t border-divider px-4 py-2 text-xs text-muted-foreground">
        <span>{footer}</span>
        <span className="ml-auto flex min-w-0 items-center gap-1">{footerEnd}</span>
      </footer>
    </Panel>
  );
}

const VIEW_W = 240;
const VIEW_H = 56;

/**
 * The last day of quarter-hour averages over a band below the threshold, so a dip reads as a dip into the band.
 * Missing quarters leave a gap; the latest reading is a dot.
 */
function ThresholdCurve({ points, from, to, threshold, design }: {
  readonly points: readonly { readonly periodStart: string; readonly average: number }[];
  readonly from: number;
  readonly to: number;
  readonly threshold: number;
  readonly design: number;
}) {
  // The scale spans the readings with the threshold and design value in view, so a dip shows as a dip and
  // the band stays a strip at the bottom rather than filling the chart.
  const values = points.map((point) => point.average);
  const top = Math.max(design + 0.5, ...values);
  const bottom = Math.max(0, Math.min(threshold - 1, ...values));
  const x = (at: number) => ((at - from) / (to - from)) * VIEW_W;
  const y = (value: number) => VIEW_H - ((Math.min(top, Math.max(bottom, value)) - bottom) / (top - bottom)) * VIEW_H;
  let path = '';
  let previous = -Infinity;
  for (const point of points) {
    const at = Date.parse(point.periodStart);
    path += `${at - previous > 15 * 60_000 ? 'M' : 'L'}${x(at).toFixed(1)} ${y(point.average).toFixed(1)}`;
    previous = at;
  }
  const last = points.at(-1);
  return (
    <div className="relative size-full" aria-hidden="true">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" className="block size-full overflow-visible">
        <rect x={0} y={y(threshold)} width={VIEW_W} height={VIEW_H - y(threshold)} fill="var(--warning-soft)" />
        <line x1={0} x2={VIEW_W} y1={y(threshold)} y2={y(threshold)} stroke="var(--warning)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        <path d={path} fill="none" stroke="var(--chart-1)" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {last ? (
        <span
          className={cn('absolute size-2 -translate-1/2 rounded-full ring-2 ring-card', last.average < threshold ? 'bg-warning' : 'bg-chart-1')}
          style={{ left: `${(x(Date.parse(last.periodStart)) / VIEW_W) * 100}%`, top: `${(y(last.average) / VIEW_H) * 100}%` }}
        />
      ) : null}
    </div>
  );
}

function ChartNote({ children }: { readonly children: ReactNode }) {
  return <p className="flex size-full items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">{children}</p>;
}

export type DeltaTHistory =
  | { readonly state: 'none'; readonly reason: string }
  | { readonly state: 'pending' | 'error' }
  | { readonly state: 'ready'; readonly points: readonly { readonly periodStart: string; readonly average: number }[]; readonly from: number; readonly to: number };

/** The chilled-water delta-T rule: the live delta-T against FDD's threshold, the last day of it, and a manual run. */
export function LowDeltaTCard({ revision, revisionPending, live, history, recentFindings, meterName, outcome, canRun, running, onRun }: {
  readonly revision: RuleRevision | undefined;
  readonly revisionPending: boolean;
  readonly live: number | null;
  readonly history: DeltaTHistory;
  /** Low delta-T findings of the last 24 hours. */
  readonly recentFindings: number;
  readonly meterName: string | null;
  readonly outcome: EvaluationOutcome | null;
  readonly canRun: boolean;
  readonly running: boolean;
  readonly onRun: () => void;
}) {
  const threshold = (outcome?.rule ?? revision)?.minimumDeltaTC ?? null;
  const shown = outcome?.rule ?? revision;
  const state = lowDeltaTState(live, threshold);
  const below = history.state === 'ready' && threshold !== null ? minutesBelow(history.points, threshold) : null;
  return (
    <RuleCard
      title={LOW_DELTA_T.title}
      state={state}
      off="偏低"
      unknown={live === null ? '无读数' : '规则不可用'}
      action={(
        <Button variant="outline" size="sm" disabled={!canRun || running} onClick={onRun} title="系统定时自动诊断，也可立即诊断一次">
          {running ? <Spinner data-icon="inline-start" /> : <SearchCheck data-icon="inline-start" />}
          立即诊断
        </Button>
      )}
      value={live !== null ? formatDecimal(live, 1) : null}
      unit="K"
      caption={`此刻供回水温差${threshold !== null ? ` · 阈值 ${formatDecimal(threshold, 1)}` : ''} · 设计 ${LOW_DELTA_T.designValue}`}
      chart={history.state === 'ready' && threshold !== null && history.points.length >= 2 ? (
        <ThresholdCurve points={history.points} from={history.from} to={history.to} threshold={threshold} design={LOW_DELTA_T.designValue} />
      ) : history.state === 'pending' ? <Skeleton className="size-full" /> : (
        <ChartNote>{history.state === 'none' ? history.reason : history.state === 'error' ? '温差记录暂时无法读取' : '近 24 小时无温差记录'}</ChartNote>
      )}
      extra={outcome ? (
        <p className="flex items-start gap-2 border-t border-divider bg-muted px-4 py-2.5 text-sm text-secondary-foreground">
          <span className={cn('mt-px shrink-0 rounded-md px-1.5 text-xs leading-5 font-medium', outcome.status === 'CLEAR' ? 'bg-success-soft text-success-text' : outcome.status === 'NOT_OPERATING' ? 'bg-secondary text-muted-foreground' : 'bg-warning-soft text-warning-text')}>
            {OUTCOME_LABEL[outcome.status]}
          </span>
          <span>本次诊断：{outcomeSentence(outcome)}</span>
        </p>
      ) : null}
      footer={<>近 24 小时{below === null ? '' : below === 0 ? (recentFindings > 0 ? '' : ' · 未低于阈值') : ` · 低于阈值 ${durationLabel(below)}`} · {recentFindings} 条结论</>}
      footerEnd={(
        <>
          <span className="truncate">
            {meterName ?? '未登记冷量表，无法诊断'}
            {shown ? ` · 第 ${shown.revision} 版规则 · ${shown.windowMinutes} 分钟窗口` : revisionPending ? ' · 正在读取诊断规则…' : ' · 诊断规则暂不可用'}
          </span>
          {shown ? (
            <InfoTip>{`系统定时自动诊断：最近 ${shown.windowMinutes} 分钟温差低于 ${shown.minimumDeltaTC} K（设计 ${LOW_DELTA_T.designValue} K）时记为问题，同一问题 24 小时内只记一次。只看冷站运行（${operatingCondition(shown.operatingGates)}）的时间，运行不足窗口的 ${percent(shown.operatingGates.minimumOperatingShare)} 时不判断。按第 ${shown.revision} 版规则。`}</InfoTip>
          ) : null}
        </>
      )}
    />
  );
}

function SevenDayStrip({ days, label }: { readonly days: readonly DayCell[]; readonly label: string }) {
  return (
    <ol className="grid size-full grid-cols-7 items-end gap-1.5" aria-label={label}>
      {days.map((day) => (
        <li key={day.key} className="flex h-full flex-col items-center justify-end gap-1" aria-label={`${day.label}${day.count > 0 ? `超出 ${day.count} 次` : '未超出'}`}>
          <span className={cn('w-full flex-1 rounded-sm', day.count > 0 ? 'bg-warning' : 'bg-muted')} />
          {/* The day of the month only, so seven labels fit a phone-wide card. */}
          <span className="text-micro leading-none text-subtle-foreground tabular-nums">{day.label === '今天' ? '今' : day.label.slice(3)}</span>
        </li>
      ))}
    </ol>
  );
}

/** The daily meter check: the latest gap it found, and which of the last seven days found one. */
export function MeterImbalanceCard({ days, latest, latestDay, assetName }: {
  readonly days: readonly DayCell[];
  /** The latest meter-imbalance finding of the last seven days, and its day as 今天 / 昨天 / MM/DD. */
  readonly latest: Finding | undefined;
  readonly latestDay: string;
  readonly assetName: string | null;
}) {
  const state = dailyCheckState(days);
  const offDays = days.filter((day) => day.count > 0).length;
  const total = days.reduce((sum, day) => sum + day.count, 0);
  return (
    <RuleCard
      title={METER_IMBALANCE_RULE.title.replace('偏大', '')}
      state={state}
      off="偏大"
      unknown="暂无记录"
      action={<span className="text-xs text-muted-foreground">每天核对一次</span>}
      value={latest ? formatDecimal(latest.observedValue, 1) : null}
      unit={latest?.valueUnit ?? '%'}
      caption={latest ? `${latestDay} 差额 · 允许 ${formatDecimal(latest.thresholdValue, 0)}${latest.valueUnit}` : `近 7 天暂无超额记录 · 允许 ${METER_IMBALANCE_RULE.designValue}%`}
      chart={<SevenDayStrip days={days} label="近 7 天每天的核对结果" />}
      footer={`近 7 天 · ${offDays} 天超出 · ${total} 条结论`}
      footerEnd={(
        <>
          {assetName ? <span className="truncate">{assetName}</span> : null}
          <InfoTip>{`系统每天核对一次前一天：${METER_IMBALANCE_RULE.watches}超过 ${METER_IMBALANCE_RULE.designValue}% 时记为问题。${METER_IMBALANCE_RULE.meaning}`}</InfoTip>
        </>
      )}
    />
  );
}

/** Stopped-branch bypass mixing: latest bypass ratio vs threshold, waste/payback estimate, and a manual evaluation trigger. */
export function BypassMixingCard({ days, latest, latestDay, assetName, outcome, canRun, running, onRun, className }: {
  readonly days: readonly DayCell[];
  readonly latest: Finding | undefined;
  readonly latestDay: string;
  readonly assetName: string | null;
  readonly outcome: BypassMixingOutcome | null;
  readonly canRun: boolean;
  readonly running: boolean;
  readonly onRun: () => void;
  readonly className?: string;
}) {
  const state = bypassMixingState(latest, outcome);
  const detail = outcome?.detail ?? (latest ? parseBypassMixingDetail(latest.diagnosticDetail) : null);
  const ratioPct = outcome?.detail?.meanBypassRatioPct ?? latest?.observedValue ?? null;
  const thresholdPct = outcome
    ? outcome.rule.parameters.minimumBypassRatio * 100
    : (latest?.thresholdValue ?? STOPPED_BRANCH_BYPASS_RULE.designValue);
  const offDays = days.filter((day) => day.count > 0).length;
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const unknownLabel = outcome?.status === 'NOT_OPERATING'
    ? '未运行'
    : outcome?.status === 'NOT_APPLICABLE'
      ? '不适用'
      : '暂无记录';
  const hasWaste = detail !== null && detail.estimatedAnnualWasteKwh > 0;
  return (
    <RuleCard
      title="停机支路旁通混水"
      state={state}
      off="偏高"
      unknown={unknownLabel}
      className={className}
      action={(
        <Button variant="outline" size="sm" disabled={!canRun || running} onClick={onRun} title="系统定时自动诊断，也可立即诊断一次">
          {running ? <Spinner data-icon="inline-start" /> : <SearchCheck data-icon="inline-start" />}
          立即诊断
        </Button>
      )}
      value={ratioPct !== null ? formatDecimal(ratioPct, 1) : null}
      unit="%"
      caption={outcome?.detail
        ? `本次混水比例 · 阈值 ${formatDecimal(thresholdPct, 0)}%`
        : latest
          ? `${latestDay} 混水比例 · 阈值 ${formatDecimal(thresholdPct, 0)}%`
          : `近 7 天暂无超额记录 · 阈值 ${formatDecimal(thresholdPct, 0)}%`}
      chart={<SevenDayStrip days={days} label="近 7 天停机支路混水结果" />}
      extra={(hasWaste || outcome) ? (
        <>
          {hasWaste ? (
            <p className="border-t border-divider px-4 py-2 text-xs text-muted-foreground tabular-nums">
              估算年多耗 {formatDecimal(detail.estimatedAnnualWasteKwh, 0)} kWh
              {detail.estimatedAnnualWasteCny > 0 ? `（约 ¥${formatDecimal(detail.estimatedAnnualWasteCny, 0)}）` : ''}
              {detail.estimatedAnnualWasteCny > 0 && detail.staticPaybackMonths > 0 ? ` · 改造蝶阀约 ${formatDecimal(detail.staticPaybackMonths, 1)} 个月回本` : ''}
            </p>
          ) : null}
          {outcome ? (
            <p className="flex items-start gap-2 border-t border-divider bg-muted px-4 py-2.5 text-sm text-secondary-foreground">
              <span
                className={cn(
                  'mt-px shrink-0 rounded-md px-1.5 text-xs leading-5 font-medium',
                  outcome.status === 'CLEAR'
                    ? 'bg-success-soft text-success-text'
                    : outcome.status === 'NOT_OPERATING' || outcome.status === 'NOT_APPLICABLE'
                      ? 'bg-secondary text-muted-foreground'
                      : 'bg-warning-soft text-warning-text',
                )}
              >
                {BYPASS_OUTCOME_LABEL[outcome.status]}
              </span>
              <span>本次诊断：{bypassMixingOutcomeSentence(outcome)}</span>
            </p>
          ) : null}
        </>
      ) : null}
      footer={`近 7 天 · ${offDays} 天超出 · ${total} 条结论`}
      footerEnd={(
        <>
          {assetName ? <span className="truncate">{assetName}</span> : null}
          <InfoTip>{`系统按未隔离并行冷机支路检测：${STOPPED_BRANCH_BYPASS_RULE.watches}超出 ${formatDecimal(thresholdPct, 0)}% 时记为问题，同一问题 24 小时内只记一次。${STOPPED_BRANCH_BYPASS_RULE.meaning}`}</InfoTip>
        </>
      )}
    />
  );
}
