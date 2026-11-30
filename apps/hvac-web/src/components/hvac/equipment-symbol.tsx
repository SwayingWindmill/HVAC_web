import type { CSSProperties, ReactNode } from 'react';
import { Clock3, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  EQUIPMENT_COMMANDING_LABEL,
  EQUIPMENT_TILE_PX,
  EQUIPMENT_STATE_LABELS,
  commandBadgeCorner,
  equipmentAccessibleName,
  equipmentStatusText,
  equipmentTileStyle,
  type EquipmentKind,
  type EquipmentState,
  type EquipmentStatus,
  type EquipmentSurface,
  type EquipmentSymbolSize,
  type EquipmentTileStyle,
} from './equipment-symbol-model';

// Glyphs on a 24×24 grid, P&ID style, from the control-page mockup legend ("设备符号 × 状态").
const PUMP =
  'M4 13a7 7 0 1 0 14 0a7 7 0 1 0-14 0M11 6h10v3.5M1 13h3M8 19.4L6 22h10l-2-2.6M11 13l3-2.2M11 13l-1.2 3.4M11 13l-3.3-.9M11 13m-1.1 0a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0-2.2 0';
const GLYPHS: Readonly<Record<EquipmentKind, string>> = {
  chiller:
    'M3 5.5h18v13H3zM3 12h18M1 8h2M21 8h2M1 16h2M21 16h2M6 9.2l1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4M12 13.6v3.6M10.4 14.5l3.2 1.8M10.4 16.3l3.2-1.8',
  // Chilled-water and condenser pumps share the centrifugal pump symbol; the name tells them apart.
  'chilled-water-pump': PUMP,
  'condenser-pump': PUMP,
  'cooling-tower': 'M6 21.5l1.6-12h8.8l1.6 12zM5 9.5h14M12 4.5v5M8 5.5h8M7.4 13.5h9.2M6.9 17.5h10.2M10 21.5v-2M14 21.5v-2',
  valve: 'M3 8v10l9-5zM21 8v10l-9-5zM12 13V5.5M9 5.5h6M1 13h2M21 13h2',
  // Not in the mockup legend: a pipe run with its flow arrow, drawn in the same stroke style.
  pipe: 'M1 9h22M1 15h22M8 12h8M13.5 9.8 16 12l-2.5 2.2',
};

// Running is a lit tile: secondary-foreground (zinc-700 in light) with a near-white glyph; in dark mode the same
// tokens give a light tile with a dark glyph, so a running unit is always the brightest thing against the canvas.
const SURFACE: Readonly<Record<EquipmentSurface, { readonly className: string; readonly style?: CSSProperties }>> = {
  solid: { className: 'bg-secondary-foreground text-secondary shadow-[inset_0_1px_0_color-mix(in_oklab,var(--secondary)_22%,transparent)]' },
  muted: { className: 'bg-muted text-muted-foreground' },
  soft: { className: 'bg-destructive-soft text-destructive-text' },
  hatch: { className: 'text-muted-foreground', style: { background: 'repeating-linear-gradient(135deg, var(--divider) 0 3px, var(--card) 3px 6px)' } },
  none: { className: 'text-subtle-foreground' },
};

function borderClass(style: EquipmentTileStyle): string {
  if (style.border === 'none') return 'border-[1.5px] border-transparent';
  if (style.tone === 'fault') return 'border-[1.5px] border-destructive';
  if (style.border === 'dashed') return 'border-[1.5px] border-dashed border-input-hover';
  if (style.border === 'dotted') return 'border-[1.5px] border-dotted border-input';
  return 'border-[1.5px] border-input-hover';
}

const BADGE_BASE = 'absolute flex items-center justify-center rounded-full border-2 border-card';
const BADGE_SIZE: Readonly<Record<EquipmentSymbolSize, string>> = { md: 'size-[15px] [&_svg]:size-2', lg: 'size-[18px] [&_svg]:size-2.5' };

export interface EquipmentTileProps {
  readonly kind: EquipmentKind;
  readonly status: EquipmentStatus;
  readonly size?: EquipmentSymbolSize;
  /** Accessible name; omit when a visible label beside the tile already names it. */
  readonly title?: string;
}

/** The bare symbol tile, for plant diagrams that place their own labels. */
export function EquipmentTile({ kind, status, size = 'md', title }: EquipmentTileProps) {
  const style = equipmentTileStyle(status.state);
  const surface = SURFACE[style.surface];
  const px = EQUIPMENT_TILE_PX[size];
  const glyphPx = size === 'lg' ? 30 : 22;
  return (
    <span
      data-state={status.state}
      data-commanding={status.commanding || undefined}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-xl',
        surface.className,
        borderClass(style),
        status.commanding && 'ring-2 ring-primary ring-offset-2 ring-offset-card',
      )}
      style={{ width: px, height: px, ...surface.style }}
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
    >
      <svg viewBox="0 0 24 24" width={glyphPx} height={glyphPx} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={GLYPHS[kind]} />
      </svg>
      {style.badge === 'fault' ? (
        <span className={cn(BADGE_BASE, BADGE_SIZE[size], '-top-1 -right-1 bg-destructive text-[10px] leading-none font-bold text-destructive-foreground')}>!</span>
      ) : null}
      {style.badge === 'lock' ? (
        <span className={cn(BADGE_BASE, BADGE_SIZE[size], '-top-1 -right-1 bg-muted-foreground text-card')}>
          <Lock strokeWidth={2.5} />
        </span>
      ) : null}
      {status.commanding ? (
        <span className={cn(BADGE_BASE, BADGE_SIZE[size], 'bg-primary text-primary-foreground', commandBadgeCorner(status.state) === 'top-right' ? '-top-1 -right-1' : '-right-1 -bottom-1')}>
          <Clock3 strokeWidth={2.5} />
        </span>
      ) : null}
    </span>
  );
}

const STATE_TEXT: Readonly<Record<EquipmentTileStyle['tone'], string>> = {
  neutral: 'text-muted-foreground',
  fault: 'font-medium text-destructive-text',
};

export interface EquipmentSymbolProps {
  readonly kind: EquipmentKind;
  readonly status: EquipmentStatus;
  readonly size?: EquipmentSymbolSize;
  /** Device name, e.g. "1# 冷机"; shown above the state words. */
  readonly name?: ReactNode;
  /** Replaces "下发中" while a command is pending, e.g. "待现场确认". */
  readonly commandLabel?: string;
  /** `below` stacks the words under the tile for diagram nodes. */
  readonly layout?: 'inline' | 'below';
}

/** Tile + name + state words: the three-way state encoding of DESIGN.md §5.4. */
export function EquipmentSymbol({ kind, status, size = 'md', name, commandLabel, layout = 'inline' }: EquipmentSymbolProps) {
  const style = equipmentTileStyle(status.state);
  return (
    <span
      data-slot="equipment-symbol"
      data-state={status.state}
      className={cn('inline-flex min-w-0', layout === 'below' ? 'flex-col items-center gap-1.5 text-center' : 'items-center gap-2.5')}
      title={typeof name === 'string' ? equipmentAccessibleName(kind, status, name) : undefined}
    >
      <EquipmentTile kind={kind} status={status} size={size} />
      <span className="flex min-w-0 flex-col">
        {name ? <span className="truncate text-sm leading-5 font-medium text-foreground">{name}</span> : null}
        <span className={cn('text-xs', status.state === 'running' ? 'font-medium text-foreground' : STATE_TEXT[style.tone])}>
          {equipmentStatusText({ state: status.state, commanding: false })}
          {status.commanding ? <span className="font-medium text-primary"> · {commandLabel ?? EQUIPMENT_COMMANDING_LABEL}</span> : null}
        </span>
      </span>
    </span>
  );
}

const LEGEND_STATES: readonly EquipmentState[] = ['running', 'stopped', 'fault', 'locked'];

export interface EquipmentStateLegendProps {
  /** Which states to explain, in order; defaults to 运行 · 停止 · 故障 · 检修锁定. */
  readonly states?: readonly EquipmentState[];
}

/** The key beside a plant diagram: each state's tile surface and border at swatch size, with its word. */
export function EquipmentStateLegend({ states = LEGEND_STATES }: EquipmentStateLegendProps) {
  return (
    <ul aria-label="图例" className="flex items-center gap-3 text-micro font-medium text-subtle-foreground">
      {states.map((state) => {
        const style = equipmentTileStyle(state);
        const surface = SURFACE[style.surface];
        return (
          <li key={state} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-3 rounded-sm', surface.className, borderClass(style))} style={surface.style} />
            {EQUIPMENT_STATE_LABELS[state]}
          </li>
        );
      })}
    </ul>
  );
}
