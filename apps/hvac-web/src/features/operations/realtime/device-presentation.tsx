import { PageMeta } from '@/blocks/page-header';
import { Fan, Gauge, Snowflake, Thermometer, ThermometerSun, Waves } from 'lucide-react';
import type { StatusTone } from '@/components/status-badge';
import { MetricValue } from '@/blocks/metric-card';
import { formatDecimal, getDateTimeFormatter } from '@/lib/operator-format';
import { cn } from '@/lib/utils';
import { LOW_CONFIDENCE_LABEL, type PlantCategory, type PlantDevice, type PlantReading } from './plant-model';
import type { PlantLiveMode } from './use-realtime-plant';

// How plant equipment is presented wherever operators look at it: the realtime plant
// view and the equipment ledger.

// Key observations per equipment role, in display order. A device shows the ones it has.
export const KEY_READINGS: Readonly<Record<PlantCategory, readonly string[]>> = {
  CHILLER: [
    'chiller.compressor_load',
    'chiller.leaving_chilled_water_temperature',
    'chiller.chilled_water_temperature_setpoint',
    'chiller.cop',
  ],
  CHILLED_WATER_PUMP: ['chwp.frequency', 'chwp.flow_rate'],
  COOLING_WATER_PUMP: ['cwp.frequency', 'cwp.flow_rate'],
  COOLING_TOWER: ['cooling_tower.fan_speed', 'cooling_tower.leaving_water_temperature', 'cooling_tower.approach_temperature'],
  METER: [
    'hvac_meter.active_power',
    'hvac_meter.power_factor',
    'btu_meter.instant_cooling_capacity',
    'btu_meter.temperature_difference',
    'btu_meter.flow_rate',
  ],
  WEATHER: ['weather.ambient_dry_bulb_temperature', 'weather.ambient_wet_bulb_temperature', 'weather.relative_humidity'],
  ZONE: ['zone.temperature', 'zone.banquet_temperature'],
  ACQUISITION: [],
  OTHER: [],
};

export const POWER_KEY: Partial<Record<PlantCategory, string>> = {
  CHILLER: 'chiller.power',
  CHILLED_WATER_PUMP: 'chwp.power',
  COOLING_WATER_PUMP: 'cwp.power',
  COOLING_TOWER: 'cooling_tower.power',
};

export const CATEGORY_ICONS: Partial<Record<PlantCategory, typeof Snowflake>> = {
  CHILLER: Snowflake,
  CHILLED_WATER_PUMP: Waves,
  COOLING_WATER_PUMP: Waves,
  COOLING_TOWER: Fan,
  METER: Gauge,
  WEATHER: ThermometerSun,
  ZONE: Thermometer,
};

export function deviceStatus(device: PlantDevice): { tone: StatusTone; label: string } {
  if (device.connection === 'OFFLINE') return { tone: 'offline', label: '离线' };
  if (device.connection === 'SLEEPING') return { tone: 'neutral', label: '休眠中' };
  if (device.runState === 'FAULT') return { tone: 'alarm', label: device.faultCode ? `故障 ${device.faultCode}` : '故障' };
  if (device.runState === 'RUNNING') return { tone: 'running', label: '运行' };
  if (device.runState === 'STOPPED') return { tone: 'neutral', label: '停机' };
  if (device.connection === 'ONLINE') return { tone: 'success', label: '在线' };
  return { tone: 'neutral', label: '状态未知' };
}

export function formatClock(value: string | null, timezone: string): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '—';
  return getDateTimeFormatter('zh-CN', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

export function LiveIndicator({ mode }: { readonly mode: PlantLiveMode }) {
  const presentation = {
    live: { dot: 'live', label: '实时推送' },
    connecting: { dot: 'warning', label: '正在连接推送' },
    polling: { dot: 'idle', label: '每 30 秒刷新' },
  } as const;
  return <PageMeta dot={presentation[mode].dot}>{presentation[mode].label}</PageMeta>;
}

/** Marks a measured value whose uncertainty is wide: shown as a number, left out of automated figures. */
export function LowConfidenceBadge({ className }: { readonly className?: string }) {
  return (
    <span
      className={cn('ml-1 inline-flex items-center rounded-sm bg-warning-soft px-1 text-[10px] leading-4 font-medium text-warning-text', className)}
      title="温差相对探头误差偏小，读数照常显示，但不计入能效均值、故障诊断和节能验证"
    >
      {LOW_CONFIDENCE_LABEL}
    </span>
  );
}

export function ReadingValue({ reading, className }: { readonly reading: PlantReading | null; readonly className?: string }) {
  if (!reading || reading.state !== 'PRESENT') return <span className={cn('text-muted-foreground', className)}>—</span>;
  const dimmed = !reading.current && !reading.lowConfidence;
  return (
    <span className={cn('tabular-nums', dimmed && 'text-muted-foreground', className)} title={dimmed ? '数据过期或不可靠' : undefined}>
      {reading.display}
      {reading.unit ? <span className="ml-0.5 text-xs font-normal text-muted-foreground">{reading.unit}</span> : null}
      {reading.lowConfidence ? <LowConfidenceBadge /> : null}
    </span>
  );
}

export function KeyReadings({ device }: { readonly device: PlantDevice }) {
  const readings = KEY_READINGS[device.category]
    .map((key) => device.reading(key))
    .filter((reading): reading is PlantReading => Boolean(reading));
  if (readings.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-0.5">
      {readings.map((reading) => (
        <span key={reading.label} className="whitespace-nowrap">
          <span className="text-muted-foreground">{reading.label} </span>
          <ReadingValue reading={reading} />
        </span>
      ))}
    </span>
  );
}

/**
 * A plant reading as a figure, sized by its container; a stale or degraded value is dimmed, never shown as
 * current. Without `digits` it prints the reading as the point reports it, with the point's own unit.
 */
export function ReadingMetric({ reading, digits, unit }: { readonly reading: PlantReading | null; readonly digits?: number; readonly unit?: string }) {
  const present = reading && reading.state === 'PRESENT' && (digits === undefined || reading.numeric !== null) ? reading : null;
  const value = present ? (digits === undefined ? present.display : formatDecimal(present.numeric!, digits)) : null;
  return (
    <>
      <MetricValue value={value} unit={unit ?? present?.unit ?? undefined} stale={present ? !present.current && !present.lowConfidence : false} />
      {present?.lowConfidence ? <LowConfidenceBadge /> : null}
    </>
  );
}
