import { memo } from 'react';
import { Panel, PanelHeader } from '@/blocks/panel';
import { cn } from '@/lib/utils';
import { deviceStatus, ReadingValue } from '../device-presentation';
import type { ParallelBranch, PlantDevice, PlantReading, PlantView } from '../plant-model';

const BRANCH_DEVICE_KEYS: readonly string[] = [
  'chiller.leaving_chilled_water_temperature',
  'chiller.compressor_load',
  'chiller.power',
  'chwp.frequency',
  'cwp.frequency',
  'vfd.frequency_feedback',
  'chwp.flow_rate',
  'cwp.flow_rate',
  'chwp.power',
  'cwp.power',
  'cooling_tower.fan_speed',
  'cooling_tower.leaving_water_temperature',
  'valve.open_state',
  'valve.position_feedback',
  'dp_sensor.differential_pressure',
  'header.differential_pressure',
  'branch.flow_rate',
  'btu_meter.flow_rate',
  'hvac_meter.active_power',
];

function branchDeviceReadings(device: PlantDevice): readonly PlantReading[] {
  const picked: PlantReading[] = [];
  for (const key of BRANCH_DEVICE_KEYS) {
    const reading = device.reading(key);
    if (reading) picked.push(reading);
    if (picked.length >= 3) break;
  }
  return picked;
}

function branchDeviceBadge(device: PlantDevice): { readonly toneClass: string; readonly label: string } {
  const valveState = device.reading('valve.open_state');
  if (valveState && valveState.state === 'PRESENT' && device.connection !== 'OFFLINE') {
    const open = valveState.display === '全开';
    return {
      toneClass: open ? 'bg-success-soft text-success-text' : 'bg-muted text-muted-foreground',
      label: valveState.display,
    };
  }
  const status = deviceStatus(device);
  const toneClass = status.tone === 'running' || status.tone === 'success'
    ? 'bg-success-soft text-success-text'
    : status.tone === 'alarm'
      ? 'bg-destructive-soft text-destructive-text'
      : 'bg-muted text-muted-foreground';
  return { toneClass, label: status.label };
}

function ParallelBranchCard({ branch, onInspect }: { readonly branch: ParallelBranch; readonly onInspect: (deviceId: string) => void }) {
  const summary = branch.equipmentCount > 0
    ? `${branch.runningCount} / ${branch.equipmentCount} 台运行`
    : `${branch.devices.length} 台设备`;
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-divider bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold">{`支路 ${branch.branchCode}`}</span>
          <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-secondary-foreground">{branch.loopLabel}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {branch.hasAlert ? <span className="rounded-sm bg-warning-soft px-1.5 py-0.5 text-micro font-medium text-warning-text">需关注</span> : null}
          <span>{summary}</span>
        </div>
      </div>
      <div className="flex flex-col divide-y divide-divider">
        {branch.devices.map((device) => {
          const badge = branchDeviceBadge(device);
          const readings = branchDeviceReadings(device);
          return (
            <button
              key={device.unitId}
              type="button"
              onClick={() => onInspect(device.deviceId)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-2 text-left transition-colors outline-none first:pt-1 last:pb-1 hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring-soft"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-medium">{device.name}</span>
                <span className={cn('shrink-0 rounded-sm px-1.5 py-0.5 text-micro font-medium', badge.toneClass)}>{badge.label}</span>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-0.5 text-xs">
                {readings.length === 0 ? <span className="text-muted-foreground">—</span> : readings.map((reading) => (
                  <span key={reading.label} className="whitespace-nowrap">
                    <span className="text-muted-foreground">{reading.label} </span>
                    <ReadingValue reading={reading} />
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Branches piped in parallel on one loop, each with its machines and valves, for sites that have them. */
export const ParallelBranchesPanel = memo(function ParallelBranchesPanel({ plant, onInspect }: { readonly plant: PlantView; readonly onInspect: (deviceId: string) => void }) {
  if (plant.branches.length === 0) return null;
  return (
    <Panel role="region" aria-label="水力并联支路">
      <PanelHeader title="水力并联支路" action={<span className="text-xs text-muted-foreground tabular-nums">{plant.branches.length} 条支路</span>} />
      <div className="grid grid-cols-1 gap-3 p-4 @4xl/main:grid-cols-2">
        {plant.branches.map((branch) => (
          <ParallelBranchCard key={branch.key} branch={branch} onInspect={onInspect} />
        ))}
      </div>
    </Panel>
  );
});
