import type {
  OnboardingAsset,
  OnboardingAssetRelationship,
  OnboardingNameplate,
  OnboardingPoint,
  OnboardingQualityProfile,
  OnboardingRunningExpect,
  OnboardingSiteBuildingFloor,
  OnboardingSiteBuildingPlan,
  TemplateOnboardingDevice,
  TemplateOnboardingProfile,
} from '../site-onboarding.mjs';
import {
  DEFAULT_BUILDING,
  UNIT_LETTERS,
  hasArchetypeKey,
  isFiniteNumber,
  isIntInRange,
  isNonNegativeNumber,
  isPositiveNumber,
  isRecord,
  isString,
  loadPlantArchetypeCatalog,
  mergePointOverrides,
  parseBuildingPlan,
  parseSiteArchetypeDeclaration,
  toQualityProfile,
  validateSiteArchetype,
  type ArchetypeScaffoldOptions,
  type ParsedSiteArchetypeManifest,
  type PlantArchetypeEntry,
  type PointOverrideMap,
  type SiteArchetypeUnitBinding,
} from './site-onboarding-archetype-schema.ts';

export {
  isArchetypeMeterTopology,
  loadPlantArchetypeCatalog,
  validateSiteArchetype,
  type ArchetypeMeterTopology,
  type ArchetypeScaffoldOptions,
  type ArchetypeTopologyKind,
  type PlantArchetypeEntry,
  type SiteArchetypeCounts,
  type SiteArchetypeDeclaration,
  type SiteArchetypeUnitBinding,
  type SiteArchetypeWirelessProbe,
} from './site-onboarding-archetype-schema.ts';

interface ExpandedChillerUnit {
  readonly index: number;
  readonly letter: string;
  readonly code: string;
  readonly name: string;
  readonly assetId: string;
  readonly binding: SiteArchetypeUnitBinding;
  readonly meterCode: string;
  readonly meterSourceKey: string;
  readonly controllerCode: string;
  readonly chwChannelNumber: number;
  readonly chwChannelCode: string;
  readonly cwLeavingChannelNumber: number;
  readonly cwLeavingChannelCode: string;
  readonly cwEnteringChannelNumber: number;
  readonly cwEnteringChannelCode: string;
  readonly hasRatedPower: boolean;
}

const CWP_VFD_POINT_OVERRIDES: PointOverrideMap = {
  run_state: { sourceKey: 'cwp.run_state' },
  frequency: { sourceKey: 'cwp.frequency' },
  power_total: { sourceKey: 'cwp.power' },
  set_frequency: { sourceKey: 'cwp.set_frequency' },
};

function buildSiteUuid(prefix: string, kind: string, index: number): string {
  return `${prefix}-${kind}-7000-8000-${index.toString(16).padStart(12, '0')}`;
}

function createPoint(
  code: string,
  name: string,
  fields: Omit<OnboardingPoint, 'code' | 'name'>,
): OnboardingPoint {
  return { code, name, ...fields };
}

function buildDefaultBuildingPlan(
  name: string,
  floorCount: number,
  width: number,
  depth: number,
): OnboardingSiteBuildingPlan {
  const coreX = Number((width - Math.max(4, Math.min(6, width * 0.22))).toFixed(1));
  const shaftX = Number((width - 2).toFixed(1));
  const zShaftStart = Number((depth * 0.32).toFixed(1));
  const zCorridorStart = Number((depth * 0.45).toFixed(1));
  const zCorridorEnd = Number((depth * 0.58).toFixed(1));
  const midX = Number((coreX / 2).toFixed(1));

  const floors: OnboardingSiteBuildingFloor[] = [
    {
      level: 1,
      label: '1F 大厅',
      height: 4.5,
      rooms: [
        { id: '1-core', name: '楼梯 · 电梯', kind: 'core', x: [coreX, width], z: [0, zShaftStart] },
        { id: '1-shaft', name: '管井', kind: 'shaft', x: [shaftX, width], z: [zShaftStart, zCorridorStart] },
        { id: '1-ahu', name: '空调机房', kind: 'plantRoom', x: [coreX, width], z: [zCorridorStart, depth] },
        { id: '1-hall', name: '大厅', kind: 'hall', x: [0, coreX], z: [0, depth] },
      ],
    },
  ];
  for (let level = 2; level <= floorCount; level += 1) {
    floors.push({
      level,
      label: `${level}F 房间`,
      height: 4.0,
      rooms: [
        { id: `${level}-core`, name: '楼梯 · 电梯', kind: 'core', x: [coreX, width], z: [0, zShaftStart] },
        {
          id: `${level}-shaft`,
          name: '管井',
          kind: 'shaft',
          x: [shaftX, width],
          z: [zShaftStart, zCorridorStart],
        },
        {
          id: `${level}-corridor`,
          name: '走廊',
          kind: 'corridor',
          x: [0, shaftX],
          z: [zCorridorStart, zCorridorEnd],
        },
        { id: `${level}-r1`, name: `${level}01 房间`, kind: 'private', x: [0, midX], z: [0, zCorridorStart] },
        { id: `${level}-r2`, name: `${level}02 房间`, kind: 'private', x: [midX, coreX], z: [0, zCorridorStart] },
        {
          id: `${level}-r3`,
          name: `${level}03 房间`,
          kind: 'smallPrivate',
          x: [0, midX],
          z: [zCorridorEnd, depth],
        },
        {
          id: `${level}-r4`,
          name: `${level}04 房间`,
          kind: 'smallPrivate',
          x: [midX, width],
          z: [zCorridorEnd, depth],
        },
      ],
    });
  }
  return { name, width, depth, floors };
}

function applyPointOverrides(
  points: OnboardingPoint[],
  overrides: PointOverrideMap | undefined,
): OnboardingPoint[] {
  if (!overrides) return points;
  return points.flatMap((point) => {
    const override = overrides[point.code];
    if (override?.omit === true) return [];
    if (!override) return [point];
    return [
      {
        ...point,
        ...(isString(override.name) ? { name: override.name } : {}),
        ...(isString(override.pointType) ? { pointType: override.pointType } : {}),
        ...(isString(override.valueType) ? { valueType: override.valueType } : {}),
        ...(isString(override.unit) ? { unit: override.unit } : {}),
        ...(isString(override.status) ? { status: override.status } : {}),
        ...(isString(override.address) ? { address: override.address } : {}),
        ...(isString(override.semanticRole) ? { semanticRole: override.semanticRole } : {}),
        ...(isString(override.qualityProfile) ? { qualityProfile: override.qualityProfile } : {}),
        ...(typeof override.critical === 'boolean' ? { critical: override.critical } : {}),
        ...(typeof override.writable === 'boolean' ? { writable: override.writable } : {}),
        ...(isRecord(override.sourceMetadata) ? { sourceMetadata: override.sourceMetadata } : {}),
      },
    ];
  });
}

function splitTemplateAndExtraOverrides(
  overrides: PointOverrideMap | undefined,
  morePoints: readonly OnboardingPoint[] | undefined,
): PointOverrideMap | undefined {
  if (!overrides || !morePoints || morePoints.length === 0) return overrides;
  const moreCodes = new Set(morePoints.map((point) => point.code));
  const filtered: Record<string, PointOverrideMap[string]> = {};
  for (const [code, entry] of Object.entries(overrides)) {
    if (!moreCodes.has(code)) {
      filtered[code] = entry;
    }
  }
  return filtered;
}

function buildChillerUnits(
  parsed: ParsedSiteArchetypeManifest['archetype'],
  nameplates: Record<string, OnboardingNameplate>,
  assets: OnboardingAsset[],
): ExpandedChillerUnit[] {
  return parsed.unitBindings.map((binding, index) => {
    const letter = UNIT_LETTERS[index] ?? String(index + 1);
    const code = binding.code ?? `chiller-${letter}`;
    const name = binding.name ?? `${letter.toUpperCase()} 机组`;
    const assetId = buildSiteUuid(parsed.prefix, '3000', index + 1);

    let nameplate: string | OnboardingNameplate | undefined = binding.nameplate;
    if (
      binding.ratedCapacityKw != null
      || binding.ratedPowerKw != null
      || binding.feederAuxiliaryPowerKw != null
    ) {
      const basePlate = isString(binding.nameplate)
        ? structuredClone(nameplates[binding.nameplate] ?? {})
        : structuredClone(binding.nameplate ?? {});
      nameplate = {
        ...basePlate,
        ...(binding.ratedCapacityKw != null ? { ratedCapacityKw: binding.ratedCapacityKw } : {}),
        ...(binding.ratedPowerKw != null ? { ratedPowerKw: binding.ratedPowerKw } : {}),
        ...(binding.feederAuxiliaryPowerKw != null
          ? { feederAuxiliaryPowerKw: binding.feederAuxiliaryPowerKw }
          : {}),
      };
    }

    assets.push({ id: assetId, code, name, type: 'CHILLER', ...(nameplate ? { nameplate } : {}) });

    const ratedPower = isRecord(nameplate)
      ? nameplate.ratedPowerKw
      : (isString(nameplate) ? nameplates[nameplate]?.ratedPowerKw : undefined);
    const chwChannelNumber = binding.chwLeavingChannel ?? index + 1;
    const cwLeavingChannelNumber = binding.cwLeavingChannel ?? 9 + index;
    const cwEnteringChannelNumber = binding.cwEnteringChannel ?? parsed.headerChannels.cwEntering;

    return {
      index,
      letter,
      code,
      name,
      assetId,
      binding,
      meterCode: `meter-uid${binding.unitId}`,
      meterSourceKey: `ammeter-unit${index + 1}`,
      controllerCode: `ctrl-${code}`,
      chwChannelNumber,
      chwChannelCode: `t${chwChannelNumber}`,
      cwLeavingChannelNumber,
      cwLeavingChannelCode: `t${cwLeavingChannelNumber}`,
      cwEnteringChannelNumber,
      cwEnteringChannelCode: `t${cwEnteringChannelNumber}`,
      hasRatedPower: isPositiveNumber(ratedPower),
    };
  });
}

function addSupportAssets(
  prefix: string,
  count: number,
  idOffset: number,
  codePrefix: string,
  label: string,
  assetType: string,
  units: readonly ExpandedChillerUnit[],
  assets: OnboardingAsset[],
  relationships: OnboardingAssetRelationship[],
): void {
  for (let index = 1; index <= count; index += 1) {
    const code = `${codePrefix}-${index}`;
    const targetUnit = units[(index - 1) % units.length];
    assets.push({
      id: buildSiteUuid(prefix, '3000', idOffset + index),
      code,
      name: `${index} 号${label}`,
      type: assetType,
    });
    if (targetUnit) {
      relationships.push({ from: code, to: targetUnit.code, role: 'SERVES' });
    }
  }
}

function buildQualityProfiles(
  entry: PlantArchetypeEntry,
  parsed: ParsedSiteArchetypeManifest['archetype'],
  allRunning: OnboardingRunningExpect[],
  supplyChannelCode: string,
  returnChannelCode: string,
): Record<string, OnboardingQualityProfile> {
  const result: Record<string, OnboardingQualityProfile> = {};
  for (const [profileName, baseProfile] of Object.entries(entry.qualityProfiles)) {
    const mergedRaw = {
      ...structuredClone(baseProfile),
      ...structuredClone(parsed.qualityProfileOverrides[profileName] ?? {}),
    };
    const runningExpect =
      profileName === 'chilled-water' || profileName === 'condenser-water' ? allRunning : undefined;
    const inputs =
      profileName === 'cooling-load' || profileName === 'chilled-delta' || profileName === 'cooling-counter'
        ? [
            { device: 'temperature-uid20', point: returnChannelCode },
            { device: 'temperature-uid20', point: supplyChannelCode },
          ]
        : undefined;
    result[profileName] = toQualityProfile(mergedRaw, runningExpect, inputs);
  }
  return result;
}

function buildTemperaturePoints(
  units: readonly ExpandedChillerUnit[],
  parsed: ParsedSiteArchetypeManifest['archetype'],
): { readonly points: OnboardingPoint[]; readonly zoneProbeCode?: string } {
  const pointByCode = new Map<string, OnboardingPoint>();
  const addPoint = (
    code: string,
    channel: number,
    name: string,
    qualityProfile: string,
    status?: 'ACTIVE' | 'INACTIVE',
    running?: OnboardingRunningExpect[],
    semanticRole?: string,
  ): void => {
    if (pointByCode.has(code)) return;
    pointByCode.set(
      code,
      createPoint(code, name, {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        address: `UID20 输入寄存器 ${30400 + channel}`,
        qualityProfile,
        ...(status ? { status } : {}),
        ...(running ? { running } : {}),
        ...(semanticRole ? { semanticRole } : {}),
      }),
    );
  };

  for (const unit of units) {
    const unitRunning: OnboardingRunningExpect[] = [
      { device: unit.meterCode, point: 'run_state', equals: 'RUNNING' },
    ];
    addPoint(
      unit.chwChannelCode,
      unit.chwChannelNumber,
      `${unit.name}冷冻水出水温度`,
      'chilled-water',
      undefined,
      unitRunning,
    );
    addPoint(
      unit.cwLeavingChannelCode,
      unit.cwLeavingChannelNumber,
      `${unit.name}冷却水出水温度`,
      'condenser-water',
      undefined,
      unitRunning,
    );
    addPoint(
      unit.cwEnteringChannelCode,
      unit.cwEnteringChannelNumber,
      `${unit.name}冷却水进水温度`,
      'condenser-water',
    );
  }

  addPoint(
    `t${parsed.headerChannels.cwEntering}`,
    parsed.headerChannels.cwEntering,
    '冷却水总管进水温度',
    'condenser-water',
  );
  addPoint(`t${parsed.headerChannels.supply}`, parsed.headerChannels.supply, '冷冻水总供水温度', 'chilled-water');
  addPoint(`t${parsed.headerChannels.return}`, parsed.headerChannels.return, '冷冻水总回水温度', 'chilled-water');
  addPoint(`t${parsed.headerChannels.outdoor}`, parsed.headerChannels.outdoor, '室外环境温度', 'outdoor');

  let zoneProbeCode: string | undefined;
  for (const probe of parsed.wirelessProbes) {
    const code = probe.code ?? `t${probe.channel}`;
    const status = probe.status ?? 'ACTIVE';
    if (status === 'ACTIVE' && !zoneProbeCode) {
      zoneProbeCode = code;
    }
    addPoint(code, probe.channel, probe.name, probe.qualityProfile ?? 'room', status, undefined, probe.semanticRole);
  }

  return { points: [...pointByCode.values()], zoneProbeCode };
}

function buildChillerMeterDevice(
  unit: ExpandedChillerUnit,
  entry: PlantArchetypeEntry,
  returnChannelCode: string,
): Omit<TemplateOnboardingDevice, 'id'> {
  const baseOverrides: PointOverrideMap = {
    power_total: {
      address: `UID${unit.binding.unitId} 保持寄存器 ${unit.binding.powerRegisterAddr ?? 36}`,
      qualityProfile: 'power-meter',
    },
    active_energy_total: {
      address: `UID${unit.binding.unitId} 保持寄存器 ${unit.binding.energyRegisterAddr ?? 60}`,
    },
    run_state: {
      pointType: 'TELEMETRY',
      address: `网关判断：功率 > ${entry.defaults.defaultChillerStartKw} kW 运行`,
    },
  };
  return {
    sourceKey: unit.meterSourceKey,
    code: unit.meterCode,
    name: `${unit.name}电表`,
    asset: unit.assetId,
    sampleSeconds: entry.defaults.meterSampleSeconds,
    template: entry.deviceTemplates.chillerMeter,
    pointOverrides: mergePointOverrides(baseOverrides, unit.binding.pointOverrides),
    morePoints: [
      createPoint('chw_leaving_temperature', '冷冻水出水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'chiller.leaving_chilled_water_temperature',
        semanticRole: 'CHW_LEAVING_TEMP',
        from: ['temperature', unit.chwChannelCode],
        normal: { min: 5, max: 8 },
      }),
      createPoint('chw_entering_temperature', '冷冻水进水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'chiller.entering_chilled_water_temperature',
        semanticRole: 'CHW_ENTERING_TEMP',
        from: ['temperature', returnChannelCode],
        normal: { min: 9, max: 14 },
      }),
      createPoint('cw_entering_temperature', '冷却水进水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'chiller.entering_cooling_water_temperature',
        semanticRole: 'CW_ENTERING_TEMP',
        from: ['temperature', unit.cwEnteringChannelCode],
        normal: { min: 20, max: 32 },
      }),
      createPoint('cw_leaving_temperature', '冷却水出水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'chiller.leaving_cooling_water_temperature',
        semanticRole: 'CW_LEAVING_TEMP',
        from: ['temperature', unit.cwLeavingChannelCode],
        normal: { min: 24, max: 36 },
      }),
    ],
  };
}

function buildChillerControllerDevice(
  unit: ExpandedChillerUnit,
  entry: PlantArchetypeEntry,
  isolated: boolean,
  valveIds: ReadonlyMap<number, string>,
): Omit<TemplateOnboardingDevice, 'id'> {
  if (isolated) {
    const valveAssetId = valveIds.get(unit.index);
    return {
      sourceKey: unit.controllerCode,
      code: unit.controllerCode,
      name: `${unit.name}控制器`,
      asset: unit.assetId,
      sampleSeconds: entry.defaults.chillerControllerSampleSeconds,
      template: entry.deviceTemplates.chillerController,
      morePoints: [
        createPoint('valve_feedback', `${unit.name}电动隔离阀反馈`, {
          pointType: 'STATE',
          valueType: 'STRING',
          asset: valveAssetId,
          semanticRole: 'VALVE_FEEDBACK',
          sourceMetadata: { hydraulicInterlock: 'VALVE_OPEN' },
        }),
        createPoint('valve_command', `${unit.name}电动隔离阀开度设定`, {
          unit: '%',
          pointType: 'COMMAND',
          valueType: 'NUMBER',
          writable: true,
          asset: valveAssetId,
          semanticRole: 'VALVE_COMMAND',
          sourceMetadata: {
            capability: 'SET_OPENING',
            capabilityRevision: 'capability:set-opening:v1',
            controlKind: 'NUMBER',
            parameterKey: 'openingPct',
            minimum: 0,
            maximum: 100,
            step: 5,
            feedbackPointKey: 'valve_feedback',
          },
        }),
        createPoint('branch_flow', `${unit.name}支管冷冻水流量`, {
          unit: 'm3/h',
          pointType: 'TELEMETRY',
          valueType: 'NUMBER',
          semanticRole: 'BRANCH_FLOW',
        }),
      ],
    };
  }

  return {
    sourceKey: unit.controllerCode,
    code: unit.controllerCode,
    name: `${unit.name}继电器控制器`,
    type: 'CHILLER_CONTROLLER',
    asset: unit.assetId,
    sampleSeconds: entry.defaults.chillerControllerSampleSeconds,
    points: [
      createPoint('run_state', `${unit.name}运行状态`, {
        pointType: 'STATE',
        valueType: 'STRING',
        semanticRole: 'RUN_STATE',
        ...(entry.defaults.chillerControllerSampleSeconds <= 120
          ? { qualityProfile: 'control-run-state' }
          : {}),
      }),
      createPoint('start', `启动${unit.name}`, {
        pointType: 'COMMAND',
        valueType: 'BOOLEAN',
        writable: true,
        sourceMetadata: {
          capability: 'START',
          capabilityRevision: 'capability:start:v1',
          feedbackPointKey: 'run_state',
          actuationMode: 'PULSE',
          channel: `u${unit.index + 2}1`,
          coilAddress: 4 + unit.index * 2,
          pulseDurationMs: 500,
          interlocks: [
            {
              device: 'chwp-main',
              point: 'run_state',
              expected: 'RUNNING',
              reason: '冷冻水总管未建立流量禁止启动主机',
            },
          ],
        },
      }),
      createPoint('stop', `停止${unit.name}`, {
        pointType: 'COMMAND',
        valueType: 'BOOLEAN',
        writable: true,
        sourceMetadata: {
          capability: 'STOP',
          capabilityRevision: 'capability:stop:v1',
          feedbackPointKey: 'run_state',
          actuationMode: 'PULSE',
          channel: `u${unit.index + 2}2`,
          coilAddress: 5 + unit.index * 2,
          pulseDurationMs: 500,
        },
      }),
    ],
  };
}

function buildAuxDevices(
  prefix: string,
  entry: PlantArchetypeEntry,
  isolated: boolean,
  count: number,
  assetIdBase: number,
  codePrefix: 'chwp' | 'cwp' | 'tower',
  label: string,
  deviceType: string,
  usePumpVfdTemplate: boolean,
  useInlineVfd: boolean,
  units: readonly ExpandedChillerUnit[],
): Array<Omit<TemplateOnboardingDevice, 'id'>> {
  const result: Array<Omit<TemplateOnboardingDevice, 'id'>> = [];
  for (let index = 1; index <= count; index += 1) {
    const code = `ctrl-${codePrefix}-${index}`;
    const targetUnit = units[(index - 1) % units.length];
    const assetId = buildSiteUuid(prefix, '3000', assetIdBase + index);

    if (isolated && usePumpVfdTemplate) {
      result.push({
        sourceKey: code,
        code,
        name: `${index} 号${label}变频器`,
        asset: assetId,
        sampleSeconds: entry.defaults.ioSampleSeconds,
        template: entry.deviceTemplates.pumpVfd,
        ...(codePrefix === 'cwp' ? { pointOverrides: mergePointOverrides(CWP_VFD_POINT_OVERRIDES, undefined) } : {}),
      });
    } else if (isolated && useInlineVfd) {
      result.push({
        sourceKey: code,
        code,
        name: `${index} 号${label}变频器`,
        type: deviceType,
        asset: assetId,
        sampleSeconds: entry.defaults.ioSampleSeconds,
        points: [
          createPoint('run_state', `${index} 号${label}运行状态`, {
            pointType: 'STATE',
            valueType: 'STRING',
            semanticRole: 'RUN_STATE',
            qualityProfile: 'control-run-state',
          }),
          createPoint('frequency', `${index} 号${label}频率`, {
            unit: 'Hz',
            pointType: 'TELEMETRY',
            valueType: 'NUMBER',
            semanticRole: 'VFD_FREQUENCY',
          }),
          createPoint('set_frequency', `${index} 号${label}频率设定`, {
            unit: 'Hz',
            pointType: 'COMMAND',
            valueType: 'NUMBER',
            writable: true,
            semanticRole: 'VFD_FREQUENCY_COMMAND',
            sourceMetadata: {
              capability: 'SET_FREQUENCY',
              capabilityRevision: 'capability:set-frequency:v1',
              controlKind: 'NUMBER',
              parameterKey: 'frequencyHz',
              minimum: 25,
              maximum: 50,
              step: 0.5,
              feedbackPointKey: 'frequency',
            },
          }),
        ],
      });
    } else {
      result.push({
        sourceKey: code,
        code,
        name: `${index} 号${label}控制器`,
        type: deviceType,
        asset: assetId,
        sampleSeconds: entry.defaults.ioSampleSeconds,
        points: [
          createPoint('run_state', `${index} 号${label}运行状态`, {
            pointType: 'STATE',
            valueType: 'STRING',
            semanticRole: 'RUN_STATE',
            qualityProfile: 'control-run-state',
          }),
          createPoint('start', `启动 ${index} 号${label}`, {
            pointType: 'COMMAND',
            valueType: 'BOOLEAN',
            writable: true,
            sourceMetadata: {
              capability: 'START',
              capabilityRevision: 'capability:start:v1',
              feedbackPointKey: 'run_state',
              actuationMode: 'LEVEL',
              channel: `${codePrefix}-${index}`,
              coilAddress: index - 1,
            },
          }),
          createPoint('stop', `停止 ${index} 号${label}`, {
            pointType: 'COMMAND',
            valueType: 'BOOLEAN',
            writable: true,
            sourceMetadata: {
              capability: 'STOP',
              capabilityRevision: 'capability:stop:v1',
              feedbackPointKey: 'run_state',
              actuationMode: 'LEVEL',
              channel: `${codePrefix}-${index}`,
              coilAddress: index - 1,
              interlocks: targetUnit
                ? [
                    {
                      device: targetUnit.controllerCode,
                      point: 'run_state',
                      expected: 'STOPPED',
                      reason: `${targetUnit.name}尚未停机`,
                    },
                  ]
                : [],
            },
          }),
        ],
      });
    }
  }
  return result;
}

function buildPhysicsChecks(
  entry: PlantArchetypeEntry,
  units: readonly ExpandedChillerUnit[],
  allRunning: OnboardingRunningExpect[],
  supplyChannelCode: string,
  returnChannelCode: string,
  cwHeaderEnteringChannelCode: string,
): Array<Record<string, unknown>> {
  const checks = entry.physicsChecks;
  const result: Array<Record<string, unknown>> = [];

  if (checks.powerNameplate.enabled) {
    for (const unit of units) {
      if (!unit.hasRatedPower) continue;
      result.push({
        code: `${unit.code}-power`,
        kind: 'POWER_NAMEPLATE',
        asset: unit.code,
        aboveRatedFraction: checks.powerNameplate.aboveRatedFraction,
        subject: { device: unit.meterCode, point: 'power_total' },
        alarm: {
          title: `${unit.name}功率超过铭牌`,
          summary: `${unit.name}电表功率超过铭牌限值。`,
          severity: 'MAJOR',
        },
      });
    }
  }

  if (checks.copCarnot.enabled) {
    result.push({
      code: 'plant-cop-carnot',
      kind: 'COP_CARNOT',
      carnotFraction: checks.copCarnot.carnotFraction,
      stabilizeSeconds: checks.copCarnot.stabilizeSeconds,
      running: allRunning,
      subject: { device: 'btu-calc', point: 'instant_cooling_capacity' },
      powers: [{ device: 'meter-total', point: 'power_total' }],
      evaporator: { device: 'temperature-uid20', point: supplyChannelCode },
      condenser: [{ device: 'temperature-uid20', point: cwHeaderEnteringChannelCode }],
      alarm: {
        title: '冷站 COP 超出理论上限',
        summary: '实测能效高于卡诺理论上限。',
        severity: 'WARNING',
      },
    });
  }

  if (checks.chwDirection.enabled) {
    for (const unit of units) {
      result.push({
        code: `${unit.code}-chw-direction`,
        kind: 'CHW_DIRECTION',
        epsilonK: checks.chwDirection.epsilonK,
        stabilizeSeconds: checks.chwDirection.stabilizeSeconds,
        subject: { device: 'temperature-uid20', point: unit.chwChannelCode },
        return: { device: 'temperature-uid20', point: returnChannelCode },
        running: [{ device: unit.meterCode, point: 'run_state', equals: 'RUNNING' }],
        alarm: {
          title: `${unit.name}冷冻水出水不低于回水`,
          summary: `${unit.name}冷冻水方向异常。`,
          severity: 'WARNING',
        },
      });
    }
  }

  if (checks.cwDirection.enabled) {
    for (const unit of units) {
      result.push({
        code: `${unit.code}-cw-direction`,
        kind: 'CW_DIRECTION',
        epsilonK: checks.cwDirection.epsilonK,
        stabilizeSeconds: checks.cwDirection.stabilizeSeconds,
        subject: { device: 'temperature-uid20', point: unit.cwLeavingChannelCode },
        entering: { device: 'temperature-uid20', point: unit.cwEnteringChannelCode },
        running: [{ device: unit.meterCode, point: 'run_state', equals: 'RUNNING' }],
        alarm: {
          title: `${unit.name}冷却水出水不高于进水`,
          summary: `${unit.name}冷却水方向异常。`,
          severity: 'WARNING',
        },
      });
    }
  }

  if (checks.pumpWithoutChiller.enabled) {
    result.push({
      code: 'pump-without-chiller',
      kind: 'PUMP_WITHOUT_CHILLER',
      pump: { device: 'chwp-main', point: 'run_state', equals: 'RUNNING' },
      chillers: allRunning,
      alarm: {
        title: '冷冻水泵在跑但没有机组运行',
        summary: '总管有流量但无主机运行。',
        severity: 'WARNING',
        durationSeconds: checks.pumpWithoutChiller.durationSeconds,
      },
    });
  }

  return result;
}

/** Deterministically expand a declarative archetype site manifest into a full OnboardingProfile. */
export function expandSiteArchetype(
  raw: TemplateOnboardingProfile | (Record<string, unknown> & { archetype: unknown }),
  catalog: ReadonlyMap<string, PlantArchetypeEntry> = loadPlantArchetypeCatalog(),
): TemplateOnboardingProfile {
  if (!hasArchetypeKey(raw)) return raw;
  const problems = validateSiteArchetype(raw, catalog);
  if (problems.length > 0) {
    throw new Error(`invalid site archetype manifest:\n${problems.join('\n')}`);
  }

  const manifest = parseSiteArchetypeDeclaration(raw);
  const parsed = manifest.archetype;
  const entry = catalog.get(parsed.key);
  if (!entry) {
    throw new Error(`unknown plant archetype ${parsed.key}`);
  }

  const isolated = entry.topology.isolationValves;
  const loopCode = entry.topology.chilledWaterLoopCode;
  const nameplates: Record<string, OnboardingNameplate> = structuredClone(parsed.nameplateCatalog);
  const assets: OnboardingAsset[] = [];
  const assetRelationships: OnboardingAssetRelationship[] = [];
  const valveIds = new Map<number, string>();

  const units = buildChillerUnits(parsed, nameplates, assets);
  addSupportAssets(
    parsed.prefix, parsed.counts.towers, 100, 'cooling-tower', '冷却塔', 'COOLING_TOWER',
    units, assets, assetRelationships,
  );
  addSupportAssets(
    parsed.prefix, parsed.counts.chwp, 200, 'chwp', '冷冻泵', 'CHILLED_WATER_PUMP',
    units, assets, assetRelationships,
  );
  addSupportAssets(
    parsed.prefix, parsed.counts.cwp, 300, 'cwp', '冷却泵', 'COOLING_WATER_PUMP',
    units, assets, assetRelationships,
  );
  assets.push({
    id: buildSiteUuid(parsed.prefix, '3000', 401),
    code: loopCode,
    name: entry.topology.chilledWaterLoopName,
    type: 'CHILLED_WATER_LOOP',
  });

  for (const unit of units) {
    assetRelationships.push({ from: unit.code, to: loopCode, role: isolated ? 'FEEDS_HEADER' : 'SERVES' });
    if (isolated) {
      const valveId = buildSiteUuid(parsed.prefix, '3000', 501 + unit.index);
      valveIds.set(unit.index, valveId);
      assets.push({
        id: valveId,
        code: `mv-chw-${unit.letter}`,
        name: `${unit.letter.toUpperCase()} 机组冷冻水电动隔离阀`,
        type: 'ISOLATION_VALVE',
      });
      assetRelationships.push({ from: `mv-chw-${unit.letter}`, to: unit.code, role: 'ISOLATES' });
    }
  }

  for (const [index, extraAsset] of parsed.extraAssets.entries()) {
    assets.push({
      id: isString(extraAsset.id) ? extraAsset.id : buildSiteUuid(parsed.prefix, '3000', 601 + index),
      code: String(extraAsset.code),
      name: String(extraAsset.name),
      type: String(extraAsset.type),
      ...(isString(extraAsset.nameplate) || isRecord(extraAsset.nameplate) ? { nameplate: extraAsset.nameplate } : {}),
    });
  }
  assetRelationships.push(...parsed.extraRelationships);

  const supplyChannelCode = `t${parsed.headerChannels.supply}`;
  const returnChannelCode = `t${parsed.headerChannels.return}`;
  const cwHeaderEnteringCode = `t${parsed.headerChannels.cwEntering}`;
  const allRunning: OnboardingRunningExpect[] = units.map((unit) => ({
    device: unit.meterCode,
    point: 'run_state',
    equals: 'RUNNING',
  }));
  const qualityProfiles = buildQualityProfiles(entry, parsed, allRunning, supplyChannelCode, returnChannelCode);
  const { points: temperaturePoints, zoneProbeCode } = buildTemperaturePoints(units, parsed);

  const devices: TemplateOnboardingDevice[] = [];
  let nextDeviceIndex = 1;
  const pushDevice = (device: Omit<TemplateOnboardingDevice, 'id'> & { id?: string }): void => {
    const siteOverride = parsed.pointOverrides[device.code];
    const points = Array.isArray(device.points) ? applyPointOverrides(device.points, siteOverride) : device.points;
    const morePoints = device.morePoints ? applyPointOverrides(device.morePoints, siteOverride) : undefined;
    const templateOverride = splitTemplateAndExtraOverrides(siteOverride, device.morePoints);
    const mergedOverrides = mergePointOverrides(device.pointOverrides, templateOverride);
    devices.push({
      ...device,
      id: device.id ?? buildSiteUuid(parsed.prefix, '4000', nextDeviceIndex++),
      points,
      ...(morePoints ? { morePoints } : {}),
      ...(Object.keys(mergedOverrides).length > 0 && device.template ? { pointOverrides: mergedOverrides } : {}),
    });
  };

  pushDevice({
    sourceKey: 'temperature',
    code: 'temperature-uid20',
    name: '温度采集模块（UID 20）',
    type: 'TEMPERATURE_MODULE',
    sampleSeconds: entry.defaults.ioSampleSeconds,
    points: temperaturePoints,
  });
  pushDevice({
    sourceKey: 'waterflow',
    code: 'flow-uid10',
    name: '总冷冻水流量计（UID 10）',
    type: 'FLOW_METER',
    sampleSeconds: entry.defaults.ioSampleSeconds,
    points: [
      createPoint('flow_meter', '总冷冻水流量', {
        unit: 'm3/h',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        address: 'UID10 保持寄存器 1',
        qualityProfile: 'flow-meter',
        critical: true,
      }),
      createPoint('flow_velocity', '总冷冻水流速', {
        unit: 'm/s',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        address: 'UID10 保持寄存器 5',
      }),
      ...(isolated
        ? [
            createPoint('header_diff_pressure', '总管压差', {
              unit: 'kPa',
              pointType: 'TELEMETRY',
              valueType: 'NUMBER',
              semanticRole: 'HEADER_DIFF_PRESSURE',
            }),
          ]
        : []),
    ],
  });

  for (const unit of units) {
    pushDevice(buildChillerMeterDevice(unit, entry, returnChannelCode));
  }

  pushDevice({
    sourceKey: 'ammeter-total',
    code: 'meter-total',
    name: '空调总电表',
    type: 'HVAC_POWER_METER',
    sampleSeconds: entry.defaults.meterSampleSeconds,
    points: [
      createPoint('power_total', '空调总有功功率', {
        unit: 'kW',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'hvac_meter.active_power',
        semanticRole: 'ACTIVE_POWER',
        qualityProfile: 'power-meter',
      }),
      createPoint('active_energy_total', '空调总累计电量', {
        unit: 'kWh',
        pointType: 'COUNTER',
        valueType: 'NUMBER',
        sourceKey: 'hvac_meter.energy',
      }),
    ],
  });
  pushDevice({
    sourceKey: 'btu-calc',
    code: 'btu-calc',
    name: '冷量计算设备',
    type: 'BTU_METER',
    sampleSeconds: entry.defaults.ioSampleSeconds,
    points: [
      createPoint('supply_water_temperature', '冷冻水供水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.supply_water_temperature',
        semanticRole: 'SUPPLY_WATER_TEMP',
        qualityProfile: 'chilled-water',
        normal: { min: 5, max: 8 },
      }),
      createPoint('return_water_temperature', '冷冻水回水温度', {
        unit: 'Cel',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.return_water_temperature',
        semanticRole: 'RETURN_WATER_TEMP',
        qualityProfile: 'chilled-water',
        normal: { min: 9, max: 14 },
      }),
      createPoint('temperature_difference', '供回水温差', {
        unit: 'K',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.temperature_difference',
        qualityProfile: 'chilled-delta',
        normal: { min: 3, max: 6 },
      }),
      createPoint('flow_rate', '冷冻水流量', {
        unit: 'm3/h',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.flow_rate',
        semanticRole: 'WATER_FLOW',
      }),
      createPoint('instant_cooling_capacity', '瞬时制冷量', {
        unit: 'kW',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.instant_cooling_capacity',
        semanticRole: 'COOLING_LOAD',
        qualityProfile: 'cooling-load',
        critical: true,
      }),
      createPoint('accumulated_cooling_energy', '累计供冷量', {
        unit: 'kWh',
        pointType: 'COUNTER',
        valueType: 'NUMBER',
        sourceKey: 'btu_meter.accumulated_cooling_energy',
        qualityProfile: 'cooling-counter',
        critical: true,
      }),
    ],
  });
  pushDevice({
    sourceKey: 'chwp-main',
    code: 'chwp-main',
    name: '冷冻水泵（总管）',
    type: 'PROVISIONAL_READINGS',
    sampleSeconds: entry.defaults.ioSampleSeconds,
    points: [
      createPoint('run_state', '运行状态', {
        pointType: 'TELEMETRY',
        valueType: 'STRING',
        sourceKey: 'chwp.run_state',
        qualityProfile: 'control-run-state',
      }),
      createPoint('flow_rate', '冷冻水流量', {
        unit: 'm3/h',
        pointType: 'TELEMETRY',
        valueType: 'NUMBER',
        sourceKey: 'chwp.flow_rate',
        from: ['waterflow', 'flow_meter'],
      }),
    ],
  });

  if (zoneProbeCode) {
    pushDevice({
      sourceKey: 'room',
      code: 'room',
      name: '室内环境温度',
      type: 'PROVISIONAL_READINGS',
      sampleSeconds: entry.defaults.ioSampleSeconds,
      points: [
        createPoint('room_temperature', '大厅室内温度', {
          unit: 'Cel',
          pointType: 'TELEMETRY',
          valueType: 'NUMBER',
          sourceKey: 'zone.temperature',
          semanticRole: 'ZONE_TEMP',
          from: ['temperature', zoneProbeCode],
          qualityProfile: 'room',
        }),
      ],
    });
  }

  for (const unit of units) {
    pushDevice(buildChillerControllerDevice(unit, entry, isolated, valveIds));
  }
  for (const device of buildAuxDevices(
    parsed.prefix,
    entry,
    isolated,
    parsed.counts.chwp,
    200,
    'chwp',
    '冷冻泵',
    'PUMP_CONTROLLER',
    true,
    false,
    units,
  )) {
    pushDevice(device);
  }
  for (const device of buildAuxDevices(
    parsed.prefix,
    entry,
    isolated,
    parsed.counts.cwp,
    300,
    'cwp',
    '冷却泵',
    'PUMP_CONTROLLER',
    true,
    false,
    units,
  )) {
    pushDevice(device);
  }
  for (const device of buildAuxDevices(
    parsed.prefix,
    entry,
    isolated,
    parsed.counts.towers,
    100,
    'tower',
    '冷却塔',
    'COOLING_TOWER_CONTROLLER',
    false,
    true,
    units,
  )) {
    pushDevice(device);
  }

  for (const [index, extraDevice] of parsed.extraDevices.entries()) {
    pushDevice({
      id: isString(extraDevice.id) ? extraDevice.id : buildSiteUuid(parsed.prefix, '4000', 501 + index),
      code: String(extraDevice.code),
      name: String(extraDevice.name),
      sourceKey: String(extraDevice.sourceKey),
      ...(isString(extraDevice.type) ? { type: extraDevice.type } : {}),
      ...(isString(extraDevice.template) ? { template: extraDevice.template } : {}),
      ...(isString(extraDevice.asset) ? { asset: extraDevice.asset } : {}),
      ...(isFiniteNumber(extraDevice.sampleSeconds) ? { sampleSeconds: extraDevice.sampleSeconds } : {}),
      ...(Array.isArray(extraDevice.points)
        ? { points: extraDevice.points.filter(isRecord).map((point) => ({ ...point, code: String(point.code) })) }
        : {}),
    });
  }

  const physicsChecks = buildPhysicsChecks(
    entry,
    units,
    allRunning,
    supplyChannelCode,
    returnChannelCode,
    cwHeaderEnteringCode,
  );
  const resolvedTimezone = manifest.timezone ?? entry.defaults.timezone;
  const siteRecord = isRecord(raw.site) ? raw.site : {};
  const buildingPlan = Object.hasOwn(siteRecord, 'buildingPlan')
    ? (isRecord(siteRecord.buildingPlan) ? parseBuildingPlan(siteRecord.buildingPlan) : null)
    : buildDefaultBuildingPlan(manifest.siteName, parsed.building.floors, parsed.building.width, parsed.building.depth);

  return {
    tenantId: manifest.tenantId ?? entry.defaults.tenantId,
    site: {
      id: buildSiteUuid(parsed.prefix, '1000', 1),
      code: manifest.siteCode,
      name: manifest.siteName,
      timezone: resolvedTimezone,
      buildingPlan,
    },
    space: { id: buildSiteUuid(parsed.prefix, '2000', 1), ...entry.defaults.space },
    gateway: {
      id: buildSiteUuid(parsed.prefix, '4000', 99),
      code: `${manifest.siteCode}-edge`,
      name: `${manifest.siteName}边缘网关`,
    },
    devices,
    assets,
    assetRelationships,
    ...(Object.keys(nameplates).length > 0 ? { nameplateCatalog: nameplates } : {}),
    qualityProfiles,
    physicsChecks,
    measurement: {
      ...entry.measurement,
      cooling: [
        {
          kind: 'cooling',
          subject: { device: 'btu-calc', point: 'instant_cooling_capacity' },
          supply: { device: 'temperature-uid20', point: supplyChannelCode },
          return: { device: 'temperature-uid20', point: returnChannelCode },
          flow: { device: 'flow-uid10', point: 'flow_meter' },
          power: { device: 'meter-total', point: 'power_total' },
        },
      ],
    },
    energy: {
      plantName: entry.defaults.space.name,
      totalMeter: parsed.meterTopology === 'dedicated-main-meter' ? 'ammeter-total' : { kind: 'sum-of-sub-meters' },
      ...(parsed.meterTopology !== 'dedicated-main-meter' ? { checkMeters: ['ammeter-total'] } : {}),
      branchMeters: units.map((unit) => unit.meterSourceKey),
      coolingMeter: 'btu-calc',
      tariff: { ...entry.defaults.tariff, timezone: resolvedTimezone },
    },
    intelligence: {
      ...(manifest.alarmRules ? { alarmRules: manifest.alarmRules } : {}),
      diagnosis: {
        lowDeltaT: {
          asset: loopCode,
          device: 'btu-calc',
          cron: entry.defaults.lowDeltaT.cron,
          enabled: entry.defaults.lowDeltaT.enabled,
          firstRevision: {
            minimumDeltaTC: entry.defaults.lowDeltaT.minimumDeltaTC,
            windowMinutes: entry.defaults.lowDeltaT.windowMinutes,
          },
          note: entry.defaults.lowDeltaT.note,
        },
      },
    },
  };
}

function getDevicePointRecord(device: TemplateOnboardingDevice, pointCode: string): Record<string, unknown> | null {
  const overrideEntry = device.pointOverrides?.[pointCode];
  const inlinePoint = Array.isArray(device.points)
    ? device.points.find((point) => point.code === pointCode)
    : undefined;
  if (!overrideEntry && !inlinePoint) return null;
  return {
    ...(inlinePoint ? inlinePoint : {}),
    ...(overrideEntry ? overrideEntry : {}),
  };
}

function parseRegisterAddress(device: TemplateOnboardingDevice, pointCode: string): number | null {
  const pointRecord = getDevicePointRecord(device, pointCode);
  if (!pointRecord) return null;
  if (isRecord(pointRecord.sourceMetadata) && isIntInRange(pointRecord.sourceMetadata.registerAddr, 0, 65535)) {
    return pointRecord.sourceMetadata.registerAddr;
  }
  const address = pointRecord.address;
  if (!isString(address)) return null;
  const registerMatch = address.match(/保持寄存器\s*(\d+)/u) ?? address.match(/(\d+)\s*$/u);
  if (!registerMatch) return null;
  const parsed = Number(registerMatch[1]);
  return isIntInRange(parsed, 0, 65535) ? parsed : null;
}

function parseStartKw(device: TemplateOnboardingDevice): number | null {
  const runState = getDevicePointRecord(device, 'run_state');
  const address = runState?.address;
  if (!isString(address)) return null;
  const match = address.match(/功率\s*>\s*([0-9]+(?:\.[0-9]+)?)\s*kW/u);
  if (!match) return null;
  const parsed = Number(match[1]);
  return isFiniteNumber(parsed) ? parsed : null;
}

function resolveAssetFeederAuxiliaryPower(
  assetId: string | undefined,
  expanded: TemplateOnboardingProfile,
): number | undefined {
  if (!assetId) return undefined;
  const asset = expanded.assets.find((item) => item.id === assetId);
  if (!asset?.nameplate) return undefined;
  const plate = isString(asset.nameplate) ? expanded.nameplateCatalog?.[asset.nameplate] : asset.nameplate;
  if (!isRecord(plate)) return undefined;
  if (Array.isArray(plate.unconfirmed) && plate.unconfirmed.includes('feederAuxiliaryPowerKw')) {
    return undefined;
  }
  return isNonNegativeNumber(plate.feederAuxiliaryPowerKw) ? plate.feederAuxiliaryPowerKw : undefined;
}

function resolveHeaderChannelsFromExpanded(
  expanded: TemplateOnboardingProfile,
  explicitHeader: { readonly supply: number; readonly return: number } | null,
): { readonly supplyCh: string; readonly returnCh: string } {
  const measurement = isRecord(expanded.measurement) ? expanded.measurement : null;
  const cooling = measurement && Array.isArray(measurement.cooling) ? measurement.cooling[0] : null;
  const coolingRecord = isRecord(cooling) ? cooling : null;
  const supplyRecord = coolingRecord && isRecord(coolingRecord.supply) ? coolingRecord.supply : null;
  const returnRecord = coolingRecord && isRecord(coolingRecord.return) ? coolingRecord.return : null;

  const supplyFromMeasurement = supplyRecord && isString(supplyRecord.point) ? supplyRecord.point : null;
  const returnFromMeasurement = returnRecord && isString(returnRecord.point) ? returnRecord.point : null;
  if (supplyFromMeasurement && returnFromMeasurement) {
    return { supplyCh: supplyFromMeasurement, returnCh: returnFromMeasurement };
  }

  const tempDevice = expanded.devices.find((device) => device.sourceKey === 'temperature');
  const tempPoints = Array.isArray(tempDevice?.points) ? tempDevice.points : [];
  const supplyFromTemp = tempPoints.find((point) => point.name === '冷冻水总供水温度')?.code ?? null;
  const returnFromTemp = tempPoints.find((point) => point.name === '冷冻水总回水温度')?.code ?? null;

  return {
    supplyCh:
      supplyFromMeasurement
      ?? supplyFromTemp
      ?? `t${explicitHeader?.supply ?? 18}`,
    returnCh:
      returnFromMeasurement
      ?? returnFromTemp
      ?? `t${explicitHeader?.return ?? 19}`,
  };
}

/** Build a companion edge-plant.json config deterministically from a declarative or expanded site manifest. */
export function buildArchetypeEdgePlant(
  rawOrExpanded: TemplateOnboardingProfile | (Record<string, unknown> & { archetype: unknown }),
  catalog: ReadonlyMap<string, PlantArchetypeEntry> = loadPlantArchetypeCatalog(),
): Record<string, unknown> {
  const expanded = expandSiteArchetype(rawOrExpanded, catalog);
  const declared = hasArchetypeKey(rawOrExpanded) ? parseSiteArchetypeDeclaration(rawOrExpanded).archetype : null;
  const entry = declared ? catalog.get(declared.key) : undefined;

  const meters = expanded.devices.filter(
    (device) => isString(device.sourceKey) && device.sourceKey.startsWith('ammeter-unit'),
  );
  const { supplyCh, returnCh } = resolveHeaderChannelsFromExpanded(expanded, declared?.headerChannels ?? null);
  const tempDevice = expanded.devices.find((device) => device.sourceKey === 'temperature');
  const flowDevice = expanded.devices.find((device) => device.sourceKey === 'waterflow');

  const activeChannels = Array.isArray(tempDevice?.points)
    ? tempDevice.points
      .filter((point) => (point.status ?? 'ACTIVE') === 'ACTIVE')
      .map((point) => Number((point.address ?? '').match(/(\d+)$/)?.[1] ?? 0) - 30400)
      .filter((channel) => Number.isInteger(channel) && channel > 0)
      .sort((left, right) => left - right)
    : [];

  const meterPollIntervalSec = entry?.defaults.meterSampleSeconds ?? meters[0]?.sampleSeconds ?? 300;
  const controllerDevicesByAsset = new Map<string, TemplateOnboardingDevice>();
  for (const device of expanded.devices) {
    if (device.asset && device.code.startsWith('ctrl-') && !controllerDevicesByAsset.has(device.asset)) {
      controllerDevicesByAsset.set(device.asset, device);
    }
  }
  const assetsById = new Map(expanded.assets.map((asset) => [asset.id, asset]));

  return {
    enabled: true,
    serialPort: '/dev/ttyAS3',
    requestTimeoutMs: 1000,
    meters: {
      pollIntervalSec: meterPollIntervalSec,
      freshWindowSec: meterPollIntervalSec * 3,
      devices: meters.map((device, index) => {
        const binding = declared?.unitBindings[index];
        const parsedUnitId = Number(device.code.replace(/^meter-uid/u, ''));
        const unitId =
          binding?.unitId ?? (Number.isInteger(parsedUnitId) && parsedUnitId > 0 ? parsedUnitId : index + 1);
        const asset = device.asset ? assetsById.get(device.asset) : undefined;
        const controller = device.asset ? controllerDevicesByAsset.get(device.asset) : undefined;
        const controllerDeviceKey =
          controller?.sourceKey
          ?? controller?.code
          ?? `ctrl-${binding?.code ?? asset?.code ?? `chiller-${UNIT_LETTERS[index] ?? String(index + 1)}`}`;
        const powerRegisterAddr =
          parseRegisterAddress(device, 'power_total') ?? binding?.powerRegisterAddr ?? 36;
        const energyRegisterAddr =
          parseRegisterAddress(device, 'active_energy_total') ?? binding?.energyRegisterAddr ?? 60;
        const startKw = entry?.defaults.defaultChillerStartKw ?? parseStartKw(device) ?? 12.75;
        const feederAuxiliaryPowerKw =
          resolveAssetFeederAuxiliaryPower(device.asset, expanded) ?? binding?.feederAuxiliaryPowerKw;

        return {
          unitId,
          deviceKey: device.sourceKey,
          controllerDeviceKey,
          powerRegisterAddr,
          powerScale: 0.1,
          energyRegisterAddr,
          energyScale: 1,
          startKw,
          stopKw: entry?.defaults.defaultChillerStopKw ?? 5,
          ...(feederAuxiliaryPowerKw != null ? { feederAuxiliaryPowerKw } : {}),
        };
      }),
      synthesizedTotal: {
        deviceKey: 'ammeter-total',
        sourceDeviceKeys: meters.map((device) => device.sourceKey),
      },
    },
    flowMeter: {
      pollIntervalSec: flowDevice?.sampleSeconds ?? entry?.defaults.ioSampleSeconds ?? 60,
      freshWindowSec: (flowDevice?.sampleSeconds ?? entry?.defaults.ioSampleSeconds ?? 60) * 3,
      unitId: 10,
      deviceKey: 'waterflow',
      registerBase: 1,
      registerCount: 5,
      flowRegisterOffset: 0,
      flowScale: 1,
      flowDivisor: 35.315,
      velocityRegisterOffset: 4,
      velocityScale: 0.3048,
      velocityDivisor: 3600,
      pumpMirror: {
        deviceKey: 'chwp-main',
        flowPointCode: 'flow_rate',
        runningThreshold: entry?.defaults.pumpMirrorThresholdM3h ?? 10,
      },
    },
    concentrator: {
      pollIntervalSec: tempDevice?.sampleSeconds ?? entry?.defaults.ioSampleSeconds ?? 60,
      unitId: 20,
      activeChannels,
      tempDeviceKey: 'temperature',
      voltageDeviceKey: 'temperature-voltage',
      rssiDeviceKey: 'temperature-rssi',
      statusDeviceKey: 'temperature-status',
      lowBatteryMv: 2700,
      copyRoutes: [
        {
          sourceKey: supplyCh,
          targets: [{ deviceKey: 'btu-calc', pointCode: 'supply_water_temperature' }],
        },
        {
          sourceKey: returnCh,
          targets: [{ deviceKey: 'btu-calc', pointCode: 'return_water_temperature' }],
        },
      ],
    },
    btuCalculator: {
      deviceKey: 'btu-calc',
      supplyTempKey: supplyCh,
      returnTempKey: returnCh,
      specificHeatFactor: entry?.defaults.specificHeatFactor ?? 1.163,
      minPlantPowerKw: entry?.defaults.minPlantPowerKw ?? 20,
      integrationMaxGapSec: 600,
    },
    doControl: { enabled: false },
  };
}

/** Generate a compact declarative archetype site.json (<= 180 lines), edge-plant.json, and alarm-rules.json. */
export function generateArchetypeSiteScaffold(
  options: ArchetypeScaffoldOptions,
  catalog: ReadonlyMap<string, PlantArchetypeEntry> = loadPlantArchetypeCatalog(),
): {
  readonly site: Record<string, unknown> & { archetype: unknown };
  readonly edgePlant: Record<string, unknown>;
  readonly alarmRules: Record<string, unknown>;
} {
  const entry = catalog.get(options.archetype);
  if (!entry) {
    throw new Error(`unknown plant archetype ${options.archetype}`);
  }
  const chillers = options.chillers ?? 2;
  const code = options.code.trim();
  const site: Record<string, unknown> & { archetype: unknown } = {
    tenantId: options.tenantId?.trim() || entry.defaults.tenantId,
    site: {
      code,
      name: options.name.trim(),
      timezone: options.timezone?.trim() || entry.defaults.timezone,
    },
    archetype: {
      key: entry.archetypeKey,
      prefix: options.prefix.trim().toLowerCase(),
      counts: {
        chillers,
        chwp: options.chwp ?? chillers,
        cwp: options.cwp ?? chillers,
        towers: options.towers ?? chillers,
      },
      meterTopology: options.meterTopology ?? 'sum-of-sub-meters',
      unitBindings: Array.from({ length: chillers }, (_, index) => ({
        unitId: index + 1,
        powerRegisterAddr: 36,
        energyRegisterAddr: 60,
      })),
      building: {
        floors: options.floors ?? DEFAULT_BUILDING.floors,
        width: options.width ?? DEFAULT_BUILDING.width,
        depth: options.depth ?? DEFAULT_BUILDING.depth,
      },
    },
    intelligence: { alarmRules: `${code}.alarm-rules.json` },
  };
  const problems = validateSiteArchetype(site, catalog);
  if (problems.length > 0) {
    throw new Error(`invalid archetype scaffold options:\n${problems.join('\n')}`);
  }
  const alarmRules: Record<string, unknown> = {
    readingGaps: entry.alarmRulesDefaults.readingGaps,
    dataQuality: entry.alarmRulesDefaults.dataQuality,
    deviceUntrusted: entry.alarmRulesDefaults.deviceUntrusted,
    rules: [
      {
        code: `${code}-chw-supply-temp-high`,
        title: '冷冻水供水温度偏高',
        severity: 'MINOR',
        raise: {
          kind: 'THRESHOLD',
          input: 'btu-calc/supply_water_temperature',
          operator: 'GT',
          value: entry.alarmRulesDefaults.supplyHighC,
          windowSeconds: 600,
        },
        clear: {
          kind: 'THRESHOLD',
          input: 'btu-calc/supply_water_temperature',
          operator: 'LTE',
          value: entry.alarmRulesDefaults.supplyClearC,
          windowSeconds: 300,
        },
      },
    ],
  };
  return { site, edgePlant: buildArchetypeEdgePlant(site, catalog), alarmRules };
}
