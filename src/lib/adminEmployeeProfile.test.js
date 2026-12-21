import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEmployeeMasterUpdate,
  pickLatestProfile,
  resolveEmployeeRoleFields,
} from './adminEmployeeProfile.js';

test('pickLatestProfile selects the most recently updated profile row', () => {
  const picked = pickLatestProfile([
    { id: 'old', position: '팀원', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'new', position: '팀장', updated_at: '2026-12-21T00:00:00Z' },
  ]);
  assert.equal(picked?.id, 'new');
  assert.equal(picked?.position, '팀장');
});

test('resolveEmployeeRoleFields falls back to sa_employees when sa_profiles is absent', () => {
  const leadFromEmp = resolveEmployeeRoleFields({
    employee: { position: '팀장', rank: '책임' },
    profile: null,
  });
  assert.deepEqual(leadFromEmp, {
    isAdmin: false,
    position: '팀장',
    rank: '책임',
    isLeader: true,
  });

  const memberFromEmp = resolveEmployeeRoleFields({
    employee: { position: '팀원', rank: '선임' },
    profile: null,
  });
  assert.deepEqual(memberFromEmp, {
    isAdmin: false,
    position: '팀원',
    rank: '선임',
    isLeader: false,
  });
});

test('resolveEmployeeRoleFields prefers profile values when present and preserves master admin', () => {
  const master = resolveEmployeeRoleFields({
    employee: { position: '팀원', rank: '선임' },
    profile: { position: '팀원', rank: '선임', is_admin: false },
    isMaster: true,
  });
  assert.equal(master.isAdmin, true);
  assert.equal(master.isLeader, true);
  assert.equal(master.position, '시스템 관리자');

  const exec = resolveEmployeeRoleFields({
    employee: { position: '팀원', rank: '선임' },
    profile: { position: '실장', rank: '상무보', is_admin: false },
  });
  assert.equal(exec.isLeader, true);
  assert.equal(exec.position, '실장');
  assert.equal(exec.rank, '상무보');
});

test('buildEmployeeMasterUpdate writes rank and position even when profile does not exist', () => {
  assert.deepEqual(
    buildEmployeeMasterUpdate({
      name: '홍길동',
      dept: '사업관리 4팀',
      rank: '책임',
      position: '팀장',
      status: 'active',
    }),
    {
      name: '홍길동',
      dept: '사업관리 4팀',
      rank: '책임',
      position: '팀장',
      status: 'active',
      is_active: true,
    }
  );

  assert.deepEqual(
    buildEmployeeMasterUpdate({ name: '', dept: '', status: 'resigned' }),
    { status: 'resigned', is_active: false }
  );
});
