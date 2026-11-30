import type { ComponentProps, ReactNode } from 'react';
import { Link, type LinkProps } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export type PanelProps = ComponentProps<'section'>;

/** A white surface on the page canvas: the one container every page section uses. */
export function Panel({ className, ...props }: PanelProps) {
  return (
    <section
      data-slot="panel"
      className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs', className)}
      {...props}
    />
  );
}

export interface PanelHeaderProps {
  readonly title: ReactNode;
  readonly caption?: ReactNode;
  readonly badge?: ReactNode;
  readonly action?: ReactNode;
  /** Allow title and actions to wrap onto multiple lines when space is tight. */
  readonly wrap?: boolean;
}

/**
 * The 48px title bar of a panel: what the panel is, a short caption (scope or time, never an
 * explanation), and at most one way onward on the right.
 */
export function PanelHeader({ title, caption, badge, action, wrap = false }: PanelHeaderProps) {
  return (
    <header className={cn('flex shrink-0 items-center gap-2 border-b border-divider px-4', wrap ? 'min-h-12 flex-wrap py-2' : 'h-12')}>
      <h2 className="text-title font-semibold whitespace-nowrap">{title}</h2>
      {badge}
      {caption ? <span className="min-w-0 truncate text-xs text-muted-foreground">{caption}</span> : null}
      {action ? <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div> : null}
    </header>
  );
}

export type PanelLinkProps = Omit<LinkProps, 'className'> & {
  readonly children: ReactNode;
};

/** The panel's way onward: a quiet "文字 ›" link instead of a button. */
export function PanelLink({ children, ...props }: PanelLinkProps) {
  return (
    <Link
      {...props}
      className="inline-flex items-center gap-0.5 rounded-sm text-xs font-medium whitespace-nowrap text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring-soft"
    >
      {children}
      <ChevronRight className="size-3.5" aria-hidden="true" />
    </Link>
  );
}

export interface PanelCountProps {
  readonly count: number;
  readonly tone?: 'neutral' | 'urgent';
}

/** A count beside a panel title, e.g. how many items wait. */
export function PanelCount({ count, tone = 'neutral' }: PanelCountProps) {
  return (
    <span className={cn(
      'rounded-full px-1.5 py-px font-mono text-micro font-semibold',
      tone === 'urgent' ? 'bg-destructive-soft text-destructive-text' : 'bg-secondary text-secondary-foreground',
    )}
    >
      {count}
    </span>
  );
}
