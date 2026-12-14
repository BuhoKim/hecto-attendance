import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sourceLoader } from './helpers/loadSource.mjs';

const load = sourceLoader();
const { TeamAttendanceView, MyAttendanceView } = load('src/components/field-attendance/FieldSubViews.js');
const { DayDetailModal } = load('src/components/field-attendance/FieldModals.js');
const activeTeamId = '사업관리 4팀';
const members = ['001', '002'].map((id) => ({
  id, name: '동명이인', role: 'member', dept: activeTeamId,
  assign: [{ teamId: activeTeamId, from: '2026-01-01' }],
}));
const db = { members, teams: [{ id: activeTeamId, name: activeTeamId }], rounds: {} };
const personal = (data, actor, isMob = false) => renderToStaticMarkup(React.createElement(MyAttendanceView, {
  db: data, actor, activeTeamId: '사업관리 1팀', today: '2026-12-15', ym: [2026, 12], isMob,
}));

test('personal calendar and date details share team updates without replacing private notes or leave', () => {
  const actor = members[0];
  const date = '2026-12-15';
  const data = {
    ...db,
    teamDays: { [activeTeamId]: { [date]: { sch: '정기 보고', note: '회의실 A' } } },
    memos: { [actor.id]: { [date]: '개인 메모' } },
    gwLeaves: { [actor.id]: { [date]: [{ label: '연차', hours: 8 }] } },
  };
  for (const isMob of [false, true]) {
    const html = personal(data, actor, isMob);
    const cell = html.match(/<button\b[^>]*data-tip="\[팀 일정\][^]*?<\/button>/u)?.[0];
    assert.match(cell, /정기 보고\s+\[특이사항\] 회의실 A\s+\[메모\] 개인 메모/);
    assert.match(cell, /fa-day-team.*?<span>정기 보고<\/span>.*?연차.*?개인 메모/s);
  }
  const detail = () => renderToStaticMarkup(React.createElement(DayDetailModal, {
    db: data, actor, member: actor, date, today: date,
  }));
  assert.match(detail(), /팀 일정<\/b> 정기 보고.*?특이사항<\/b> 회의실 A/s);
  data.teamDays[activeTeamId][date] = { sch: '', note: '비대면 진행' };
  assert.match(personal(data, actor), /<span>비대면 진행<\/span>/);
  assert.doesNotMatch(detail(), /정기 보고/);
  delete data.teamDays[activeTeamId][date];
  assert.doesNotMatch(personal(data, actor), /fa-day-team|비대면 진행/);
  assert.doesNotMatch(detail(), /fa-team-day-detail/);
});

test('personal calendar uses the team on each date, excluding gaps and inactive dates', () => {
  const actor = { ...members[0], joinDate: '2026-12-02', leaveDate: '2026-12-23', assign: [
    { teamId: '사업관리 1팀', from: '2026-12-01', to: '2026-12-14' },
    { teamId: '사업관리4팀', from: '2026-12-16' },
  ] };
  const data = { ...db, teamDays: {
    '사업관리 1팀': {
      '2026-12-01': { sch: '입사 전' }, '2026-12-14': { sch: '이동 전 보고' }, '2026-12-16': { sch: '이전 팀 일정' },
    },
    [activeTeamId]: {
      '2026-12-14': { sch: '배정 전' }, '2026-12-15': { note: '소속 공백' },
      '2026-12-16': { sch: '이동 후 보고' }, '2026-12-24': { sch: '퇴사 후' },
    },
  } };
  const html = personal(data, actor);
  assert.match(html, /이동 전 보고.*이동 후 보고/s);
  assert.doesNotMatch(html, /입사 전|이전 팀 일정|배정 전|소속 공백|퇴사 후/);
  assert.doesNotMatch(personal(data, { ...actor, assign: [] }), /fa-day-team/);
});
const render = (actor, teamMode) => renderToStaticMarkup(React.createElement(TeamAttendanceView, {
  db, actor, teamMode, activeTeamId, today: '2026-12-14', ym: [2026, 12],
}));

for (const mode of ['day', 'week']) {
  test(`team ${mode} marks only the active employee by ID, without reordering names`, () => {
    for (const [index, member] of members.entries()) {
      const html = render(member, mode);
      const rows = html.split('<tbody>')[1].split('</tbody>')[0].match(/<tr\b.*?<\/tr>/gs);
      assert.equal(rows.length, 2);
      assert.match(rows[index], /class="fa-self-row"/);
      assert.match(rows[index], /class="fa-self-tag">나<\/span>/);
      assert.doesNotMatch(rows[1 - index], /fa-self-/);
    }
    assert.doesNotMatch(render({ id: 'D', role: 'lead', isFieldDirector: true }, mode), /fa-self-/);
  });
}
