import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sourceLoader, memoryDb } from './helpers/loadSource.mjs';

const load = sourceLoader();
const { isExternalFieldEmployee, canManageFieldMember, expiringForLead, fieldOvertimeScope, FIELD_TEAMS } = load('src/lib/fieldAttendanceEngine.js');
const { DIRECTOR_DEFAULT_TEAM } = load('src/lib/externalDepartments.js');
const director = { empNo: 'D', dept: '외부사업실', position: '실장', isFieldDirector: true, isAdmin: false, name: '실장' };
const actor = { ...director, id: 'D', role: 'lead' };
const today = '2026-12-14';
const members = FIELD_TEAMS.map(({ id }, i) => ({
  id: String(i + 1), name: '직원' + (i + 1), dept: id, assign: [{ teamId: id, from: '2026-01-01' }],
}));
const rounds = Object.fromEntries(members.map((m) => [m.id, [{ no: 1, start: today, end: '2026-12-26' }]]));
const payload = {
  members, teams: FIELD_TEAMS, rounds, logs: ['admin'], migrationSql: 'sql',
  adjRequests: members.map((m) => ({ id: 'a' + m.id, empId: m.id, date: today, hours: 1, status: 'pending' })),
};

test('only active HR employment as external business director enables director scope, independent of admin', async () => {
  for (const [dept, position, admin, expected] of [
    ['외부사업실', '실장', false, true], ['외부사업실', '실장', true, true],
    ['경영지원실', '실장', false, false], ['외부사업실', '팀원', false, false],
    ['사업관리 4팀', '팀장', false, false],
  ]) {
    const db = memoryDb({
      sa_profiles: [{ id: 'user', emp_no: 'D', position: '실장', is_admin: admin }],
      sa_employees: [{ emp_no: 'D', dept, position, is_active: true }],
    });
    db.auth = { getUser: async () => ({ data: { user: { id: 'user', email: 'test@example.test' } } }) };
    const auth = sourceLoader({ './supabaseClient': { getAdminClient: () => db }, 'next/headers': { cookies: async () => ({ get() {} }) } })('src/lib/auth.js');
    const session = await auth.verifySession(new Request('http://localhost/', { headers: { cookie: 'sb-access-token=test' } }));
    assert.equal(session.isFieldDirector, expected);
    assert.equal(session.isAdmin, admin);
  }
});

test('director is a supervisor, not a roster member, with alerts across teams and team 4 as default', () => {
  assert.equal(isExternalFieldEmployee(director, [{ team_name: '사업관리 4팀' }], '2026-12'), false);
  assert.equal(DIRECTOR_DEFAULT_TEAM, members[3].dept);
  assert.ok(members.every((m) => canManageFieldMember(actor, m, today)));
  assert.equal(canManageFieldMember({ ...members[0], role: 'lead' }, members[3], today), false);
  assert.equal(expiringForLead(payload, actor, today).length, members.length);
  assert.deepEqual(expiringForLead(payload, actor, today, DIRECTOR_DEFAULT_TEAM).map((x) => x.m.id), ['4']);
});

function setup(session) {
  const db = memoryDb({
    sa_employees: [...members.map((m) => ({ emp_no: m.id, dept: m.dept, is_active: true })),
      { emp_no: 'D', dept: director.dept, position: '실장', is_active: true },
      { emp_no: 'x', dept: 'QA 4팀', is_active: true }],
    sa_field_adj_requests: ['1', '4', 'x'].map((id) => ({ id: 'a' + id, emp_no: id, work_date: today, status: 'pending' })),
    sa_manual_checkins: [{ id: 9, emp_no: 'x', work_date: today, check_type: '퇴근' }],
  });
  const route = sourceLoader({
    '@/lib/auth': { verifySession: async () => session },
    '@/lib/supabaseClient': { getAdminClient: () => db },
    '@/lib/fieldAttendanceServer': {
      loadFieldAttendancePayload: async () => ({ ...payload, memos: { x: 'private', 4: 'ok' } }),
      executeFieldAttendanceAction: async () => ({ success: true }),
    },
  })('src/app/api/admin/field-attendance/route.js');
  const get = () => route.GET(new Request('http://localhost/'));
  const post = (action, data) => route.POST(new Request('http://localhost/', {
    method: 'POST', body: JSON.stringify({ action, payload: data, isFieldDirector: true }),
  }));
  return { get, post };
}

test('field routes scope read and write permissions separately from admin', async () => {
  const { get, post } = setup(director);
  const view = await (await get()).json();
  assert.equal(view.sessionUser.isFieldDirector, true);
  assert.deepEqual(view.memos, { 4: 'ok' });
  assert.deepEqual(view.logs, []);
  assert.equal(view.migrationSql, '');
  for (const [action, data] of [
    ['save_round', { empNo: '4' }], ['delete_round', { empNo: '1' }],
    ['bulk_reserve_rounds', { items: [{ empNo: '1' }, { empNo: '4' }] }],
    ['save_adj_request', { empNo: '4', id: 'a4', workDate: today, status: 'approved' }],
    ['bulk_approve_adj', { ids: ['a1', 'a4'] }], ['save_team_day', { teamId: '사업관리4팀' }],
  ]) assert.equal((await post(action, data)).status, 200, action);
  for (const [action, data] of [
    ['save_settings', {}], ['save_custom_holiday', {}], ['save_round', { empNo: 'x' }],
    ['save_round', { empNo: 'D' }], ['delete_override', { empNo: 'x' }],
    ['bulk_reserve_rounds', { items: [{ empNo: '4' }, { empNo: 'x' }] }],
    ['save_adj_request', { empNo: '4', id: 'ax', workDate: today }],
    ['bulk_approve_adj', { ids: ['a4', 'ax'] }], ['bulk_approve_adj', { ids: ['unknown'] }],
    ['decide_appeal', { manualId: 9, empNo: '4', workDate: today, decision: 'approved' }],
  ]) assert.equal((await post(action, data)).status, 403, action);
  const admin = setup({ isAdmin: true });
  assert.deepEqual((await (await admin.get()).json()).logs, ['admin']);
  assert.equal((await admin.post('save_settings', {})).status, 200);
  const other = setup({ ...director, isFieldDirector: false, dept: '경영지원실' });
  assert.equal((await other.get()).status, 403);
  assert.equal((await other.post('save_round', { empNo: '4' })).status, 403);
  assert.equal((await setup(null).get()).status, 401);
});

test('director and explicit admin views manage all teams without a separate team selector', () => {
  const { OvertimeView } = load('src/components/field-attendance/FieldSubViews.js');
  for (const viewer of [actor, { ...members[0], role: 'admin' }]) {
    const html = renderToStaticMarkup(React.createElement(OvertimeView, { db: payload, actor: viewer, today }));
    assert.match(html, /전체 팀 5건 일괄 승인/);
    assert.match(html, /일괄 다음 차수 예약/);
    assert.doesNotMatch(html, /승인 및 차수 관리 대상|<select|기준 저장/);
    for (const member of members) assert.ok(html.includes(member.name));
  }
});

test('overtime uses current assignments for approvals, appeals, expiry and rounds in an admin preview', () => {
  const { OvertimeView } = load('src/components/field-attendance/FieldSubViews.js');
  const moved = { ...members[1], assign: [{ teamId: '사업관리1팀', from: today }] };
  const gap = { ...members[3], assign: [{ teamId: '사업관리 1팀', to: '2026-12-13' }] };
  const db = {
    ...payload, sessionUser: { isAdmin: true },
    members: [members[0], moved, members[2], gap, members[4]],
    adjRequests: payload.adjRequests.map((a) => a.empId === '2' ? { ...a, status: 'cancel_pending' } : a),
    appeals: members.map((m) => ({ empId: m.id, id: m.id, status: 'pending', reason: '소명' + m.id })),
  };
  for (const position of ['팀장', '팀장대행']) {
    const viewer = { ...members[0], role: 'lead', position };
    const scope = fieldOvertimeScope(db, viewer, today);
    assert.deepEqual(scope.members.map((m) => m.id), ['1', '2']);
    assert.deepEqual(scope.adjustments.map((a) => a.id), ['a1', 'a2']);
    assert.deepEqual(scope.appeals.map((a) => a.id), ['1', '2']);
    const html = renderToStaticMarkup(React.createElement(OvertimeView, { db, actor: viewer, today }));
    assert.match(html, /사업관리 1팀 2건 일괄 승인/);
    assert.match(html, /팀원 차수 마감 임박 2명/);
    assert.match(html, /소명1.*소명2/s);
    assert.doesNotMatch(html, /승인 및 차수 관리 대상|직원[345]|소명[345]|기준 저장/);
    assert.equal(html.match(/>차수 관리<\/button>/g)?.length, 2);
  }
  const self = renderToStaticMarkup(React.createElement(OvertimeView, { db, actor: { ...moved, role: 'member' }, today }));
  assert.match(self, /직원2/);
  assert.doesNotMatch(self, /직원[1345]|일괄 승인|소명함|일괄 다음 차수 예약/);
});

test('team view renders team 4 without a supervisor row and allows round editing', () => {
  const { TeamAttendanceView } = load('src/components/field-attendance/FieldSubViews.js');
  const html = renderToStaticMarkup(React.createElement(TeamAttendanceView, {
    db: payload, actor: { ...actor, name: '감독자' }, today, activeTeamId: DIRECTOR_DEFAULT_TEAM,
    ym: [2026, 12], teamMode: 'day',
  }));
  assert.match(html, /직원4/);
  assert.doesNotMatch(html, /감독자|직원1/);
  assert.match(html, /클릭해서 차수 관리/);
  const viewer = { ...members[0], role: 'lead' };
  const other = renderToStaticMarkup(React.createElement(TeamAttendanceView, {
    db: payload, actor: viewer, today, activeTeamId: DIRECTOR_DEFAULT_TEAM, ym: [2026, 12], teamMode: 'day',
  }));
  assert.doesNotMatch(other, /클릭해서 차수 관리/);
  const { DayDetailModal } = load('src/components/field-attendance/FieldModals.js');
  const detail = (member) => renderToStaticMarkup(React.createElement(DayDetailModal, {
    db: payload, actor: viewer, member, date: today, today,
  }));
  assert.match(detail(members[0]), />승인<\/button>/);
  assert.doesNotMatch(detail(members[3]), />승인<\/button>/);
});

test('the signed-in approver and round editor are persisted, independent of the selected view', async () => {
  const tables = {
    sa_employees: [{ emp_no: '4', dept: '사업관리 4팀', is_active: true }],
    sa_field_adj_requests: [{ id: 'a4', emp_no: '4', work_date: today, status: 'pending' }],
  };
  const db = memoryDb(tables);
  const dbModule = { getAdminClient: () => db };
  const route = sourceLoader({
    '@/lib/auth': { verifySession: async () => director },
    '@/lib/supabaseClient': dbModule, './supabaseClient': dbModule,
  })('src/app/api/admin/field-attendance/route.js');
  const post = (action, data) => route.POST(new Request('http://localhost/', {
    method: 'POST', body: JSON.stringify({ action, payload: { ...data, empNo: '4', by: '다른 사람' } }),
  }));
  assert.equal((await post('save_adj_request', { id: 'a4', status: 'approved', hours: 1, workDate: today })).status, 200);
  assert.equal(tables.sa_field_adj_requests[0].decided_by, director.name);
  assert.equal(tables.sa_field_adj_requests[0].status, 'approved');
  assert.equal((await post('save_round', { roundNo: 2, startDate: today, endDate: '2027-03-13' })).status, 200);
  assert.equal(tables.sa_field_rounds[0].edited_by, director.name);
  assert.equal(tables.sa_employee_overtime_rounds[0].round_name, '2차');
});
