import { isAdminRole, isExecutivePosition, isLeaderPosition } from './roleUtils.js';

export function pickLatestProfile(profiles = []) {
  return [...profiles]
    .filter(Boolean)
    .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))[0] || null;
}

/**
 * Resolve effective rank, position, admin, and leader flags by falling back
 * to sa_employees when sa_profiles is not yet provisioned (e.g. pre-SSO users).
 */
export function resolveEmployeeRoleFields({ employee = null, profile = null, isMaster = false } = {}) {
  const isAdmin = Boolean(isMaster || isAdminRole(profile || {}));
  const position = isMaster
    ? '시스템 관리자'
    : String(profile?.position || employee?.position || '').trim();
  const rank = String(profile?.rank || employee?.rank || '').trim();
  const isLeader = Boolean(
    isAdmin ||
    isLeaderPosition(position) ||
    isExecutivePosition(position)
  );

  return { isAdmin, position, rank, isLeader };
}

/**
 * Build the field update payload for sa_employees on admin edits.
 */
export function buildEmployeeMasterUpdate({ name, dept, rank, position, status } = {}) {
  const payload = {};
  if (typeof name === 'string' && name !== '') payload.name = name;
  if (typeof dept === 'string' && dept !== '') payload.dept = dept;
  if (typeof rank === 'string') payload.rank = rank;
  if (typeof position === 'string') payload.position = position;
  if (status !== undefined) {
    payload.status = status;
    payload.is_active = status === 'active';
  }
  return payload;
}
