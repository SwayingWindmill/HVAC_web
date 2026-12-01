import type { ReactNode } from 'react';
import { Main } from '@/components/layout/Main';
import { SeverityMark } from '@/components/severity-mark';
import { Panel } from '@/blocks/panel';
import { PageHeader } from '@/blocks/page-header';
import { formatTelemetryUnit } from '@/domain/centralPlantTelemetry';
import { cn } from '@/lib/utils';
import { planBigNumberSizes, type BigNumberSize, type PageStatusTone } from './page-skeleton-model';

export interface BigNumber {
  readonly key: string;
  readonly label: string;
  /** Formatted figure; null prints "—" and the reason instead of a fake zero. */
  readonly value: string | null;
  /** Unit as stored (UCUM codes such as `Cel` are converted); omit for plain counts. */
  readonly unit?: string | null;
  /** One baseline: "比昨天同时段 +3%", "目标 5.0", "正常 6.5–8.0", or a RangeBar. */
  readonly compare?: ReactNode;
  /** Why the value is missing, e.g. "电表未接入". */
  readonly missingReason?: string;
  /** Out-of-normal numbers carry their severity shape and warm text. */
  readonly severity?: 'critical' | 'major' | 'minor';
  readonly size?: BigNumberSize;
}

export interface PageSkeletonProps {
  /** The page header: the one place the 26px display size is used. */
  readonly header: {
    readonly title: ReactNode;
    readonly description?: ReactNode;
    /** Beside the title, e.g. a DataFreshness label. */
    readonly meta?: ReactNode;
    /** Period picker, filters and page actions. */
    readonly actions?: ReactNode;
  };
  /** Only for pages with a normal / not-normal answer. */
  readonly status?: { readonly tone: PageStatusTone; readonly text: ReactNode; readonly action?: ReactNode };
  /** 3–6 numbers answering the page question; at most four in metric-lg. */
  readonly metrics?: readonly BigNumber[];
  /** The visual anchor: the chart, plant diagram or list where problems show. */
  readonly main: ReactNode;
  /** Fixed 352px right column beside the main view, e.g. the selected device on a monitoring page. */
  readonly aside?: ReactNode;
  /** Where the aside moves beside the main view; see {@link MainWithAside}. */
  readonly asideFrom?: AsideBreakpoint;
  readonly breakdown?: ReactNode;
  readonly detail?: ReactNode;
  readonly fixed?: boolean;
}

const VALUE_SIZE: Readonly<Record<BigNumberSize, string>> = {
  lg: 'text-metric-lg',
  md: 'text-metric-md',
};

const SEVERITY_TEXT = { critical: 'text-destructive-text', major: 'text-destructive-text', minor: 'text-warning-text' } as const;

function BigNumberStrip({ metrics }: { readonly metrics: readonly BigNumber[] }) {
  const sizes = planBigNumberSizes(metrics);
  // Narrower than 576px the strip goes two across; every row but the last gets a line under it.
  const lastRowStart = metrics.length - (metrics.length % 2 || 2);
  return (
    <Panel data-slot="page-metrics" className="grid grid-cols-2 divide-x divide-divider @xl/main:grid-flow-col @xl/main:auto-cols-fr @xl/main:grid-cols-none">
      {metrics.map((metric, index) => {
        const size = sizes[index] ?? 'md';
        const unit = formatTelemetryUnit(metric.unit);
        return (
          <div key={metric.key} data-size={size} className={cn('flex min-w-0 flex-col gap-1 border-divider px-4 py-3 @max-xl/main:even:border-r-0', index < lastRowStart && '@max-xl/main:border-b')}>
            <span className="truncate text-xs font-medium text-muted-foreground">{metric.label}</span>
            <span className={cn('inline-flex items-baseline gap-1.5 font-semibold tabular-nums', VALUE_SIZE[size], metric.severity ? SEVERITY_TEXT[metric.severity] : 'text-foreground')}>
              {metric.severity ? <SeverityMark level={metric.severity} className="self-center" /> : null}
              {metric.value ?? '—'}
              {metric.value !== null && unit ? <span className="text-xs font-medium tracking-normal text-subtle-foreground">{unit}</span> : null}
            </span>
            {metric.value === null && metric.missingReason ? (
              <span className="truncate text-xs text-muted-foreground">{metric.missingReason}</span>
            ) : metric.compare ? (
              <span className="min-w-0 text-xs text-muted-foreground">{metric.compare}</span>
            ) : null}
          </div>
        );
      })}
    </Panel>
  );
}

function StatusRow({ tone, text, action }: NonNullable<PageSkeletonProps['status']>) {
  return (
    <div data-slot="page-status" data-tone={tone} className={cn('flex items-center gap-2 text-sm leading-5', tone === 'normal' ? 'text-muted-foreground' : 'font-medium text-foreground')}>
      {tone === 'normal' ? <span className="size-2 rounded-full bg-subtle-foreground" aria-hidden="true" /> : <SeverityMark level={tone} label="" />}
      <span>{text}</span>
      {action ? <span className="ml-1">{action}</span> : null}
    </div>
  );
}

/**
 * The content width from which the aside sits beside the main view; below it the aside stacks underneath.
 * `4xl` (896px) and `5xl` (1024px) stack it as one column. `6xl` (1152px) is for a main view that needs about
 * 744px of its own (a plant diagram); stacked, its aside cards go two or three across.
 */
export type AsideBreakpoint = '4xl' | '5xl' | '6xl';

const ASIDE_LAYOUT: Readonly<Record<AsideBreakpoint, { readonly row: string; readonly aside: string }>> = {
  '4xl': {
    row: '@4xl/main:grid-cols-[minmax(0,1fr)_var(--aside-width)]',
    aside: 'flex flex-col *:last:flex-1',
  },
  '5xl': {
    row: '@5xl/main:grid-cols-[minmax(0,1fr)_var(--aside-width)]',
    aside: 'flex flex-col *:last:flex-1',
  },
  '6xl': {
    row: '@6xl/main:grid-cols-[minmax(0,1fr)_var(--aside-width)]',
    aside: 'grid content-start @3xl/main:grid-cols-2 @4xl/main:grid-cols-3 @6xl/main:flex @6xl/main:flex-col @6xl/main:*:last:flex-1',
  },
};

export interface MainWithAsideProps {
  /** The visual anchor; its last Panel grows to the height of the row, notices and notes keep their own height. */
  readonly main: ReactNode;
  /** Cards in the 352px column; the last one grows so both columns end on one line. */
  readonly aside: ReactNode;
  readonly asideFrom?: AsideBreakpoint;
  readonly 'aria-label'?: string;
}

/**
 * The main view with its 352px right column (DESIGN.md §5.2). The two columns always share one height: the
 * main view's first panel and the aside's last card stretch, so neither column ends above the other with an
 * empty strip under it. Every page with a right column uses this instead of writing its own grid; the design
 * check rejects a hand-written `minmax(0,1fr)_352px` grid elsewhere.
 */
export function MainWithAside({ main, aside, asideFrom = '4xl', 'aria-label': ariaLabel }: MainWithAsideProps) {
  const layout = ASIDE_LAYOUT[asideFrom];
  return (
    <div data-slot="page-main" className={cn('grid min-h-0 flex-1 grid-cols-1 gap-4', layout.row)}>
      <div className="flex min-w-0 flex-col gap-4 *:data-[slot=panel]:last-of-type:flex-1">{main}</div>
      <aside aria-label={ariaLabel} className={cn('min-w-0 gap-4', layout.aside)}>{aside}</aside>
    </div>
  );
}

/**
 * The fixed page order of DESIGN.md §5.2: header → status row → big-number strip → main view (with an
 * optional 352px aside) → breakdown → detail. Missing layers are left out.
 */
export function PageSkeleton({ header, status, metrics, main, aside, asideFrom, breakdown, detail, fixed }: PageSkeletonProps) {
  return (
    <Main fixed={fixed}>
      <PageHeader title={header.title} description={header.description} meta={header.meta} actions={header.actions} />
      {status ? <StatusRow {...status} /> : null}
      {metrics && metrics.length > 0 ? <BigNumberStrip metrics={metrics} /> : null}
      {aside ? (
        <MainWithAside main={main} aside={aside} asideFrom={asideFrom} />
      ) : (
        // On a fixed-height page (a work queue whose list scrolls inside its panel) the main view takes the rest of the height.
        <div data-slot="page-main" className={cn('min-w-0', fixed && 'flex min-h-0 flex-1 flex-col *:data-[slot=panel]:last-of-type:flex-1')}>{main}</div>
      )}
      {breakdown ? <div data-slot="page-breakdown" className="min-w-0">{breakdown}</div> : null}
      {detail ? <div data-slot="page-detail" className="min-w-0">{detail}</div> : null}
    </Main>
  );
}
