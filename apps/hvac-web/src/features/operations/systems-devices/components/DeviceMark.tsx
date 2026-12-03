import { CircuitBoard } from 'lucide-react';
import { EquipmentTile } from '@/components/hvac/equipment-symbol';
import type { EquipmentSymbolSize } from '@/components/hvac/equipment-symbol-model';
import { cn } from '@/lib/utils';
import { CATEGORY_ICONS } from '../../realtime/device-presentation';
import type { DirectoryEntry } from '../device-ledger';

const BOX: Readonly<Record<EquipmentSymbolSize, string>> = { md: 'size-9 rounded-xl [&_svg]:size-[18px]', lg: 'size-[52px] rounded-xl [&_svg]:size-6' };

/**
 * A device's mark: the plant equipment symbol for machines that run, and the category icon in a plain tile for
 * meters, sensors and controllers, which only report. An offline reporter gets the dotted "no data" outline.
 */
export function DeviceMark({ entry, size = 'md' }: { readonly entry: DirectoryEntry; readonly size?: EquipmentSymbolSize }) {
  if (entry.kind) return <EquipmentTile kind={entry.kind} status={entry.status} size={size} />;
  const Icon = CATEGORY_ICONS[entry.unit.category] ?? CircuitBoard;
  const offline = entry.unit.connection === 'OFFLINE';
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center border',
        BOX[size],
        offline ? 'border-dotted border-input text-subtle-foreground' : 'border-border bg-secondary text-secondary-foreground',
      )}
    >
      <Icon strokeWidth={1.6} />
    </span>
  );
}
