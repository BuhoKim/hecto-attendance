/**
 * 외부사업 근태·조정 포털 순수 계산 엔진 (서버·클라이언트 공용)
 */

import { BUSINESS_MANAGEMENT_TEAMS, BUSINESS_DEVELOPMENT_TEAM, isFieldDirector } from './externalDepartments.js';

export const FIELD_TEAMS = [...BUSINESS_MANAGEMENT_TEAMS, BUSINESS_DEVELOPMENT_TEAM].map(
  (name) => ({ id: name, name })
);

export const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];

export const pad2 = (n) => String(n).padStart(2, '0');

export const ds = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

export const parseDate = (s) => {
  const [y, m, d] = String(s || '').split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
};

export const fmtDate = (d) => ds(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());

export const addDays = (s, n) => {
  const d = parseDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
};

export const addMonths = (s, n) => {
  const [y, m, d] = String(s || '').split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1 + n, 1));
  const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  return ds(dt.getUTCFullYear(), dt.getUTCMonth() + 1, Math.min(d || 1, last));
};

export const diffDays = (a, b) => Math.round((parseDate(b) - parseDate(a)) / 86400000);

export const dow = (s) => parseDate(s).getUTCDay();

export const isWeekend = (s) => {
  const w = dow(s);
  return w === 0 || w === 6;
};

export const toMin = (hm) => {
  if (!hm || !/^\d{1,2}:\d{2}/.test(String(hm))) return null;
  const [h, m] = String(hm).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};

export const fh = (n) => {
  const v = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(v) ? `${v}.0` : v.toFixed(1);
};

const compactTeamKey = (value) => String(value || '').replace(/\s+/g, '');
const fieldTeamIds = new Map(FIELD_TEAMS.map(({ id }) => [compactTeamKey(id), id]));

export const normalizeTeamKey = (value = '') =>
  fieldTeamIds.get(compactTeamKey(value)) ?? String(value || '').trim();

/** Return true when the department belongs to one of the external business teams. */
export const isFieldTeamDept = (dept = '') => fieldTeamIds.has(compactTeamKey(dept));

/**
 * Determine whether an employee belongs in the external business portal roster.
 * Never pulls in non-external employees solely because they have legacy overtime round rows.
 */
export const isExternalFieldEmployee = (emp, customAssigns = [], selectedMonth = '') => {
  if (!emp || isFieldDirector(emp)) return false;
  if (isFieldTeamDept(emp.dept)) return true;
  const monthStart = /^\d{4}-\d{2}$/.test(String(selectedMonth || '')) ? `${selectedMonth}-01` : '';
  return (customAssigns || []).some((a) => {
    const teamName = a?.team_name ?? a?.teamId ?? '';
    if (!isFieldTeamDept(teamName)) return false;
    const toDate = a?.to_date ?? a?.to ?? '';
    if (!toDate || !monthStart) return true;
    return String(toDate).slice(0, 10) >= monthStart;
  });
};

/**
 * Build non-overlapping team/project assignment segments while preserving pre-move team history.
 */
export const buildFieldMemberAssignments = ({
  empDept = '',
  customAssigns = [],
  joinDate = '2025-01-01',
  leaveDate = null,
}) => {
  const baseTeamId = normalizeTeamKey(empDept || '사업관리 1팀');
  if (!customAssigns.length) {
    return [{ teamId: baseTeamId, projectId: '', from: joinDate, to: leaveDate }];
  }

  const sorted = customAssigns
    .slice()
    .sort((a, b) => String(a.from_date || a.from || '').localeCompare(String(b.from_date || b.from || '')));

  const segments = sorted.map((a) => ({
    teamId: normalizeTeamKey(a.team_name || a.teamId || baseTeamId),
    projectId: a.project_id || a.projectId || '',
    from: String(a.from_date || a.from || joinDate).slice(0, 10),
    to: a.to_date || a.to ? String(a.to_date || a.to).slice(0, 10) : null,
  }));

  for (let i = 0; i < segments.length - 1; i += 1) {
    const nextFrom = segments[i + 1].from;
    if ((!segments[i].to || segments[i].to >= nextFrom) && nextFrom > segments[i].from) {
      segments[i].to = addDays(nextFrom, -1);
    }
  }

  if (isFieldTeamDept(empDept) && segments[0].from > joinDate) {
    segments.unshift({
      teamId: baseTeamId,
      projectId: '',
      from: joinDate,
      to: addDays(segments[0].from, -1),
    });
  }

  return segments;
};

export const roundStatus = (r, today) => {
  if (!r) return 'ended';
  if (r.end < today) return 'ended';
  if (r.start > today) return 'reserved';
  return 'active';
};

export const sortedRounds = (roundsByEmp, empId) =>
  (roundsByEmp?.[empId] || []).slice().sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));

export const curRound = (roundsByEmp, empId, today) => {
  const list = sortedRounds(roundsByEmp, empId);
  return (
    list.find((r) => r.start <= today && today <= r.end) ||
    list.filter((r) => r.end < today).slice(-1)[0] ||
    list[0] ||
    null
  );
};

export const nextRound = (roundsByEmp, empId, today) => {
  const cur = curRound(roundsByEmp, empId, today);
  const pivot = cur ? cur.end : today;
  return sortedRounds(roundsByEmp, empId).find((r) => r.start > pivot) || null;
};

export const roundMonthsLabel = (r) => {
  if (!r?.start || !r?.end) return '-';
  const days = diffDays(r.start, addDays(r.end, 1));
  const mo = Math.round(days / 30.4);
  return mo >= 1 && Math.abs(days - mo * 30.4) <= 3 ? `${mo}개월` : `${days}일`;
};

export const isActiveOn = (member, d) => {
  if (!member) return false;
  const joinOk = !member.joinDate || member.joinDate <= d;
  const leaveOk = !member.leaveDate || d <= member.leaveDate;
  return joinOk && leaveOk;
};

const assignedSegmentAt = (member, d) => {
  const list = member?.assign || [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if ((!list[i].from || list[i].from <= d) && (!list[i].to || d <= list[i].to)) {
      return list[i];
    }
  }
  return null;
};

export const segAt = (member, d) => assignedSegmentAt(member, d) || member?.assign?.at(-1) || null;

// Shared notes must never fall back to the last team during an assignment gap.
export function teamDayForMember(db, member, date) {
  if (!isActiveOn(member, date)) return null;
  const team = assignedSegmentAt(member, date)?.teamId;
  const entry = team && db.teamDays?.[normalizeTeamKey(team)]?.[date];
  const sch = entry?.sch?.trim();
  const note = entry?.note?.trim();
  return sch || note ? { sch, note } : null;
}

export const otBreakDeduct = (h, rule) => {
  if (rule !== 'break48') return h;
  if (h >= 8) return Math.max(0, h - 1);
  if (h >= 4) return Math.max(0, h - 0.5);
  return h;
};

export const getHolidayNameFromMaps = (d, baseHolidays = {}, customHolidays = {}) =>
  customHolidays?.[d] || baseHolidays?.[d] || '';

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y, m) => (m === 2 && isLeapYear(y) ? 29 : DAYS_IN_MONTH[m]);

const nextIsoDay = (s) => {
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(5, 7));
  let d = Number(s.slice(8, 10)) + 1;
  let nm = m;
  let ny = y;
  if (d > daysInMonth(ny, nm)) {
    d = 1;
    nm += 1;
    if (nm > 12) {
      nm = 1;
      ny += 1;
    }
  }
  return `${ny}-${pad2(nm)}-${pad2(d)}`;
};

const engineCacheMap = new WeakMap();

function getEngineCache(db) {
  if (!db || typeof db !== 'object') return null;
  let cache = engineCacheMap.get(db);
  if (cache) return cache;

  const appealsByEmpDate = new Map();
  const appeals = db.appeals || [];
  for (let i = 0; i < appeals.length; i += 1) {
    const a = appeals[i];
    if (a.status === 'rejected') continue;
    const key = `${a.empId}|${a.date}`;
    if (!appealsByEmpDate.has(key)) appealsByEmpDate.set(key, a);
  }

  const adjsByEmpDate = new Map();
  const adjRequests = db.adjRequests || [];
  for (let i = 0; i < adjRequests.length; i += 1) {
    const a = adjRequests[i];
    if (a.status === 'rejected' || a.status === 'cancelled') continue;
    const key = `${a.empId}|${a.date}`;
    let list = adjsByEmpDate.get(key);
    if (!list) {
      list = [];
      adjsByEmpDate.set(key, list);
    }
    list.push(a);
  }

  const periodByMember = new Map();
  const periodByTeam = new Map();
  const periodByProject = new Map();
  const periodAll = db.periodSchedules || [];
  for (let i = 0; i < periodAll.length; i += 1) {
    const p = periodAll[i];
    if (p.targetType === 'member') {
      const bucket = periodByMember.get(p.targetId) || [];
      bucket.push(p);
      periodByMember.set(p.targetId, bucket);
    } else if (p.targetType === 'team') {
      const tKey = normalizeTeamKey(p.targetId);
      const bucket = periodByTeam.get(tKey) || [];
      bucket.push(p);
      periodByTeam.set(tKey, bucket);
    } else if (p.targetType === 'project') {
      const bucket = periodByProject.get(p.targetId) || [];
      bucket.push(p);
      periodByProject.set(p.targetId, bucket);
    }
  }

  cache = {
    appealsByEmpDate,
    adjsByEmpDate,
    periodByMember,
    periodByTeam,
    periodByProject,
    dayCache: new Map(),
    roundStatsCache: new Map(),
    dayKindCache: new Map(),
  };
  engineCacheMap.set(db, cache);
  return cache;
}

export const getDayKind = (d, baseHolidays = {}, customHolidays = {}) =>
  isWeekend(d) ? 'off' : getHolidayNameFromMaps(d, baseHolidays, customHolidays) ? 'holiday' : 'work';

const getDayKindCached = (cache, db, d) => {
  if (!cache) return getDayKind(d, db.baseHolidays, db.customHolidays);
  let k = cache.dayKindCache.get(d);
  if (k === undefined) {
    k = getDayKind(d, db.baseHolidays, db.customHolidays);
    cache.dayKindCache.set(d, k);
  }
  return k;
};

export function resolveScheduleForMember(db, member, d) {
  const ov = (db.dayOverrides?.[member.id] || {})[d];
  if (ov && !ov.removed && ov.inTime && ov.outTime) {
    return {
      inTime: ov.inTime,
      outTime: ov.outTime,
      source: '1순위: 일별예외',
      badge: `예외 ${ov.inTime.slice(0, 2)}~${ov.outTime.slice(0, 2)}`,
      reason: ov.reason || '',
    };
  }
  if (ov && ov.removed) return null;

  const cache = getEngineCache(db);
  const kind = getDayKindCached(cache, db, d);
  const seg = segAt(member, d);

  let matchedPeriod = null;
  if (cache) {
    const checkBucket = (list) => {
      if (!list) return;
      for (let i = 0; i < list.length; i += 1) {
        const p = list[i];
        if (p.start <= d && (!p.end || p.end >= d) && (!p.weekdaysOnly || kind === 'work')) {
          matchedPeriod = p;
        }
      }
    };
    if (seg?.projectId) checkBucket(cache.periodByProject.get(seg.projectId));
    if (seg?.teamId) checkBucket(cache.periodByTeam.get(normalizeTeamKey(seg.teamId)));
    checkBucket(cache.periodByMember.get(member.id));
  } else {
    const periodList = (db.periodSchedules || []).filter((p) => {
      if (p.start > d || (p.end && p.end < d)) return false;
      if (p.weekdaysOnly && kind !== 'work') return false;
      if (p.targetType === 'member') return p.targetId === member.id;
      if (p.targetType === 'team') return seg && normalizeTeamKey(seg.teamId) === normalizeTeamKey(p.targetId);
      if (p.targetType === 'project') return seg && seg.projectId === p.targetId;
      return false;
    });
    if (periodList.length) matchedPeriod = periodList[periodList.length - 1];
  }
  if (matchedPeriod) {
    const p = matchedPeriod;
    return {
      inTime: p.inTime,
      outTime: p.outTime,
      source: '2순위: 기간일정',
      badge: `기간 ${p.inTime.slice(0, 2)}~${p.outTime.slice(0, 2)}`,
      reason: p.reason || '',
    };
  }

  if (kind !== 'work') return null;

  const baseIn = member.baseScheduleStart || '10:00';
  const baseOut = member.baseScheduleEnd || '19:00';
  const isDefault = baseIn === '10:00' && baseOut === '19:00';
  return {
    inTime: baseIn,
    outTime: baseOut,
    source: isDefault ? '3순위: 기본(10~19)' : `3순위: 기본(${baseIn}~${baseOut})`,
    badge: isDefault ? null : `기본 ${baseIn.slice(0, 2)}~${baseOut.slice(0, 2)}`,
    reason: '',
  };
}

export function calcDayForMember(db, member, d, today) {
  const cache = getEngineCache(db);
  const cacheKey = cache ? `${member.id}|${d}|${today}` : '';
  if (cache) {
    const hit = cache.dayCache.get(cacheKey);
    if (hit) return hit;
  }

  const kind = getDayKindCached(cache, db, d);
  const active = isActiveOn(member, d);
  const sch = active ? resolveScheduleForMember(db, member, d) : null;
  const leaves = (db.gwLeaves?.[member.id] || {})[d] || [];
  const caps = (db.caps?.[member.id] || {})[d] || null;
  const empDateKey = `${member.id}|${d}`;
  const appeal = cache
    ? cache.appealsByEmpDate.get(empDateKey) || null
    : (db.appeals || []).find((a) => a.empId === member.id && a.date === d && a.status !== 'rejected') || null;
  const adjs = cache
    ? cache.adjsByEmpDate.get(empDateKey) || []
    : (db.adjRequests || []).filter(
        (a) => a.empId === member.id && a.date === d && a.status !== 'rejected' && a.status !== 'cancelled'
      );
  const approvedAdj = adjs
    .filter((a) => a.status === 'approved' || a.status === 'cancel_pending')
    .reduce((s, a) => s + Number(a.hours || 0), 0);
  const pendingAdj = adjs
    .filter((a) => a.status === 'pending')
    .reduce((s, a) => s + Number(a.hours || 0), 0);
  const cancelPendingAdj = adjs
    .filter((a) => a.status === 'cancel_pending')
    .reduce((s, a) => s + Number(a.hours || 0), 0);

  const leaveH = leaves.reduce((s, l) => s + Number(l.hours || 0), 0);
  const effIn = appeal && appeal.status === 'approved' && appeal.inTime ? appeal.inTime : (caps ? caps.inTime : null);
  const effOut = appeal && appeal.status === 'approved' && appeal.outTime ? appeal.outTime : (caps ? caps.outTime : null);
  const missingOut = !!(caps && caps.inTime && !caps.outTime && d < today && !(appeal && appeal.status === 'approved'));

  let ot = 0;
  let shortfall = 0;
  if (active && sch && effIn && effOut && leaveH < 8) {
    let baseEnd = toMin(sch.outTime);
    const baseStart = toMin(sch.inTime);
    if (baseEnd != null && baseStart != null) {
      if (baseEnd <= baseStart) baseEnd += 1440;
      const pmLeave = leaves.filter((l) => l.slot === 'pm').reduce((s, l) => s + Number(l.hours || 0), 0);
      const pmAdj = adjs.filter((a) => a.slot === 'pm').reduce((s, a) => s + Number(a.hours || 0), 0);
      const amLeave = leaves.filter((l) => l.slot === 'am').reduce((s, l) => s + Number(l.hours || 0), 0);
      const amAdj = adjs.filter((a) => a.slot === 'am').reduce((s, a) => s + Number(a.hours || 0), 0);
      let outM = toMin(effOut);
      const inM = toMin(effIn);
      if (outM != null && inM != null) {
        if (outM <= inM) outM += 1440;
        if (pmLeave === 0 && pmAdj === 0 && outM > baseEnd) {
          ot = otBreakDeduct(Math.floor((outM - baseEnd) / 30) * 0.5, db.settings?.otBreakRule || 'none');
        }
        const miss =
          Math.max(0, inM - (baseStart + (amLeave + amAdj) * 60)) +
          Math.max(0, baseEnd - (pmLeave + pmAdj) * 60 - outM);
        if (miss > 10 && approvedAdj + pendingAdj === 0 && d <= today) {
          shortfall = Math.ceil(miss / 30) * 0.5;
        }
      }
    }
  } else if (active && !sch && effIn && effOut && kind !== 'work') {
    // 주말/공휴일 출입 시 초과근무 계산(기준 0, 실근무시간 기준 휴게 제외)
    let outM = toMin(effOut);
    const inM = toMin(effIn);
    if (outM != null && inM != null) {
      if (outM <= inM) outM += 1440;
      const rawH = Math.floor((outM - inM) / 30) * 0.5;
      if (rawH > 0 && db.settings?.countHolidayOt) {
        ot = otBreakDeduct(rawH, db.settings?.otBreakRule || 'none');
      }
    }
  }

  const rec = (kind === 'work' || kind === 'holiday') && active ? Math.max(0, 8 + ot - approvedAdj) : 0;
  const real = kind === 'work' && active ? Math.max(0, 8 + ot - approvedAdj - leaveH) : 0;
  const memo = (db.memos?.[member.id] || {})[d] || '';
  const ovReason = (db.dayOverrides?.[member.id] || {})[d]?.reason || '';
  const noteLines = [
    ...adjs
      .filter((a) => a.reason || a.cancelReason)
      .map(
        (a) =>
          `[${a.status === 'approved' ? '조정승인' : a.status === 'cancel_pending' ? '취소요청' : '조정대기'} -${fh(a.hours)}h] ${
            a.status === 'cancel_pending' ? a.cancelReason || a.reason : a.reason
          }`
      ),
    ...(appeal?.reason ? [`[소명${appeal.status === 'approved' ? '승인' : '대기'}] ${appeal.reason}`] : []),
    ...(ovReason ? [`[단기일정] ${ovReason}`] : []),
    ...(memo ? [`[메모] ${memo}`] : []),
  ];

  const result = {
    d,
    kind,
    active,
    sch,
    leaves,
    caps,
    appeal,
    adjs,
    approvedAdj,
    pendingAdj,
    cancelPendingAdj,
    leaveH,
    effIn,
    effOut,
    missingOut,
    ot,
    shortfall,
    rec,
    real,
    memo,
    noteLines,
  };
  if (cache) cache.dayCache.set(cacheKey, result);
  return result;
}

export function roundStatsForMember(db, member, round, today) {
  if (!round?.start || !round?.end) {
    return { ot: 0, used: 0, pending: 0, bal: 0, missing: 0 };
  }
  const cache = getEngineCache(db);
  const cacheKey = cache ? `${member.id}|${round.start}|${round.end}|${today}` : '';
  if (cache) {
    const hit = cache.roundStatsCache.get(cacheKey);
    if (hit) return hit;
  }
  let ot = 0;
  let used = 0;
  let pending = 0;
  let missing = 0;
  for (let d = round.start; d <= round.end; d = nextIsoDay(d)) {
    if (!isActiveOn(member, d)) continue;
    const c = calcDayForMember(db, member, d, today);
    ot += c.ot;
    used += c.approvedAdj;
    pending += c.pendingAdj;
    if (c.missingOut && !c.appeal) missing += 1;
  }
  const res = { ot, used, pending, bal: ot - used, missing };
  if (cache) cache.roundStatsCache.set(cacheKey, res);
  return res;
}

function managementTeam(member, today) {
  // Never borrow a previous or future team during a gap in assignments.
  return normalizeTeamKey(member.assign?.length ? assignedSegmentAt(member, today)?.teamId : member.dept);
}

export function canManageFieldMember(actor, member, today) {
  if (!actor || !member || member.id === '__admin__' || !isActiveOn(member, today)) return false;
  if (actor.role === 'admin' || (actor.role === 'lead' && actor.isFieldDirector)) return true;
  const team = managementTeam(actor, today);
  return actor.role === 'lead' && isActiveOn(actor, today) && isFieldTeamDept(team) &&
    managementTeam(member, today) === team;
}

export function fieldOvertimeScope(db, actor, today) {
  const reviewer = actor?.role === 'lead' || actor?.role === 'admin';
  const members = (db?.members || []).filter((m) => reviewer
    ? canManageFieldMember(actor, m, today)
    : m.id === actor?.id && isActiveOn(m, today));
  const ids = new Set(reviewer ? members.map((m) => m.id) : []);
  return {
    members,
    adjustments: (db?.adjRequests || []).filter((a) =>
      ids.has(a.empId) && (a.status === 'pending' || a.status === 'cancel_pending')),
    appeals: (db?.appeals || []).filter((a) => ids.has(a.empId) && a.status === 'pending'),
    label: actor?.role === 'lead' && !actor.isFieldDirector ? managementTeam(actor, today) : '전체 팀',
  };
}

export function expiringForLead(db, actor, today, teamFilter = 'all') {
  return (db.members || [])
    .filter((m) => canManageFieldMember(actor, m, today))
    .filter((m) => teamFilter === 'all' || normalizeTeamKey(segAt(m, today)?.teamId) === normalizeTeamKey(teamFilter))
    .map((m) => {
      const r = curRound(db.rounds, m.id, today);
      if (!r || r.end < today) return null;
      const left = diffDays(today, r.end);
      if (left > (db.settings?.warnDays ?? 20)) return null;
      return {
        m,
        r,
        nxt: nextRound(db.rounds, m.id, today),
        st: roundStatsForMember(db, m, r, today),
        left,
        seg: segAt(m, today),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.left - b.left || (a.nxt ? 1 : 0) - (b.nxt ? 1 : 0) || b.st.bal - a.st.bal);
}
