import { memo, useEffect, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { EQUIPMENT_STATE_LABELS } from '@/components/hvac/equipment-symbol-model';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { cn } from '@/lib/utils';
import { KEY_READINGS, POWER_KEY } from '../../realtime/device-presentation';
import { tileReadings } from '../../realtime/plant-model';
import type { DeviceDirectory as Directory, DirectoryEntry } from '../device-ledger';
import { DeviceMark } from './DeviceMark';

/** The short fact at the end of a row: the problem, else the machine's power or the reporter's first reading. */
function rowFact(entry: DirectoryEntry): { readonly text: string; readonly tone: 'fault' | 'warn' | 'quiet' | 'plain' } {
  const issue = entry.issues[0];
  if (issue) return { text: issue.label, tone: issue.kind === 'fault' ? 'fault' : 'warn' };
  const { unit } = entry;
  if (entry.kind && entry.status.state !== 'running') return { text: EQUIPMENT_STATE_LABELS[entry.status.state], tone: 'quiet' };
  const preferredKeys = [POWER_KEY[unit.category], ...KEY_READINGS[unit.category]].filter((key): key is string => Boolean(key));
  const preferredReading = preferredKeys
    .map((key) => unit.reading(key))
    .find((reading) => reading !== null && reading.state === 'PRESENT');
  const reading = preferredReading ?? tileReadings(unit, [], []).lead?.reading ?? null;
  if (reading && reading.state === 'PRESENT') return { text: reading.unit ? `${reading.display} ${reading.unit}` : reading.display, tone: 'plain' };
  return { text: entry.kind ? EQUIPMENT_STATE_LABELS[entry.status.state] : '在线', tone: 'quiet' };
}

const FACT_TONE = {
  fault: 'font-medium text-destructive-text',
  warn: 'font-medium text-warning-text',
  quiet: 'text-muted-foreground',
  plain: 'text-secondary-foreground tabular-nums',
} as const;

/**
 * Every device of the site in one column: those that need a person first, then the rest by category. Picking a
 * row opens that device's file beside it; the choice lives in the URL (`inspect`) so other pages can link here.
 */
export const DeviceDirectory = memo(function DeviceDirectory({ siteId, directory, selectedId, query, onQueryChange }: {
  readonly siteId: string;
  readonly directory: Directory;
  readonly selectedId: string | undefined;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  // A device opened from another page may sit far down the list: bring its row into the list's own view,
  // without scrolling the page itself.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !row) return;
    const top = row.offsetTop;
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, top - list.clientHeight / 3);
    }
  }, [selectedId]);
  return (
    <nav
      aria-label="设备目录"
      className="flex max-h-96 min-h-0 flex-col rounded-xl border bg-card shadow-xs @4xl/main:sticky @4xl/main:top-4 @4xl/main:max-h-[calc(100svh-var(--header-height)-32px)]"
    >
      <div className="flex flex-col gap-2 border-b border-divider p-3">
        <InputGroup className="h-8">
          <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
          <InputGroupInput
            aria-label="查找设备"
            placeholder="名称、位置或标签"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </InputGroup>
        <p className="px-0.5 text-xs text-muted-foreground" aria-live="polite">
          {query ? `找到 ${directory.shown} 台，共 ${directory.total} 台` : `共 ${directory.total} 台`}
          {directory.attention > 0 ? <span className="text-warning-text"> · {directory.attention} 台需要处理</span> : null}
        </p>
      </div>
      <div ref={listRef} className="relative min-h-0 flex-1 overflow-y-auto p-1.5">
        {directory.groups.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">没有符合条件的设备</p>
        ) : directory.groups.map((group) => (
          <section key={group.key} aria-label={group.title} className="pb-1">
            <h2 className={cn('px-2.5 pt-2.5 pb-1 text-xs font-medium', group.key === 'attention' ? 'text-warning-text' : 'text-muted-foreground')}>
              {group.title}<span className="ml-1.5 font-normal tabular-nums">{group.entries.length}</span>
            </h2>
            <ul>
              {group.entries.map((entry) => {
                const selected = entry.unit.deviceId === selectedId || entry.unit.deviceIds.includes(selectedId ?? '');
                const fact = rowFact(entry);
                return (
                  <li key={entry.unit.unitId}>
                    <Link
                      to="/operations/systems-devices"
                      search={{ site: siteId, q: query || undefined, inspect: entry.unit.deviceId }}
                      replace
                      aria-current={selected ? 'true' : undefined}
                      className={cn(
                        'flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1 outline-none transition-colors duration-100 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring-soft',
                        selected && 'bg-primary-soft hover:bg-primary-soft',
                      )}
                    >
                      <DeviceMark entry={entry} />
                      <span className={cn('min-w-0 flex-1 truncate text-sm', selected ? 'font-semibold text-primary' : 'text-foreground')}>
                        {entry.unit.name}
                      </span>
                      <span className={cn('max-w-[45%] shrink-0 truncate text-xs', FACT_TONE[fact.tone])}>{fact.text}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
});
