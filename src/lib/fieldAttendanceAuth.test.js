import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getFieldActionPermissionError, isFieldLeadSession, isSelfEmpNo } from './fieldAttendanceAuth.js';

const memberSession = {
  userId: 'u-1',
  empNo: '20240101',
  name: '홍길동',
  isAdmin: false,
  isLeader: false,
  position: '',
  dept: '사업관리 1팀',
};

const leadSession = {
  userId: 'u-2',
  empNo: '20210008',
  name: '김팀장',
  isAdmin: false,
  isLeader: true,
  position: '팀장',
  dept: '사업관리 1팀',
};

const adminSession = {
  userId: 'u-0',
  empNo: '00000001',
  name: '관리자',
  isAdmin: true,
  isLeader: true,
  position: '관리자',
  dept: '인사팀',
};

test('isFieldLeadSession and isSelfEmpNo identify roles accurately', () => {
  assert.equal(isFieldLeadSession(memberSession), false);
  assert.equal(isFieldLeadSession(leadSession), true);
  assert.equal(isFieldLeadSession(adminSession), true);
  assert.equal(isSelfEmpNo(memberSession, '20240101'), true);
  assert.equal(isSelfEmpNo(memberSession, '020240101'), true);
  assert.equal(isSelfEmpNo(memberSession, '20240102'), false);
});

test('regular member can perform self-service actions only for own empNo', () => {
  assert.equal(getFieldActionPermissionError(memberSession, 'submit_appeal', { empNo: '20240101' }), null);
  assert.equal(getFieldActionPermissionError(memberSession, 'save_memo', { empNo: '20240101' }), null);

  assert.ok(getFieldActionPermissionError(memberSession, 'submit_appeal', { empNo: '20240102' }));
  assert.ok(getFieldActionPermissionError(memberSession, 'save_memo', { empNo: '20240102' }));
});

test('regular member cannot change applied work schedule while leads and admins can', () => {
  for (const [action, payload] of [
    ['save_override', { empNo: '20240101' }],
    ['delete_override', { empNo: '20240101' }],
    ['save_period_schedule', { targetType: 'member', targetId: '20240101' }],
    ['save_period_schedule', { targetType: 'team', targetId: '사업관리 1팀' }],
  ]) {
    assert.ok(getFieldActionPermissionError(memberSession, action, payload), `member should be blocked on ${action}`);
    assert.equal(getFieldActionPermissionError(leadSession, action, payload), null, `lead should be allowed on ${action}`);
    assert.equal(getFieldActionPermissionError(adminSession, action, payload), null, `admin should be allowed on ${action}`);
  }
});

test('regular member adj_request rules enforce approval and ownership limits', () => {
  assert.equal(
    getFieldActionPermissionError(memberSession, 'save_adj_request', { empNo: '20240101', status: 'pending' }, { approvalMode: 'leader' }),
    null
  );
  assert.equal(
    getFieldActionPermissionError(memberSession, 'save_adj_request', { empNo: '20240101', status: 'approved' }, { approvalMode: 'auto' }),
    null
  );
  assert.ok(
    getFieldActionPermissionError(memberSession, 'save_adj_request', { empNo: '20240101', status: 'approved' }, { approvalMode: 'leader' })
  );
  assert.ok(
    getFieldActionPermissionError(
      memberSession,
      'save_adj_request',
      { empNo: '20240101', status: 'approved' },
      { approvalMode: 'auto', existingAdj: { emp_no: '20240101', status: 'pending' } }
    )
  );
  assert.equal(
    getFieldActionPermissionError(
      memberSession,
      'save_adj_request',
      { empNo: '20240101', status: 'cancelled' },
      { approvalMode: 'leader', existingAdj: { emp_no: '20240101', status: 'pending' } }
    ),
    null
  );
  assert.ok(
    getFieldActionPermissionError(memberSession, 'save_adj_request', { empNo: '20240101', status: 'rejected' })
  );
});

test('regular member cannot run lead/admin actions while leads and admins can', () => {
  for (const action of ['decide_appeal', 'decide_accrual', 'bulk_decide_accrual', 'save_round', 'bulk_reset_rounds', 'save_manual_adj', 'bulk_approve_adj', 'save_settings', 'move_members', 'add_project', 'toggle_project', 'delete_project']) {
    assert.ok(getFieldActionPermissionError(memberSession, action, { empNo: '20240101' }), `member should be blocked on ${action}`);
    assert.equal(getFieldActionPermissionError(leadSession, action, { empNo: '20240101' }), null, `lead should be allowed on ${action}`);
    assert.equal(getFieldActionPermissionError(adminSession, action, { empNo: '20240101' }), null, `admin should be allowed on ${action}`);
  }
});

test('sidebarConfig and MobileBottomNav expose field-attendance in general menu', () => {
  const sidebarSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/sidebarConfig.js'), 'utf8');
  const mobileNavSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/MobileBottomNav.js'), 'utf8');
  assert.match(sidebarSrc, /const GENERAL_ITEMS = \[[\s\S]*\/admin\/field-attendance[\s\S]*category: '일반'/);
  assert.doesNotMatch(sidebarSrc, /const ADMIN_ITEMS = \[[^\]]*\/admin\/field-attendance/);
  assert.doesNotMatch(sidebarSrc, /label:\s*'근무 트래커'/);
  assert.match(mobileNavSrc, /key: 'FIELD_ATTENDANCE'[^\n]*href: '\/admin\/field-attendance', category: '일반'/);
  assert.doesNotMatch(mobileNavSrc, /FIELD_ATTENDANCE[^\n]*adminOnly:\s*true/);
  assert.match(
    mobileNavSrc,
    /const MOBILE_PRIMARY_TABS = \[[\s\S]*key: 'DASHBOARD'[\s\S]*key: 'LEAVES'[\s\S]*key: 'FIELD_ATTENDANCE'[\s\S]*key: 'MORE'[\s\S]*\];/
  );
  assert.doesNotMatch(mobileNavSrc, /key:\s*'TRACKER'/);
});
