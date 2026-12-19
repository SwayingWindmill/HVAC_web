import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  OnboardingAssetRelationship,
  OnboardingNameplate,
  OnboardingQualityProfile,
  OnboardingRunningExpect,
  OnboardingSiteBuildingFloor,
  OnboardingSiteBuildingPlan,
} from '../site-onboarding.mjs';

export type ArchetypeMeterTopology = 'sum-of-sub-meters' | 'dedicated-main-meter' | 'feeder-combined-aux';
export type ArchetypeTopologyKind = 'legacy-parallel-relay' | 'standard-vfd-isolated';
export type PointOverrideEntry = Readonly<Record<string, unknown>> & { readonly omit?: boolean };
export type PointOverrideMap = Readonly<Record<string, PointOverrideEntry>>;
export type StringMap = Readonly<Record<string, string>>;
export type RecordMap = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface PlantArchetypeEntry {
  readonly archetypeKey: string;
  readonly archetypeKind: 'PLANT';
  readonly version: string;
  readonly description: string;
  readonly topology: {
    readonly kind: ArchetypeTopologyKind;
    readonly isolationValves: boolean;
    readonly sharedHeader: boolean;
    readonly chilledWaterLoopCode: string;
    readonly chilledWaterLoopName: string;
    readonly controlMode: string;
  };
  readonly defaults: {
    readonly tenantId: string;
    readonly timezone: string;
    readonly space: { readonly code: string; readonly name: string; readonly type: string };
    readonly meterSampleSeconds: number;
    readonly chillerControllerSampleSeconds: number;
    readonly ioSampleSeconds: number;
    readonly defaultChillerStartKw: number;
    readonly defaultChillerStopKw: number;
    readonly pumpMirrorThresholdM3h: number;
    readonly minPlantPowerKw: number;
    readonly specificHeatFactor: number;
    readonly lowDeltaT: {
      readonly cron: string;
      readonly enabled: boolean;
      readonly minimumDeltaTC: number;
      readonly windowMinutes: number;
      readonly note: string;
    };
    readonly tariff: {
      readonly code: string;
      readonly name: string;
      readonly rates: Readonly<Record<string, { readonly energyRatePerKWh: number }>>;
      readonly slices: ReadonlyArray<readonly [string, number, number]>;
    };
  };
  readonly deviceTemplates: StringMap;
  readonly qualityProfiles: RecordMap;
  readonly physicsChecks: {
    readonly powerNameplate: { readonly enabled: boolean; readonly aboveRatedFraction: number };
    readonly copCarnot: {
      readonly enabled: boolean;
      readonly carnotFraction: number;
      readonly stabilizeSeconds: number;
    };
    readonly chwDirection: { readonly enabled: boolean; readonly epsilonK: number; readonly stabilizeSeconds: number };
    readonly cwDirection: { readonly enabled: boolean; readonly epsilonK: number; readonly stabilizeSeconds: number };
    readonly pumpWithoutChiller: { readonly enabled: boolean; readonly durationSeconds: number };
  };
  readonly measurement: {
    readonly temperatureAccuracyK: number;
    readonly flowAccuracyFraction: number;
    readonly powerAccuracyFraction: number;
    readonly propertyFraction: number;
    readonly lowConfidenceRelative: number;
  };
  readonly alarmRulesDefaults: {
    readonly readingGaps: {
      readonly title: string;
      readonly summary: string;
      readonly severity: string;
      readonly ageSeconds: number;
    };
    readonly dataQuality: Readonly<Record<string, unknown>>;
    readonly deviceUntrusted: Readonly<Record<string, unknown>>;
    readonly supplyHighC: number;
    readonly supplyClearC: number;
  };
  readonly releaseReferences: StringMap;
}

export interface SiteArchetypeCounts {
  readonly chillers: number;
  readonly chwp: number;
  readonly cwp: number;
  readonly towers: number;
}

export interface SiteArchetypeUnitBinding {
  readonly unitId: number;
  readonly code?: string;
  readonly name?: string;
  readonly powerRegisterAddr?: number;
  readonly energyRegisterAddr?: number;
  readonly ratedPowerKw?: number;
  readonly ratedCapacityKw?: number;
  readonly feederAuxiliaryPowerKw?: number;
  readonly nameplate?: string | OnboardingNameplate;
  readonly chwLeavingChannel?: number;
  readonly cwLeavingChannel?: number;
  readonly cwEnteringChannel?: number;
  readonly pointOverrides?: PointOverrideMap;
}

export interface SiteArchetypeWirelessProbe {
  readonly code?: string;
  readonly channel: number;
  readonly name: string;
  readonly semanticRole?: string;
  readonly qualityProfile?: string;
  readonly status?: 'ACTIVE' | 'INACTIVE';
}

export interface SiteArchetypeDeclaration {
  readonly key: string;
  readonly prefix: string;
  readonly counts: SiteArchetypeCounts;
  readonly unitBindings: readonly SiteArchetypeUnitBinding[];
  readonly meterTopology: ArchetypeMeterTopology;
  readonly wirelessProbes?: readonly SiteArchetypeWirelessProbe[];
  readonly headerChannels?: {
    readonly supply?: number;
    readonly return?: number;
    readonly cwEntering?: number;
    readonly outdoor?: number;
  };
  readonly building?: { readonly floors?: number; readonly width?: number; readonly depth?: number };
  readonly nameplateCatalog?: Readonly<Record<string, OnboardingNameplate>>;
  readonly extraAssets?: readonly Record<string, unknown>[];
  readonly extraDevices?: readonly Record<string, unknown>[];
  readonly extraRelationships?: readonly OnboardingAssetRelationship[];
  readonly pointOverrides?: Readonly<Record<string, PointOverrideMap>>;
  readonly qualityProfileOverrides?: RecordMap;
}

export interface ArchetypeScaffoldOptions {
  readonly archetype: string;
  readonly code: string;
  readonly name: string;
  readonly prefix: string;
  readonly tenantId?: string;
  readonly timezone?: string;
  readonly chillers?: number;
  readonly chwp?: number;
  readonly cwp?: number;
  readonly towers?: number;
  readonly floors?: number;
  readonly width?: number;
  readonly depth?: number;
  readonly meterTopology?: ArchetypeMeterTopology;
}

export interface ParsedHeaderChannels {
  readonly supply: number;
  readonly return: number;
  readonly cwEntering: number;
  readonly outdoor: number;
}

export interface ParsedSiteArchetypeManifest {
  readonly siteCode: string;
  readonly siteName: string;
  readonly tenantId?: string;
  readonly timezone?: string;
  readonly alarmRules?: string;
  readonly archetype: {
    readonly key: string;
    readonly prefix: string;
    readonly counts: SiteArchetypeCounts;
    readonly unitBindings: readonly SiteArchetypeUnitBinding[];
    readonly meterTopology: ArchetypeMeterTopology;
    readonly wirelessProbes: readonly SiteArchetypeWirelessProbe[];
    readonly headerChannels: ParsedHeaderChannels;
    readonly building: { readonly floors: number; readonly width: number; readonly depth: number };
    readonly nameplateCatalog: Record<string, Record<string, unknown>>;
    readonly extraAssets: readonly Record<string, unknown>[];
    readonly extraDevices: readonly Record<string, unknown>[];
    readonly extraRelationships: readonly OnboardingAssetRelationship[];
    readonly pointOverrides: Readonly<Record<string, PointOverrideMap>>;
    readonly qualityProfileOverrides: Record<string, Record<string, unknown>>;
  };
}

export const DEFAULT_HEADER_CHANNELS: ParsedHeaderChannels = {
  supply: 18,
  return: 19,
  cwEntering: 17,
  outdoor: 20,
};

export const DEFAULT_BUILDING = {
  floors: 2,
  width: 24,
  depth: 16,
} as const;

export const UNIT_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;

const DEFAULT_ARCHETYPE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../deploy/templates/archetypes');
const catalogCache = new Map<string, ReadonlyMap<string, PlantArchetypeEntry>>();

const METER_TOPOLOGIES = new Set<string>([
  'sum-of-sub-meters',
  'dedicated-main-meter',
  'feeder-combined-aux',
]);

const ROOM_KINDS = new Set<string>([
  'hall',
  'private',
  'smallPrivate',
  'kitchen',
  'plantRoom',
  'service',
  'corridor',
  'core',
  'shaft',
]);

const QUALITY_NUMERIC_FIELDS = [
  'accuracyK',
  'accuracyFraction',
  'maxStep',
  'maxStepWindowSeconds',
  'staleAfterSeconds',
  'flatlineSeconds',
  'flatlineRunningSeconds',
  'flatlineStabilizeSeconds',
] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isArchetypeMeterTopology(value: unknown): value is ArchetypeMeterTopology {
  return value === 'sum-of-sub-meters' || value === 'dedicated-main-meter' || value === 'feeder-combined-aux';
}

export function hasArchetypeKey(value: unknown): value is Record<string, unknown> & { archetype: unknown } {
  return isRecord(value) && Object.hasOwn(value, 'archetype') && value.archetype !== undefined;
}

function isRoomKind(value: string): value is OnboardingSiteBuildingFloor['rooms'][number]['kind'] {
  return ROOM_KINDS.has(value);
}

function isPointTuple2(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}

function requireRecord(container: Record<string, unknown>, key: string, context: string): Record<string, unknown> {
  const value = container[key];
  if (!isRecord(value)) {
    throw new Error(`${context}.${key} must be an object`);
  }
  return value;
}

function requireNonEmptyString(container: Record<string, unknown>, key: string, context: string): string {
  const value = container[key];
  if (!isNonEmptyString(value)) {
    throw new Error(`${context}.${key} must be a non-empty string`);
  }
  return value;
}

function requireString(container: Record<string, unknown>, key: string, context: string): string {
  const value = container[key];
  if (!isString(value)) {
    throw new Error(`${context}.${key} must be a string`);
  }
  return value;
}

function requireBoolean(container: Record<string, unknown>, key: string, context: string): boolean {
  const value = container[key];
  if (typeof value !== 'boolean') {
    throw new Error(`${context}.${key} must be a boolean`);
  }
  return value;
}

function requireFiniteNumber(container: Record<string, unknown>, key: string, context: string): number {
  const value = container[key];
  if (!isFiniteNumber(value)) {
    throw new Error(`${context}.${key} must be a finite number`);
  }
  return value;
}

function requirePositiveNumber(container: Record<string, unknown>, key: string, context: string): number {
  const value = container[key];
  if (!isPositiveNumber(value)) {
    throw new Error(`${context}.${key} must be a positive number`);
  }
  return value;
}

function requireStringMap(value: unknown, context: string): Record<string, string> {
  if (!isRecord(value)) {
    throw new Error(`${context} must be an object mapping keys to strings`);
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isString(entry)) {
      throw new Error(`${context}.${key} must be a string`);
    }
    result[key] = entry;
  }
  return result;
}

function requireRecordMap(value: unknown, context: string): Record<string, Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new Error(`${context} must be an object mapping keys to objects`);
  }
  const result: Record<string, Record<string, unknown>> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      throw new Error(`${context}.${key} must be an object`);
    }
    result[key] = structuredClone(entry);
  }
  return result;
}

function toRecordMap(value: unknown): Record<string, Record<string, unknown>> {
  if (!isRecord(value)) return {};
  const result: Record<string, Record<string, unknown>> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (isRecord(entry)) {
      result[key] = structuredClone(entry);
    }
  }
  return result;
}

function toOverrideEntry(raw: Record<string, unknown>): PointOverrideEntry {
  const cloned = structuredClone(raw);
  if (typeof cloned.omit === 'boolean') {
    return { ...cloned, omit: cloned.omit };
  }
  delete cloned.omit;
  return cloned;
}

function toOverrideMap(value: unknown): PointOverrideMap {
  if (!isRecord(value)) return {};
  const result: Record<string, PointOverrideEntry> = {};
  for (const [pointCode, rawEntry] of Object.entries(value)) {
    if (isRecord(rawEntry)) {
      result[pointCode] = toOverrideEntry(rawEntry);
    }
  }
  return result;
}

/** Shallow-merge two per-point override maps so extra keys extend rather than wipe base fields. */
export function mergePointOverrides(
  base: PointOverrideMap | undefined,
  extra: PointOverrideMap | undefined,
): PointOverrideMap {
  if (!base && !extra) return {};
  const merged: Record<string, PointOverrideEntry> = {};
  for (const [pointCode, entry] of Object.entries(base ?? {})) {
    merged[pointCode] = toOverrideEntry(entry);
  }
  for (const [pointCode, entry] of Object.entries(extra ?? {})) {
    const combined: Record<string, unknown> = {
      ...(merged[pointCode] ? structuredClone(merged[pointCode]) : {}),
      ...structuredClone(entry),
    };
    merged[pointCode] = toOverrideEntry(combined);
  }
  return merged;
}

export function toQualityProfile(
  raw: Record<string, unknown>,
  fallbackRunning?: OnboardingRunningExpect[],
  fallbackInputs?: Array<{ device: string; point: string }>,
): OnboardingQualityProfile {
  const profile: OnboardingQualityProfile = {};
  for (const field of QUALITY_NUMERIC_FIELDS) {
    const value = raw[field];
    if (isFiniteNumber(value)) {
      profile[field] = value;
    }
  }
  if (isRecord(raw.range) && isFiniteNumber(raw.range.min) && isFiniteNumber(raw.range.max)) {
    profile.range = { min: raw.range.min, max: raw.range.max };
  }
  if (Array.isArray(raw.sentinels)) {
    profile.sentinels = raw.sentinels.filter(isFiniteNumber);
  }
  const running = Array.isArray(raw.running)
    ? raw.running
      .filter(isRecord)
      .filter((item) => isString(item.device) && isString(item.point))
      .map((item) => ({
        device: String(item.device),
        point: String(item.point),
        ...(isString(item.equals) ? { equals: item.equals } : {}),
      }))
    : fallbackRunning;
  const inputs = Array.isArray(raw.inputs)
    ? raw.inputs
      .filter(isRecord)
      .filter((item) => isString(item.device) && isString(item.point))
      .map((item) => ({ device: String(item.device), point: String(item.point) }))
    : fallbackInputs;
  if (running) profile.running = running;
  if (inputs) profile.inputs = inputs;
  return profile;
}

function parseTariff(
  rawTariff: Record<string, unknown>,
  context: string,
): PlantArchetypeEntry['defaults']['tariff'] {
  const rawRates = requireRecord(rawTariff, 'rates', context);
  const rates: Record<string, { energyRatePerKWh: number }> = {};
  for (const [tier, entry] of Object.entries(rawRates)) {
    if (!isRecord(entry) || !isFiniteNumber(entry.energyRatePerKWh)) {
      throw new Error(`${context}.rates.${tier} must contain finite energyRatePerKWh`);
    }
    rates[tier] = { energyRatePerKWh: entry.energyRatePerKWh };
  }
  const rawSlices = rawTariff.slices;
  if (!Array.isArray(rawSlices)) {
    throw new Error(`${context}.slices must be an array`);
  }
  const slices: Array<readonly [string, number, number]> = [];
  for (const [index, slice] of rawSlices.entries()) {
    if (
      !Array.isArray(slice)
      || slice.length !== 3
      || !isNonEmptyString(slice[0])
      || !isFiniteNumber(slice[1])
      || !isFiniteNumber(slice[2])
    ) {
      throw new Error(`${context}.slices[${index}] must be [tier, startMinute, endMinute]`);
    }
    slices.push([slice[0], slice[1], slice[2]]);
  }
  return {
    code: requireNonEmptyString(rawTariff, 'code', context),
    name: requireNonEmptyString(rawTariff, 'name', context),
    rates,
    slices,
  };
}

function parsePhysicsChecks(
  rawPhysics: Record<string, unknown>,
  context: string,
): PlantArchetypeEntry['physicsChecks'] {
  const powerRaw = requireRecord(rawPhysics, 'powerNameplate', context);
  const copRaw = requireRecord(rawPhysics, 'copCarnot', context);
  const chwRaw = requireRecord(rawPhysics, 'chwDirection', context);
  const cwRaw = requireRecord(rawPhysics, 'cwDirection', context);
  const pumpRaw = requireRecord(rawPhysics, 'pumpWithoutChiller', context);
  return {
    powerNameplate: {
      enabled: requireBoolean(powerRaw, 'enabled', `${context}.powerNameplate`),
      aboveRatedFraction: requireFiniteNumber(powerRaw, 'aboveRatedFraction', `${context}.powerNameplate`),
    },
    copCarnot: {
      enabled: requireBoolean(copRaw, 'enabled', `${context}.copCarnot`),
      carnotFraction: requireFiniteNumber(copRaw, 'carnotFraction', `${context}.copCarnot`),
      stabilizeSeconds: requireFiniteNumber(copRaw, 'stabilizeSeconds', `${context}.copCarnot`),
    },
    chwDirection: {
      enabled: requireBoolean(chwRaw, 'enabled', `${context}.chwDirection`),
      epsilonK: requireFiniteNumber(chwRaw, 'epsilonK', `${context}.chwDirection`),
      stabilizeSeconds: requireFiniteNumber(chwRaw, 'stabilizeSeconds', `${context}.chwDirection`),
    },
    cwDirection: {
      enabled: requireBoolean(cwRaw, 'enabled', `${context}.cwDirection`),
      epsilonK: requireFiniteNumber(cwRaw, 'epsilonK', `${context}.cwDirection`),
      stabilizeSeconds: requireFiniteNumber(cwRaw, 'stabilizeSeconds', `${context}.cwDirection`),
    },
    pumpWithoutChiller: {
      enabled: requireBoolean(pumpRaw, 'enabled', `${context}.pumpWithoutChiller`),
      durationSeconds: requireFiniteNumber(pumpRaw, 'durationSeconds', `${context}.pumpWithoutChiller`),
    },
  };
}

function parseCatalogEntry(raw: unknown, file: string): PlantArchetypeEntry {
  if (!isRecord(raw) || raw.archetypeKind !== 'PLANT' || !isNonEmptyString(raw.archetypeKey)) {
    throw new Error(`invalid plant archetype file ${file}: missing archetypeKind 'PLANT' or archetypeKey`);
  }
  const context = `archetype ${raw.archetypeKey} (${file})`;
  const topologyRaw = requireRecord(raw, 'topology', context);
  const topologyKind = topologyRaw.kind;
  if (topologyKind !== 'legacy-parallel-relay' && topologyKind !== 'standard-vfd-isolated') {
    throw new Error(`${context}.topology.kind must be legacy-parallel-relay or standard-vfd-isolated`);
  }
  const defaultsRaw = requireRecord(raw, 'defaults', context);
  const spaceRaw = requireRecord(defaultsRaw, 'space', `${context}.defaults`);
  const lowDeltaTRaw = requireRecord(defaultsRaw, 'lowDeltaT', `${context}.defaults`);
  const tariffRaw = requireRecord(defaultsRaw, 'tariff', `${context}.defaults`);
  const measurementRaw = requireRecord(raw, 'measurement', context);
  const alarmDefaultsRaw = requireRecord(raw, 'alarmRulesDefaults', context);
  const readingGapsRaw = requireRecord(alarmDefaultsRaw, 'readingGaps', `${context}.alarmRulesDefaults`);

  return {
    archetypeKey: raw.archetypeKey,
    archetypeKind: 'PLANT',
    version: requireNonEmptyString(raw, 'version', context),
    description: requireString(raw, 'description', context),
    topology: {
      kind: topologyKind,
      isolationValves: requireBoolean(topologyRaw, 'isolationValves', `${context}.topology`),
      sharedHeader: requireBoolean(topologyRaw, 'sharedHeader', `${context}.topology`),
      chilledWaterLoopCode: requireNonEmptyString(topologyRaw, 'chilledWaterLoopCode', `${context}.topology`),
      chilledWaterLoopName: requireNonEmptyString(topologyRaw, 'chilledWaterLoopName', `${context}.topology`),
      controlMode: requireString(topologyRaw, 'controlMode', `${context}.topology`),
    },
    defaults: {
      tenantId: requireNonEmptyString(defaultsRaw, 'tenantId', `${context}.defaults`),
      timezone: requireNonEmptyString(defaultsRaw, 'timezone', `${context}.defaults`),
      space: {
        code: requireNonEmptyString(spaceRaw, 'code', `${context}.defaults.space`),
        name: requireNonEmptyString(spaceRaw, 'name', `${context}.defaults.space`),
        type: requireNonEmptyString(spaceRaw, 'type', `${context}.defaults.space`),
      },
      meterSampleSeconds: requirePositiveNumber(defaultsRaw, 'meterSampleSeconds', `${context}.defaults`),
      chillerControllerSampleSeconds: requirePositiveNumber(
        defaultsRaw,
        'chillerControllerSampleSeconds',
        `${context}.defaults`,
      ),
      ioSampleSeconds: requirePositiveNumber(defaultsRaw, 'ioSampleSeconds', `${context}.defaults`),
      defaultChillerStartKw: requireFiniteNumber(defaultsRaw, 'defaultChillerStartKw', `${context}.defaults`),
      defaultChillerStopKw: requireFiniteNumber(defaultsRaw, 'defaultChillerStopKw', `${context}.defaults`),
      pumpMirrorThresholdM3h: requireFiniteNumber(defaultsRaw, 'pumpMirrorThresholdM3h', `${context}.defaults`),
      minPlantPowerKw: requireFiniteNumber(defaultsRaw, 'minPlantPowerKw', `${context}.defaults`),
      specificHeatFactor: requirePositiveNumber(defaultsRaw, 'specificHeatFactor', `${context}.defaults`),
      lowDeltaT: {
        cron: requireNonEmptyString(lowDeltaTRaw, 'cron', `${context}.defaults.lowDeltaT`),
        enabled: requireBoolean(lowDeltaTRaw, 'enabled', `${context}.defaults.lowDeltaT`),
        minimumDeltaTC: requireFiniteNumber(lowDeltaTRaw, 'minimumDeltaTC', `${context}.defaults.lowDeltaT`),
        windowMinutes: requirePositiveNumber(lowDeltaTRaw, 'windowMinutes', `${context}.defaults.lowDeltaT`),
        note: requireString(lowDeltaTRaw, 'note', `${context}.defaults.lowDeltaT`),
      },
      tariff: parseTariff(tariffRaw, `${context}.defaults.tariff`),
    },
    deviceTemplates: requireStringMap(raw.deviceTemplates, `${context}.deviceTemplates`),
    qualityProfiles: requireRecordMap(raw.qualityProfiles, `${context}.qualityProfiles`),
    physicsChecks: parsePhysicsChecks(requireRecord(raw, 'physicsChecks', context), `${context}.physicsChecks`),
    measurement: {
      temperatureAccuracyK: requireFiniteNumber(measurementRaw, 'temperatureAccuracyK', `${context}.measurement`),
      flowAccuracyFraction: requireFiniteNumber(measurementRaw, 'flowAccuracyFraction', `${context}.measurement`),
      powerAccuracyFraction: requireFiniteNumber(measurementRaw, 'powerAccuracyFraction', `${context}.measurement`),
      propertyFraction: requireFiniteNumber(measurementRaw, 'propertyFraction', `${context}.measurement`),
      lowConfidenceRelative: requireFiniteNumber(measurementRaw, 'lowConfidenceRelative', `${context}.measurement`),
    },
    alarmRulesDefaults: {
      readingGaps: {
        title: requireNonEmptyString(readingGapsRaw, 'title', `${context}.alarmRulesDefaults.readingGaps`),
        summary: requireNonEmptyString(readingGapsRaw, 'summary', `${context}.alarmRulesDefaults.readingGaps`),
        severity: requireNonEmptyString(readingGapsRaw, 'severity', `${context}.alarmRulesDefaults.readingGaps`),
        ageSeconds: requirePositiveNumber(readingGapsRaw, 'ageSeconds', `${context}.alarmRulesDefaults.readingGaps`),
      },
      dataQuality: structuredClone(requireRecord(alarmDefaultsRaw, 'dataQuality', `${context}.alarmRulesDefaults`)),
      deviceUntrusted: structuredClone(
        requireRecord(alarmDefaultsRaw, 'deviceUntrusted', `${context}.alarmRulesDefaults`),
      ),
      supplyHighC: requireFiniteNumber(alarmDefaultsRaw, 'supplyHighC', `${context}.alarmRulesDefaults`),
      supplyClearC: requireFiniteNumber(alarmDefaultsRaw, 'supplyClearC', `${context}.alarmRulesDefaults`),
    },
    releaseReferences: requireStringMap(raw.releaseReferences, `${context}.releaseReferences`),
  };
}

/** Load all declarative plant archetypes from deploy/templates/archetypes/*.json (cached per directory). */
export function loadPlantArchetypeCatalog(dir = DEFAULT_ARCHETYPE_DIR): ReadonlyMap<string, PlantArchetypeEntry> {
  const resolvedDir = resolve(dir);
  const cached = catalogCache.get(resolvedDir);
  if (cached) return cached;
  const entries = new Map<string, PlantArchetypeEntry>();
  if (existsSync(resolvedDir)) {
    const files = readdirSync(resolvedDir).filter((name) => name.endsWith('.json')).sort();
    for (const file of files) {
      const parsed: unknown = JSON.parse(readFileSync(join(resolvedDir, file), 'utf8'));
      const entry = parseCatalogEntry(parsed, file);
      if (entries.has(entry.archetypeKey)) {
        throw new Error(`duplicate plant archetype key ${entry.archetypeKey} in ${file}`);
      }
      entries.set(entry.archetypeKey, entry);
    }
  }
  catalogCache.set(resolvedDir, entries);
  return entries;
}

function hasRequiredNonEmptyStrings(value: unknown, keys: readonly string[]): boolean {
  return Array.isArray(value)
    && value.every((item) => isRecord(item) && keys.every((key) => isNonEmptyString(item[key])));
}

interface ChannelClaim {
  readonly source: string;
  readonly role: 'cwEntering' | 'unique';
}

function validateTemperatureChannels(
  archetype: Record<string, unknown>,
  problems: string[],
): void {
  const headerRaw = isRecord(archetype.headerChannels) ? archetype.headerChannels : {};
  const claims = new Map<number, ChannelClaim>();

  const claimChannel = (channel: number, source: string, role: ChannelClaim['role']): void => {
    const existing = claims.get(channel);
    if (!existing) {
      claims.set(channel, { source, role });
      return;
    }
    if (existing.role === 'cwEntering' && role === 'cwEntering') {
      return;
    }
    problems.push(`${source} duplicates channel ${channel} already used by ${existing.source}`);
  };

  const resolveHeaderChannel = (
    field: keyof ParsedHeaderChannels,
    defaultValue: number,
    role: ChannelClaim['role'],
  ): number | null => {
    const rawValue = headerRaw[field];
    if (rawValue == null) {
      claimChannel(defaultValue, `archetype.headerChannels.${field} (default)`, role);
      return defaultValue;
    }
    if (!isIntInRange(rawValue, 1, 128)) {
      return null;
    }
    claimChannel(rawValue, `archetype.headerChannels.${field}`, role);
    return rawValue;
  };

  resolveHeaderChannel('supply', DEFAULT_HEADER_CHANNELS.supply, 'unique');
  resolveHeaderChannel('return', DEFAULT_HEADER_CHANNELS.return, 'unique');
  const resolvedCwEntering = resolveHeaderChannel('cwEntering', DEFAULT_HEADER_CHANNELS.cwEntering, 'cwEntering');
  resolveHeaderChannel('outdoor', DEFAULT_HEADER_CHANNELS.outdoor, 'unique');

  if (Array.isArray(archetype.unitBindings)) {
    for (const [index, item] of archetype.unitBindings.entries()) {
      if (!isRecord(item)) continue;
      const label = `archetype.unitBindings[${index}]`;
      if (item.chwLeavingChannel == null) {
        claimChannel(index + 1, `${label}.chwLeavingChannel (default)`, 'unique');
      } else if (isIntInRange(item.chwLeavingChannel, 1, 128)) {
        claimChannel(item.chwLeavingChannel, `${label}.chwLeavingChannel`, 'unique');
      }

      if (item.cwLeavingChannel == null) {
        claimChannel(9 + index, `${label}.cwLeavingChannel (default)`, 'unique');
      } else if (isIntInRange(item.cwLeavingChannel, 1, 128)) {
        claimChannel(item.cwLeavingChannel, `${label}.cwLeavingChannel`, 'unique');
      }

      if (item.cwEnteringChannel == null) {
        if (resolvedCwEntering !== null) {
          claimChannel(resolvedCwEntering, `${label}.cwEnteringChannel (default)`, 'cwEntering');
        }
      } else if (isIntInRange(item.cwEnteringChannel, 1, 128)) {
        claimChannel(item.cwEnteringChannel, `${label}.cwEnteringChannel`, 'cwEntering');
      }
    }
  }

  if (Array.isArray(archetype.wirelessProbes)) {
    for (const [index, probe] of archetype.wirelessProbes.entries()) {
      if (!isRecord(probe) || !isIntInRange(probe.channel, 1, 128) || !isNonEmptyString(probe.name)) {
        continue;
      }
      claimChannel(probe.channel, `archetype.wirelessProbes[${index}].channel`, 'unique');
    }
  }
}

function validatePointOverrideMap(value: unknown, label: string, problems: string[]): void {
  if (!isRecord(value)) {
    problems.push(`${label} must be an object`);
    return;
  }
  for (const [pointCode, entry] of Object.entries(value)) {
    if (!isRecord(entry)) {
      problems.push(`${label}.${pointCode} must be an object`);
    }
  }
}

/** Validate a site manifest's declarative `archetype` block; returns [] when absent or valid. */
export function validateSiteArchetype(
  raw: unknown,
  catalog: ReadonlyMap<string, PlantArchetypeEntry> = loadPlantArchetypeCatalog(),
): string[] {
  if (!hasArchetypeKey(raw)) return [];
  const archetype = raw.archetype;
  if (!isRecord(archetype)) return ['archetype must be an object'];

  const problems: string[] = [];
  const site = raw.site;
  if (!isRecord(site) || !isString(site.code) || !/^[a-z][a-z0-9-]{1,63}$/.test(site.code)) {
    problems.push('site.code must be lowercase kebab-case (2..64 chars)');
  }
  if (!isRecord(site) || !isNonEmptyString(site.name)) {
    problems.push('site.name is required');
  }
  if (!isString(archetype.key) || !catalog.has(archetype.key)) {
    problems.push(`archetype.key: unknown plant archetype ${String(archetype.key)}`);
  }
  if (!isString(archetype.prefix) || !/^[0-9a-f]{8}$/.test(archetype.prefix)) {
    problems.push(`archetype.prefix must be 8 lowercase hex characters, got ${String(archetype.prefix)}`);
  }
  if (!isArchetypeMeterTopology(archetype.meterTopology)) {
    const allowed = [...METER_TOPOLOGIES].join(', ');
    problems.push(`archetype.meterTopology must be one of ${allowed}, got ${String(archetype.meterTopology)}`);
  }

  let chillerCount = 0;
  if (!isRecord(archetype.counts)) {
    problems.push('archetype.counts must be an object');
  } else {
    for (const field of ['chillers', 'chwp', 'cwp', 'towers'] as const) {
      if (!isIntInRange(archetype.counts[field], 1, 8)) {
        problems.push(`archetype.counts.${field} must be an integer in 1..8, got ${String(archetype.counts[field])}`);
      }
    }
    if (isIntInRange(archetype.counts.chillers, 1, 8)) {
      chillerCount = archetype.counts.chillers;
    }
  }

  if (!Array.isArray(archetype.unitBindings)) {
    problems.push('archetype.unitBindings must be an array');
  } else {
    if (chillerCount > 0 && archetype.unitBindings.length !== chillerCount) {
      const length = archetype.unitBindings.length;
      problems.push(`archetype.unitBindings length (${length}) must equal counts.chillers (${chillerCount})`);
    }
    const unitIds = new Set<number>();
    const unitCodes = new Set<string>();
    for (const [index, item] of archetype.unitBindings.entries()) {
      const label = `archetype.unitBindings[${index}]`;
      if (!isRecord(item)) {
        problems.push(`${label} must be an object`);
        continue;
      }
      if (!isIntInRange(item.unitId, 1, 247)) {
        problems.push(`${label}.unitId must be an integer in 1..247`);
      } else if (unitIds.has(item.unitId)) {
        problems.push(`${label}.unitId duplicates Modbus UID ${item.unitId}`);
      } else {
        unitIds.add(item.unitId);
      }
      if (item.code != null) {
        if (!isString(item.code) || !/^[a-z][a-z0-9-]{0,63}$/.test(item.code) || unitCodes.has(item.code)) {
          problems.push(`${label}.code is invalid or duplicate`);
        } else {
          unitCodes.add(item.code);
        }
      }
      for (const reg of ['powerRegisterAddr', 'energyRegisterAddr'] as const) {
        if (item[reg] != null && !isIntInRange(item[reg], 0, 65535)) {
          problems.push(`${label}.${reg} must be an integer in 0..65535`);
        }
      }
      for (const rated of ['ratedPowerKw', 'ratedCapacityKw'] as const) {
        if (item[rated] != null && !isPositiveNumber(item[rated])) {
          problems.push(`${label}.${rated} must be a positive number`);
        }
      }
      if (item.feederAuxiliaryPowerKw != null && !isNonNegativeNumber(item.feederAuxiliaryPowerKw)) {
        problems.push(`${label}.feederAuxiliaryPowerKw must be a non-negative number`);
      }
      if (
        isRecord(item.nameplate)
        && item.nameplate.feederAuxiliaryPowerKw != null
        && !isNonNegativeNumber(item.nameplate.feederAuxiliaryPowerKw)
      ) {
        problems.push(`${label}.nameplate.feederAuxiliaryPowerKw must be a non-negative number`);
      }
      for (const channelField of ['chwLeavingChannel', 'cwLeavingChannel', 'cwEnteringChannel'] as const) {
        if (item[channelField] != null && !isIntInRange(item[channelField], 1, 128)) {
          problems.push(`${label}.${channelField} must be an integer in 1..128`);
        }
      }
      if (item.pointOverrides != null) {
        validatePointOverrideMap(item.pointOverrides, `${label}.pointOverrides`, problems);
      }
    }
  }

  if (archetype.headerChannels != null) {
    if (!isRecord(archetype.headerChannels)) {
      problems.push('archetype.headerChannels must be an object');
    } else {
      for (const field of ['supply', 'return', 'cwEntering', 'outdoor'] as const) {
        if (archetype.headerChannels[field] != null && !isIntInRange(archetype.headerChannels[field], 1, 128)) {
          problems.push(`archetype.headerChannels.${field} must be an integer in 1..128`);
        }
      }
    }
  }

  if (archetype.wirelessProbes != null) {
    if (!Array.isArray(archetype.wirelessProbes)) {
      problems.push('archetype.wirelessProbes must be an array');
    } else {
      for (const [index, probe] of archetype.wirelessProbes.entries()) {
        if (!isRecord(probe) || !isIntInRange(probe.channel, 1, 128) || !isNonEmptyString(probe.name)) {
          problems.push(`archetype.wirelessProbes[${index}] must have channel (1..128) and non-empty name`);
          continue;
        }
        if (probe.status != null && probe.status !== 'ACTIVE' && probe.status !== 'INACTIVE') {
          problems.push(`archetype.wirelessProbes[${index}].status must be ACTIVE or INACTIVE`);
        }
      }
    }
  }

  validateTemperatureChannels(archetype, problems);

  if (archetype.nameplateCatalog != null) {
    if (!isRecord(archetype.nameplateCatalog)) {
      problems.push('archetype.nameplateCatalog must be an object');
    } else {
      for (const [nameplateKey, plate] of Object.entries(archetype.nameplateCatalog)) {
        if (
          !isRecord(plate)
          || (plate.feederAuxiliaryPowerKw != null && !isNonNegativeNumber(plate.feederAuxiliaryPowerKw))
        ) {
          problems.push(`archetype.nameplateCatalog.${nameplateKey}: invalid or negative feederAuxiliaryPowerKw`);
        }
      }
    }
  }

  if (archetype.extraAssets != null && !hasRequiredNonEmptyStrings(archetype.extraAssets, ['code', 'name', 'type'])) {
    problems.push('archetype.extraAssets must be an array of { code, name, type }');
  }
  if (
    archetype.extraDevices != null
    && !hasRequiredNonEmptyStrings(archetype.extraDevices, ['code', 'name', 'sourceKey'])
  ) {
    problems.push('archetype.extraDevices must be an array of { code, name, sourceKey }');
  }
  if (
    archetype.extraRelationships != null
    && !hasRequiredNonEmptyStrings(archetype.extraRelationships, ['from', 'to', 'role'])
  ) {
    problems.push('archetype.extraRelationships must be an array of { from, to, role }');
  }
  if (archetype.pointOverrides != null) {
    if (!isRecord(archetype.pointOverrides)) {
      problems.push('archetype.pointOverrides must be an object');
    } else {
      for (const [deviceCode, overrideMap] of Object.entries(archetype.pointOverrides)) {
        validatePointOverrideMap(overrideMap, `archetype.pointOverrides.${deviceCode}`, problems);
      }
    }
  }
  if (archetype.qualityProfileOverrides != null && !isRecord(archetype.qualityProfileOverrides)) {
    problems.push('archetype.qualityProfileOverrides must be an object');
  }
  if (archetype.building != null) {
    if (!isRecord(archetype.building)) {
      problems.push('archetype.building must be an object');
    } else {
      if (archetype.building.floors != null && !isIntInRange(archetype.building.floors, 1, 20)) {
        problems.push('archetype.building.floors must be an integer in 1..20');
      }
      for (const dim of ['width', 'depth'] as const) {
        const value = archetype.building[dim];
        if (value != null && (!isFiniteNumber(value) || value < 10 || value > 1000)) {
          problems.push(`archetype.building.${dim} must be in [10, 1000]`);
        }
      }
    }
  }
  return problems;
}

export function parseBuildingPlan(raw: Record<string, unknown>): OnboardingSiteBuildingPlan | null {
  if (!isString(raw.name) || !isFiniteNumber(raw.width) || !isFiniteNumber(raw.depth) || !Array.isArray(raw.floors)) {
    return null;
  }
  const floors: OnboardingSiteBuildingFloor[] = [];
  for (const rawFloor of raw.floors) {
    if (
      !isRecord(rawFloor)
      || !isFiniteNumber(rawFloor.level)
      || !isString(rawFloor.label)
      || !isFiniteNumber(rawFloor.height)
      || !Array.isArray(rawFloor.rooms)
    ) {
      return null;
    }
    const rooms: OnboardingSiteBuildingFloor['rooms'] = [];
    for (const rawRoom of rawFloor.rooms) {
      if (
        !isRecord(rawRoom)
        || !isString(rawRoom.id)
        || !isString(rawRoom.name)
        || !isString(rawRoom.kind)
        || !isPointTuple2(rawRoom.x)
        || !isPointTuple2(rawRoom.z)
      ) {
        return null;
      }
      rooms.push({
        id: rawRoom.id,
        name: rawRoom.name,
        kind: isRoomKind(rawRoom.kind) ? rawRoom.kind : 'hall',
        x: [rawRoom.x[0], rawRoom.x[1]],
        z: [rawRoom.z[0], rawRoom.z[1]],
      });
    }
    floors.push({
      level: rawFloor.level,
      label: rawFloor.label,
      height: rawFloor.height,
      rooms,
    });
  }
  return { name: raw.name, width: raw.width, depth: raw.depth, floors };
}

function parseUnitBinding(raw: Record<string, unknown>): SiteArchetypeUnitBinding {
  return {
    unitId: Number(raw.unitId),
    ...(isString(raw.code) ? { code: raw.code } : {}),
    ...(isString(raw.name) ? { name: raw.name } : {}),
    ...(isFiniteNumber(raw.powerRegisterAddr) ? { powerRegisterAddr: raw.powerRegisterAddr } : {}),
    ...(isFiniteNumber(raw.energyRegisterAddr) ? { energyRegisterAddr: raw.energyRegisterAddr } : {}),
    ...(isFiniteNumber(raw.ratedPowerKw) ? { ratedPowerKw: raw.ratedPowerKw } : {}),
    ...(isFiniteNumber(raw.ratedCapacityKw) ? { ratedCapacityKw: raw.ratedCapacityKw } : {}),
    ...(isFiniteNumber(raw.feederAuxiliaryPowerKw) ? { feederAuxiliaryPowerKw: raw.feederAuxiliaryPowerKw } : {}),
    ...(isString(raw.nameplate) || isRecord(raw.nameplate) ? { nameplate: raw.nameplate } : {}),
    ...(isFiniteNumber(raw.chwLeavingChannel) ? { chwLeavingChannel: raw.chwLeavingChannel } : {}),
    ...(isFiniteNumber(raw.cwLeavingChannel) ? { cwLeavingChannel: raw.cwLeavingChannel } : {}),
    ...(isFiniteNumber(raw.cwEnteringChannel) ? { cwEnteringChannel: raw.cwEnteringChannel } : {}),
    ...(isRecord(raw.pointOverrides) ? { pointOverrides: toOverrideMap(raw.pointOverrides) } : {}),
  };
}

function parseWirelessProbe(raw: Record<string, unknown>): SiteArchetypeWirelessProbe {
  return {
    channel: Number(raw.channel),
    name: String(raw.name),
    ...(isString(raw.code) ? { code: raw.code } : {}),
    ...(isString(raw.semanticRole) ? { semanticRole: raw.semanticRole } : {}),
    ...(isString(raw.qualityProfile) ? { qualityProfile: raw.qualityProfile } : {}),
    ...(raw.status === 'ACTIVE' || raw.status === 'INACTIVE' ? { status: raw.status } : {}),
  };
}

function getRecordField(container: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = container[key];
  return isRecord(value) ? value : {};
}

function getNumberOr(container: Record<string, unknown>, key: string, fallback: number): number {
  const value = container[key];
  return isFiniteNumber(value) ? value : fallback;
}

export function parseSiteArchetypeDeclaration(
  raw: Record<string, unknown> & { archetype: unknown },
): ParsedSiteArchetypeManifest {
  const site = getRecordField(raw, 'site');
  const archetype = getRecordField(raw, 'archetype');
  const counts = getRecordField(archetype, 'counts');
  const headerChannels = getRecordField(archetype, 'headerChannels');
  const building = getRecordField(archetype, 'building');
  const intelligence = getRecordField(raw, 'intelligence');

  const unitBindings = Array.isArray(archetype.unitBindings)
    ? archetype.unitBindings.filter(isRecord).map(parseUnitBinding)
    : [];
  const wirelessProbes = Array.isArray(archetype.wirelessProbes)
    ? archetype.wirelessProbes.filter(isRecord).map(parseWirelessProbe)
    : [];
  const pointOverrides: Record<string, PointOverrideMap> = {};
  if (isRecord(archetype.pointOverrides)) {
    for (const [deviceCode, overrides] of Object.entries(archetype.pointOverrides)) {
      pointOverrides[deviceCode] = toOverrideMap(overrides);
    }
  }
  const extraRelationships: OnboardingAssetRelationship[] = Array.isArray(archetype.extraRelationships)
    ? archetype.extraRelationships
      .filter(isRecord)
      .filter((rel) => isString(rel.from) && isString(rel.to) && isString(rel.role))
      .map((rel) => ({ from: String(rel.from), to: String(rel.to), role: String(rel.role) }))
    : [];

  return {
    siteCode: String(site.code),
    siteName: String(site.name),
    tenantId: isString(raw.tenantId) ? raw.tenantId : undefined,
    timezone: isString(site.timezone) ? site.timezone : undefined,
    alarmRules: isString(intelligence.alarmRules) ? intelligence.alarmRules : undefined,
    archetype: {
      key: String(archetype.key),
      prefix: String(archetype.prefix).toLowerCase(),
      counts: {
        chillers: getNumberOr(counts, 'chillers', 1),
        chwp: getNumberOr(counts, 'chwp', 1),
        cwp: getNumberOr(counts, 'cwp', 1),
        towers: getNumberOr(counts, 'towers', 1),
      },
      unitBindings,
      meterTopology: isArchetypeMeterTopology(archetype.meterTopology) ? archetype.meterTopology : 'sum-of-sub-meters',
      wirelessProbes,
      headerChannels: {
        supply: getNumberOr(headerChannels, 'supply', DEFAULT_HEADER_CHANNELS.supply),
        return: getNumberOr(headerChannels, 'return', DEFAULT_HEADER_CHANNELS.return),
        cwEntering: getNumberOr(headerChannels, 'cwEntering', DEFAULT_HEADER_CHANNELS.cwEntering),
        outdoor: getNumberOr(headerChannels, 'outdoor', DEFAULT_HEADER_CHANNELS.outdoor),
      },
      building: {
        floors: getNumberOr(building, 'floors', DEFAULT_BUILDING.floors),
        width: getNumberOr(building, 'width', DEFAULT_BUILDING.width),
        depth: getNumberOr(building, 'depth', DEFAULT_BUILDING.depth),
      },
      nameplateCatalog: toRecordMap(archetype.nameplateCatalog),
      extraAssets: Array.isArray(archetype.extraAssets) ? archetype.extraAssets.filter(isRecord) : [],
      extraDevices: Array.isArray(archetype.extraDevices) ? archetype.extraDevices.filter(isRecord) : [],
      extraRelationships,
      pointOverrides,
      qualityProfileOverrides: toRecordMap(archetype.qualityProfileOverrides),
    },
  };
}
