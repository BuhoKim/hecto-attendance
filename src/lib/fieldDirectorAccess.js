import { isFieldDirector } from './externalDepartments.js';
import { isFieldTeamDept } from './fieldAttendanceEngine.js';
import { getKstDateKey } from './kstDate.js';

// Only server-verified employment data establishes this scope. Never trust a view switch.
export const canOpenFieldAttendance = (session) =>
  session?.isAdmin === true || (session?.isFieldDirector === true && !!session.empNo);

async function rows(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function directorRoster(db, today = getKstDateKey()) {
  const [employees, assignments] = await Promise.all([
    rows(db.from('sa_employees').select('emp_no,dept,position,status').eq('is_active', true)),
    rows(db.from('sa_field_member_assignments').select('emp_no,team_name,from_date,to_date,leave_date')),
  ]);
  const assigned = new Set(assignments.filter((a) =>
    isFieldTeamDept(a.team_name) && a.from_date <= today && (!a.to_date || a.to_date >= today) &&
    (!a.leave_date || a.leave_date >= today)
  ).map((a) => String(a.emp_no)));
  return new Set(employees.filter((e) =>
    e.status !== 'resigned' && !isFieldDirector(e) && (isFieldTeamDept(e.dept) || assigned.has(String(e.emp_no)))
  ).map((e) => String(e.emp_no)));
}

const validNoticeTeam = (team) => team === 'all' || isFieldTeamDept(team);
const validPeriod = (type, id, roster) =>
  type === 'member' ? roster.has(id) : type === 'team' ? isFieldTeamDept(id) : type === 'project';

// The loader caches data shared with admins. Return a new object for both month and history responses.
export function directorPayload(payload, roster) {
  const view = { ...payload, migrationSql: '', logs: [] };
  if (payload.members) view.members = payload.members.filter((m) => roster.has(m.id));
  for (const key of ['rounds', 'caps', 'gwLeaves', 'dayOverrides', 'memos']) {
    if (payload[key]) view[key] = Object.fromEntries(Object.entries(payload[key]).filter(([id]) => roster.has(id)));
  }
  for (const key of ['adjRequests', 'appeals', 'overrideDeductions']) {
    if (payload[key]) view[key] = payload[key].filter((a) => roster.has(a.empId));
  }
  if (payload.periodSchedules) view.periodSchedules = payload.periodSchedules.filter((p) => validPeriod(p.targetType, p.targetId, roster));
  if (payload.notices) view.notices = payload.notices.filter((n) => validNoticeTeam(n.teamId));
  if (payload.teamDays) view.teamDays = Object.fromEntries(Object.entries(payload.teamDays).filter(([id]) => isFieldTeamDept(id)));
  return view;
}

const validId = (id) => typeof id === 'string' && !!id.trim();
const nonempty = (list) => Array.isArray(list) && list.length > 0;

export async function canRunDirectorAction(db, body, roster) {
  const p = body?.payload || {};
  const member = (id) => validId(id) && roster.has(id);
  const lookup = async (table, columns) => {
    if (!validId(p.id)) return null;
    const [row] = await rows(db.from(table).select(columns).eq('id', p.id));
    return row || null;
  };
  switch (body?.action) {
    case 'save_round':
    case 'delete_round':
    case 'save_override':
    case 'delete_override':
    case 'submit_appeal':
    case 'save_memo':
      return member(p.empNo);
    case 'bulk_reserve_rounds':
      return nonempty(p.items) && p.items.every((item) => member(item?.empNo));
    case 'move_members':
      return nonempty(p.moves) && p.moves.every((m) => member(m?.empNo) && isFieldTeamDept(m.teamId));
    case 'decide_appeal': {
      if (!member(p.empNo) || !Number.isSafeInteger(Number(p.manualId)) || !['approved', 'rejected'].includes(p.decision)) return false;
      const [row] = await rows(db.from('sa_manual_checkins').select('emp_no,work_date,check_type,admin_decision').eq('id', Number(p.manualId)));
      return row?.emp_no === p.empNo && row.work_date === p.workDate && /출근|퇴근/.test(row.check_type) &&
        !row.check_type.includes('근무일정') && !['approved', 'rejected'].includes(row.admin_decision);
    }
    case 'save_adj_request': {
      if (!validId(p.id) || !member(p.empNo)) return false;
      const previous = await lookup('sa_field_adj_requests', 'emp_no,work_date');
      return !previous || (previous.emp_no === p.empNo && previous.work_date === p.workDate);
    }
    case 'bulk_approve_adj': {
      const { ids = [], cancelIds = [] } = p;
      if (!Array.isArray(ids) || !Array.isArray(cancelIds)) return false;
      const all = [...ids, ...cancelIds];
      if (!all.length || !all.every(validId) || new Set(all).size !== all.length) return false;
      const requests = await rows(db.from('sa_field_adj_requests').select('id,emp_no,status').in('id', all));
      return requests.length === all.length && requests.every((r) =>
        member(r.emp_no) && r.status === (ids.includes(r.id) ? 'pending' : 'cancel_pending'));
    }
    case 'save_team_day':
      return isFieldTeamDept(p.teamId);
    case 'save_notice':
    case 'delete_notice': {
      if (!validId(p.id)) return false;
      const old = await lookup('sa_field_notices', 'team_name');
      if (old && !validNoticeTeam(old.team_name)) return false;
      return body.action === 'delete_notice' ? !!old : validNoticeTeam(p.teamId);
    }
    case 'save_period_schedule':
      return validPeriod(p.targetType, p.targetId, roster);
    case 'delete_period_schedule': {
      const old = await lookup('sa_field_period_schedules', 'target_type,target_id');
      return !!old && validPeriod(old.target_type, old.target_id, roster);
    }
    default:
      return false;
  }
}
