import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTERNAL_DEPARTMENTS } from './terminalAttendanceQuery.js';
import {
  FIELD_TEAMS,
  addDays,
  addMonths,
  buildFieldMemberAssignments,
  calcDayForMember,
  curRound,
  expiringForLead,
  isExternalFieldEmployee,
  normalizeTeamKey,
  segAt,
  nextRound,
  roundStatsForMember,
} from './fieldAttendanceEngine.js';

const baseDb = () => ({
  baseHolidays: { '2026-12-25': '성탄절' },
  customHolidays: {},
  periodSchedules: [
    {
      id: 'ps1',
      targetType: 'member',
      targetId: '20250115',
      start: '2026-12-01',
      end: '2026-12-31',
      inTime: '09:00',
      outTime: '18:00',
      weekdaysOnly: true,
      reason: '고객사 상주',
    },
  ],
  dayOverrides: {
    '20240101': {
      '2026-12-16': { inTime: '11:00', outTime: '20:00', reason: '야간 점검' },
    },
  },
  gwLeaves: {
    '20240101': {
      '2026-12-07': [{ code: '16', label: '오전반차', hours: 4, slot: 'am' }],
    },
  },
  caps: {
    '20240101': {
      '2026-12-01': { inTime: '09:54', outTime: '21:42' },
      '2026-12-10': { inTime: '09:52', outTime: null },
      '2026-12-11': { inTime: '09:59', outTime: '17:04' },
    },
  },
  adjRequests: [
    { id: 'ar1', empId: '20240101', date: '2026-12-11', slot: 'pm', hours: 2.0, reason: '병원', status: 'approved' },
    { id: 'ar2', empId: '20240101', date: '2026-12-21', slot: 'pm', hours: 1.5, reason: '개인', status: 'cancel_pending', cancelReason: '복귀' },
  ],
  appeals: [],
  memos: { '20240101': { '2026-12-01': '보고서' } },
  rounds: {
    '20240101': [{ no: 1, start: '2026-10-01', end: '2026-12-31', auto: false }],
    '20210008': [
      { no: 1, start: '2026-10-01', end: '2026-12-31', auto: false },
      { no: 2, start: '2027-01-01', end: '2027-03-31', auto: false },
    ],
  },
  members: [
    {
      id: '20240101',
      name: '전민규',
      role: 'member',
      dept: '사업관리 2팀',
      joinDate: '2026-04-01',
      leaveDate: null,
      baseScheduleStart: '10:00',
      baseScheduleEnd: '19:00',
      assign: [{ teamId: '사업관리 2팀', projectId: 'p1', from: '2026-04-01', to: null }],
    },
    {
      id: '20210008',
      name: '박재원',
      role: 'lead',
      dept: '사업관리 2팀',
      joinDate: '2024-01-01',
      leaveDate: null,
      baseScheduleStart: '10:00',
      baseScheduleEnd: '19:00',
      assign: [{ teamId: '사업관리 2팀', projectId: 'p1', from: '2026-01-01', to: null }],
    },
  ],
  settings: { otBreakRule: 'none', approvalMode: 'leader', warnDays: 20, hiHours: 20, defaultRoundMonths: 3 },
});

test('addMonths clamps end-of-month correctly and supports 6-month limit calculation', () => {
  assert.equal(addDays(addMonths('2026-10-01', 3), -1), '2026-12-31');
  assert.equal(addDays(addMonths('2026-10-01', 6), -1), '2027-03-31');
});

test('calcDayForMember computes overtime, approved deduction, missing checkout, and noteLines', () => {
  const db = baseDb();
  const member = db.members[0];
  const today = '2026-12-14';

  const dec01 = calcDayForMember(db, member, '2026-12-01', today);
  assert.equal(dec01.ot, 2.5);
  assert.equal(dec01.rec, 10.5);
  assert.ok(dec01.noteLines.includes('[메모] 보고서'));

  const dec10 = calcDayForMember(db, member, '2026-12-10', today);
  assert.equal(dec10.missingOut, true);

  const dec11 = calcDayForMember(db, member, '2026-12-11', today);
  assert.equal(dec11.approvedAdj, 2.0);
  assert.equal(dec11.shortfall, 0);

  const r = curRound(db.rounds, '20240101', today);
  const st = roundStatsForMember(db, member, r, today);
  // +2.5h on 12/01 minus 2.0h on 12/11 minus 1.5h (cancel_pending still counts as approved until cancelled)
  assert.equal(st.ot, 2.5);
  assert.equal(st.used, 3.5);
  assert.equal(st.bal, -1);
  assert.equal(st.missing, 1);
});

test('expiringForLead identifies unreserved expiring team members', () => {
  const db = baseDb();
  const lead = db.members[1];
  const exp = expiringForLead(db, lead, '2026-12-14');
  assert.equal(exp.length, 2);
  assert.equal(exp[0].m.id, '20240101');
  assert.equal(exp[0].nxt, null);
  assert.ok(nextRound(db.rounds, '20210008', '2026-12-14'));
});

test('roundStatsForMember handles leap-year and year-end boundaries with memoized cache', () => {
  const db = baseDb();
  const member = db.members[1];
  db.caps[member.id] = {
    '2024-02-29': { inTime: '10:00', outTime: '20:00' },
    '2024-12-31': { inTime: '10:00', outTime: '20:30' },
  };
  const leapStats = roundStatsForMember(
    db,
    member,
    { no: 1, start: '2024-02-28', end: '2024-03-02' },
    '2026-12-14'
  );
  assert.equal(leapStats.ot, 1.0);
  const yearEndStats = roundStatsForMember(
    db,
    member,
    { no: 2, start: '2024-12-30', end: '2025-01-02' },
    '2026-12-14'
  );
  assert.equal(yearEndStats.ot, 1.5);
  // Cached repeat call returns identical result
  assert.deepEqual(
    roundStatsForMember(db, member, { no: 2, start: '2024-12-30', end: '2025-01-02' }, '2026-12-14'),
    yearEndStats
  );
});

test('isExternalFieldEmployee excludes non-external teams even when overtime round rows exist', () => {
  assert.equal(isExternalFieldEmployee({ emp_no: '1001', dept: '사업관리1팀' }, [], '2026-12'), true);
  assert.equal(isExternalFieldEmployee({ emp_no: '1002', dept: '사업개발팀' }, [], '2026-12'), true);
  assert.equal(isExternalFieldEmployee({ emp_no: '1003', dept: 'QA 1팀' }, [], '2026-12'), false);
  assert.equal(isExternalFieldEmployee({ emp_no: '1004', dept: '외부사업실' }, [], '2026-12'), false);
  assert.equal(
    isExternalFieldEmployee({ emp_no: '1005', dept: '개발팀' }, [{ team_name: '사업관리 2팀', to_date: null }], '2026-12'),
    true
  );
  assert.equal(
    isExternalFieldEmployee({ emp_no: '1006', dept: '개발팀' }, [{ team_name: '사업관리 2팀', to_date: '2026-11-30' }], '2026-12'),
    false
  );
});

test('field team selector includes team 4 and matches terminal attendance departments', () => {
  const ids = FIELD_TEAMS.map((team) => team.id);
  assert.deepEqual(ids, ['사업관리 1팀', '사업관리 2팀', '사업관리 3팀', '사업관리 4팀', '사업개발팀']);
  assert.deepEqual(ids.slice().sort(), EXTERNAL_DEPARTMENTS.slice().sort());
  for (const dept of ['사업관리 4팀', '사업관리4팀', ' 사업관리  4팀 ']) {
    assert.equal(isExternalFieldEmployee({ dept }), true);
    assert.equal(normalizeTeamKey(dept), '사업관리 4팀');
    const assign = buildFieldMemberAssignments({ empDept: dept });
    assert.equal(segAt({ assign }, '2026-12-14').teamId, '사업관리 4팀');
  }
  assert.equal(isExternalFieldEmployee({ dept: 'QA 4팀' }), false);
  assert.equal(isExternalFieldEmployee({ dept: '사업관리 4팀 지원' }), false);
});

test('team 4 assignment is recognized without losing the prior team', () => {
  const customAssigns = [{ team_name: '사업관리4팀', from_date: '2026-12-01' }];
  assert.equal(isExternalFieldEmployee({ dept: '개발팀' }, customAssigns, '2026-12'), true);
  const assign = buildFieldMemberAssignments({ empDept: '사업관리3팀', customAssigns });
  assert.equal(segAt({ assign }, '2026-11-30').teamId, '사업관리 3팀');
  assert.equal(segAt({ assign }, '2026-12-01').teamId, '사업관리 4팀');
});

test('expiringForLead includes real team leaders who also hold admin role', () => {
  const db = baseDb();
  db.members.push({
    id: '20200001',
    name: '김영우B',
    role: 'admin',
    dept: '사업관리 1팀',
    joinDate: '2025-01-01',
    leaveDate: null,
    assign: [{ teamId: '사업관리 1팀', projectId: '', from: '2025-01-01', to: null }],
  });
  db.rounds['20200001'] = [{ no: 1, start: '2026-10-01', end: '2026-12-31', auto: false }];

  const adminActor = { id: '__admin__', role: 'admin', dept: '사업관리 1팀' };
  const exp = expiringForLead(db, adminActor, '2026-12-14');
  assert.equal(exp.some((x) => x.m.id === '20200001'), true);
});

test('buildFieldMemberAssignments clamps prior open segments and preserves pre-move history', () => {
  const segs = buildFieldMemberAssignments({
    empDept: '사업관리 1팀',
    customAssigns: [
      { team_name: '사업관리 1팀', project_id: 'p1', from_date: '2026-11-01', to_date: null },
      { team_name: '사업관리 2팀', project_id: 'p2', from_date: '2026-12-01', to_date: null },
    ],
    joinDate: '2025-01-01',
  });
  assert.deepEqual(segs, [
    { teamId: '사업관리 1팀', projectId: '', from: '2025-01-01', to: '2026-10-31' },
    { teamId: '사업관리 1팀', projectId: 'p1', from: '2026-11-01', to: '2026-11-30' },
    { teamId: '사업관리 2팀', projectId: 'p2', from: '2026-12-01', to: null },
  ]);
});
