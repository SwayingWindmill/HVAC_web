import { useCallback, useMemo } from 'react';
import { keepPreviousData, useQueries, type UseQueryResult } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { deviceRecentHistoryQuery, recentHistoryWindow, type HourlyPoint } from '../systems-devices/device-history';
import type { PlantView } from './plant-model';

const siteRoute = getRouteApi('/_app/_site');

export interface PlantHistory {
  readonly fromMs: number;
  readonly toMs: number;
  /** Quarter-hour points per source key, oldest first; absent when nothing was recorded. */
  readonly series: ReadonlyMap<string, readonly HourlyPoint[]>;
  readonly allowed: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => void;
}

interface HistoryDevice {
  readonly deviceId: string;
  /** Point code → the source key the caller asked for. */
  readonly points: ReadonlyMap<string, string>;
}

/** Which device reports each key, and the point code its history is stored under. */
function historyDevices(plant: PlantView, sourceKeys: readonly string[]): HistoryDevice[] {
  const byDevice = new Map<string, { readonly deviceId: string; readonly points: Map<string, string> }>();
  for (const sourceKey of sourceKeys) {
    for (const device of plant.devices) {
      const point = device.row.telemetryPoints.find((candidate) => candidate.sourceKey === sourceKey && candidate.status === 'ACTIVE');
      if (!point) continue;
      const entry = byDevice.get(device.deviceId) ?? { deviceId: device.deviceId, points: new Map<string, string>() };
      entry.points.set(point.pointCode, sourceKey);
      byDevice.set(device.deviceId, entry);
      break;
    }
  }
  return [...byDevice.values()];
}

/**
 * The last `hours` of the plant readings named by source key, read from Device History one
 * device at a time (each reading belongs to the one device whose point carries that key).
 *
 * The result keeps its identity while the history queries are unchanged, so a live reading
 * that rebuilds the plant does not redraw the charts drawn from it.
 */
export function usePlantHistory(plant: PlantView, sourceKeys: readonly string[], hours: number): PlantHistory {
  const { site, principal } = siteRoute.useRouteContext();
  const allowed = principal.authorization.capabilities.includes('telemetry.history.read');
  const { fromMs, toMs } = recentHistoryWindow(hours);

  // Live readings rebuild the plant on every push; the devices and points behind the history do
  // not change with them, so the device list is held by what it names.
  const found = historyDevices(plant, sourceKeys);
  const signature = found.map((entry) => `${entry.deviceId}:${[...entry.points.keys()].join(',')}`).join('|');
  const devices = useMemo(() => found, [signature]); // `signature` names everything `found` holds.

  const combine = useCallback(
    (results: UseQueryResult<ReadonlyMap<string, readonly HourlyPoint[]>>[]) => {
      const series = new Map<string, readonly HourlyPoint[]>();
      results.forEach((result, index) => {
        for (const [pointCode, sourceKey] of devices[index].points) {
          const points = result.data?.get(pointCode);
          if (points) series.set(sourceKey, points);
        }
      });
      return {
        series,
        isPending: allowed && results.some((result) => result.isPending),
        isError: results.some((result) => result.isError),
        refetch: () => {
          for (const result of results) void result.refetch();
        },
      };
    },
    [allowed, devices],
  );

  const combined = useQueries({
    queries: devices.map((entry) => ({
      ...deviceRecentHistoryQuery({
        siteId: site.id,
        deviceId: entry.deviceId,
        keys: [...entry.points.keys()],
        hours,
        timezone: site.timezone,
        csrfToken: principal.session.csrfToken,
        window: { fromMs, toMs },
      }),
      enabled: allowed,
      placeholderData: keepPreviousData,
    })),
    combine,
  });

  return useMemo(
    () => ({ fromMs, toMs, allowed, ...combined }),
    [allowed, combined, fromMs, toMs],
  );
}
