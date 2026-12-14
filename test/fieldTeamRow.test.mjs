import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sourceLoader } from './helpers/loadSource.mjs';

const { TeamAttendanceView } = sourceLoader()('src/components/field-attendance/FieldSubViews.js');
const activeTeamId = '사업관리 4팀';
const members = ['001', '002'].map((id) => ({
  id, name: '동명이인', role: 'member', dept: activeTeamId,
  assign: [{ teamId: activeTeamId, from: '2026-01-01' }],
}));
const db = { members, teams: [{ id: activeTeamId, name: activeTeamId }], rounds: {} };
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
