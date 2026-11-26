import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSharedSchedule } from '../src/lib/sharedSchedule.mjs';

const valid = () => ({ fileName: 'schedule.xlsm', entries: [{ id: 'a:1', sheet: '일별', name: '직원', project: '', days: [{ date: '2026-01-01', status: '조정', hours: 6.5 }] }] });
test('공유할 정상 자료만 필요한 필드로 정리한다', () => {
  const input = valid(); input.entries[0].other = 'discard';
  assert.equal(validateSharedSchedule(input).entries[0].days[0].hours, 6.5);
  assert.equal(validateSharedSchedule(input).entries[0].other, undefined);
});
test('잘못된 파일, 날짜 또는 비어 있는 자료는 교체하지 않는다', () => {
  for (const change of [v => { v.fileName = 'a.txt'; }, v => { v.entries = []; }, v => { v.entries[0].days[0].date = '2026-02-30'; }, v => { v.entries[0].days[0].hours = -1; }]) {
    const v = valid(); change(v); assert.throws(() => validateSharedSchedule(v));
  }
});

