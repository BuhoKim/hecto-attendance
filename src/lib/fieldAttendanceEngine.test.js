import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_TEAMS,
  accrualItemsForLead,
  addDays,
  addMonths,
  buildAccrualHourOptions,
  buildWorkSlotsForSchedule,
  calcDayForMember,
  calcDayGridScrollLeft,
  calcProjectedOtForTimes,
  clampApprovedAccrualHours,
  curRound,
  expiringForLead,
  formatAdjReasonWithRange,
  highBalanceForLead,
  mergeFieldAndBaseRounds,
  nextRound,
  normalizeTeamKey,
  parseAdjReason,
  resolveActorDefaultTeamId,
  resolveMoveModalDefaults,
  roundPeriodBadge,
  roundStatsForMember,
  suggestShortfallSlotStarts,
  summarizeSelectedSlots,
} from './fieldAttendanceEngine.js';
import { isExternalBusinessDept, isManagedAttendanceDept } from './dashboardUtils.js';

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

test('highBalanceForLead alerts only members strictly above hiHours threshold within team scope', () => {
  const db = baseDb();
  // Give 20240101 exactly 20.0h vs >20.0h
  db.caps['20240101'] = {
    '2026-12-01': { inTime: '10:00', outTime: '23:00' }, // +4.0h
    '2026-12-02': { inTime: '10:00', outTime: '23:00' }, // +4.0h
    '2026-12-03': { inTime: '10:00', outTime: '23:00' }, // +4.0h
    '2026-12-04': { inTime: '10:00', outTime: '23:00' }, // +4.0h
    '2026-12-08': { inTime: '10:00', outTime: '23:00' }, // +4.0h
    '2026-12-09': { inTime: '10:00', outTime: '22:30' }, // +3.5h => total 23.5h, minus approved 3.5h = 20.0h
  };
  const lead = db.members[1];
  assert.equal(highBalanceForLead(db, lead, '2026-12-14').length, 0);

  const dbOver = baseDb();
  dbOver.caps['20240101'] = {
    ...db.caps['20240101'],
    '2026-12-15': { inTime: '10:00', outTime: '19:30' }, // +0.5h => 20.5h
  };
  const hi = highBalanceForLead(dbOver, lead, '2026-12-15');
  assert.equal(hi.length, 1);
  assert.equal(hi[0].m.id, '20240101');
  assert.equal(hi[0].st.bal, 20.5);
});

test('calcProjectedOtForTimes handles checkout correction and overnight checkout, and pending re-appeal takes UI precedence', () => {
  const db = baseDb();
  const member = db.members[0];
  // 2026-12-15 normal 10:00~19:00 -> corrected to 21:30 (+2.5h), overnight 02:30 (+7.5h)
  assert.equal(calcProjectedOtForTimes(db, member, '2026-12-15', '10:00', '21:30'), 2.5);
  assert.equal(calcProjectedOtForTimes(db, member, '2026-12-15', '10:00', '02:30'), 7.5);

  const db2 = baseDb();
  const member2 = db2.members[0];
  db2.caps['20240101']['2026-12-15'] = { inTime: '10:00', outTime: '19:30' };
  db2.appeals = [
    { id: 'mc_1', manualId: 1, empId: '20240101', date: '2026-12-15', inTime: '10:00', outTime: '19:30', origOutTime: '19:00', status: 'approved', reason: '1차 보정' },
    { id: 'mc_2', manualId: 2, empId: '20240101', date: '2026-12-15', inTime: '10:00', outTime: '22:00', origOutTime: '19:30', status: 'pending', reason: '재보정 요청' },
  ];
  const day = calcDayForMember(db2, member2, '2026-12-15', '2026-12-17');
  assert.equal(day.appeal.id, 'mc_2');
  assert.equal(day.effOut, '19:30');
  assert.equal(day.ot, 0.5);
});

test('manualAdjustments apply by roundStart and coexist with 2027-01-01 Round 1 reset', () => {
  const db = baseDb();
  const member = db.members[0];
  db.rounds['20240101'] = [
    { no: 1, start: '2026-10-01', end: '2026-12-31', auto: false },
    { no: 1, start: '2027-01-01', end: '2027-03-31', auto: false },
  ];
  db.manualAdjustments = [
    { id: 'ma1', empId: '20240101', roundStart: '2027-01-01', roundNo: 1, hours: 4.5, reason: '2026 미소진 이월' },
    { id: 'ma2', empId: '20240101', roundStart: '2027-01-01', roundNo: 1, hours: -1.0, reason: '차감 정정' },
  ];

  // Before 2027-01-01: 2026 Round 1 is active, 2027 Round 1 is nextRound, manual adjustment does not leak into 2026
  const r2026 = curRound(db.rounds, '20240101', '2026-12-17');
  const nxt2027 = nextRound(db.rounds, '20240101', '2026-12-17');
  assert.equal(r2026.start, '2026-10-01');
  assert.equal(nxt2027.no, 1);
  assert.equal(nxt2027.start, '2027-01-01');
  const st2026 = roundStatsForMember(db, member, r2026, '2026-12-17');
  assert.equal(st2026.manual, 0);
  assert.equal(st2026.bal, -1);

  // On 2027-01-01: 2027 Round 1 is active, ignores 2026 OT/used, applies +3.5h net manual adjustment
  const r2027 = curRound(db.rounds, '20240101', '2027-01-01');
  assert.equal(r2027.start, '2027-01-01');
  const st2027 = roundStatsForMember(db, member, r2027, '2027-01-01');
  assert.equal(st2027.ot, 0);
  assert.equal(st2027.used, 0);
  assert.equal(st2027.manual, 3.5);
  assert.equal(st2027.bal, 3.5);
});

test('time-box slot builder, summarizer, reason parser, and shortfall suggestion handle lunch and contiguous ranges', () => {
  const sch = { inTime: '10:00', outTime: '19:00' };
  const slots = buildWorkSlotsForSchedule(sch);
  assert.equal(slots.length, 18); // 9h span = 18 half-hour slots
  assert.equal(slots.filter((s) => s.isLunch).length, 2); // 12:00~12:30, 12:30~13:00
  assert.equal(slots.filter((s) => !s.isLunch).length, 16); // 8.0h working

  // Select 10:00~11:00 (2 slots)
  const am = summarizeSelectedSlots(slots, [600, 630], sch);
  assert.equal(am.hours, 1.0);
  assert.equal(am.slot, 'am');
  assert.equal(am.timeRange, '10:00~11:00');

  // Select spanning lunch: 11:30~12:00 and 13:00~14:00 (plus accidentally included lunch 12:00) -> lunch excluded
  const span = summarizeSelectedSlots(slots, [690, 720, 780, 810], sch);
  assert.equal(span.hours, 1.5);
  assert.equal(span.slot, 'all');
  assert.equal(span.timeRange, '11:30~12:00, 13:00~14:00');

  // Reason round-trip
  const stored = formatAdjReasonWithRange('병원 진료', am.timeRange);
  assert.equal(stored, '[시간:10:00~11:00] 병원 진료');
  assert.deepEqual(parseAdjReason(stored), { timeRange: '10:00~11:00', reason: '병원 진료' });
  assert.equal(formatAdjReasonWithRange(stored, '10:00~11:30'), '[시간:10:00~11:30] 병원 진료');

  // Shortfall suggestion for late arrival (10:55 in, 19:00 out -> 1.0h AM)
  const amSug = suggestShortfallSlotStarts({ sch, effIn: '10:55', effOut: '19:00', shortfall: 1.0 });
  assert.deepEqual(amSug, [600, 630]);

  // Shortfall suggestion for early leave (10:00 in, 17:05 out -> 2.0h PM)
  const pmSug = suggestShortfallSlotStarts({ sch, effIn: '10:00', effOut: '17:05', shortfall: 2.0 });
  assert.deepEqual(pmSug, [1020, 1050, 1080, 1110]);
});

test('mergeFieldAndBaseRounds preserves active/past 2026 round when only future 2027-01-01 round exists in sa_field_rounds', () => {
  const baseRound = { no: 1, start: '2026-02-25', end: '2026-07-26', auto: false, editedBy: '기존 설정' };
  const future2027 = [{ no: 1, start: '2027-01-01', end: '2027-04-30', auto: false, editedBy: '최고관리자' }];
  const merged = mergeFieldAndBaseRounds({
    fieldRounds: future2027,
    baseRound,
    defaultRound: { no: 1, start: '2026-10-01', end: '2026-12-31', auto: true },
    today: '2026-12-21',
  });
  assert.equal(merged.length, 2);
  assert.equal(curRound({ u1: merged }, 'u1', '2026-12-21').end, '2026-07-26');
  assert.equal(nextRound({ u1: merged }, 'u1', '2026-12-21').start, '2027-01-01');

  // Caps overlapping baseline round at day before future round start
  const overlapMerged = mergeFieldAndBaseRounds({
    fieldRounds: future2027,
    baseRound: { no: 1, start: '2026-10-01', end: '2027-01-15', auto: false },
    today: '2026-12-21',
  });
  assert.equal(overlapMerged[0].end, '2026-12-31');
  assert.equal(overlapMerged[1].start, '2027-01-01');
});

test('FIELD_TEAMS, normalizeTeamKey, and external business dept helpers include 사업관리 4팀', () => {
  assert.ok(FIELD_TEAMS.some((t) => t.id === '사업관리 4팀'));
  assert.equal(normalizeTeamKey('사업관리4팀'), '사업관리 4팀');
  assert.equal(normalizeTeamKey('사업관리 4팀'), '사업관리 4팀');
  assert.equal(isExternalBusinessDept('사업관리 4팀'), true);
  assert.equal(isManagedAttendanceDept('사업관리 4팀'), true);
});

test('leader-approved accrual mode preserves pre-cutoff accruals and gates new accruals until approved', () => {
  const db = baseDb();
  db.adjRequests = [];
  db.settings = {
    ...db.settings,
    accrualApprovalMode: 'leader',
    accrualApprovalStartDate: '2026-12-21',
  };
  db.caps['20240101'] = {
    '2026-12-18': { inTime: '10:00', outTime: '20:05' }, // +1.0h before cutoff -> auto preserved
    '2026-12-21': { inTime: '10:00', outTime: '20:10' }, // +1.0h on cutoff -> pending
    '2026-12-22': { inTime: '10:00', outTime: '21:05' }, // +2.0h after cutoff -> pending
  };
  db.accrualReviews = [];

  const member = db.members[0];
  const lead = db.members[1];
  const today = '2026-12-23';

  // Before cutoff: auto accrued
  const dec18 = calcDayForMember(db, member, '2026-12-18', today);
  assert.equal(dec18.ot, 1.0);
  assert.equal(dec18.pendingOt, 0);
  assert.equal(dec18.accrualStatus, 'auto');

  // On/after cutoff without approval: ot is 0, pendingOt holds projected amount
  const dec21Pending = calcDayForMember(db, member, '2026-12-21', today);
  assert.equal(dec21Pending.rawOt, 1.0);
  assert.equal(dec21Pending.ot, 0);
  assert.equal(dec21Pending.pendingOt, 1.0);
  assert.equal(dec21Pending.accrualStatus, 'pending');

  const pendingList = accrualItemsForLead(db, lead, today);
  assert.equal(pendingList.length, 2);
  assert.equal(pendingList[0].d, '2026-12-22');
  assert.equal(pendingList[1].d, '2026-12-21');

  // Approve 12/21 and reject 12/22
  const dbApproved = {
    ...db,
    accrualReviews: [
      { id: 'ac_1', empId: '20240101', date: '2026-12-21', projectedHours: 1.0, approvedHours: 1.0, status: 'approved', by: '박재원' },
      { id: 'ac_2', empId: '20240101', date: '2026-12-22', projectedHours: 2.0, approvedHours: 0, status: 'rejected', by: '박재원' },
    ],
  };
  const dec21Approved = calcDayForMember(dbApproved, member, '2026-12-21', today);
  assert.equal(dec21Approved.ot, 1.0);
  assert.equal(dec21Approved.pendingOt, 0);
  assert.equal(dec21Approved.accrualStatus, 'approved');

  const dec22Rejected = calcDayForMember(dbApproved, member, '2026-12-22', today);
  assert.equal(dec22Rejected.ot, 0);
  assert.equal(dec22Rejected.pendingOt, 0);
  assert.equal(dec22Rejected.accrualStatus, 'rejected');

  const st = roundStatsForMember(dbApproved, member, curRound(dbApproved.rounds, '20240101', today), today);
  assert.equal(st.ot, 2.0); // 1.0 (12/18 auto) + 1.0 (12/21 approved)
});

test('accrual approval allows downward adjustment in 0.5h steps and clamps above projected hours', () => {
  assert.deepEqual(buildAccrualHourOptions(2.5), [2.5, 2.0, 1.5, 1.0, 0.5]);
  assert.deepEqual(buildAccrualHourOptions(0), []);
  assert.equal(clampApprovedAccrualHours(2.5, 2.0), 2.0);
  assert.equal(clampApprovedAccrualHours(2.5, 3.0), 2.5);
  assert.equal(clampApprovedAccrualHours(2.5, -0.5), 0);

  const db = baseDb();
  db.adjRequests = [];
  db.settings = {
    ...db.settings,
    accrualApprovalMode: 'leader',
    accrualApprovalStartDate: '2026-12-21',
  };
  db.caps['20240101'] = {
    '2026-12-21': { inTime: '10:00', outTime: '21:37' }, // +2.5h projected
    '2026-12-22': { inTime: '10:00', outTime: '21:37' }, // +2.5h projected
  };
  db.accrualReviews = [
    { id: 'ac_adj', empId: '20240101', date: '2026-12-21', projectedHours: 2.5, approvedHours: 2.0, status: 'approved', by: '박재원', note: '20:15 업무 종료' },
    { id: 'ac_over', empId: '20240101', date: '2026-12-22', projectedHours: 2.5, approvedHours: 4.0, status: 'approved', by: '박재원' },
  ];

  const member = db.members[0];
  const dec21 = calcDayForMember(db, member, '2026-12-21', '2026-12-23');
  assert.equal(dec21.rawOt, 2.5);
  assert.equal(dec21.ot, 2.0);
  assert.ok(dec21.noteLines.some((l) => l.includes('[발생승인 +2.0h / 예상 +2.5h]') && l.includes('20:15 업무 종료')));

  const dec22 = calcDayForMember(db, member, '2026-12-22', '2026-12-23');
  assert.equal(dec22.rawOt, 2.5);
  assert.equal(dec22.ot, 2.5);
});

test('accrualItemsForLead includes pending accruals across all employees even when round ended early or only future round exists', () => {
  const db = baseDb();
  db.adjRequests = [];
  db.accrualReviews = [];
  db.settings = {
    ...db.settings,
    accrualApprovalMode: 'leader',
    accrualApprovalStartDate: '2026-12-21',
  };
  // Member 1: prior round ended before 12/21 and next round starts 2027-01-01
  db.rounds['20240101'] = [
    { no: 1, start: '2026-09-21', end: '2026-12-20', auto: false },
    { no: 1, start: '2027-01-01', end: '2027-03-31', auto: false },
  ];
  // Member 2: only future round reserved
  db.members.push({
    id: '20250099',
    name: '박수진A',
    role: 'member',
    dept: '사업관리 2팀',
    joinDate: '2025-01-01',
    leaveDate: null,
    baseScheduleStart: '10:00',
    baseScheduleEnd: '19:00',
    assign: [{ teamId: '사업관리 2팀', projectId: 'p1', from: '2025-01-01', to: null }],
  });
  db.rounds['20250099'] = [{ no: 1, start: '2027-01-01', end: '2027-03-31', auto: false }];
  // Member 3: no round entry at all, overtime via approved appeal
  db.members.push({
    id: '20250100',
    name: '신경규',
    role: 'member',
    dept: '사업관리 1팀',
    joinDate: '2025-01-01',
    leaveDate: null,
    baseScheduleStart: '10:00',
    baseScheduleEnd: '19:00',
    assign: [{ teamId: '사업관리 1팀', projectId: 'p1', from: '2025-01-01', to: null }],
  });
  db.rounds['20250100'] = [];

  db.caps['20240101'] = {
    '2026-12-22': { inTime: '10:00', outTime: '21:05' },
  };
  db.caps['20250099'] = {
    '2026-12-28': { inTime: '10:00', outTime: '22:05' },
  };
  db.appeals = [
    { id: 'ap_1', empId: '20250100', date: '2026-12-28', inTime: '10:00', outTime: '21:35', status: 'approved', reason: '누락 보정' },
  ];

  const lead = db.members[1];
  const admin = { id: '__admin__', role: 'admin', dept: '사업관리 1팀' };
  const today = '2026-12-29';

  const teamPending = accrualItemsForLead(db, lead, today, { teamFilter: '사업관리 2팀' });
  assert.deepEqual(
    teamPending.map((x) => `${x.m.name}:${x.d}:${x.pendingOt}`),
    ['박수진A:2026-12-28:3', '전민규:2026-12-22:2']
  );

  const allPending = accrualItemsForLead(db, admin, today, { teamFilter: 'all' });
  assert.deepEqual(
    allPending.map((x) => `${x.m.name}:${x.d}:${x.pendingOt}`),
    ['박수진A:2026-12-28:3', '신경규:2026-12-28:2.5', '전민규:2026-12-22:2']
  );
});

test('resolveMoveModalDefaults preserves mover current team and project when opening move modal', () => {
  const db = baseDb();
  const projects = [
    { id: 'pj_active', name: '테스트 프로젝트', active: true },
    { id: 'pj_closed', name: '종료 프로젝트', active: false },
  ];
  const m4Unassigned = {
    id: '20250063',
    name: '김용수',
    dept: '사업관리 4팀',
    assign: [{ teamId: '사업관리 4팀', projectId: '', from: '2026-12-01', to: null }],
  };
  const m4Assigned = {
    id: '20250064',
    name: '홍길동',
    dept: '사업관리 4팀',
    assign: [{ teamId: '사업관리 4팀', projectId: 'pj_active', from: '2026-12-01', to: null }],
  };
  const m2ClosedProj = {
    id: '20250065',
    name: '이영희',
    dept: '사업관리 2팀',
    assign: [{ teamId: '사업관리 2팀', projectId: 'pj_closed', from: '2026-12-01', to: null }],
  };

  assert.deepEqual(
    resolveMoveModalDefaults({ movers: [m4Unassigned], projects, teams: db.teams, today: '2026-12-21' }),
    { teamId: '사업관리 4팀', projectId: '' }
  );
  assert.deepEqual(
    resolveMoveModalDefaults({ movers: [m4Assigned], projects, teams: db.teams, today: '2026-12-21' }),
    { teamId: '사업관리 4팀', projectId: 'pj_active' }
  );
  assert.deepEqual(
    resolveMoveModalDefaults({ movers: [m4Unassigned, m4Assigned], projects, teams: db.teams, today: '2026-12-21' }),
    { teamId: '사업관리 4팀', projectId: '__keep' }
  );
  assert.deepEqual(
    resolveMoveModalDefaults({ movers: [m2ClosedProj], projects, teams: db.teams, today: '2026-12-21' }),
    { teamId: '사업관리 2팀', projectId: '__keep' }
  );
  assert.deepEqual(
    resolveMoveModalDefaults({ movers: [m4Unassigned], defaultTeam: '사업관리 3팀', projects, teams: db.teams, today: '2026-12-21' }),
    { teamId: '사업관리 3팀', projectId: '' }
  );
});

test('roundPeriodBadge handles ended, D-Day, active, and reserved rounds without negative D-', () => {
  const today = '2026-12-22';
  assert.deepEqual(roundPeriodBadge({ start: '2026-02-10', end: '2026-07-26' }, today, 20), {
    status: 'ended',
    left: -149,
    label: '종료',
    badgeClass: 'gray',
  });
  assert.deepEqual(roundPeriodBadge({ start: '2026-09-22', end: '2026-12-22' }, today, 20), {
    status: 'active',
    left: 0,
    label: 'D-Day',
    badgeClass: 'red',
  });
  assert.deepEqual(roundPeriodBadge({ start: '2026-09-27', end: '2026-12-26' }, today, 20), {
    status: 'active',
    left: 4,
    label: 'D-4',
    badgeClass: 'red',
  });
  assert.deepEqual(roundPeriodBadge({ start: '2026-11-01', end: '2027-02-28' }, today, 20), {
    status: 'active',
    left: 68,
    label: 'D-68',
    badgeClass: 'gray',
  });
  assert.deepEqual(roundPeriodBadge({ start: '2027-01-01', end: '2027-04-30' }, today, 20), {
    status: 'reserved',
    left: 129,
    label: '예약됨',
    badgeClass: 'purple',
  });
});

test('resolveActorDefaultTeamId selects the actor own active team on login and account switch', () => {
  const db = baseDb();
  const teams = FIELD_TEAMS;
  const leadTeam3 = {
    id: '20240099',
    name: '하성민',
    role: 'lead',
    dept: '사업관리 3팀',
    assign: [{ teamId: '사업관리 3팀', projectId: '', from: '2025-01-01', to: null }],
  };
  const movedLead = {
    id: '20240100',
    name: '이동팀장',
    role: 'lead',
    dept: '사업관리 2팀',
    assign: [
      { teamId: '사업관리 2팀', projectId: '', from: '2025-01-01', to: '2026-12-20' },
      { teamId: '사업관리 3팀', projectId: '', from: '2026-12-21', to: null },
    ],
  };
  const members = [...db.members, leadTeam3, movedLead];

  assert.equal(
    resolveActorDefaultTeamId({ teams, members, actor: leadTeam3, today: '2026-12-29' }),
    '사업관리 3팀'
  );
  assert.equal(
    resolveActorDefaultTeamId({ teams, members, actor: movedLead, today: '2026-12-29' }),
    '사업관리 3팀'
  );
  assert.equal(
    resolveActorDefaultTeamId({
      teams,
      members,
      actor: null,
      sessionUser: { isAdmin: true, dept: '사업관리 2팀' },
      today: '2026-12-29',
    }),
    '사업관리 2팀'
  );
  assert.equal(
    resolveActorDefaultTeamId({ teams, members, actor: null, sessionUser: null, today: '2026-12-29' }),
    '사업관리 1팀'
  );
});

test('calcDayGridScrollLeft keeps today column visible past sticky name column on desktop and mobile', () => {
  // Desktop viewport on day 29: clamps cleanly to maxScroll so days 10..31 + summary stay visible
  assert.equal(
    calcDayGridScrollLeft({
      scrollWidth: 2016,
      clientWidth: 1400,
      stickyWidth: 180,
      cellLeft: 1692,
      cellWidth: 54,
    }),
    616
  );
  // Mobile viewport on day 29: centers day 29 inside the non-sticky area [112..360]
  assert.equal(
    calcDayGridScrollLeft({
      scrollWidth: 1610,
      clientWidth: 360,
      stickyWidth: 112,
      cellLeft: 1344,
      cellWidth: 44,
    }),
    1130
  );
  // Early in the month (day 2): clamps to 0
  assert.equal(
    calcDayGridScrollLeft({
      scrollWidth: 2016,
      clientWidth: 1400,
      stickyWidth: 180,
      cellLeft: 234,
      cellWidth: 54,
    }),
    0
  );
  // Wide monitor where table fits without horizontal scroll
  assert.equal(
    calcDayGridScrollLeft({
      scrollWidth: 1900,
      clientWidth: 2000,
      stickyWidth: 180,
      cellLeft: 1692,
      cellWidth: 54,
    }),
    0
  );
});
