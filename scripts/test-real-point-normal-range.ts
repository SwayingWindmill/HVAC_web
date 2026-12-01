import assert from 'node:assert/strict';
import test from 'node:test';
import { normalRangeDraftError, normalRangeFromDraft } from '../apps/hvac-web/src/features/system/registry-admin/normal-range-model.ts';

test('a blank side of the normal range is left out instead of being sent as zero', () => {
  assert.deepEqual(normalRangeFromDraft({ normalMin: '', normalMax: '' }), {});
  assert.deepEqual(normalRangeFromDraft({ normalMin: ' 6.5 ', normalMax: '' }), { normalMin: 6.5 });
  assert.deepEqual(normalRangeFromDraft({ normalMin: '', normalMax: '9' }), { normalMax: 9 });
});

test('the normal range must be numeric, finite and ordered, and only on numeric points', () => {
  const draft = (normalMin: string, normalMax: string, valueType = 'NUMBER') => ({ valueType, normalMin, normalMax });
  assert.equal(normalRangeDraftError(draft('', '')), null);
  assert.equal(normalRangeDraftError(draft('', '', 'BOOLEAN')), null);
  assert.equal(normalRangeDraftError(draft('6', '9')), null);
  assert.equal(normalRangeDraftError(draft('-5', '')), null);
  assert.equal(normalRangeDraftError(draft('8', '6')), '下限要小于上限');
  assert.equal(normalRangeDraftError(draft('7', '7')), '下限要小于上限');
  assert.equal(normalRangeDraftError(draft('abc', '')), '正常范围要填数字');
  assert.equal(normalRangeDraftError(draft('', '1e400')), '正常范围要填数字');
  assert.equal(normalRangeDraftError(draft('', '1', 'BOOLEAN')), '只有数值型点位可以设正常范围');
});
