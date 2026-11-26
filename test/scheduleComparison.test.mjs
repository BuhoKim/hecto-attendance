import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDay, readScheduleWorkbook } from '../src/lib/scheduleComparison.mjs';

const mklog = (id, logTime, workDate = '2026-06-29', workOrder = 0) => ({ id, logTime, workDate, workOrder });
test('reads dates from the full-year row and separate per-person rows', () => {
  const book = { SheetNames: ['2팀_일별', '과거_일별'], Workbook: { Sheets: [{ name: '2팀_일별', Hidden: 0 }, { name: '과거_일별', Hidden: 1 }] },
    Sheets: { '2팀_일별': { D5: { v: 46023 }, E5: { v: 46024 }, C7: { v: '전민규' }, B7: { v: 'BNS' }, D7: { v: '조정' }, D8: { v: 7 } }, '과거_일별': {} } };
  const [entry] = readScheduleWorkbook(book);
  assert.equal(entry.name, '전민규');
  assert.equal(entry.days[0].date, '2026-01-01');
  assert.equal(entry.days[0].hours, 7);
  assert.equal(readScheduleWorkbook(book).length, 1);
});
test('compares adjusted hours after excluding lunch and treats equal as not short', () => {
  const day = { date: '2026-06-29', status: '조정', hours: 7 };
  const result = compareDay(day, [mklog(1, '2026-06-29 10:54:46'), mklog(2, '2026-06-29 19:19:15', day.date, 1)]);
  assert.equal(result.worked, 7.42);
  assert.equal(result.tone, '');
  assert.equal(compareDay({ ...day, hours: 7.5 }, [mklog(1, '2026-06-29 10:54:46'), mklog(2, '2026-06-29 19:19:15', day.date, 1)]).tone, 'short');
});
test('attributes next-day checkout, missing records, and late priority correctly', () => {
  const day = { date: '2026-06-29', status: '추가근무', hours: 1 };
  const overnight = compareDay(day, [mklog(1, '2026-06-29 10:05:00'), mklog(2, '2026-06-30 02:15:00', day.date, 2000)]);
  assert.equal(overnight.lastTime, '+02:15');
  assert.equal(overnight.worked, 15.17);
  assert.equal(overnight.tone, 'late');
  const single = compareDay({ ...day, status: '조정', hours: 7 }, [mklog(1, '2026-06-29 10:01:00')]);
  assert.equal(single.worked, null);
  assert.equal(single.missing, true);
  assert.equal(single.tone, '');
  assert.equal(compareDay(day, [mklog(1, '2026-06-29 10:00:59')]).tone, 'extra');
});

