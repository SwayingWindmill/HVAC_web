import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import {
  EQUIPMENT_STATE_LABELS,
  EQUIPMENT_SYMBOL_PX,
  equipmentAccessibleName,
  equipmentStateStyle,
  type EquipmentKind,
  type EquipmentState,
  type EquipmentStateStyle,
  type EquipmentSymbolSize,
} from './equipment-symbol-model';

// Brightness is read as contrast against the canvas so it holds in both themes: a running body is a
// solid foreground fill (light on the dark canvas, ink on the light one); a stopped body is a hollow,
// low-contrast outline.
interface Paint {
  readonly body: { readonly fill: string; readonly stroke: string };
  readonly detail: string;
}

function paintFor(style: EquipmentStateStyle): Paint {
  if (style.tone === 'fault') return { body: { fill: 'var(--destructive-soft)', stroke: 'var(--severity-critical)' }, detail: 'var(--severity-critical)' };
  if (style.tone === 'progress') return { body: { fill: 'var(--primary-soft)', stroke: 'var(--primary)' }, detail: 'var(--primary)' };
  if (style.brightness === 'lit') return { body: { fill: 'var(--foreground)', stroke: 'var(--foreground)' }, detail: 'var(--card)' };
  if (style.brightness === 'dim') return { body: { fill: 'var(--muted)', stroke: 'var(--subtle-foreground)' }, detail: 'var(--subtle-foreground)' };
  return { body: { fill: 'none', stroke: 'var(--subtle-foreground)' }, detail: 'var(--subtle-foreground)' };
}

// Glyphs on a 32×32 grid; the top-right 10×10 corner is kept for the state badge.
const GLYPHS: Readonly<Record<EquipmentKind, { readonly body: string; readonly detail: string }>> = {
  // Shell with the evaporator / condenser split and a compressor port.
  chiller: { body: 'M4 8h24a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-14A1.5 1.5 0 0 1 4 8z', detail: 'M2.5 16.5h27M8 12.25h10M8 20.75h10M23 12.25a1.25 1.25 0 1 0 0 .01M23 20.75a1.25 1.25 0 1 0 0 .01' },
  // ISA pump: casing circle with the impeller triangle pointing downstream.
  'chilled-water-pump': { body: 'M16 5a11 11 0 1 1 0 22 11 11 0 0 1 0-22z', detail: 'M12.5 10.5 21.5 16 12.5 21.5z' },
  'condenser-pump': { body: 'M16 5a11 11 0 1 1 0 22 11 11 0 0 1 0-22z', detail: 'M12.5 10.5 21.5 16 12.5 21.5z' },
  // Tapered tower with the fan deck on top and the fill pack inside.
  'cooling-tower': { body: 'M10.5 9.5h11L25 28H7z', detail: 'M8.5 6.5h15M16 6.5v3M11 18h10M10 23h12' },
  // Gate valve bow-tie with its stem and handwheel.
  valve: { body: 'M3.5 11v12L16 17zM28.5 11v12L16 17z', detail: 'M16 17V8.5M12 8.5h8' },
  // A pipe run with the flow arrow.
  pipe: { body: 'M2.5 13h27v7h-27z', detail: 'M10 16.5h11M18 13.75l3 2.75-3 2.75' },
};

function Badge({ badge }: { readonly badge: EquipmentStateStyle['badge'] }) {
  if (badge === 'none') return null;
  return (
    <g>
      <circle cx={27} cy={5} r={5} fill="var(--card)" />
      {badge === 'fault' ? <path d="M27 1.5 30.5 5 27 8.5 23.5 5z" fill="var(--severity-critical)" /> : null}
      {badge === 'lock' ? (
        <g fill="none" stroke="var(--foreground)" strokeWidth={1.25} strokeLinecap="round">
          <path d="M25.25 4.5V3.25a1.75 1.75 0 0 1 3.5 0V4.5" />
          <rect x={24} y={4.5} width={6} height={4.25} rx={0.75} fill="var(--foreground)" stroke="none" />
        </g>
      ) : null}
      {badge === 'pulse' ? <circle cx={27} cy={5} r={3} fill="var(--primary)" className="motion-safe:animate-pulse" /> : null}
    </g>
  );
}

export interface EquipmentGlyphProps {
  readonly kind: EquipmentKind;
  readonly state: EquipmentState;
  readonly size?: EquipmentSymbolSize;
  /** Accessible name; omit when a visible label beside the glyph already names it. */
  readonly title?: string;
  readonly className?: string;
}

/** The bare SVG symbol for plant diagrams that place their own labels. */
export function EquipmentGlyph({ kind, state, size = 'md', title, className }: EquipmentGlyphProps) {
  const style = equipmentStateStyle(state);
  const paint = paintFor(style);
  const glyph = GLYPHS[kind];
  const px = EQUIPMENT_SYMBOL_PX[size];
  const dash = style.outline === 'dashed' ? '3 2' : undefined;
  return (
    <svg
      viewBox="0 0 32 32"
      width={px}
      height={px}
      data-state={state}
      className={cn('shrink-0 overflow-visible', className)}
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
    >
      <path d={glyph.body} fill={paint.body.fill} stroke={paint.body.stroke} strokeWidth={1.5} strokeDasharray={dash} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <path d={glyph.detail} fill="none" stroke={paint.detail} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <Badge badge={style.badge} />
    </svg>
  );
}

const STATE_TEXT: Readonly<Record<EquipmentStateStyle['tone'], string>> = {
  neutral: 'text-muted-foreground',
  fault: 'font-medium text-destructive-text',
  progress: 'font-medium text-primary',
};

export interface EquipmentSymbolProps {
  readonly kind: EquipmentKind;
  readonly state: EquipmentState;
  readonly size?: EquipmentSymbolSize;
  /** Device name, e.g. "1# 冷机"; shown above the state word. */
  readonly name?: ReactNode;
  /** Replaces the default state word, e.g. "待现场确认" for a command step. */
  readonly stateLabel?: string;
  /** `below` stacks the words under the symbol for diagram nodes. */
  readonly layout?: 'inline' | 'below';
  readonly className?: string;
}

/** Symbol + name + state word: the three-way state encoding of DESIGN.md §5.4. */
export function EquipmentSymbol({ kind, state, size = 'md', name, stateLabel, layout = 'inline', className }: EquipmentSymbolProps) {
  const style = equipmentStateStyle(state);
  const word = stateLabel ?? EQUIPMENT_STATE_LABELS[state];
  return (
    <span
      data-slot="equipment-symbol"
      data-state={state}
      className={cn('inline-flex min-w-0', layout === 'below' ? 'flex-col items-center gap-1 text-center' : 'items-center gap-2', className)}
      title={typeof name === 'string' ? equipmentAccessibleName(kind, state, name) : undefined}
    >
      <EquipmentGlyph kind={kind} state={state} size={size} />
      <span className="flex min-w-0 flex-col">
        {name ? <span className="truncate text-sm leading-5 font-medium text-foreground">{name}</span> : null}
        <span className={cn('text-xs leading-[18px]', state === 'running' ? 'font-medium text-foreground' : STATE_TEXT[style.tone])}>{word}</span>
      </span>
    </span>
  );
}
