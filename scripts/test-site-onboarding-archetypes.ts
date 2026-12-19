import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildArchetypeEdgePlant,
  expandSiteArchetype,
  loadPlantArchetypeCatalog,
  validateSiteArchetype,
} from './lib/site-onboarding-archetypes.ts';
import { buildWave1ImportRows, buildWave2PointImportRows } from './site-onboarding-http.ts';
import { generateSiteBundle } from './site-onboarding-init.ts';
import {
  buildOnboardingSql,
  checkSiteFile,
  expandPoints,
  pointStatus,
  type OnboardingProfile,
  type TemplateOnboardingProfile,
} from './site-onboarding.mjs';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getRecord(container: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = container[key];
  assert.ok(isRecord(value), `expected ${key} to be a record object`);
  return value;
}

function isRecordArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.every(isRecord);
}

function getRecordArray(container: Record<string, unknown>, key: string): Array<Record<string, unknown>> {
  const value = container[key];
  assert.ok(isRecordArray(value), `expected ${key} to be an array of record objects`);
  return value;
}

function isTemplateProfile(value: unknown): value is TemplateOnboardingProfile {
  if (!isRecord(value) || !isRecord(value.site)) return false;
  if (typeof value.site.id !== 'string' || typeof value.site.code !== 'string') return false;
  if (!Array.isArray(value.assets)) return false;
  if (!value.assets.every((item) => isRecord(item) && typeof item.id === 'string' && typeof item.code === 'string')) {
    return false;
  }
  if (!Array.isArray(value.devices)) return false;
  return value.devices.every(
    (item) =>
      isRecord(item)
      && typeof item.id === 'string'
      && typeof item.code === 'string'
      && (item.points === undefined || item.points === 'meter' || Array.isArray(item.points)),
  );
}

function parseSongyaxuanProfile(rawText: string): TemplateOnboardingProfile {
  const parsed: unknown = JSON.parse(rawText);
  assert.ok(isTemplateProfile(parsed), 'songyaxuan.site.json must match TemplateOnboardingProfile');
  return parsed;
}

function getEdgeMeterDevices(edgePlant: Record<string, unknown>): Array<Record<string, unknown>> {
  const meters = getRecord(edgePlant, 'meters');
  return getRecordArray(meters, 'devices');
}

const songyaxuanRaw = readFileSync(new URL('../deploy/sites/songyaxuan.site.json', import.meta.url), 'utf8');
const songyaxuan = parseSongyaxuanProfile(songyaxuanRaw);
const songyaxuanLineCount = songyaxuanRaw.split('\n').length - (songyaxuanRaw.endsWith('\n') ? 1 : 0);

function lineCount(obj: unknown): number {
  return JSON.stringify(obj, null, 2).split('\n').length;
}

function assetTypeCounts(assets: ReadonlyArray<{ type?: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const asset of assets) {
    const key = asset.type ?? 'UNKNOWN';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function activeSemanticRoles(profile: TemplateOnboardingProfile | OnboardingProfile): Set<string> {
  const roles = new Set<string>();
  for (const device of profile.devices) {
    for (const point of expandPoints(device, profile.meterPoints)) {
      if (pointStatus(point) === 'ACTIVE' && point.semanticRole) {
        roles.add(point.semanticRole);
      }
    }
  }
  return roles;
}

function makeSongyaxuanFixture(): Record<string, unknown> & { archetype: Record<string, unknown> } {
  return {
    tenantId: '01900000-0000-7000-8000-000000000001',
    site: { code: 'songyaxuan-arch', name: '松雅轩（模板校验）', timezone: 'Asia/Shanghai' },
    archetype: {
      key: 'legacy-parallel-relay-plant.v1',
      prefix: '01a15000',
      counts: { chillers: 4, chwp: 4, cwp: 4, towers: 4 },
      meterTopology: 'feeder-combined-aux',
      headerChannels: { supply: 18, return: 16, cwEntering: 5, outdoor: 15 },
      unitBindings: [
        {
          unitId: 4,
          powerRegisterAddr: 36,
          energyRegisterAddr: 60,
          ratedPowerKw: 127.5,
          ratedCapacityKw: 572,
          chwLeavingChannel: 1,
          cwLeavingChannel: 6,
        },
        {
          unitId: 3,
          powerRegisterAddr: 36,
          energyRegisterAddr: 60,
          ratedPowerKw: 127.5,
          ratedCapacityKw: 572,
          chwLeavingChannel: 2,
          cwLeavingChannel: 7,
        },
        {
          unitId: 5,
          powerRegisterAddr: 36,
          energyRegisterAddr: 60,
          ratedPowerKw: 127.5,
          ratedCapacityKw: 572,
          feederAuxiliaryPowerKw: 30,
          chwLeavingChannel: 3,
          cwLeavingChannel: 8,
        },
        {
          unitId: 2,
          powerRegisterAddr: 36,
          energyRegisterAddr: 60,
          ratedPowerKw: 127.5,
          ratedCapacityKw: 572,
          feederAuxiliaryPowerKw: 30,
          chwLeavingChannel: 4,
          cwLeavingChannel: 9,
        },
      ],
      wirelessProbes: [
        { channel: 53, name: '大厅室内温度（通道 53）' },
        { channel: 54, name: '宴会厅室内温度（通道 54）' },
      ],
      building: { floors: 2, width: 24, depth: 16 },
    },
    intelligence: { alarmRules: 'songyaxuan-arch.alarm-rules.json' },
  };
}

function makeFakeAlarmRules(): Record<string, unknown> {
  return {
    readingGaps: { title: '关键点位读数中断', summary: '超过 10 分钟未更新。', severity: 'MAJOR', ageSeconds: 600 },
    rules: [],
  };
}

test('both plant archetypes scaffold compact site.json, pass checkSiteFile, compile SQL, and build Wave 1/2 API rows', () => {
  const catalog = loadPlantArchetypeCatalog();
  assert.ok(catalog.has('legacy-parallel-relay-plant.v1'));
  assert.ok(catalog.has('standard-vfd-isolated-plant.v1'));

  for (const key of ['legacy-parallel-relay-plant.v1', 'standard-vfd-isolated-plant.v1'] as const) {
    const bundle = generateSiteBundle({
      archetype: key,
      code: `demo-${key.slice(0, 6)}`,
      name: `示范站-${key}`,
      prefix: key.startsWith('legacy') ? '01a41000' : '01a42000',
      chillers: 2,
      floors: 3,
      width: 28,
      depth: 18,
    });
    assert.ok(Object.hasOwn(bundle.site, 'archetype'), `${key} scaffold missing archetype block`);
    const site: Record<string, unknown> & { archetype: unknown } = {
      ...bundle.site,
      archetype: bundle.site.archetype,
    };
    const lines = lineCount(site);
    assert.ok(lines <= 180, `${key} site.json has ${lines} lines (> 180)`);
    assert.ok(
      lines <= songyaxuanLineCount * 0.1,
      `${key} site.json (${lines}) is not >= 90% smaller than songyaxuan (${songyaxuanLineCount})`,
    );
    assert.deepEqual(checkSiteFile(site, bundle.alarmRules), []);

    const compiled = buildOnboardingSql(site);
    assert.ok(compiled.deviceCount > 0 && compiled.pointCount > 0);
    assert.match(compiled.registry, /INSERT INTO core_registry\.sites/);

    const expanded = expandSiteArchetype(site);
    const wave1 = buildWave1ImportRows(site);
    assert.ok(wave1.some((row) => row.resourceType === 'SPACE'));
    assert.ok(wave1.some((row) => row.resourceType === 'ASSET'));
    const deviceIds = new Map(
      wave1
        .filter((row) => row.resourceType === 'DEVICE')
        .map((row) => [row.externalId, `01a49999-4000-7000-8000-${row.rowNumber.toString(16).padStart(12, '0')}`]),
    );
    const wave2 = buildWave2PointImportRows(site, deviceIds);
    assert.ok(wave2.length > 0 && wave2.every((row) => row.resourceType === 'POINT'));

    if (key === 'standard-vfd-isolated-plant.v1') {
      const roles = activeSemanticRoles(expanded);
      for (const role of [
        'VALVE_FEEDBACK',
        'VALVE_COMMAND',
        'VFD_FREQUENCY',
        'VFD_FREQUENCY_COMMAND',
        'HEADER_DIFF_PRESSURE',
        'BRANCH_FLOW',
      ]) {
        assert.ok(roles.has(role), `standard archetype missing semanticRole ${role}`);
      }
      assert.ok((expanded.assetRelationships ?? []).some((rel) => rel.role === 'ISOLATES'));
      assert.ok((expanded.assetRelationships ?? []).some((rel) => rel.role === 'FEEDS_HEADER'));
      assert.ok(expanded.assets.some((asset) => asset.type === 'ISOLATION_VALVE'));

      const ctrlChillerPoints = expandPoints(expanded.devices.find((device) => device.code === 'ctrl-chiller-a'));
      assert.ok(
        ctrlChillerPoints.some(
          (point) => point.code === 'set_chw_supply_temp' && point.pointType === 'COMMAND' && point.writable === true,
        ),
      );
      const valveAsset = expanded.assets.find((asset) => asset.code === 'mv-chw-a');
      assert.ok(valveAsset, 'expected ISOLATION_VALVE mv-chw-a');
      const valveFeedback = ctrlChillerPoints.find((point) => point.code === 'valve_feedback');
      const valveCommand = ctrlChillerPoints.find((point) => point.code === 'valve_command');
      assert.equal(valveFeedback?.asset, valveAsset.id);
      assert.equal(valveCommand?.asset, valveAsset.id);

      const chwpPoints = expandPoints(expanded.devices.find((device) => device.code === 'ctrl-chwp-1'));
      assert.deepEqual(
        new Map(chwpPoints.map((point) => [point.code, point.sourceKey])),
        new Map([
          ['run_state', 'chwp.run_state'],
          ['frequency', 'chwp.frequency'],
          ['power_total', 'chwp.power'],
          ['set_frequency', 'chwp.set_frequency'],
        ]),
      );

      const cwpPoints = expandPoints(expanded.devices.find((device) => device.code === 'ctrl-cwp-1'));
      assert.deepEqual(
        new Map(cwpPoints.map((point) => [point.code, point.sourceKey])),
        new Map([
          ['run_state', 'cwp.run_state'],
          ['frequency', 'cwp.frequency'],
          ['power_total', 'cwp.power'],
          ['set_frequency', 'cwp.set_frequency'],
        ]),
      );
    } else {
      assert.equal((expanded.assetRelationships ?? []).some((rel) => rel.role === 'ISOLATES'), false);
    }
  }
});

test('archetype expansion, SQL compilation, import rows, and edge-plant generation are deterministic and preserve non-archetype profiles', () => {
  assert.equal(expandSiteArchetype(songyaxuan), songyaxuan, 'non-archetype profile must be returned untouched');

  const fixture = makeSongyaxuanFixture();
  const expanded1 = expandSiteArchetype(fixture);
  const expanded2 = expandSiteArchetype(fixture);
  assert.equal(JSON.stringify(expanded1), JSON.stringify(expanded2));
  assert.equal(JSON.stringify(expandSiteArchetype(expanded1)), JSON.stringify(expanded1));

  const sql1 = buildOnboardingSql(fixture);
  const sql2 = buildOnboardingSql(fixture);
  assert.deepEqual(sql1, sql2);

  const w1a = buildWave1ImportRows(fixture);
  const w1b = buildWave1ImportRows(fixture);
  assert.deepEqual(w1a, w1b);
  const devIds = new Map(
    w1a
      .filter((row) => row.resourceType === 'DEVICE')
      .map((row) => [row.externalId, `01a48888-4000-7000-8000-${row.rowNumber.toString(16).padStart(12, '0')}`]),
  );
  assert.deepEqual(buildWave2PointImportRows(fixture, devIds), buildWave2PointImportRows(fixture, devIds));

  const edge1 = buildArchetypeEdgePlant(fixture);
  const edge2 = buildArchetypeEdgePlant(fixture);
  assert.equal(JSON.stringify(edge1), JSON.stringify(edge2));
  const sourceKeys = new Set(expanded1.devices.map((device) => device.sourceKey));
  for (const meter of getEdgeMeterDevices(edge1)) {
    assert.ok(typeof meter.deviceKey === 'string' && sourceKeys.has(meter.deviceKey), `missing edge meter deviceKey ${String(meter.deviceKey)}`);
  }
});

test('buildArchetypeEdgePlant produces identical output for declarative and expanded non-default manifests', () => {
  const legacyFixture: Record<string, unknown> & { archetype: Record<string, unknown> } = {
    tenantId: '01900000-0000-7000-8000-000000000001',
    site: { code: 'nondefault-legacy', name: '非默认老旧冷站', timezone: 'Asia/Shanghai' },
    archetype: {
      key: 'legacy-parallel-relay-plant.v1',
      prefix: '01a51000',
      counts: { chillers: 2, chwp: 2, cwp: 2, towers: 2 },
      meterTopology: 'feeder-combined-aux',
      headerChannels: { supply: 21, return: 22, cwEntering: 23, outdoor: 24 },
      unitBindings: [
        {
          unitId: 7,
          code: 'chiller-alpha',
          powerRegisterAddr: 104,
          energyRegisterAddr: 120,
          ratedPowerKw: 110,
          feederAuxiliaryPowerKw: 22.5,
          chwLeavingChannel: 3,
          cwLeavingChannel: 4,
        },
        {
          unitId: 8,
          code: 'chiller-beta',
          powerRegisterAddr: 136,
          energyRegisterAddr: 160,
          ratedPowerKw: 110,
          chwLeavingChannel: 5,
          cwLeavingChannel: 6,
        },
      ],
    },
  };
  const legacyExpanded = expandSiteArchetype(legacyFixture);
  const fromDeclarative = buildArchetypeEdgePlant(legacyFixture);
  const fromExpanded = buildArchetypeEdgePlant(legacyExpanded);
  assert.deepEqual(fromExpanded, fromDeclarative);

  const btu = getRecord(fromExpanded, 'btuCalculator');
  assert.equal(btu.supplyTempKey, 't21');
  assert.equal(btu.returnTempKey, 't22');
  const meters = getEdgeMeterDevices(fromExpanded);
  assert.equal(meters[0]?.unitId, 7);
  assert.equal(meters[0]?.controllerDeviceKey, 'ctrl-chiller-alpha');
  assert.equal(meters[0]?.powerRegisterAddr, 104);
  assert.equal(meters[0]?.energyRegisterAddr, 120);
  assert.equal(meters[0]?.feederAuxiliaryPowerKw, 22.5);
  assert.equal(meters[1]?.unitId, 8);
  assert.equal(meters[1]?.powerRegisterAddr, 136);
  assert.equal(meters[1]?.energyRegisterAddr, 160);
  assert.equal(Object.hasOwn(meters[1] ?? {}, 'feederAuxiliaryPowerKw'), false);

  const vfdBundle = generateSiteBundle({
    archetype: 'standard-vfd-isolated-plant.v1',
    code: 'nondefault-vfd',
    name: '非默认变频冷站',
    prefix: '01a52000',
    chillers: 2,
  });
  const vfdSite: Record<string, unknown> & { archetype: unknown } = {
    ...vfdBundle.site,
    archetype: vfdBundle.site.archetype,
  };
  const vfdExpanded = expandSiteArchetype(vfdSite);
  assert.deepEqual(buildArchetypeEdgePlant(vfdExpanded), buildArchetypeEdgePlant(vfdSite));
  assert.equal(getRecord(buildArchetypeEdgePlant(vfdExpanded), 'meters').pollIntervalSec, 60);
});

test('pointOverrides shallow-merges per point code and preserves base address and qualityProfile', () => {
  const fixture = makeSongyaxuanFixture();
  const arch = fixture.archetype;
  const bindings = getRecordArray(arch, 'unitBindings');
  bindings[0]!.pointOverrides = {
    power_total: { name: 'A机组定制有功功率', unit: 'kW' },
  };
  arch.pointOverrides = {
    'meter-uid4': {
      power_total: { sourceKey: 'custom.chiller_a.power' },
      chw_leaving_temperature: { name: 'A机定制蒸发出水' },
    },
    'meter-uid3': {
      power_total: { name: 'B机组定制功率' },
    },
  };

  assert.deepEqual(checkSiteFile(fixture, makeFakeAlarmRules()), []);
  const expanded = expandSiteArchetype(fixture);

  const meterA = expanded.devices.find((device) => device.code === 'meter-uid4');
  assert.ok(meterA);
  const meterAPower = expandPoints(meterA).find((point) => point.code === 'power_total');
  assert.equal(meterAPower?.address, 'UID4 保持寄存器 36');
  assert.equal(meterAPower?.qualityProfile, 'power-meter');
  assert.equal(meterAPower?.name, 'A机组定制有功功率');
  assert.equal(meterAPower?.sourceKey, 'custom.chiller_a.power');

  const meterAChwLeaving = expandPoints(meterA).find((point) => point.code === 'chw_leaving_temperature');
  assert.equal(meterAChwLeaving?.name, 'A机定制蒸发出水');
  assert.equal(Object.hasOwn(meterA.pointOverrides ?? {}, 'chw_leaving_temperature'), false);

  const meterB = expanded.devices.find((device) => device.code === 'meter-uid3');
  assert.ok(meterB);
  const meterBPower = expandPoints(meterB).find((point) => point.code === 'power_total');
  assert.equal(meterBPower?.address, 'UID3 保持寄存器 36');
  assert.equal(meterBPower?.qualityProfile, 'power-meter');
  assert.equal(meterBPower?.name, 'B机组定制功率');
});

test('declarative Songyaxuan fixture matches read-only songyaxuan.site.json structure and compiles C/D feederAuxiliaryPowerKw', () => {
  const fixture = makeSongyaxuanFixture();
  const fixtureLines = lineCount(fixture);
  assert.ok(fixtureLines <= 180, `songyaxuan declarative fixture has ${fixtureLines} lines (> 180)`);
  assert.deepEqual(checkSiteFile(fixture, makeFakeAlarmRules()), []);

  const expanded = expandSiteArchetype(fixture);
  assert.deepEqual(assetTypeCounts(expanded.assets), assetTypeCounts(songyaxuan.assets));
  assert.equal(expanded.assetRelationships?.length, 16);

  const relRoles = new Set((expanded.assetRelationships ?? []).map((rel) => rel.role));
  assert.ok(relRoles.has('SERVES'));
  assert.equal(relRoles.has('ISOLATES'), false);

  const roles = activeSemanticRoles(expanded);
  for (const role of [
    'ACTIVE_POWER',
    'RUN_STATE',
    'CHW_LEAVING_TEMP',
    'CHW_ENTERING_TEMP',
    'CW_ENTERING_TEMP',
    'CW_LEAVING_TEMP',
    'SUPPLY_WATER_TEMP',
    'RETURN_WATER_TEMP',
    'COOLING_LOAD',
    'WATER_FLOW',
    'ZONE_TEMP',
  ]) {
    assert.ok(roles.has(role), `expanded fixture missing active semanticRole ${role}`);
  }

  const { registry } = buildOnboardingSql(fixture);
  const meterIdByCode = new Map(
    expanded.devices.filter((device) => device.code.startsWith('meter-uid')).map((device) => [device.code, device.id]),
  );
  for (const combinedCode of ['meter-uid5', 'meter-uid2']) {
    const id = meterIdByCode.get(combinedCode);
    assert.ok(id, `missing ${combinedCode}`);
    const row = registry.split('\n').find((line) => line.includes(`'${id}'`) && line.includes("'power_total'"));
    assert.match(row ?? '', /"feederAuxiliaryPowerKw":30/, `${combinedCode}/power_total missing feederAuxiliaryPowerKw:30`);
  }
  for (const pureCode of ['meter-uid4', 'meter-uid3']) {
    const id = meterIdByCode.get(pureCode);
    assert.ok(id, `missing ${pureCode}`);
    const row = registry.split('\n').find((line) => line.includes(`'${id}'`) && line.includes("'power_total'"));
    assert.doesNotMatch(
      row ?? '',
      /"feederAuxiliaryPowerKw":/,
      `${pureCode}/power_total must not include feederAuxiliaryPowerKw`,
    );
  }
});

test('validateSiteArchetype and checkSiteFile reject invalid archetype declarations and channel collisions explicitly', () => {
  const base = makeSongyaxuanFixture();
  const mutate = (fn: (arch: Record<string, unknown>) => void): string => {
    const copy = structuredClone(base);
    fn(copy.archetype);
    const problems = validateSiteArchetype(copy);
    assert.deepEqual(checkSiteFile(copy, makeFakeAlarmRules()), problems);
    return problems.join('\n');
  };

  assert.match(mutate((arch) => { arch.key = 'does-not-exist.v9'; }), /unknown plant archetype does-not-exist\.v9/);
  assert.match(mutate((arch) => { arch.prefix = 'NOTHEX'; }), /8 lowercase hex characters/);
  assert.match(mutate((arch) => { getRecord(arch, 'counts').chillers = 0; }), /counts\.chillers must be an integer in 1\.\.8/);
  assert.match(mutate((arch) => { getRecord(arch, 'counts').towers = 9; }), /counts\.towers must be an integer in 1\.\.8/);
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'unitBindings')[0]!.feederAuxiliaryPowerKw = -10; }),
    /feederAuxiliaryPowerKw must be a non-negative number/,
  );
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'unitBindings')[1]!.unitId = 4; }),
    /duplicates Modbus UID 4/,
  );
  assert.match(mutate((arch) => { arch.meterTopology = 'bogus'; }), /meterTopology/);
  assert.match(mutate((arch) => { getRecordArray(arch, 'unitBindings').pop(); }), /unitBindings length/);
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'wirelessProbes')[1]!.channel = 53; }),
    /wirelessProbes\[1\]\.channel duplicates channel 53.*wirelessProbes\[0\]\.channel/,
  );
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'wirelessProbes')[0]!.channel = 18; }),
    /wirelessProbes\[0\]\.channel duplicates channel 18.*headerChannels\.supply/,
  );
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'wirelessProbes')[0]!.channel = 5; }),
    /wirelessProbes\[0\]\.channel duplicates channel 5.*headerChannels\.cwEntering/,
  );
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'wirelessProbes')[0]!.channel = 1; }),
    /wirelessProbes\[0\]\.channel duplicates channel 1.*unitBindings\[0\]\.chwLeavingChannel/,
  );
  assert.match(
    mutate((arch) => { getRecordArray(arch, 'wirelessProbes')[0]!.channel = 6; }),
    /wirelessProbes\[0\]\.channel duplicates channel 6.*unitBindings\[0\]\.cwLeavingChannel/,
  );
  assert.match(
    mutate((arch) => {
      delete arch.headerChannels;
      for (const binding of getRecordArray(arch, 'unitBindings')) {
        delete binding.chwLeavingChannel;
        delete binding.cwLeavingChannel;
        delete binding.cwEnteringChannel;
      }
      getRecordArray(arch, 'wirelessProbes')[0]!.channel = 1;
    }),
    /wirelessProbes\[0\]\.channel duplicates channel 1.*unitBindings\[0\]\.chwLeavingChannel \(default\)/,
  );
  assert.match(
    mutate((arch) => {
      delete arch.headerChannels;
      for (const binding of getRecordArray(arch, 'unitBindings')) {
        delete binding.chwLeavingChannel;
        delete binding.cwLeavingChannel;
        delete binding.cwEnteringChannel;
      }
      getRecordArray(arch, 'wirelessProbes')[0]!.channel = 9;
    }),
    /wirelessProbes\[0\]\.channel duplicates channel 9.*unitBindings\[0\]\.cwLeavingChannel \(default\)/,
  );
  assert.match(
    mutate((arch) => {
      delete arch.headerChannels;
      getRecordArray(arch, 'wirelessProbes')[0]!.channel = 19;
    }),
    /wirelessProbes\[0\]\.channel duplicates channel 19.*headerChannels\.return \(default\)/,
  );
  assert.match(
    mutate((arch) => {
      arch.extraAssets = [{ code: '   ', name: 'Aux', type: 'OTHER' }];
    }),
    /extraAssets/,
  );
  assert.match(
    mutate((arch) => {
      arch.extraRelationships = [{ from: 'a', to: 'b', role: '' }];
    }),
    /extraRelationships/,
  );

  const badPlanFixture = structuredClone(base);
  badPlanFixture.site = {
    code: 'bad-plan-site',
    name: '坏平面图站点',
    timezone: 'Asia/Shanghai',
    buildingPlan: {
      name: '坏平面图',
      width: 24,
      depth: 16,
      floors: [
        {
          level: 1,
          label: '1F',
          height: 4,
          rooms: [{ id: 'r1', name: '大厅', kind: 'hall', x: [0, 10, 20], z: [0, 10] }],
        },
      ],
    },
  };
  const badPlanExpanded = expandSiteArchetype(badPlanFixture);
  assert.equal(badPlanExpanded.site.buildingPlan, null);
});

test('loadPlantArchetypeCatalog rejects duplicate archetype keys and malformed required fields', () => {
  const validRaw: unknown = JSON.parse(
    readFileSync(new URL('../deploy/templates/archetypes/legacy-parallel-relay-plant.v1.json', import.meta.url), 'utf8'),
  );
  assert.ok(isRecord(validRaw));

  const dupDir = mkdtempSync(join(tmpdir(), 'hvac-arch-dup-'));
  try {
    writeFileSync(join(dupDir, 'a.json'), JSON.stringify(validRaw), 'utf8');
    writeFileSync(join(dupDir, 'b.json'), JSON.stringify(validRaw), 'utf8');
    assert.throws(() => loadPlantArchetypeCatalog(dupDir), /duplicate plant archetype key/);
  } finally {
    rmSync(dupDir, { recursive: true, force: true });
  }

  const badDir = mkdtempSync(join(tmpdir(), 'hvac-arch-bad-'));
  try {
    const broken = structuredClone(validRaw);
    const defaults = getRecord(broken, 'defaults');
    defaults.meterSampleSeconds = 'not-a-number';
    writeFileSync(join(badDir, 'broken.json'), JSON.stringify(broken), 'utf8');
    assert.throws(() => loadPlantArchetypeCatalog(badDir), /meterSampleSeconds must be a positive number/);
  } finally {
    rmSync(badDir, { recursive: true, force: true });
  }
});

test('site-onboarding-init CLI accepts valid --meter-topology and rejects invalid values', () => {
  const scriptPath = fileURLToPath(new URL('./site-onboarding-init.ts', import.meta.url));
  const ok = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      scriptPath,
      '--code=cli-topo-ok',
      '--name=CLI拓扑校验',
      '--prefix=01a61000',
      '--archetype=standard-vfd-isolated-plant.v1',
      '--meter-topology=dedicated-main-meter',
      '--dry-run',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(ok.status, 0, ok.stderr);

  const bad = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      scriptPath,
      '--code=cli-topo-bad',
      '--name=CLI拓扑错误',
      '--prefix=01a62000',
      '--archetype=standard-vfd-isolated-plant.v1',
      '--meter-topology=invalid-mode',
      '--dry-run',
    ],
    { encoding: 'utf8' },
  );
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /--meter-topology must be/);
});

test('single 4-chiller archetype expansion and checkSiteFile complete under 60 ms', (t) => {
  loadPlantArchetypeCatalog();
  const fixture = makeSongyaxuanFixture();
  const rules = makeFakeAlarmRules();
  const start = performance.now();
  const expanded = expandSiteArchetype(fixture);
  const problems = checkSiteFile(fixture, rules);
  const elapsedMs = performance.now() - start;
  assert.deepEqual(problems, []);
  assert.ok(expanded.devices.length >= 20);
  t.diagnostic(`4-chiller archetype expand + checkSiteFile: ${elapsedMs.toFixed(2)} ms`);
  assert.ok(elapsedMs < 60, `4-chiller expand + checkSiteFile took ${elapsedMs.toFixed(2)} ms (>= 60 ms)`);
});
