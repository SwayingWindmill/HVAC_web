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
  readonly breakdown?: ReactNode;
  readonly detail?: ReactNode;
  readonly fixed?: boolean;
  readonly className?: string;
}

const VALUE_SIZE: Readonly<Record<BigNumberSize, string>> = {
  lg: 'text-[24px] leading-[29px] tracking-[-0.03em]',
  md: 'text-base leading-[22px] tracking-[-0.02em]',
};

const SEVERITY_TEXT = { critical: 'text-destructive-text', major: 'text-destructive-text', minor: 'text-warning-text' } as const;

function BigNumberStrip({ metrics }: { readonly metrics: readonly BigNumber[] }) {
  const sizes = planBigNumberSizes(metrics);
  return (
    <Panel data-slot="page-metrics" className="grid grid-flow-col auto-cols-fr divide-x divide-divider">
      {metrics.map((metric, index) => {
        const size = sizes[index] ?? 'md';
        const unit = formatTelemetryUnit(metric.unit);
        return (
          <div key={metric.key} data-size={size} className="flex min-w-0 flex-col gap-1 px-4 py-3">
            <span className="truncate text-xs leading-[18px] font-medium text-muted-foreground">{metric.label}</span>
            <span className={cn('inline-flex items-baseline gap-1.5 font-semibold tabular-nums', VALUE_SIZE[size], metric.severity ? SEVERITY_TEXT[metric.severity] : 'text-foreground')}>
              {metric.severity ? <SeverityMark level={metric.severity} className="self-center" /> : null}
              {metric.value ?? '—'}
              {metric.value !== null && unit ? <span className="text-xs font-medium tracking-normal text-subtle-foreground">{unit}</span> : null}
            </span>
            {metric.value === null && metric.missingReason ? (
              <span className="truncate text-xs leading-[18px] text-muted-foreground">{metric.missingReason}</span>
            ) : metric.compare ? (
              <span className="min-w-0 text-xs leading-[18px] text-muted-foreground">{metric.compare}</span>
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
 * The fixed page order of DESIGN.md §5.2: header → status row → big-number strip → main view (with an
 * optional 352px aside) → breakdown → detail. Missing layers are left out.
 */
export function PageSkeleton({ header, status, metrics, main, aside, breakdown, detail, fixed, className }: PageSkeletonProps) {
  return (
    <Main fixed={fixed} className={className}>
      <PageHeader title={header.title} description={header.description} meta={header.meta} actions={header.actions} />
      {status ? <StatusRow {...status} /> : null}
      {metrics && metrics.length > 0 ? <BigNumberStrip metrics={metrics} /> : null}
      {aside ? (
        <div data-slot="page-main" className="grid min-h-0 grid-cols-[minmax(0,1fr)_352px] gap-4">
          <div className="min-w-0">{main}</div>
          <aside className="min-w-0">{aside}</aside>
        </div>
      ) : (
        <div data-slot="page-main" className="min-w-0">{main}</div>
      )}
      {breakdown ? <div data-slot="page-breakdown" className="min-w-0">{breakdown}</div> : null}
      {detail ? <div data-slot="page-detail" className="min-w-0">{detail}</div> : null}
    </Main>
  );
}
