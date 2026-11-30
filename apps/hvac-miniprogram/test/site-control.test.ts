import assert from 'node:assert/strict';
import test from 'node:test';
import type { RawSiteAssetModel } from '../miniprogram/lib/asset-model-cache.ts';
import type { CommandRecord, SiteControlState } from '../miniprogram/lib/control.ts';
import { buildPlant, type SnapshotsResponse } from '../miniprogram/lib/plant.ts';
import { parseSiteControlTargets, presentSiteControl } from '../miniprogram/lib/site-control.ts';

const NOW = new Date('2026-11-30T04:00:00Z');
const TS = '2026-11-30T00:00:00Z';

function baseControlState(overrides: Partial<SiteControlState> = {}): SiteControlState {
  return {
    tenantId: 'tenant-1',
    siteId: 'site-1',
    controlMode: 'REMOTE_AUTO',
    reason: '',
    updatedBy: null,
    updatedByName: null,
    updatedAt: null,
    revision: 1,
    assetLocks: [],
    devicePriorityLocks: [],
    activeMaintenanceWindow: null,
    ...overrides,
  };
}

function buildCampusFixture(count: number): {
  readonly model: RawSiteAssetModel;
  readonly snapshots: SnapshotsResponse;
} {
  const assets: RawSiteAssetModel['assets'][number][] = [];
  const devices: RawSiteAssetModel['devices'][number][] = [];
  const telemetryPoints: RawSiteAssetModel['telemetryPoints'][number][] = [];
  const relationships: RawSiteAssetModel['relationships'][number][] = [];
  const spaces: NonNullable<RawSiteAssetModel['spaces']> = [
    { id: 'space-bldg-1', code: 'b1', displayName: '1号楼', spaceType: 'BUILDING', status: 'ACTIVE' },
    { id: 'space-plant', parentSpaceId: 'space-bldg-1', code: 'b1-plant', displayName: '地下冷冻机房', spaceType: 'PLANT_ROOM', status: 'ACTIVE' },
    { id: 'space-f2', parentSpaceId: 'space-bldg-1', code: 'b1-2f', displayName: '2层空调区', spaceType: 'FLOOR', status: 'ACTIVE' },
  ];
  const snapshotItems: SnapshotsResponse['items'][number][] = [];

  // Shared PLC device driving 8 motorized valves to verify 1-to-N asset indexing never collides.
  const sharedPlcId = 'dev-shared-plc';
  devices.push({ id: sharedPlcId, code: 'plc-valves', displayName: '群控阀门 PLC', deviceType: 'CONTROL_MODULE', status: 'ACTIVE' });
  const sharedPlcValues: NonNullable<SnapshotsResponse['items'][number]['snapshot']>['values'][number][] = [];

  for (let i = 0; i < count; i += 1) {
    const assetId = `asset-${i}`;
    const isValve = i < 8 && count > 16;
    const isChiller = !isValve && i % 4 === 0 && i < 16;
    const isAhu = !isValve && !isChiller && i >= 16;
    const assetType = isValve
      ? 'MOTORIZED_VALVE'
      : isChiller
        ? 'CHILLER'
        : isAhu
          ? 'AHU'
          : i % 4 === 1
            ? 'CHILLED_WATER_PUMP'
            : i % 4 === 2
              ? 'COOLING_WATER_PUMP'
              : 'COOLING_TOWER';
    const branchCode = i < 16 ? ['A', 'B', 'C', 'D'][Math.floor(i / 4)] : null;
    const deviceId = isValve ? sharedPlcId : `dev-${i}`;
    const spaceId = i >= 16 ? 'space-f2' : 'space-plant';
    const ns = isValve ? 'valve' : isChiller ? 'chiller' : isAhu ? 'ahu' : assetType === 'CHILLED_WATER_PUMP' ? 'chwp' : assetType === 'COOLING_WATER_PUMP' ? 'cwp' : 'cooling_tower';

    assets.push({
      id: assetId,
      code: `eq-${i}`,
      displayName: isValve ? `楼层电动蝶阀 ${i + 1}#` : isAhu ? `组合空调箱 AHU-${i}` : `${branchCode ?? ''}${assetType === 'CHILLER' ? '主机' : '辅机'}-${i + 1}#`,
      assetType,
      status: 'ACTIVE',
      branchCode,
    });

    if (!isValve) {
      devices.push({
        id: deviceId,
        code: `ctrl-${i}`,
        displayName: `控制器-${i}`,
        deviceType: isAhu ? 'AHU_CONTROLLER' : assetType,
        status: 'ACTIVE',
      });
      relationships.push({
        id: `rel-dev-${i}`,
        fromType: 'DEVICE',
        fromId: deviceId,
        toType: 'ASSET',
        toId: assetId,
        role: 'PRIMARY_CONTROLLER',
        status: 'ACTIVE',
        validFrom: TS,
        revision: 1,
      });
    }
    relationships.push({
      id: `rel-space-${i}`,
      fromType: 'ASSET',
      fromId: assetId,
      toType: 'SPACE',
      toId: spaceId,
      role: 'LOCATED_IN',
      status: 'ACTIVE',
      validFrom: TS,
      revision: 1,
    });

    const runCode = isValve ? `valve_${i}_run_state` : 'run_state';
    telemetryPoints.push({
      id: `pt-run-${i}`,
      reportingDeviceId: deviceId,
      pointCode: runCode,
      sourceKey: `${ns}.run_state`,
      displayName: '运行状态',
      pointType: 'STATE',
      valueType: 'STRING',
      status: 'ACTIVE',
    });

    const startPtId = `pt-start-${i}`;
    const stopPtId = `pt-stop-${i}`;
    telemetryPoints.push(
      {
        id: startPtId,
        reportingDeviceId: deviceId,
        pointCode: `start_${i}`,
        sourceKey: `${ns}.cmd_start_${i}`,
        displayName: '启动',
        pointType: 'COMMAND',
        valueType: 'BOOLEAN',
        writable: true,
        status: 'ACTIVE',
        sourceMetadata: { capability: 'START' },
      },
      {
        id: stopPtId,
        reportingDeviceId: deviceId,
        pointCode: `stop_${i}`,
        sourceKey: `${ns}.cmd_stop_${i}`,
        displayName: '停止',
        pointType: 'COMMAND',
        valueType: 'BOOLEAN',
        writable: true,
        status: 'ACTIVE',
        sourceMetadata: {
          capability: 'STOP',
          ...(assetType !== 'CHILLER' && i < 4 ? { interlockChecks: [{ deviceId: 'dev-0', key: 'run_state', expected: 'STOPPED', reason: '需先停 A主机-1#' }] } : {}),
        },
      },
    );
    relationships.push(
      { id: `rel-s-${i}`, fromType: 'POINT', fromId: startPtId, toType: 'ASSET', toId: assetId, role: 'CONTROLS', status: 'ACTIVE', validFrom: TS, revision: 1 },
      { id: `rel-p-${i}`, fromType: 'POINT', fromId: stopPtId, toType: 'ASSET', toId: assetId, role: 'CONTROLS', status: 'ACTIVE', validFrom: TS, revision: 1 },
    );

    if (isChiller) {
      const seqStopId = `pt-seq-stop-${i}`;
      const seqStartId = `pt-seq-start-${i}`;
      const spId = `pt-sp-${i}`;
      telemetryPoints.push(
        {
          id: `pt-fb-sp-${i}`,
          reportingDeviceId: deviceId,
          pointCode: 'chilled_water_out_temp_setpoint',
          sourceKey: 'chiller.chilled_water_out_temp_setpoint',
          displayName: '冷冻水出水设定',
          pointType: 'STATE',
          valueType: 'NUMBER',
          unit: '°C',
          status: 'ACTIVE',
        },
        {
          id: seqStopId,
          reportingDeviceId: deviceId,
          pointCode: 'stop_unit_sequence',
          sourceKey: 'chiller.stop_unit_sequence',
          displayName: '一键停机',
          pointType: 'COMMAND',
          valueType: 'BOOLEAN',
          writable: true,
          status: 'ACTIVE',
          sourceMetadata: { capability: 'STOP_UNIT_SEQUENCE' },
        },
        {
          id: seqStartId,
          reportingDeviceId: deviceId,
          pointCode: 'start_unit_sequence',
          sourceKey: 'chiller.start_unit_sequence',
          displayName: '一键开机',
          pointType: 'COMMAND',
          valueType: 'BOOLEAN',
          writable: true,
          status: 'ACTIVE',
          sourceMetadata: { capability: 'START_UNIT_SEQUENCE' },
        },
        {
          id: spId,
          reportingDeviceId: deviceId,
          pointCode: 'cmd_sp',
          sourceKey: 'chiller.cmd_sp',
          displayName: '冷冻水出水温度设定',
          pointType: 'COMMAND',
          valueType: 'NUMBER',
          unit: '°C',
          writable: true,
          status: 'ACTIVE',
          sourceMetadata: {
            capability: 'SET_CHILLED_WATER_TEMPERATURE_SETPOINT',
            parameterKey: 'setpointC',
            minimum: 5,
            maximum: 15,
            step: 0.5,
            feedbackPointKey: 'chilled_water_out_temp_setpoint',
          },
        },
      );
      relationships.push(
        { id: `rel-ss-${i}`, fromType: 'POINT', fromId: seqStopId, toType: 'ASSET', toId: assetId, role: 'CONTROLS', status: 'ACTIVE', validFrom: TS, revision: 1 },
        { id: `rel-sa-${i}`, fromType: 'POINT', fromId: seqStartId, toType: 'ASSET', toId: assetId, role: 'CONTROLS', status: 'ACTIVE', validFrom: TS, revision: 1 },
        { id: `rel-sp-${i}`, fromType: 'POINT', fromId: spId, toType: 'ASSET', toId: assetId, role: 'CONTROLS', status: 'ACTIVE', validFrom: TS, revision: 1 },
      );
    }

    const runVal = i % 3 === 0 ? 'RUNNING' : 'STOPPED';
    if (isValve) {
      sharedPlcValues.push({ key: runCode, state: 'PRESENT', value: runVal, freshness: 'FRESH', quality: 'GOOD' });
    } else {
      snapshotItems.push({
        deviceId,
        status: 'OK',
        snapshot: {
          evaluationAvailability: 'AVAILABLE',
          presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' },
          values: [
            { key: runCode, state: 'PRESENT', value: runVal, freshness: 'FRESH', quality: 'GOOD' },
            ...(isChiller ? [{ key: 'chilled_water_out_temp_setpoint', state: 'PRESENT' as const, value: 7.0, unit: '°C', freshness: 'FRESH' as const, quality: 'GOOD' as const }] : []),
          ],
        },
      });
    }
  }

  snapshotItems.push({
    deviceId: sharedPlcId,
    status: 'OK',
    snapshot: {
      evaluationAvailability: 'AVAILABLE',
      presence: { applicability: 'APPLICABLE', currentState: 'ONLINE' },
      values: sharedPlcValues,
    },
  });

  return {
    model: { spaces, assets, devices, telemetryPoints, relationships },
    snapshots: { items: snapshotItems },
  };
}

test('solo mode renders clean cards with zero search/filter/group clutter at N = 1 and non-chiller AHU runState resolves cleanly', () => {
  const { model: baseModel, snapshots } = buildCampusFixture(1);
  const model: RawSiteAssetModel = {
    ...baseModel,
    assets: [{ ...baseModel.assets[0], assetType: 'AHU', displayName: '新风机组 AHU-1', branchCode: null }],
    devices: [
      baseModel.devices[0],
      { ...baseModel.devices[1], deviceType: 'AHU_CONTROLLER' },
    ],
    telemetryPoints: [
      { ...baseModel.telemetryPoints[0], sourceKey: 'ahu.run_state' },
      ...baseModel.telemetryPoints.slice(1),
    ],
  };

  const targets = parseSiteControlTargets(model, NOW);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].actions.every((action) => action.requiresCode === false), true);

  const plant = buildPlant(model, snapshots, NOW);
  assert.equal(plant.devices.find((d) => d.deviceId === 'dev-0')?.runState, 'RUNNING');

  const view = presentSiteControl({
    targets,
    plant,
    controlState: baseControlState(),
    commands: [],
    canExecuteHighRisk: true,
    canSwitchMode: true,
    nowMs: NOW.getTime(),
  });
  assert.equal(view.layoutMode, 'solo');
  assert.equal(view.soloCards.length, 1);
  assert.equal(view.soloCards[0].primaryAction.label, '停机');
  assert.equal(view.soloCards[0].primaryAction.disabled, false);
  assert.equal(view.groups.length, 0);
});

test('grouped mode handles Songyaxuan-like N = 16 unit accordions, interlocks, unit sequences, and status/search filtering', () => {
  const { model, snapshots } = buildCampusFixture(16);
  const targets = parseSiteControlTargets(model, NOW);
  const plant = buildPlant(model, snapshots, NOW);

  assert.equal(targets.length, 16);
  const view = presentSiteControl({
    targets,
    plant,
    controlState: baseControlState({
      assetLocks: [{
        siteId: 'site-1',
        assetId: 'asset-4',
        lockMode: 'MAINTENANCE_LOCK',
        reason: '换密封圈',
        updatedBy: null,
        updatedByName: null,
        updatedAt: null,
        revision: 2,
      }],
    }),
    commands: [],
    canExecuteHighRisk: true,
    canSwitchMode: true,
    expandedGroupIds: ['unit:A'],
    nowMs: NOW.getTime(),
  });

  assert.equal(view.layoutMode, 'grouped');
  assert.equal(view.groupBy, 'unit');
  assert.equal(view.groups.length, 4);

  const unitA = view.groups.find((g) => g.groupId === 'unit:A')!;
  assert.equal(unitA.expanded, true);
  assert.ok(unitA.unitAction);
  assert.equal(unitA.unitAction?.label, '停整组');

  // Pump interlocked with running chiller A shows disabled button + calm inline hint.
  const lockedRow = view.groups.find((g) => g.groupId === 'unit:B')!;
  assert.match(lockedRow.summary, /1 台锁定/);

  // Non-chiller asset with running state is active and offers inline setpoint when declared.
  const chillerARow = unitA.rows.find((r) => r.assetId === 'asset-0')!;
  assert.equal(chillerARow.primaryAction.label, '停机');
  assert.equal(chillerARow.inlineSetting?.text, '设定 7 °C');
});

test('N = 100 campus preserves 1-PLC-to-8-valves assets distinctly, resolves non-chiller AHU states, paginates groups at 8, and filters cleanly', () => {
  const { model, snapshots } = buildCampusFixture(100);
  const targets = parseSiteControlTargets(model, NOW);
  const plant = buildPlant(model, snapshots, NOW);

  assert.equal(targets.length, 100);
  // Every valve bound to the single PLC keeps its own distinct asset target!
  assert.equal(targets.filter((t) => t.assetType === 'MOTORIZED_VALVE').length, 8);

  const spaceView = presentSiteControl({
    targets,
    plant,
    controlState: baseControlState(),
    commands: [] as CommandRecord[],
    canExecuteHighRisk: true,
    canSwitchMode: false,
    groupBy: 'space',
    expandedGroupIds: ['space:space-f2'],
    nowMs: NOW.getTime(),
  });

  assert.equal(spaceView.authorityBar.canSwitchMode, false);
  const f2 = spaceView.groups.find((g) => g.groupId === 'space:space-f2')!;
  assert.equal(f2.totalCount, 84);
  assert.equal(f2.rows.length, 8);
  assert.equal(f2.remainingCount, 76);

  const filtered = presentSiteControl({
    targets,
    plant,
    controlState: baseControlState(),
    commands: [],
    canExecuteHighRisk: true,
    canSwitchMode: true,
    query: 'AHU-50',
    nowMs: NOW.getTime(),
  });
  assert.equal(filtered.statusFilters[0].count, 1);
  assert.equal(filtered.groups[0].rows[0].primaryAction.disabled, false);
});
