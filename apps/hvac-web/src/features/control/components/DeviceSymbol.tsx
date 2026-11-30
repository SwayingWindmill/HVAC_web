import type { CSSProperties } from 'react';
import type { PlantDevice } from '@/features/operations/realtime/plant-model';
import { cn } from '@/lib/utils';

/** Equipment state as the control page draws it: brightness, a corner badge and a text label carry it, colour only marks a fault. */
export type DeviceSymbolState = 'run' | 'stop' | 'fault' | 'lock' | 'unknown';

const PUMP = 'M4 13a7 7 0 1 0 14 0a7 7 0 1 0-14 0M11 6h10v3.5M1 13h3M8 19.4L6 22h10l-2-2.6M11 13l3-2.2M11 13l-1.2 3.4M11 13l-3.3-.9M11 13m-1.1 0a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0-2.2 0';

// Process-diagram outlines, so the shape alone says which kind of equipment it is.
const GLYPH: Readonly<Record<string, string>> = {
  CHILLER: 'M3 5.5h18v13H3zM3 12h18M1 8h2M21 8h2M1 16h2M21 16h2M6 9.2l1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4 1.5-1.4 1.5 1.4M12 13.6v3.6M10.4 14.5l3.2 1.8M10.4 16.3l3.2-1.8',
  CHILLED_WATER_PUMP: PUMP,
  COOLING_WATER_PUMP: PUMP,
  COOLING_TOWER: 'M6 21.5l1.6-12h8.8l1.6 12zM5 9.5h14M12 4.5v5M8 5.5h8M7.4 13.5h9.2M6.9 17.5h10.2M10 21.5v-2M14 21.5v-2',
  ISOLATION_VALVE: 'M3 8v10l9-5zM21 8v10l-9-5zM12 13V5.5M9 5.5h6M1 13h2M21 13h2',
  MOTORIZED_VALVE: 'M3 8v10l9-5zM21 8v10l-9-5zM12 13V5.5M9 5.5h6M1 13h2M21 13h2',
};
const FALLBACK_GLYPH = 'M4 4h16v16H4zM8 12h8M12 8v8';

const BADGE_ICON = {
  fault: 'M12 6v8M12 18h.01',
  lock: 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z',
  pending: 'M12 7v5l3 2',
} as const;

const TILE: Readonly<Record<DeviceSymbolState, string>> = {
  run: 'bg-secondary-foreground text-card shadow-[inset_0_1px_0_rgb(255_255_255/0.12)]',
  stop: 'border-[1.5px] border-dashed border-input-hover bg-muted text-subtle-foreground',
  fault: 'border-[1.5px] border-destructive bg-destructive-soft text-destructive-text',
  lock: 'border-[1.5px] border-input-hover text-subtle-foreground',
  unknown: 'border-[1.5px] border-dotted border-input-hover bg-card text-subtle-foreground',
};

const LOCK_HATCH: CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, var(--divider) 0 3px, var(--card) 3px 7px)',
};

export function deviceSymbolState(device: Pick<PlantDevice, 'connection' | 'runState'> | undefined, locked: boolean): DeviceSymbolState {
  if (locked) return 'lock';
  if (!device || device.connection === 'OFFLINE') return 'unknown';
  if (device.runState === 'FAULT') return 'fault';
  if (device.runState === 'RUNNING') return 'run';
  if (device.runState === 'STOPPED') return 'stop';
  return 'unknown';
}

function Badge({ icon, className }: { readonly icon: string; readonly className: string }) {
  return (
    <span className={cn('absolute -top-1 -right-1 inline-flex size-[15px] items-center justify-center rounded-full border-2 border-card text-white', className)}>
      <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <path d={icon} />
      </svg>
    </span>
  );
}

export function DeviceSymbol({
  assetType,
  state,
  pending = false,
  className,
}: {
  readonly assetType: string;
  readonly state: DeviceSymbolState;
  /** A command for this equipment has not finished yet: the state stays, an indigo ring and clock badge are added. */
  readonly pending?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      style={state === 'lock' ? LOCK_HATCH : undefined}
      className={cn(
        'relative inline-flex size-9 shrink-0 items-center justify-center rounded-[10px]',
        TILE[state],
        pending && 'ring-2 ring-primary ring-offset-2 ring-offset-card',
        className,
      )}
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d={GLYPH[assetType] ?? FALLBACK_GLYPH} />
      </svg>
      {state === 'fault' ? <Badge icon={BADGE_ICON.fault} className="bg-destructive" /> : null}
      {state === 'lock' ? <Badge icon={BADGE_ICON.lock} className="bg-muted-foreground" /> : null}
      {pending && state !== 'fault' && state !== 'lock' ? <Badge icon={BADGE_ICON.pending} className="bg-primary" /> : null}
    </span>
  );
}
