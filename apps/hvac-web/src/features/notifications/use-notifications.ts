import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useShellSnapshot } from '@/app/ShellRuntimeContext';
import { navCountQueryFlags } from '@/components/layout/app-navigation';
import { activeAlarmsQuery, recentlyClearedAlarmsQuery } from '@/features/alarms/alarm-api';
import { siteCommandsQuery, type Command } from '@/features/control/command-api';
import { openWorkOrdersQuery } from '@/features/work-orders/work-order-queries';
import {
  buildNotifications,
  isUnread,
  markAllRead,
  markOneRead,
  parseReadState,
  type NotificationItem,
  type ReadState,
} from './notification-model';

// Read state lives in this browser only: the platform keeps no per-person inbox. Header and page read the
// same entry, so opening an item on the page clears it from the bell at once.

const CHANGED = 'hvac:notifications-read';
const storageKey = (principalId: string, siteId: string) => `hvac.notifications.read.v1:${principalId}:${siteId}`;

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeState(key: string, state: ReadState) {
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Private windows may refuse storage; the page still works, it only forgets what was read.
  }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

export interface NotificationFeed {
  readonly items: readonly NotificationItem[];
  readonly unread: number;
  readonly readState: ReadState;
  readonly pending: boolean;
  /** Sources the account may read that failed, in the page's words. */
  readonly failed: readonly string[];
  /** Whether the active alarm list was cut short because there are too many. */
  readonly truncated: boolean;
  readonly fetching: boolean;
  readonly refresh: () => void;
  readonly markRead: (key: string) => void;
  readonly markAllRead: () => void;
}

const noTitle = () => ({ title: '', target: '' });
const noName = () => '';

/**
 * The Site's notifications from the same queries the sidebar badges already poll, so the bell adds no
 * requests. Pass names to get titles; the bell only counts.
 */
export function useNotifications(siteId: string | undefined, names?: {
  readonly deviceName: (deviceId: string) => string;
  readonly commandTitle: (command: Command) => { readonly title: string; readonly target: string };
}): NotificationFeed {
  const snapshot = useShellSnapshot();
  const principalId = snapshot.principal?.principalId ?? '';
  const flags = navCountQueryFlags(siteId, snapshot.principal?.authorization.capabilities);
  const id = siteId ?? '';
  const active = useQuery({ ...activeAlarmsQuery(id), enabled: flags.alarms });
  const cleared = useQuery({ ...recentlyClearedAlarmsQuery(id), enabled: flags.alarms });
  const workOrders = useQuery({ ...openWorkOrdersQuery(id), enabled: flags.workOrders });
  const commands = useQuery({ ...siteCommandsQuery(id), enabled: flags.commands });

  const key = storageKey(principalId, id);
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  const readState = useMemo(() => parseReadState(raw), [raw]);

  const deviceName = names?.deviceName ?? noName;
  const commandTitle = names?.commandTitle ?? noTitle;
  const items = useMemo(() => buildNotifications({
    activeAlarms: active.data?.items ?? [],
    clearedAlarms: cleared.data ?? [],
    workOrders: workOrders.data ?? [],
    commands: commands.data ?? [],
  }, { principalId, deviceName, commandTitle }), [active.data, cleared.data, workOrders.data, commands.data, principalId, deviceName, commandTitle]);

  const markRead = useCallback((itemKey: string) => writeState(key, markOneRead(parseReadState(readRaw(key)), itemKey)), [key]);
  const markAll = useCallback(() => writeState(key, markAllRead(items, Date.now())), [items, key]);

  const sources = [
    { allowed: flags.alarms, query: active, label: '告警' },
    { allowed: flags.alarms, query: cleared, label: '最近恢复的告警' },
    { allowed: flags.workOrders, query: workOrders, label: '工单' },
    { allowed: flags.commands, query: commands, label: '控制指令' },
  ] as const;

  return {
    items,
    unread: siteId ? items.filter((item) => isUnread(item, readState)).length : 0,
    readState,
    pending: sources.some(({ allowed, query }) => allowed && query.isPending),
    failed: sources.filter(({ allowed, query }) => allowed && query.isError).map(({ label }) => label),
    truncated: active.data?.complete === false,
    fetching: sources.some(({ allowed, query }) => allowed && query.isFetching),
    refresh: () => { for (const { allowed, query } of sources) if (allowed) void query.refetch(); },
    markRead,
    markAllRead: markAll,
  };
}
