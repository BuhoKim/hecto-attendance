/**
 * 외부사업 근태·조정 포털 순수 계산 엔진 (서버·클라이언트 공용)
 */

export const FIELD_TEAMS = [
  { id: '사업관리 1팀', name: '사업관리 1팀' },
  { id: '사업관리 2팀', name: '사업관리 2팀' },
  { id: '사업관리 3팀', name: '사업관리 3팀' },
  { id: '사업개발팀', name: '사업개발팀' },
];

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

export const normalizeTeamKey = (value = '') => {
  const clean = String(value || '').trim().replace(/\s+/g, '');
  if (clean === '사업관리1팀') return '사업관리 1팀';
  if (clean === '사업관리2팀') return '사업관리 2팀';
  if (clean === '사업관리3팀') return '사업관리 3팀';
  if (clean === '사업개발팀') return '사업개발팀';
  return String(value || '').trim();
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

export const segAt = (member, d) => {
  const list = member?.assign || [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if ((!list[i].from || list[i].from <= d) && (!list[i].to || d <= list[i].to)) {
      return list[i];
    }
  }
  return list[list.length - 1] || null;
};

export const otBreakDeduct = (h, rule) => {
  if (rule !== 'break48') return h;
  if (h >= 8) return Math.max(0, h - 1);
  if (h >= 4) return Math.max(0, h - 0.5);
  return h;
};

export const getHolidayNameFromMaps = (d, baseHolidays = {}, customHolidays = {}) =>
  customHolidays?.[d] || baseHolidays?.[d] || '';

export const getDayKind = (d, baseHolidays = {}, customHolidays = {}) =>
  isWeekend(d) ? 'off' : getHolidayNameFromMaps(d, baseHolidays, customHolidays) ? 'holiday' : 'work';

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

  const kind = getDayKind(d, db.baseHolidays, db.customHolidays);
  const seg = segAt(member, d);
  const periodList = (db.periodSchedules || []).filter((p) => {
    if (p.start > d || (p.end && p.end < d)) return false;
    if (p.weekdaysOnly && kind !== 'work') return false;
    if (p.targetType === 'member') return p.targetId === member.id;
    if (p.targetType === 'team') return seg && normalizeTeamKey(seg.teamId) === normalizeTeamKey(p.targetId);
    if (p.targetType === 'project') return seg && seg.projectId === p.targetId;
    return false;
  });
  if (periodList.length) {
    const p = periodList[periodList.length - 1];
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
  const kind = getDayKind(d, db.baseHolidays, db.customHolidays);
  const active = isActiveOn(member, d);
  const sch = active ? resolveScheduleForMember(db, member, d) : null;
  const leaves = (db.gwLeaves?.[member.id] || {})[d] || [];
  const caps = (db.caps?.[member.id] || {})[d] || null;
  const appeal = (db.appeals || []).find((a) => a.empId === member.id && a.date === d && a.status !== 'rejected') || null;
  const adjs = (db.adjRequests || []).filter(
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

  return {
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
}

export function roundStatsForMember(db, member, round, today) {
  if (!round?.start || !round?.end) {
    return { ot: 0, used: 0, pending: 0, bal: 0, missing: 0 };
  }
  let ot = 0;
  let used = 0;
  let pending = 0;
  let missing = 0;
  for (let d = round.start; d <= round.end; d = addDays(d, 1)) {
    if (!isActiveOn(member, d)) continue;
    const c = calcDayForMember(db, member, d, today);
    ot += c.ot;
    used += c.approvedAdj;
    pending += c.pendingAdj;
    if (c.missingOut && !c.appeal) missing += 1;
  }
  return { ot, used, pending, bal: ot - used, missing };
}

export function expiringForLead(db, actor, today, teamFilter = 'all') {
  const actorTeam = normalizeTeamKey(segAt(actor, today)?.teamId || actor?.dept || '');
  return (db.members || [])
    .filter(
      (m) =>
        m.role !== 'admin' &&
        isActiveOn(m, today) &&
        (actor?.role === 'admin' || normalizeTeamKey(segAt(m, today)?.teamId) === actorTeam)
    )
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
