// The heroes of the 第十四轮「原生清爽」 pages: the overview's savings ring, the chillers' load
// sliders, a device's slider, and an alarm's symbol with its handling steps.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { presentAlarmHero, type Alarm } from '../miniprogram/lib/alarms.ts';
import { monthProgress, parseGoal, presentGoalRing, readGoal, writeGoal, type GoalStorage } from '../miniprogram/lib/goal.ts';
import { buildPlant } from '../miniprogram/lib/plant.ts';
import { presentChillers, presentDeviceHero, presentPlantChips } from '../miniprogram/lib/run.ts';
import { assetModel, recordedAt, snapshots } from './recorded.ts';

test('the month is the Site’s: 7 December at UTC+8 is day 7 of 31', () => {
  // The Site's day began at 16:00 UTC on 6 December.
  assert.deepEqual(monthProgress('2026-12-06T16:00:00.000Z', 6), { day: 7, length: 31, countedDays: 6 });
  assert.deepEqual(monthProgress('2027-02-27T16:00:00.000Z', 0), { day: 28, length: 28, countedDays: 0 });
});

test('with a goal the ring fills toward it, and the line says whether the month-end forecast reaches it', () => {
  const month = { day: 7, length: 31, countedDays: 6 };
  const onTrack = presentGoalRing(5836, '', month, 24_000);
  assert.equal(onTrack.amount, '¥5,836');
  assert.equal(onTrack.target, '目标 ¥24,000');
  assert.equal(onTrack.fill, 87.5);
  assert.equal(onTrack.today, 81.3);
  assert.deepEqual([onTrack.line, onTrack.tone], ['进度跟得上时间，月底能达标', 'good']);

  const behind = presentGoalRing(3000, '', month, 24_000);
  assert.deepEqual([behind.line, behind.tone], ['照现在的速度，月底约 ¥15,500，还差 ¥8,500', 'warn']);

  assert.deepEqual([presentGoalRing(25_000, '', month, 24_000).line, presentGoalRing(25_000, '', month, 24_000).fill], ['本月目标已经达成', 360]);
});

test('without a goal the ring fills toward the month-end forecast; with nothing saved yet it says why', () => {
  const month = { day: 7, length: 31, countedDays: 6 };
  const forecast = presentGoalRing(5836, '', month, null);
  assert.deepEqual([forecast.target, forecast.line], ['', '照现在的速度，月底约省 ¥30,153']);
  assert.equal(forecast.fill, 69.7);

  const none = presentGoalRing(null, '还没有在统计的节能措施', month, null);
  assert.deepEqual([none.amount, none.fill, none.line, none.tone], ['—', 0, '还没有在统计的节能措施', 'neutral']);
  assert.equal(presentGoalRing(null, '', null, null).today, null);
});

test('a goal is typed as yuan, kept per Site, and cleared by leaving it empty', () => {
  assert.equal(parseGoal('¥24,000'), 24_000);
  assert.equal(parseGoal(' 1.5万 '), 'invalid');
  assert.equal(parseGoal('0'), 'invalid');
  assert.equal(parseGoal(''), null);

  const kept = new Map<string, unknown>();
  const storage: GoalStorage = { get: (key) => kept.get(key), set: (key, value) => kept.set(key, value) };
  assert.equal(readGoal(storage, 'site-a'), null);
  writeGoal(storage, 'site-a', 24_000);
  assert.equal(readGoal(storage, 'site-a'), 24_000);
  assert.equal(readGoal(storage, 'site-b'), null);
  writeGoal(storage, 'site-a', null);
  assert.equal(readGoal(storage, 'site-a'), null);
});

test('运行 leads with each chiller as a slider filled to its compressor load, under chips for the plant and temperatures', () => {
  const plant = buildPlant(assetModel, snapshots, recordedAt);
  assert.deepEqual(presentChillers(plant).map(({ name, state, value, fill }) => ({ name, state, value, fill })), [
    { name: 'CHILLER-01', state: 'running', value: '72%', fill: 72 },
  ]);
  assert.deepEqual(presentPlantChips(plant).map((chip) => [chip.label, chip.value]), [['冷站正常', ''], ['室内', '24.1 °C'], ['室外', '34.0 °C']]);
  const chiller = plant.devices.find((device) => device.category === 'CHILLER');
  assert.ok(chiller);
  assert.deepEqual(presentDeviceHero(chiller), { line: '运行中，负载 72%', slider: { fill: 72, tone: 'running' } });
});

const [active, cleared] = JSON.parse(readFileSync(new URL('../../hvac-web/e2e/fixtures/alarms.json', import.meta.url), 'utf8')) as Alarm[];
const todayStart = '2026-09-30T16:00:00.000Z';
const now = new Date('2026-10-01T15:30:00Z');
const ME = '018f3e00-2000-7000-8000-000000000001';

test('告警详情 leads with the severity and how long it has gone on, then its handling as steps', () => {
  const hero = presentAlarmHero(active, { now, todayStart, me: ME });
  assert.equal(hero.level, 'major');
  assert.equal(hero.eyebrow, '重要告警');
  assert.match(hero.duration, /^已经持续 /);
  assert.deepEqual(hero.steps.map((step) => [step.title, step.done]), [['发现异常', true], ['还没人确认', false], ['还没人接手', false], ['恢复正常', false]]);

  const mine = presentAlarmHero({ ...active, assigneeId: ME }, { now, todayStart, me: ME });
  assert.equal(mine.eyebrow, '你在处理');
  assert.deepEqual(mine.steps[2], { key: 'claim', title: '你接手了', detail: '', time: '', done: true });

  const done = presentAlarmHero(cleared, { now, todayStart, me: ME });
  assert.match(done.duration, /，已恢复$/);
  assert.deepEqual(done.steps.map((step) => step.done), [true, true, false, true]);
  assert.equal(done.steps[1].detail, '值班人员已到冷站核查');
});
