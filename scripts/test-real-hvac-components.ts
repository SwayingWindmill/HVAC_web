import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EQUIPMENT_STATE_LABELS,
  equipmentAccessibleName,
  equipmentStateStyle,
  resolveEquipmentState,
  type EquipmentState,
} from '../apps/hvac-web/src/components/hvac/equipment-symbol-model.ts';
import { buildRangeBarGeometry, classifyRange, formatRangeLimits } from '../apps/hvac-web/src/components/hvac/range-bar-model.ts';
import { planBigNumberSizes } from '../apps/hvac-web/src/components/hvac/page-skeleton-model.ts';
import { classifyFreshness, formatFreshnessAge, freshnessTickMs } from '../apps/hvac-web/src/components/hvac/data-freshness-model.ts';
import {
  buildTrackerCells,
  formatTrackerSlot,
  mergeIntervals,
  summarizeTracker,
  trackerSummaryText,
} from '../apps/hvac-web/src/components/hvac/status-tracker-model.ts';

const STATES: readonly EquipmentState[] = ['running', 'stopped', 'fault', 'locked', 'commanding', 'unknown'];

test('equipment state precedence: fault, then pending command, then lock, then run state', () => {
  assert.equal(resolveEquipmentState({ runState: 'RUNNING', fault: true, commandPending: true, locked: true }), 'fault');
  assert.equal(resolveEquipmentState({ runState: 'FAULT' }), 'fault');
  assert.equal(resolveEquipmentState({ runState: 'RUNNING', commandPending: true, locked: true }), 'commanding');
  assert.equal(resolveEquipmentState({ runState: 'RUNNING', locked: true }), 'locked');
  assert.equal(resolveEquipmentState({ runState: 'running' }), 'running');
  assert.equal(resolveEquipmentState({ runState: 'OPEN' }), 'running');
  assert.equal(resolveEquipmentState({ runState: 'STANDBY' }), 'stopped');
  assert.equal(resolveEquipmentState({ runState: 'CLOSED' }), 'stopped');
  assert.equal(resolveEquipmentState({ runState: null }), 'unknown');
  assert.equal(resolveEquipmentState({ runState: 'GARBAGE' }), 'unknown');
});

test('every equipment state is readable without colour: shape cue and word differ', () => {
  const signatures = new Set(STATES.map((state) => {
    const style = equipmentStateStyle(state);
    return `${style.brightness}|${style.outline}|${style.badge}`;
  }));
  assert.equal(signatures.size, STATES.length, 'brightness + outline + badge must be unique per state');
  assert.equal(new Set(STATES.map((state) => EQUIPMENT_STATE_LABELS[state])).size, STATES.length);
  // Running vs stopped differ in brightness alone, never in colour (DESIGN.md §5.4).
  assert.equal(equipmentStateStyle('running').tone, 'neutral');
  assert.equal(equipmentStateStyle('stopped').tone, 'neutral');
  assert.notEqual(equipmentStateStyle('running').brightness, equipmentStateStyle('stopped').brightness);
  // Only the abnormal state is coloured as a problem.
  assert.deepEqual(STATES.filter((state) => equipmentStateStyle(state).tone === 'fault'), ['fault']);
  // The pulse is reserved for a command in progress.
  assert.deepEqual(STATES.filter((state) => equipmentStateStyle(state).badge === 'pulse'), ['commanding']);
  assert.equal(equipmentAccessibleName('chiller', 'running', '1# 冷机'), '1# 冷机 运行');
  assert.equal(equipmentAccessibleName('condenser-pump', 'fault'), '冷却泵 故障');
});

test('range classification escalates from minor to major beyond the alarm limits', () => {
  const normal = { min: 6.5, max: 8 };
  const alarm = { min: 5, max: 10 };
  assert.deepEqual(classifyRange(7.2, normal, alarm), { position: 'normal', severity: 'none' });
  assert.deepEqual(classifyRange(6.5, normal, alarm), { position: 'normal', severity: 'none' });
  assert.deepEqual(classifyRange(8.4, normal, alarm), { position: 'above', severity: 'minor' });
  assert.deepEqual(classifyRange(11, normal, alarm), { position: 'above', severity: 'major' });
  assert.deepEqual(classifyRange(4, normal, alarm), { position: 'below', severity: 'major' });
  assert.deepEqual(classifyRange(4, normal), { position: 'below', severity: 'minor' });
  assert.deepEqual(classifyRange(null, normal), { position: 'missing', severity: 'none' });
  assert.deepEqual(classifyRange(Number.NaN, normal), { position: 'missing', severity: 'none' });
  // One-sided band: only an upper limit.
  assert.deepEqual(classifyRange(0.2, { max: 1 }), { position: 'normal', severity: 'none' });
  assert.deepEqual(classifyRange(1.4, { max: 1 }), { position: 'above', severity: 'minor' });
});

test('range bar geometry pads the band and keeps the reading on the track', () => {
  const g = buildRangeBarGeometry(7, { min: 6, max: 8 });
  assert.equal(g.domainMin, 5);
  assert.equal(g.domainMax, 9);
  assert.equal(g.bandStart, 25);
  assert.equal(g.bandEnd, 75);
  assert.equal(g.marker, 50);
  assert.equal(g.clamped, false);

  const far = buildRangeBarGeometry(20, { min: 6, max: 8 });
  assert.ok(far.marker !== null && far.marker > 90 && far.marker < 100, 'auto domain widens to show the reading');
  assert.ok(far.bandEnd < 50);

  const pinned = buildRangeBarGeometry(20, { min: 6, max: 8 }, { min: 0, max: 10 });
  assert.equal(pinned.marker, 100);
  assert.equal(pinned.clamped, true);

  const missing = buildRangeBarGeometry(null, { min: 6, max: 8 });
  assert.equal(missing.marker, null);

  const upperOnly = buildRangeBarGeometry(0.5, { max: 1 });
  assert.equal(upperOnly.bandStart, 0);
  assert.ok(upperOnly.bandEnd > 0 && upperOnly.bandEnd < 100);

  const fmt = (n: number) => n.toFixed(1);
  assert.equal(formatRangeLimits({ min: 6.5, max: 8 }, fmt), '6.5–8.0');
  assert.equal(formatRangeLimits({ min: 6.5 }, fmt), '≥ 6.5');
  assert.equal(formatRangeLimits({ max: 8 }, fmt), '≤ 8.0');
});

test('big-number strip: at most four large numbers and at most six in all', () => {
  assert.deepEqual(planBigNumberSizes([{}, {}, {}]), ['lg', 'lg', 'lg']);
  assert.deepEqual(planBigNumberSizes([{}, {}, {}, {}, {}, {}]), ['lg', 'lg', 'lg', 'lg', 'md', 'md']);
  assert.deepEqual(planBigNumberSizes([{ size: 'md' }, {}, {}, {}, {}]), ['md', 'lg', 'lg', 'lg', 'lg']);
  assert.throws(() => planBigNumberSizes([{}, {}, {}, {}, {}, {}, {}]), /at most 6/);
});

test('data freshness flips to stale after the refresh interval plus grace', () => {
  const now = Date.parse('2026-11-30T15:29:00Z');
  const minute = 60_000;
  assert.deepEqual(classifyFreshness(now - 30_000, now, minute), { state: 'fresh', ageMs: 30_000 });
  assert.equal(classifyFreshness(now - 2 * minute, now, minute).state, 'fresh');
  assert.equal(classifyFreshness(now - 2 * minute - 1, now, minute).state, 'stale');
  assert.equal(classifyFreshness(now - 90_000, now, minute, 0).state, 'stale');
  assert.equal(classifyFreshness(new Date(now + 5_000), now, minute).state, 'fresh');
  assert.deepEqual(classifyFreshness(null, now, minute), { state: 'missing', ageMs: null });
  assert.deepEqual(classifyFreshness('not a date', now, minute), { state: 'missing', ageMs: null });
  assert.equal(classifyFreshness('2026-11-30T15:00:00Z', now, minute).state, 'stale');
  assert.equal(formatFreshnessAge(12 * minute), '12 分钟前');
  assert.equal(formatFreshnessAge(3 * 60 * minute), '3 小时前');
  assert.equal(freshnessTickMs(30_000), 5_000);
  assert.equal(freshnessTickMs(15 * minute), 60_000);
});

test('status tracker buckets coverage into ok, partial, down and pending slots', () => {
  const hour = 3_600_000;
  const from = Date.parse('2026-11-30T00:00:00Z');
  const cells = buildTrackerCells({
    from,
    to: from + 6 * hour,
    slotMs: hour,
    now: from + 4.5 * hour,
    covered: [
      { start: from, end: from + 1.5 * hour },
      { start: from + 1 * hour, end: from + 1.5 * hour }, // overlap is merged, not double-counted
      { start: from + 3 * hour, end: from + 5 * hour }, // runs past now: only the elapsed half counts
    ],
  });
  assert.deepEqual(cells.map((c) => c.status), ['ok', 'partial', 'down', 'ok', 'ok', 'pending']);
  assert.equal(cells[1]?.coverage, 0.5);
  assert.equal(cells[5]?.coverage, null);
  const summary = summarizeTracker(cells);
  assert.deepEqual(summary.counts, { ok: 3, partial: 1, down: 1, pending: 1 });
  assert.equal(summary.incidents, 1, 'adjacent partial and down slots are one gap');
  assert.equal(trackerSummaryText('data', summary), '缺 1 段数据');
  assert.equal(trackerSummaryText('gateway', summary), '离线 1 段');
  assert.equal(trackerSummaryText('gateway', summarizeTracker(cells.slice(0, 1))), '全部在线');

  assert.deepEqual(buildTrackerCells({ from, to: from, slotMs: hour, covered: [], now: from }), []);
  assert.deepEqual(mergeIntervals([{ start: 5, end: 9 }, { start: 1, end: 3 }, { start: 2, end: 6 }, { start: 7, end: 7 }]), [{ start: 1, end: 9 }]);
  assert.equal(formatTrackerSlot(from, from + hour, 'Asia/Shanghai'), '11/30 08:00–09:00');
});
