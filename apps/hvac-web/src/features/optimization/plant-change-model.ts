import type { EquipmentKind, EquipmentStatus } from '../../components/hvac/equipment-symbol-model.ts';
import type { PlantCategory } from '../../domain/plantTopology.ts';
import { formatDecimal } from '../../lib/operator-format.ts';
import { plantEquipmentStatus } from '../operations/realtime/process-flow-model.ts';
import type { PlantUnit } from '../operations/realtime/plant-model.ts';
import { auxiliaryLoopAssetType, formatAuxiliaryTargetValue, type OptimizationAuxiliaryTarget } from './optimization-recommendation-model.ts';
import type { StagingCard } from './staging-model.ts';

// A recommendation is a change to the plant's operating point: stop this machine, set the supply
// temperature to that, run these pumps at this frequency. The page draws the plant with those changes
// marked, and puts every saving on one scale (kW of plant power) so the order to act in is plain.

const GROUPS: readonly { readonly category: PlantCategory; readonly title: string; readonly kind: EquipmentKind }[] = [
  { category: 'CHILLER', title: '冷机', kind: 'chiller' },
  { category: 'CHILLED_WATER_PUMP', title: '冷冻泵', kind: 'chilled-water-pump' },
  { category: 'COOLING_WATER_PUMP', title: '冷却泵', kind: 'condenser-pump' },
  { category: 'COOLING_TOWER', title: '冷却塔', kind: 'cooling-tower' },
];

const AUXILIARY_CHANGE_LABEL: Readonly<Record<string, string>> = {
  SET_FREQUENCY: '频率',
  SET_FAN_SPEED: '风机转速',
};

export interface ChangeTile {
  readonly deviceId: string;
  readonly name: string;
  readonly status: EquipmentStatus;
  /** A stop recommendation names this machine. */
  readonly stop: boolean;
}

export interface ChangeGroup {
  readonly category: PlantCategory;
  readonly title: string;
  readonly kind: EquipmentKind;
  readonly tiles: readonly ChangeTile[];
  /** The loop-wide setting the recommendation changes, e.g. "频率 → 38.5 Hz". */
  readonly setting: string | null;
}

export interface PlantChangeInput {
  readonly units: readonly PlantUnit[];
  readonly lockedAssetIds: ReadonlySet<string>;
  /** Devices with a command still on its way, drawn with the pending overlay. */
  readonly pendingDeviceIds: ReadonlySet<string>;
  readonly stops: readonly StagingCard[];
  readonly auxiliary: readonly OptimizationAuxiliaryTarget[];
  /** The supply-temperature change and its daily saving, when the recommendation changes it. */
  readonly supply: { readonly dailySavingKWh: number } | null;
  /** The plant meter now, or the staging evaluation's reading when the meter cannot be read. */
  readonly plantPowerKW: number | null;
}

export interface PlantChangeView {
  readonly groups: readonly ChangeGroup[];
  readonly changeCount: number;
  readonly stopKW: number;
  /** The daily supply-temperature saving spread over 24 hours: an average, labelled as such. */
  readonly supplyKW: number | null;
  readonly savingKW: number;
  readonly nowKW: number | null;
  readonly afterKW: number | null;
}

export function plantChangeView(input: PlantChangeInput): PlantChangeView {
  const stopAssets = new Set(input.stops.map((stop) => stop.assetId));
  const groups = GROUPS.map(({ category, title, kind }) => {
    const auxiliary = input.auxiliary.find((aux) => auxiliaryLoopAssetType(aux.loopKey) === category);
    const tiles = input.units
      .filter((unit) => unit.category === category)
      .map((unit) => {
        const locked = unit.assetId !== null && input.lockedAssetIds.has(unit.assetId);
        const base = plantEquipmentStatus(unit, locked);
        const pending = unit.deviceIds.some((deviceId) => input.pendingDeviceIds.has(deviceId));
        return {
          deviceId: unit.deviceId,
          name: unit.name,
          status: { state: base.state, commanding: pending },
          stop: unit.assetId !== null && stopAssets.has(unit.assetId),
        };
      });
    const setting = auxiliary
      ? `${AUXILIARY_CHANGE_LABEL[auxiliary.capability] ?? '设定'} → ${formatAuxiliaryTargetValue(auxiliary.targetValue, auxiliary.unit)}`
      : null;
    return { category, title, kind, tiles, setting };
  }).filter((group) => group.tiles.length > 0 || group.setting !== null);

  const stopKW = input.stops.reduce((sum, stop) => sum + stop.savingKW, 0);
  const supplyKW = input.supply && input.supply.dailySavingKWh > 0 ? input.supply.dailySavingKWh / 24 : null;
  const savingKW = stopKW + (supplyKW ?? 0);
  const changeCount = input.stops.length + input.auxiliary.length + (input.supply ? 1 : 0);
  const nowKW = input.plantPowerKW;
  return {
    groups,
    changeCount,
    stopKW,
    supplyKW,
    savingKW,
    nowKW,
    afterKW: nowKW !== null && savingKW > 0 ? Math.max(0, nowKW - savingKW) : null,
  };
}

/** Plant power to the precision a decision needs: whole kW from 10 up, one decimal below. */
export function formatKW(value: number): string {
  return formatDecimal(value, Math.abs(value) >= 10 ? 0 : 1);
}

/** Which of the two recommendation cards leads the column: the one that lowers plant power more. */
export function stopsLead(view: Pick<PlantChangeView, 'stopKW' | 'supplyKW'>): boolean {
  return view.stopKW > (view.supplyKW ?? 0);
}
