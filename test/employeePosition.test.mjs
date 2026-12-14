import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { sourceLoader, memoryDb } from './helpers/loadSource.mjs';

const require = createRequire(import.meta.url);
const syncPosition = require('../sync/employeePosition.js');
const load = sourceLoader();
const { employeePositionFromMysqlRow, positionOptions } = load('src/lib/employeeOptions.js');
const { isLeaderPosition, isExecutivePosition, isLeaderOrExecutivePosition } = load('src/lib/roleUtils.js');
const {
  upsertEmployeesWithPositionFallback,
  syncProfilePositions,
  selectEmployeesWithOptionalPosition,
} = load('src/lib/employeePositionSync.js');

test('maps verified MySQL I_JIKCHAK_CODE values consistently in sync and app helpers', () => {
  const cases = [
    ['02', '대표이사'],
    ['05', '실장'],
    ['11', '팀장'],
    ['12', '팀장대행'],
    ['13', '팀원'],
  ];
  for (const [code, expected] of cases) {
    assert.deepEqual(syncPosition.employeePositionFromMysqlRow({ I_JIKCHAK_CODE: code }), {
      positionCode: code,
      position: expected,
    });
    assert.deepEqual(employeePositionFromMysqlRow({ I_JIKCHAK_CODE: code }), {
      positionCode: code,
      position: expected,
    });
    assert.ok(positionOptions.includes(expected));
  }
  assert.deepEqual(syncPosition.employeePositionFromMysqlRow({ I_JIKCHAK_CODE: null }), {
    positionCode: null,
    position: null,
  });
});

test('recognizes 팀장대행 along with 팀장, 실장, 대표이사 as leader/executive', () => {
  assert.equal(isLeaderPosition('팀장대행'), true);
  assert.equal(isLeaderOrExecutivePosition('팀장대행'), true);
  assert.equal(isLeaderOrExecutivePosition('팀장'), true);
  assert.equal(isLeaderOrExecutivePosition('실장'), true);
  assert.equal(isExecutivePosition('대표이사'), true);
  assert.equal(isLeaderOrExecutivePosition('대표이사'), true);
  assert.equal(isLeaderOrExecutivePosition('팀원'), false);
});

test('syncProfilePositions updates only mismatched profiles without changing is_admin', async () => {
  const tables = {
    sa_profiles: [
      { id: 'u1', emp_no: '101', position: '팀원', is_admin: false },
      { id: 'u2', emp_no: '102', position: '팀장', is_admin: true },
      { id: 'u3', emp_no: '103', position: '팀원', is_admin: false },
    ],
  };
  const db = memoryDb(tables);
  const count = await syncPosition.syncProfilePositions(db, [
    { emp_no: '101', position: '팀장대행' },
    { emp_no: '102', position: '팀장' },
    { emp_no: '103', position: null },
  ]);
  assert.equal(count, 1);
  assert.equal(tables.sa_profiles[0].position, '팀장대행');
  assert.equal(tables.sa_profiles[1].position, '팀장');
  assert.equal(tables.sa_profiles[1].is_admin, true);
  assert.equal(tables.sa_profiles[2].position, '팀원');

  const appCount = await syncProfilePositions(db, [
    { emp_no: '101', position: '팀장' },
  ]);
  assert.equal(appCount, 1);
  assert.equal(tables.sa_profiles[0].position, '팀장');
});

test('upsertEmployeesWithPositionFallback and selectEmployeesWithOptionalPosition degrade cleanly before SQL migration', async () => {
  const calls = [];
  const fakeDb = {
    from() {
      let selected = '';
      const q = {
        select(cols) { selected = cols; return q; },
        order() { return q; },
        async upsert(rows) {
          calls.push({ op: 'upsert', keys: Object.keys(rows[0]) });
          if (Object.hasOwn(rows[0], 'position')) {
            return { error: { code: 'PGRST204', message: "Could not find the 'position' column of 'sa_employees' in the schema cache" } };
          }
          return { error: null };
        },
        then(resolve) {
          calls.push({ op: 'select', selected });
          if (selected.includes('position')) {
            return Promise.resolve({ data: null, error: { code: '42703', message: 'column sa_employees.position does not exist' } }).then(resolve);
          }
          return Promise.resolve({ data: [{ emp_no: '101', name: '홍길동' }], error: null }).then(resolve);
        },
      };
      return q;
    },
  };

  const res = await upsertEmployeesWithPositionFallback(fakeDb, [{ emp_no: '101', name: '홍길동', position: '팀장대행', hr_position_code: '12' }]);
  assert.equal(res.positionColumnsSaved, false);
  assert.equal(calls.filter((c) => c.op === 'upsert').length, 2);

  const sel = await selectEmployeesWithOptionalPosition(fakeDb, 'emp_no, name', (q) => q.order('name'));
  assert.equal(sel.error, null);
  assert.deepEqual(sel.data, [{ emp_no: '101', name: '홍길동' }]);
});
