// The wireless temperature probes behind a concentrator (#probes): which report and which have gone
// quiet, so anyone on site can check them from the phone. The edge gateway publishes, per channel N,
// statusN (ONLINE/OFFLINE) on the status device and tN, vN, rssiN beside it (cmd/edge-gateway
// field_plant_config.go); the 运行 page's 探头 segment reads them here.

import { grouped } from './format';
import type { Gateway } from './gateway';
import type { Plant, PlantDevice, PlantReading } from './plant';

/** Below this a probe still reports, but drops out now and then. */
const WEAK_SIGNAL_DBM = -100;
/** How far back a quiet probe's last good reading is looked for. */
const LOOKBACK_DAYS = 7;
const HOUR_MS = 3_600_000;

export type ProbeState = 'online' | 'offline' | 'unknown';

export interface Probe {
  readonly channel: number;
  readonly name: string;
  readonly state: ProbeState;
  readonly temperature: PlantReading | null;
  /** The device that reports tN, where a quiet probe's history is read. */
  readonly temperatureDeviceId: string | null;
  readonly rssiDbm: number | null;
}

const STATUS_KEY = /^status(\d+)$/;

/** The place a probe measures, from its status point's name: 「大厅室内（通道 53）通信状态」 → 大厅室内. */
function placeOf(label: string): string {
  return label.replace(/通信状态$/, '').replace(/（通道[^）]*）$/, '').trim();
}

function readingOn(devices: readonly PlantDevice[], key: string): { device: PlantDevice; reading: PlantReading } | null {
  for (const device of devices) {
    const reading = device.reading(key);
    if (reading) return { device, reading };
  }
  return null;
}

/** Every probe the site's acquisition modules report a status for, in channel order. */
export function findProbes(plant: Plant): Probe[] {
  const modules = plant.devices.filter((device) => device.category === 'ACQUISITION');
  const probes: Probe[] = [];
  for (const device of modules) {
    for (const status of device.readings) {
      const match = STATUS_KEY.exec(status.sourceKey);
      if (!match) continue;
      const channel = Number(match[1]);
      const temperature = readingOn(modules, `t${channel}`);
      const rssi = readingOn(modules, `rssi${channel}`)?.reading ?? null;
      const state: ProbeState = status.stale || status.display === '—' ? 'unknown'
        : status.display === 'ONLINE' ? 'online'
        : status.display === 'OFFLINE' ? 'offline'
        : 'unknown';
      probes.push({
        channel,
        name: placeOf(status.label) || temperature?.reading.label || `通道 ${channel}`,
        state,
        temperature: temperature?.reading ?? null,
        temperatureDeviceId: temperature?.device.deviceId ?? null,
        rssiDbm: state === 'online' && rssi?.numeric != null ? rssi.numeric : null,
      });
    }
  }
  return probes.sort((left, right) => left.channel - right.channel);
}

/** When each quiet probe last gave a good reading: an ISO instant, or null when not in the lookback. */
export type LastHeard = Readonly<Record<number, string | null>>;

interface AggregateBucket {
  readonly telemetryKey: string;
  readonly periodEnd: string;
  readonly quality: { readonly good: number };
}

/**
 * The end of the last hour each quiet probe read well, from the hourly history of its temperature:
 * an offline probe reports 0 of doubtful quality, so its last good hour is when it went quiet.
 */
export async function loadLastHeard(
  client: Pick<Gateway, 'post'>,
  site: { readonly timezone: string },
  probes: readonly Probe[],
  now: Date,
): Promise<LastHeard> {
  const quiet = probes.filter((probe) => probe.state !== 'online' && probe.temperatureDeviceId !== null);
  const byDevice = new Map<string, Probe[]>();
  for (const probe of quiet) byDevice.set(probe.temperatureDeviceId!, [...(byDevice.get(probe.temperatureDeviceId!) ?? []), probe]);
  const result: Record<number, string | null> = {};
  // On the hour, so the history is read from its 15-minute rollups rather than every sample.
  const from = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - LOOKBACK_DAYS * 24 * HOUR_MS);
  await Promise.all([...byDevice].map(async ([deviceId, group]) => {
    const response = await client.post<{ buckets: readonly AggregateBucket[] }>('/api/v1/telemetry/device-series:aggregate', {
      deviceId,
      keys: group.map((probe) => `t${probe.channel}`),
      from: from.toISOString(),
      to: now.toISOString(),
      granularity: 'HOUR',
      timezone: site.timezone,
      qualityPolicy: 'USABLE',
    });
    for (const probe of group) {
      const key = `t${probe.channel}`;
      let last: string | null = null;
      for (const bucket of response.buckets) {
        if (bucket.telemetryKey !== key || bucket.quality.good <= 0) continue;
        if (last === null || Date.parse(bucket.periodEnd) > Date.parse(last)) last = bucket.periodEnd;
      }
      result[probe.channel] = last;
    }
  }));
  return result;
}

/** How long a probe has been quiet, in the coarsest unit that still says something. */
function quietFor(lastHeard: string | null | undefined, now: Date): string {
  if (lastHeard === undefined) return '离线';
  if (lastHeard === null) return `离线超过 ${LOOKBACK_DAYS} 天`;
  const hours = Math.floor((now.getTime() - Date.parse(lastHeard)) / HOUR_MS);
  if (hours < 1) return '刚离线';
  if (hours < 48) return `离线 ${hours} 小时`;
  return `离线 ${Math.floor(hours / 24)} 天`;
}

export interface ProbeRow {
  readonly channel: number;
  readonly name: string;
  readonly detail: string;
  readonly value: string;
  readonly unit: string;
  readonly weak: boolean;
}

export interface ProbesView {
  readonly total: number;
  readonly onlineCount: number;
  readonly quiet: readonly ProbeRow[];
  readonly online: readonly ProbeRow[];
}

/** The 探头 segment: the quiet ones first, the one that dropped most recently on top. */
export function presentProbes(probes: readonly Probe[], lastHeard: LastHeard, now: Date): ProbesView {
  const quietProbes = probes.filter((probe) => probe.state !== 'online');
  const heardAt = (probe: Probe) => {
    const at = lastHeard[probe.channel];
    return at ? Date.parse(at) : Number.NEGATIVE_INFINITY;
  };
  const quiet = [...quietProbes]
    .sort((left, right) => heardAt(right) - heardAt(left) || left.channel - right.channel)
    .map((probe) => ({
      channel: probe.channel,
      name: probe.name,
      detail: `通道 ${probe.channel} · ${probe.state === 'unknown' ? '状态读不到' : quietFor(lastHeard[probe.channel], now)}`,
      value: '',
      unit: '',
      weak: false,
    }));
  const online = probes.filter((probe) => probe.state === 'online').map((probe) => {
    const weak = probe.rssiDbm !== null && probe.rssiDbm < WEAK_SIGNAL_DBM;
    const reading = probe.temperature;
    const shown = reading !== null && reading.numeric !== null && (reading.current || reading.lowConfidence);
    return {
      channel: probe.channel,
      name: probe.name,
      detail: weak ? `通道 ${probe.channel} · 信号弱 ${grouped(probe.rssiDbm!, 0).replace('-', '−')} dBm` : `通道 ${probe.channel}`,
      value: shown ? grouped(reading.numeric!, 1) : '—',
      unit: shown ? reading.unit ?? '' : '',
      weak,
    };
  });
  return { total: probes.length, onlineCount: online.length, quiet, online };
}
