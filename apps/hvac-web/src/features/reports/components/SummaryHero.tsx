import type { ReactNode } from 'react';
import { Panel } from '@/blocks/panel';
import { InfoTip } from '@/components/info-tip';
import { formatDecimal } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import type { SentencePart } from '../report-model';

// The report's first panel (DESIGN.md §5.7 step 4, a single-page domain view): the answer in one sentence, the
// three numbers behind it, and, on the right, how each figure stands against the period before.

export interface HeroFigure {
  readonly key: string;
  readonly label: string;
  readonly value: string | null;
  readonly unit?: string;
  readonly missingReason?: string;
  readonly delta?: number | null;
  /** Lower is better (cost, electricity). */
  readonly invert?: boolean;
  /** The change is neither good nor bad (cooling). */
  readonly neutral?: boolean;
  /** One baseline, e.g. "8 月 ¥64,880". */
  readonly baseline?: ReactNode;
  readonly info?: string;
}

export interface ComparisonRow {
  readonly key: string;
  readonly label: string;
  readonly current: number | null;
  readonly previous: number | null;
  readonly text: string;
}

const TONE = { better: 'text-success-text', worse: 'text-warning-text' } as const;
const PILL = { better: 'bg-success-soft text-success-text', worse: 'bg-warning-soft text-warning-text', neutral: 'bg-secondary text-muted-foreground' } as const;

/** The change as a pill: green when it helps, amber when it hurts, grey when it is neither (red stays for faults). */
function DeltaPill({ delta, invert, neutral }: { readonly delta: number; readonly invert?: boolean; readonly neutral?: boolean }) {
  const flat = Math.abs(delta) < 0.0005;
  const tone = neutral || flat ? 'neutral' : (delta > 0) !== Boolean(invert) ? 'better' : 'worse';
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center rounded-full px-1.5 text-xs font-semibold tabular-nums', PILL[tone])}>
      {flat ? '持平' : `${delta > 0 ? '↑' : '↓'} ${formatDecimal(Math.abs(delta) * 100, 1)}%`}
    </span>
  );
}

function Sentence({ parts }: { readonly parts: readonly SentencePart[] }) {
  return (
    <p className="max-w-xl text-xl font-semibold tracking-tight text-pretty tabular-nums">
      {parts.map((part, index) => (part.tone ? <span key={index} className={TONE[part.tone]}>{part.text}</span> : <span key={index}>{part.text}</span>))}
    </p>
  );
}

function Figure({ figure }: { readonly figure: HeroFigure }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">{figure.label}{figure.info ? <InfoTip>{figure.info}</InfoTip> : null}</span>
      <span className="text-metric-lg font-semibold tabular-nums">
        {figure.value ?? '—'}
        {figure.value !== null && figure.unit ? <span className="ml-1 text-xs font-medium tracking-normal text-subtle-foreground">{figure.unit}</span> : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
        {figure.value === null ? <span className="truncate">{figure.missingReason}</span> : (
          <>
            {figure.delta != null ? <DeltaPill delta={figure.delta} invert={figure.invert} neutral={figure.neutral} /> : null}
            {figure.baseline ? <span className="truncate">{figure.baseline}</span> : null}
          </>
        )}
      </span>
    </div>
  );
}

/** Two bars per figure: this period on top in the accent, the period before under it in grey. */
function Comparisons({ rows }: { readonly rows: readonly ComparisonRow[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-3">
      {rows.map((row) => {
        const top = Math.max(row.current ?? 0, row.previous ?? 0) * 1.05 || 1;
        return (
          <div key={row.key} className="contents">
            <dt className="text-xs text-muted-foreground">{row.label}</dt>
            <dd className="flex flex-col gap-1" aria-hidden="true">
              <span className="h-2 overflow-hidden rounded-full bg-secondary"><span className="block h-full rounded-full bg-chart-1" style={{ width: `${((row.current ?? 0) / top) * 100}%` }} /></span>
              <span className="h-2 overflow-hidden rounded-full bg-secondary"><span className="block h-full rounded-full bg-chart-5" style={{ width: `${((row.previous ?? 0) / top) * 100}%` }} /></span>
            </dd>
            <dd className="text-right text-xs font-medium tabular-nums">{row.text}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function SummaryHero({ kicker, sentence, figures, comparisonTitle, comparisons, comparisonEmpty, side, footer }: {
  readonly kicker: string;
  readonly sentence: readonly SentencePart[];
  readonly figures: readonly HeroFigure[];
  readonly comparisonTitle: string;
  /** null when there is no period before to compare with. */
  readonly comparisons: readonly ComparisonRow[] | null;
  readonly comparisonEmpty?: string;
  /** Shown in place of the comparison bars, e.g. the year's savings and findings. */
  readonly side?: ReactNode;
  /** Small facts under the comparison, e.g. daily average and peak demand. */
  readonly footer?: ReactNode;
}) {
  return (
    <Panel role="region" aria-label="小结" className="break-inside-avoid">
      <div className="grid grid-cols-1 @4xl/main:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <div className="flex flex-col gap-5 border-divider px-6 pt-5 pb-6 @4xl/main:border-r">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">{kicker}</span>
            <Sentence parts={sentence} />
          </div>
          <div className="grid grid-cols-1 gap-5 @xl/main:grid-cols-3">
            {figures.map((figure) => <Figure key={figure.key} figure={figure} />)}
          </div>
        </div>
        <div className="flex flex-col gap-4 border-t border-divider px-6 pt-5 pb-6 @4xl/main:border-t-0">
          <span className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
            {comparisonTitle}
            {comparisons ? (
              <span className="ml-auto flex items-center gap-3 font-normal">
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-chart-1" aria-hidden="true" />这一期</span>
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-chart-5" aria-hidden="true" />上一期</span>
              </span>
            ) : null}
          </span>
          {side ?? (comparisons ? <Comparisons rows={comparisons} /> : <p className="text-sm text-muted-foreground">{comparisonEmpty}</p>)}
          {footer ? <div className="mt-auto flex flex-wrap gap-x-6 gap-y-2 border-t border-divider pt-4 text-xs text-muted-foreground tabular-nums">{footer}</div> : null}
        </div>
      </div>
    </Panel>
  );
}

/** A small fact in the hero's footer: "日均用电 2,423 kWh", or why it is missing. */
export function HeroFact({ label, value, unit, missingReason }: { readonly label: string; readonly value: string | null; readonly unit?: string; readonly missingReason?: string }) {
  return (
    <span className="flex items-baseline gap-1.5">
      {label}
      {value === null ? <span className="text-muted-foreground">{missingReason ?? '—'}</span> : (
        <>
          <span className="text-sm font-semibold text-foreground">{value}</span>
          {unit ? <span className="text-subtle-foreground">{unit}</span> : null}
        </>
      )}
    </span>
  );
}
