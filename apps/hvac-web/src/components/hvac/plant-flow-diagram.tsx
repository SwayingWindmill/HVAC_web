import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

// The plant drawn as an operator pictures it (DESIGN.md §5.3): the condenser loop on the left, the chilled-water
// loop on the right, the chillers between them. Pipes are a soft band with a fine centre line; a loop that is not
// circulating draws its line dashed. Pages fill the slots with their own readings and equipment cards.

/** A straight pipe that fills its container: horizontal for a header main, vertical for a run through a column. */
export function PipeRun({ orientation, active }: { readonly orientation: 'horizontal' | 'vertical'; readonly active: boolean }) {
  const horizontal = orientation === 'horizontal';
  return (
    <span aria-hidden="true" className={cn('relative flex items-center justify-center', horizontal ? 'h-2 w-full' : 'h-full w-2 flex-col')}>
      <span className={cn('absolute inset-0 rounded-full bg-secondary')} />
      <span
        className={cn(
          'relative',
          horizontal ? 'w-full border-t-2' : 'h-full border-l-2',
          active ? 'border-chart-inactive' : 'border-dashed border-chart-inactive',
        )}
      />
    </span>
  );
}

/** A loop outline drawn from grid column centres; `left` and `right` inset the 8px band, its centre line sits 3px inside. */
function LoopPipe({ placement, left, right, active }: { readonly placement: string; readonly left: number; readonly right: number; readonly active: boolean }) {
  return (
    <div className={cn('pointer-events-none relative row-start-2 row-end-5', placement)} aria-hidden="true">
      <div className="absolute rounded-3xl border-8 border-secondary" style={{ top: 8, bottom: 8, left, right }} />
      <div
        className={cn('absolute rounded-3xl border-2', active ? 'border-chart-inactive' : 'border-dashed border-chart-inactive')}
        style={{ top: 11, bottom: 11, left: left + 3, right: right + 3 }}
      />
    </div>
  );
}

function FlowArrow({ direction, placement }: { readonly direction: 'left' | 'right'; readonly placement: string }) {
  const Icon = direction === 'left' ? ChevronLeft : ChevronRight;
  return (
    <span className={cn('z-10 flex size-5 items-center justify-center self-center rounded-full bg-card text-foreground', placement)} aria-hidden="true">
      <Icon className="size-4" strokeWidth={2.25} />
    </span>
  );
}

export interface PipeReadingProps {
  readonly label: string;
  /** The figure, e.g. a ReadingMetric; sized here. */
  readonly children: ReactNode;
  /** Small lines under the figure: a flow, a pressure, or why the figure is doubtful. */
  readonly notes?: ReactNode;
  readonly align?: 'start' | 'center' | 'end';
  /** lg for the one figure in the middle of a loop. */
  readonly size?: 'md' | 'lg';
}

/** A reading written on a pipe: a small label over the figure, no box around it. */
export function PipeReading({ label, children, notes, align = 'start', size = 'md' }: PipeReadingProps) {
  return (
    <div className={cn('flex flex-col whitespace-nowrap', align === 'center' && 'items-center text-center', align === 'end' && 'items-end text-right')}>
      <span className="text-micro font-medium text-subtle-foreground">{label}</span>
      <span className={cn('font-semibold tabular-nums', size === 'lg' ? 'text-metric-lg' : 'text-metric-md')}>{children}</span>
      {notes}
    </div>
  );
}

export type PlantFlowNodeNoteTone = 'neutral' | 'fault' | 'muted';

const NODE_WIDTH = { pair: 'w-30', row: 'w-46', list: 'w-40', stack: 'w-48' } as const;
const NOTE_TONE: Readonly<Record<PlantFlowNodeNoteTone, string>> = {
  neutral: 'text-secondary-foreground',
  fault: 'text-destructive-text',
  muted: 'text-muted-foreground',
};

const TILE_GRID: Readonly<Record<keyof typeof NODE_WIDTH, string>> = {
  pair: 'grid-cols-2 gap-1.5',
  row: 'grid-cols-4 gap-1',
  list: 'grid-cols-2 gap-1.5',
  stack: 'grid-cols-1 gap-1',
};

export interface PlantFlowNodeProps {
  /** Accessible name of the group, e.g. "冷却泵，4 台中 2 台运行". */
  readonly label: string;
  readonly title: string;
  /** "2/4": running over total. */
  readonly count?: string;
  /** pair: tiles two across (towers, pumps); row: four across (chillers); list: text rows (terminals); stack: one device card per row (运行控制). */
  readonly layout: keyof typeof NODE_WIDTH;
  /** Equipment tiles, laid out by `layout`; leave empty for a list node. */
  readonly tiles?: ReactNode;
  /** Free content under the title, for list nodes. */
  readonly children?: ReactNode;
  readonly note?: { readonly text: string; readonly tone: PlantFlowNodeNoteTone } | null;
}

/** One equipment group on the diagram: a small floating card over the pipe. */
export function PlantFlowNode({ label, title, count, layout, tiles, children, note }: PlantFlowNodeProps) {
  return (
    <div role="group" aria-label={label} className={cn('relative z-10 flex flex-col gap-2 rounded-2xl bg-card p-3 shadow-xs ring-1 ring-border', NODE_WIDTH[layout])}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold">{title}</span>
        {count ? <span className="font-mono text-micro text-subtle-foreground">{count}</span> : null}
      </span>
      {tiles ? <span className={cn('grid', TILE_GRID[layout])}>{tiles}</span> : null}
      {children}
      {note ? <span className={cn('truncate text-micro font-medium', NOTE_TONE[note.tone])}>{note.text}</span> : null}
    </div>
  );
}

export interface PlantLoopSlots {
  /** Whether water is circulating; a still loop is drawn dashed. */
  readonly active: boolean;
  /** Reading on the top pipe: 进塔 for the condenser loop, 供水 for the chilled loop. */
  readonly top: ReactNode;
  /** The one figure inside the loop: 与湿球差, 供回温差. */
  readonly center: ReactNode;
  /** Reading under the bottom corner: 出塔, 回水. */
  readonly bottom: ReactNode;
  /** The pump card sitting on the bottom pipe. */
  readonly pumps: ReactNode;
}

export interface PlantLoopDiagramProps {
  /** Omitted for an air-cooled plant. */
  readonly condenser?: PlantLoopSlots & { readonly towers: ReactNode };
  readonly chilled: PlantLoopSlots;
  readonly chillers: ReactNode;
  readonly terminals: ReactNode;
  /**
   * compact: small tiles (实时运行). detailed: wider tower, chiller and pump columns for stacked device cards, with
   * pump cards hanging cleanly from the bottom pipe line so tall cards grow row 5 instead of overlapping row 3 (运行控制).
   */
  readonly density?: 'compact' | 'detailed';
}

// Grid columns: tower | condenser loop | chillers | chilled loop | terminals. The loop outlines are drawn from the
// column centres, so the column widths here and the loop insets go together: the condenser loop's left side runs
// through the tower column's centre, both loops pass 56px inside the chiller column, and the chilled loop's right
// side runs through the terminal column's centre.
const TERMINAL_COLUMN = 168;
const LAYOUT = {
  compact: {
    tower: 120,
    chiller: 184,
    withCondenser: 'grid-cols-[120px_minmax(120px,1fr)_184px_minmax(120px,1fr)_168px] grid-rows-[48px_24px_minmax(184px,1fr)_24px_76px]',
    chilledOnly: 'grid-cols-[184px_minmax(120px,1fr)_168px] grid-rows-[48px_24px_minmax(184px,1fr)_24px_76px]',
    minWidthWithCondenser: 'min-w-[744px]',
    minWidthChilledOnly: 'min-w-[744px]',
  },
  detailed: {
    tower: 192,
    chiller: 192,
    withCondenser: 'gap-x-3 grid-cols-[192px_minmax(192px,1fr)_192px_minmax(192px,1fr)_168px] grid-rows-[48px_24px_minmax(184px,1fr)_24px_minmax(76px,auto)]',
    chilledOnly: 'gap-x-3 grid-cols-[192px_minmax(192px,1fr)_168px] grid-rows-[48px_24px_minmax(184px,1fr)_24px_minmax(76px,auto)]',
    minWidthWithCondenser: 'min-w-[1016px]',
    minWidthChilledOnly: 'min-w-[608px]',
  },
} as const;
const COLUMNS = {
  withCondenser: { chiller: 'col-start-3', chilledMid: 'col-start-4', load: 'col-start-5', chilledLoop: 'col-start-3 col-end-6' },
  chilledOnly: { chiller: 'col-start-1', chilledMid: 'col-start-2', load: 'col-start-3', chilledLoop: 'col-start-1 col-end-4' },
} as const;

/** A pump card on the bottom pipe: centred over it when compact, hanging from its top edge below row 3 when detailed. */
function PumpSlot({ column, detailed, children }: { readonly column: string; readonly detailed: boolean; readonly children: ReactNode }) {
  if (detailed) {
    return <div className={cn('z-20 row-start-4 row-end-6 self-start justify-self-center pt-2 pb-2', column)}>{children}</div>;
  }
  return (
    <div className={cn('relative row-start-4', column)}>
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">{children}</div>
    </div>
  );
}

/** The two water loops around the chillers, with readings on the pipes and equipment cards placed on them. */
export function PlantLoopDiagram({ condenser, chilled, chillers, terminals, density = 'compact' }: PlantLoopDiagramProps) {
  const sizes = LAYOUT[density];
  const detailed = density === 'detailed';
  const layout = condenser ? COLUMNS.withCondenser : COLUMNS.chilledOnly;
  const insideChiller = sizes.chiller - 56;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
      {/* The loop row takes the panel's spare height, so a panel stretched beside a taller aside draws longer loops instead of an empty strip. */}
      <div
        className={cn(
          'relative grid flex-1 px-4 pt-3 pb-4',
          condenser ? sizes.minWidthWithCondenser : sizes.minWidthChilledOnly,
          condenser ? sizes.withCondenser : sizes.chilledOnly,
        )}
        style={{ backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1.2px)', backgroundSize: '16px 16px', backgroundPosition: '8px 8px' }}
      >
        {condenser ? (
          <>
            <LoopPipe placement="col-start-1 col-end-4" left={sizes.tower / 2 - 4} right={insideChiller} active={condenser.active} />
            <span className="col-start-1 row-start-1 self-start text-micro font-medium text-subtle-foreground">冷却水</span>
            <div className="col-start-2 row-start-1 self-end justify-self-center pb-1">{condenser.top}</div>
            <FlowArrow direction="left" placement="col-start-2 row-start-2 justify-self-center" />
            <div className="col-start-1 row-start-3 self-center justify-self-center">{condenser.towers}</div>
            <div className="col-start-2 row-start-3 self-start justify-self-center pt-5">{condenser.center}</div>
            <FlowArrow direction="right" placement="col-start-1 row-start-4 justify-self-end" />
            <PumpSlot column="col-start-2" detailed={detailed}>{condenser.pumps}</PumpSlot>
            <div className="col-start-1 row-start-5 self-start pt-2">{condenser.bottom}</div>
          </>
        ) : null}

        <LoopPipe placement={layout.chilledLoop} left={insideChiller} right={TERMINAL_COLUMN / 2 - 4} active={chilled.active} />
        <span className={cn('row-start-1 self-start justify-self-end text-micro font-medium text-subtle-foreground', layout.load)}>冷冻水</span>
        <div className={cn('row-start-1 self-end justify-self-center pb-1', layout.chilledMid)}>{chilled.top}</div>
        <FlowArrow direction="right" placement={cn('row-start-2 justify-self-center', layout.chilledMid)} />
        <div className={cn('row-start-3 self-center justify-self-center', layout.chiller)}>{chillers}</div>
        <div className={cn('row-start-3 self-start justify-self-center pt-5', layout.chilledMid)}>{chilled.center}</div>
        <div className={cn('row-start-3 self-center justify-self-center', layout.load)}>{terminals}</div>
        <PumpSlot column={layout.chilledMid} detailed={detailed}>{chilled.pumps}</PumpSlot>
        <FlowArrow direction="left" placement={cn('row-start-4 justify-self-start', layout.load)} />
        <div className={cn('row-start-5 self-start justify-self-end pt-2', layout.load)}>{chilled.bottom}</div>
      </div>
    </div>
  );
}
