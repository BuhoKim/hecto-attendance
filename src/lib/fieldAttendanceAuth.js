import { isAdminRole, isExecutivePosition, isLeaderPosition } from './roleUtils.js';
import { normalizeEmpNoKey } from './dashboardUtils.js';

const SELF_SERVICE_ACTIONS = new Set([
  'submit_appeal',
  'save_adj_request',
  'save_memo',
]);

const LEAD_ONLY_ACTIONS = new Set([
  'save_override',
  'delete_override',
  'save_period_schedule',
  'decide_appeal',
  'decide_accrual',
  'bulk_decide_accrual',
  'save_round',
  'delete_round',
  'bulk_reserve_rounds',
  'bulk_reset_rounds',
  'save_manual_adj',
  'delete_manual_adj',
  'bulk_approve_adj',
  'save_team_day',
  'save_notice',
  'delete_notice',
  'delete_period_schedule',
  'add_project',
  'toggle_project',
  'delete_project',
  'save_custom_holiday',
  'delete_custom_holiday',
  'move_members',
  'save_settings',
]);

export function isFieldLeadSession(session) {
  if (!session) return false;
  return (
    isAdminRole(session) ||
    Boolean(session.isLeader) ||
    isLeaderPosition(session.position) ||
    isExecutivePosition(session.position)
  );
}

export function isSelfEmpNo(session, targetEmpNo) {
  const actorKey = normalizeEmpNoKey(session?.empNo);
  const targetKey = normalizeEmpNoKey(targetEmpNo);
  return Boolean(actorKey && targetKey && actorKey === targetKey);
}

/**
 * Validate per-action authorization for field attendance mutations.
 * Returns null if allowed, or an error message string if forbidden.
 */
export function getFieldActionPermissionError(
  session,
  action,
  payload = {},
  { approvalMode = 'leader', existingAdj = null } = {}
) {
  if (!session) return '로그인이 필요합니다.';
  if (isFieldLeadSession(session)) return null;

  if (LEAD_ONLY_ACTIONS.has(action)) {
    return '팀장 또는 관리자 권한이 필요합니다.';
  }

  if (!SELF_SERVICE_ACTIONS.has(action)) {
    return '허용되지 않은 작업입니다.';
  }

  if (!isSelfEmpNo(session, payload?.empNo)) {
    return '본인 근태 정보만 수정하거나 신청할 수 있습니다.';
  }

  if (action === 'save_adj_request') {
    if (existingAdj && !isSelfEmpNo(session, existingAdj.emp_no)) {
      return '본인의 근무조정 신청만 변경할 수 있습니다.';
    }
    const status = String(payload?.status || 'pending');
    if (status === 'rejected') {
      return '반려 처리는 팀장 또는 관리자만 가능합니다.';
    }
    if (status === 'approved') {
      if (approvalMode !== 'auto' || existingAdj) {
        return '조정 승인은 팀장 또는 관리자만 가능합니다.';
      }
      return null;
    }
    if (status === 'cancelled') {
      const canWithdraw = existingAdj?.status === 'pending';
      const canAutoCancel = existingAdj?.status === 'approved' && approvalMode === 'auto';
      if (!canWithdraw && !canAutoCancel) {
        return '대기 중인 본인 신청만 철회할 수 있습니다.';
      }
      return null;
    }
    if (status !== 'pending' && status !== 'cancel_pending') {
      return '허용되지 않은 요청 상태입니다.';
    }
  }

  return null;
}
