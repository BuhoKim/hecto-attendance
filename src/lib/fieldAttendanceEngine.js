/**
 * 외부사업 근태·조정 포털 순수 계산 엔진 (서버·클라이언트 공용)
 */

export const FIELD_TEAMS = [
  { id: '사업관리 1팀', name: '사업관리 1팀' },
  { id: '사업관리 2팀', name: '사업관리 2팀' },
  { id: '사업관리 3팀', name: '사업관리 3팀' },
  { id: '사업관리 4팀', name: '사업관리 4팀' },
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

export const minToHm = (min) => `${pad2(Math.floor(min / 60) % 24)}:${pad2(min % 60)}`;

export function parseAdjReason(rawReason) {
  const raw = String(rawReason || '').trim();
  const m = raw.match(/^\[시간:([^\]]+)\]\s*(.*)$/);
  if (!m) return { timeRange: '', reason: raw };
  return { timeRange: m[1].trim(), reason: m[2].trim() };
}

export function formatAdjReasonWithRange(reason, timeRange) {
  const { reason: cleanReason } = parseAdjReason(reason);
  const tr = String(timeRange || '').trim();
  if (!tr) return cleanReason;
  return cleanReason ? `[시간:${tr}] ${cleanReason}` : `[시간:${tr}]`;
}

export function formatAdjSlotLabel(adj) {
  if (adj?.timeRange) return adj.timeRange;
  if (adj?.slot === 'am') return '오전';
  if (adj?.slot === 'pm') return '오후';
  return '걸침';
}

export function buildWorkSlotsForSchedule(sch) {
  const startMin = toMin(sch?.inTime || '10:00');
  let endMin = toMin(sch?.outTime || '19:00');
  if (startMin == null || endMin == null) return [];
  if (endMin <= startMin) endMin += 1440;
  const hasLunch = endMin - startMin > 300 && startMin < 780 && endMin > 720;
  const slots = [];
  for (let m = startMin; m + 30 <= endMin; m += 30) {
    const end = m + 30;
    const isLunch = hasLunch && m >= 720 && end <= 780;
    const startStr = minToHm(m);
    const endStr = minToHm(end);
    slots.push({
      startMin: m,
      endMin: end,
      startStr,
      endStr,
      label: `${startStr}~${endStr}`,
      hour: Math.floor(m / 60) % 24,
      isLunch,
    });
  }
  return slots;
}

export function parseTimeRangesToIntervals(timeRange, sch) {
  const baseStart = toMin(sch?.inTime || '10:00') ?? 600;
  const out = [];
  for (const part of String(timeRange || '').split(',')) {
    const m = part.trim().match(/^(\d{1,2}:\d{2})\s*~\s*(\d{1,2}:\d{2})$/);
    if (!m) continue;
    let s = toMin(m[1]);
    let e = toMin(m[2]);
    if (s == null || e == null) continue;
    if (s < baseStart - 60) s += 1440;
    if (e <= s) e += 1440;
    out.push([s, e]);
  }
  return out;
}

export function summarizeSelectedSlots(slots, selectedStarts, sch) {
  const selSet = selectedStarts instanceof Set ? selectedStarts : new Set(selectedStarts || []);
  const picked = slots.filter((s) => !s.isLunch && selSet.has(s.startMin));
  if (!picked.length) return { hours: 0, slot: 'pm', timeRange: '', picked: [] };

  const ranges = [];
  let segStart = picked[0];
  let segEnd = picked[0];
  for (let i = 1; i < picked.length; i += 1) {
    const cur = picked[i];
    if (cur.startMin === segEnd.endMin) {
      segEnd = cur;
    } else {
      ranges.push(`${segStart.startStr}~${segEnd.endStr}`);
      segStart = cur;
      segEnd = cur;
    }
  }
  ranges.push(`${segStart.startStr}~${segEnd.endStr}`);

  const hasLunch = slots.some((s) => s.isLunch);
  const firstMin = slots[0]?.startMin ?? (toMin(sch?.inTime || '10:00') ?? 600);
  const lastMin = slots[slots.length - 1]?.endMin ?? firstMin + 540;
  const amLimit = hasLunch ? 720 : (firstMin + lastMin) / 2;
  const pmLimit = hasLunch ? 780 : (firstMin + lastMin) / 2;
  const allAm = picked.every((s) => s.endMin <= amLimit);
  const allPm = picked.every((s) => s.startMin >= pmLimit);

  return {
    hours: picked.length * 0.5,
    slot: allAm ? 'am' : allPm ? 'pm' : 'all',
    timeRange: ranges.join(', '),
    picked,
  };
}

export function suggestShortfallSlotStarts({ sch, leaves = [], adjs = [], effIn, effOut, shortfall = 0, disabledSet = new Set() }) {
  if (!sch || shortfall <= 0) return [];
  const slots = buildWorkSlotsForSchedule(sch).filter((s) => !s.isLunch && !disabledSet.has(s.startMin));
  if (!slots.length) return [];
  const needCount = Math.min(slots.length, Math.max(1, Math.round(shortfall * 2)));

  const amLeave = leaves.filter((l) => l.slot === 'am').reduce((s, l) => s + Number(l.hours || 0), 0);
  const pmLeave = leaves.filter((l) => l.slot === 'pm').reduce((s, l) => s + Number(l.hours || 0), 0);
  const amAdj = adjs.filter((a) => a.slot === 'am').reduce((s, a) => s + Number(a.hours || 0), 0);
  const pmAdj = adjs.filter((a) => a.slot === 'pm').reduce((s, a) => s + Number(a.hours || 0), 0);

  const baseStart = toMin(sch.inTime);
  let baseEnd = toMin(sch.outTime);
  if (baseStart != null && baseEnd != null && baseEnd <= baseStart) baseEnd += 1440;
  const inM = effIn ? toMin(effIn) : null;
  let outM = effOut ? toMin(effOut) : null;
  if (inM != null && outM != null && outM <= inM) outM += 1440;

  const amMiss = baseStart != null && inM != null ? Math.max(0, inM - (baseStart + (amLeave + amAdj) * 60)) : 0;
  const pmMiss = baseEnd != null && outM != null ? Math.max(0, baseEnd - (pmLeave + pmAdj) * 60 - outM) : 0;

  if (amMiss > 10 && pmMiss <= 10) {
    return slots.slice(0, needCount).map((s) => s.startMin);
  }
  if (amMiss > 10 && pmMiss > 10) {
    const amNeed = Math.min(slots.length, Math.ceil(amMiss / 30));
    const pmNeed = Math.min(slots.length - amNeed, Math.max(0, needCount - amNeed));
    return [...slots.slice(0, amNeed), ...slots.slice(slots.length - pmNeed)].map((s) => s.startMin);
  }
  return slots.slice(slots.length - needCount).map((s) => s.startMin);
}

export const fh = (n) => {
  const v = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(v) ? `${v}.0` : v.toFixed(1);
};

export const normalizeTeamKey = (value = '') => {
  const clean = String(value || '').trim().replace(/\s+/g, '');
  if (clean === '사업관리1팀') return '사업관리 1팀';
  if (clean === '사업관리2팀') return '사업관리 2팀';
  if (clean === '사업관리3팀') return '사업관리 3팀';
  if (clean === '사업관리4팀') return '사업관리 4팀';
  if (clean === '사업개발팀') return '사업개발팀';
  return String(value || '').trim();
};

export const roundStatus = (r, today) => {
  if (!r) return 'ended';
  if (r.end < today) return 'ended';
  if (r.start > today) return 'reserved';
  return 'active';
};

/**
 * Format a settlement round's remaining-day badge without emitting negative D-day values.
 */
export function roundPeriodBadge(r, today, warnDays = 20) {
  if (!r) return { status: 'ended', left: 0, label: '종료', badgeClass: 'gray' };
  const status = roundStatus(r, today);
  const left = diffDays(today, r.end);
  if (status === 'ended' || left < 0) {
    return { status: 'ended', left, label: '종료', badgeClass: 'gray' };
  }
  if (status === 'reserved') {
    return { status: 'reserved', left, label: '예약됨', badgeClass: 'purple' };
  }
  return {
    status: 'active',
    left,
    label: left === 0 ? 'D-Day' : `D-${left}`,
    badgeClass: left <= warnDays ? 'red' : 'gray',
  };
}

export const sortedRounds = (roundsByEmp, empId) =>
  (roundsByEmp?.[empId] || []).slice().sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));

/**
 * Preserves the baseline current/past round when sa_field_rounds only holds future reserved rounds.
 */
export function mergeFieldAndBaseRounds({ fieldRounds = [], baseRound = null, defaultRound = null, today }) {
  const fList = (fieldRounds || []).slice().sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
  if (fList.some((r) => String(r.start || '') <= today)) {
    return fList;
  }
  const fallback = baseRound ? { ...baseRound } : defaultRound ? { ...defaultRound } : null;
  if (!fallback) return fList;

  const firstFuture = fList.find((r) => String(r.start || '') > today);
  if (firstFuture && fallback.end >= firstFuture.start) {
    fallback.end = addDays(firstFuture.start, -1);
  }
  if (fallback.start > fallback.end) return fList;
  return [fallback, ...fList];
}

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
    const prev = appealsByEmpDate.get(key);
    if (!prev) {
      appealsByEmpDate.set(key, a);
    } else if (a.status === 'pending' && prev.status !== 'pending') {
      appealsByEmpDate.set(key, a);
    } else if (a.status === prev.status && Number(a.manualId || 0) > Number(prev.manualId || 0)) {
      appealsByEmpDate.set(key, a);
    }
  }

  const accrualByEmpDate = new Map();
  const accrualReviews = db.accrualReviews || [];
  for (let i = 0; i < accrualReviews.length; i += 1) {
    const ar = accrualReviews[i];
    accrualByEmpDate.set(`${ar.empId}|${ar.date}`, ar);
  }

  const manualByEmpRound = new Map();
  const manualList = db.manualAdjustments || [];
  for (let i = 0; i < manualList.length; i += 1) {
    const ma = manualList[i];
    const key = ma.roundStart ? `${ma.empId}|${ma.roundStart}` : `${ma.empId}|no:${ma.roundNo}`;
    manualByEmpRound.set(key, (manualByEmpRound.get(key) || 0) + Number(ma.hours || 0));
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
    accrualByEmpDate,
    manualByEmpRound,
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

function computeDayOtAndShortfall({ db, kind, active, sch, leaves, adjs, effIn, effOut, d, today }) {
  const leaveH = leaves.reduce((s, l) => s + Number(l.hours || 0), 0);
  const approvedAdj = adjs
    .filter((a) => a.status === 'approved' || a.status === 'cancel_pending')
    .reduce((s, a) => s + Number(a.hours || 0), 0);
  const pendingAdj = adjs
    .filter((a) => a.status === 'pending')
    .reduce((s, a) => s + Number(a.hours || 0), 0);
  let ot = 0;
  let shortfall = 0;
  if (active && sch && effIn && effOut && leaveH < 8) {
    let baseEnd = toMin(sch.outTime);
    const baseStart = toMin(sch.inTime);
    if (baseEnd != null && baseStart != null) {
      if (baseEnd <= baseStart) baseEnd += 1440;
      const pmLeave = leaves.filter((l) => l.slot === 'pm').reduce((s, l) => s + Number(l.hours || 0), 0);
      const amLeave = leaves.filter((l) => l.slot === 'am').reduce((s, l) => s + Number(l.hours || 0), 0);
      let pmAdj = 0;
      let amAdj = 0;
      for (const a of adjs) {
        if (a.slot === 'am') {
          amAdj += Number(a.hours || 0);
        } else if (a.slot === 'pm') {
          pmAdj += Number(a.hours || 0);
        } else if (a.timeRange) {
          const ivs = parseTimeRangesToIntervals(a.timeRange, sch);
          for (const [s, e] of ivs) {
            if (s <= baseStart + amLeave * 60) {
              const amOverlap = Math.max(0, Math.min(e, 720) - s);
              amAdj += amOverlap / 60;
            }
            if (e >= baseEnd - pmLeave * 60) {
              const pmOverlap = Math.max(0, e - Math.max(s, 780));
              pmAdj += pmOverlap / 60;
            }
          }
        }
      }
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
  return { ot, shortfall };
}

export function calcProjectedOtForTimes(db, member, d, inTime, outTime) {
  if (!db || !member || !d || !inTime || !outTime) return 0;
  const cache = getEngineCache(db);
  const kind = getDayKindCached(cache, db, d);
  const active = isActiveOn(member, d);
  const sch = active ? resolveScheduleForMember(db, member, d) : null;
  const leaves = (db.gwLeaves?.[member.id] || {})[d] || [];
  const empDateKey = `${member.id}|${d}`;
  const adjs = cache
    ? cache.adjsByEmpDate.get(empDateKey) || []
    : (db.adjRequests || []).filter(
        (a) => a.empId === member.id && a.date === d && a.status !== 'rejected' && a.status !== 'cancelled'
      );
  return computeDayOtAndShortfall({
    db,
    kind,
    active,
    sch,
    leaves,
    adjs,
    effIn: inTime,
    effOut: outTime,
    d,
    today: d,
  }).ot;
}

/** Resolves default teamId and projectId for MoveMemberModal from movers' current assignments. */
export function resolveMoveModalDefaults({
  movers = [],
  defaultTeam = '',
  projects = [],
  teams = [],
  today = '',
}) {
  const segs = movers.map((m) => segAt(m, today));
  const moverTeams = Array.from(
    new Set(
      movers
        .map((m, idx) => normalizeTeamKey(segs[idx]?.teamId || m.dept || ''))
        .filter(Boolean)
    )
  );
  const teamId =
    normalizeTeamKey(defaultTeam) ||
    (moverTeams.length === 1 ? moverTeams[0] : moverTeams[0] || teams[0]?.id || '사업관리 1팀');

  const activeProjSet = new Set((projects || []).filter((p) => p.active).map((p) => p.id));
  const moverProjects = Array.from(new Set(segs.map((s) => s?.projectId || '')));
  let projectId = '__keep';
  if (moverProjects.length === 1) {
    const p = moverProjects[0];
    if (p === '' || activeProjSet.has(p)) projectId = p;
  }
  return { teamId, projectId };
}

/** Builds descending 0.5h increment options capped at rawOt (always <= projected hours). */
export function buildAccrualHourOptions(rawOt) {
  const maxH = Math.max(0, Math.round(Number(rawOt || 0) * 2) / 2);
  const opts = [];
  for (let h = maxH; h >= 0.5; h = Math.round((h - 0.5) * 10) / 10) {
    opts.push(h);
  }
  return opts;
}

/** Clamps approved accrual hours to [0, projectedHours]. */
export function clampApprovedAccrualHours(projectedHours, approvedHours) {
  const maxH = Math.max(0, Math.round(Number(projectedHours || 0) * 10) / 10);
  if (approvedHours == null || approvedHours === '') return maxH;
  const val = Math.round(Number(approvedHours) * 10) / 10;
  if (!Number.isFinite(val)) return maxH;
  return Math.max(0, Math.min(maxH, val));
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
    : (db.appeals || [])
        .filter((a) => a.empId === member.id && a.date === d && a.status !== 'rejected')
        .sort((a, b) => (a.status === 'pending' ? -1 : 1) - (b.status === 'pending' ? -1 : 1) || Number(b.manualId || 0) - Number(a.manualId || 0))[0] || null;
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

  const { ot: rawOt, shortfall } = computeDayOtAndShortfall({
    db,
    kind,
    active,
    sch,
    leaves,
    adjs,
    effIn,
    effOut,
    d,
    today,
  });

  const accrualReview = cache
    ? cache.accrualByEmpDate.get(empDateKey) || null
    : (db.accrualReviews || []).find((ar) => ar.empId === member.id && ar.date === d) || null;
  const accrualStartDate = db.settings?.accrualApprovalStartDate || '';
  const requiresAccrualApproval =
    db.settings?.accrualApprovalMode === 'leader' && (!accrualStartDate || d >= accrualStartDate);

  let ot = rawOt;
  let pendingOt = 0;
  let accrualStatus = rawOt > 0 ? 'auto' : 'none';
  if (accrualReview?.status === 'approved') {
    ot = clampApprovedAccrualHours(rawOt, accrualReview.approvedHours);
    accrualStatus = 'approved';
  } else if (accrualReview?.status === 'rejected') {
    ot = 0;
    accrualStatus = 'rejected';
  } else if (requiresAccrualApproval) {
    ot = 0;
    pendingOt = rawOt;
    accrualStatus = rawOt > 0 ? 'pending' : 'none';
  }

  const rec = (kind === 'work' || kind === 'holiday') && active ? Math.max(0, 8 + ot - approvedAdj) : 0;
  const real = kind === 'work' && active ? Math.max(0, 8 + ot - approvedAdj - leaveH) : 0;
  const memo = (db.memos?.[member.id] || {})[d] || '';
  const ovReason = (db.dayOverrides?.[member.id] || {})[d]?.reason || '';
  const noteLines = [
    ...(accrualStatus === 'pending' && pendingOt > 0
      ? [`[발생대기 +${fh(pendingOt)}h] 팀장 승인 대기중`]
      : accrualStatus === 'approved' && ot > 0
        ? [
            `[발생승인 +${fh(ot)}h${rawOt > ot ? ` / 예상 +${fh(rawOt)}h` : ''}] ${accrualReview?.by || '팀장'} 승인${
              accrualReview?.note ? ` · ${accrualReview.note}` : ''
            }`,
          ]
        : accrualStatus === 'rejected' && rawOt > 0
          ? [`[발생반려 (예상 +${fh(rawOt)}h)] ${accrualReview?.note || `${accrualReview?.by || '팀장'} 반려`}`]
          : []),
    ...adjs
      .filter((a) => a.reason || a.cancelReason || a.timeRange)
      .map(
        (a) =>
          `[${a.status === 'approved' ? '조정승인' : a.status === 'cancel_pending' ? '취소요청' : '조정대기'} -${fh(a.hours)}h${
            a.timeRange ? ` · ${a.timeRange}` : ''
          }] ${a.status === 'cancel_pending' ? a.cancelReason || a.reason : a.reason}`
      ),
    ...(appeal?.reason
      ? [
          `[${appeal.origOutTime ? '퇴근보정' : '소명'}${appeal.status === 'approved' ? '승인' : '대기'}] ${
            appeal.origOutTime ? `${appeal.origOutTime}→${appeal.outTime} ` : ''
          }${appeal.reason}`,
        ]
      : []),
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
    rawOt,
    ot,
    pendingOt,
    accrualStatus,
    accrualReview,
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
    return { ot: 0, manual: 0, used: 0, pending: 0, pendingOt: 0, bal: 0, missing: 0 };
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
  let pendingOt = 0;
  let missing = 0;
  for (let d = round.start; d <= round.end; d = nextIsoDay(d)) {
    if (!isActiveOn(member, d)) continue;
    const c = calcDayForMember(db, member, d, today);
    ot += c.ot;
    used += c.approvedAdj;
    pending += c.pendingAdj;
    pendingOt += c.pendingOt;
    if (c.missingOut && !c.appeal) missing += 1;
  }
  const manual = cache
    ? (cache.manualByEmpRound.get(`${member.id}|${round.start}`) || 0) +
      (cache.manualByEmpRound.get(`${member.id}|no:${round.no}`) || 0)
    : (db.manualAdjustments || [])
        .filter((ma) => ma.empId === member.id && (ma.roundStart ? ma.roundStart === round.start : ma.roundNo === round.no))
        .reduce((s, ma) => s + Number(ma.hours || 0), 0);
  const bal = Math.round((ot + manual - used) * 10) / 10;
  const res = { ot, manual, used, pending, pendingOt, bal, missing };
  if (cache) cache.roundStatsCache.set(cacheKey, res);
  return res;
}

export function highBalanceForLead(db, actor, today, teamFilter = 'all') {
  const hiHours = Number(db.settings?.hiHours ?? 20);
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
      if (!r) return null;
      const st = roundStatsForMember(db, m, r, today);
      if (st.bal <= hiHours) return null;
      return {
        m,
        r,
        nxt: nextRound(db.rounds, m.id, today),
        st,
        left: Math.max(0, diffDays(today, r.end)),
        seg: segAt(m, today),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.st.bal - a.st.bal || a.left - b.left);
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

/**
 * List team members' daily checkout & accrual review items for lead approval.
 * When `date` is provided, returns all active team members on that date.
 * When `date` is omitted, scans all pending accrual candidates (< today) regardless of round boundaries.
 */
export function accrualItemsForLead(db, actor, today, { teamFilter = 'all', date = null } = {}) {
  const actorTeam = normalizeTeamKey(segAt(actor, today)?.teamId || actor?.dept || '');
  const members = (db.members || []).filter((m) => m.role !== 'admin');
  const startCutoff = db.settings?.accrualApprovalStartDate || '';
  const yesterday = addDays(today, -1);
  const items = [];

  for (const m of members) {
    if (date) {
      if (!isActiveOn(m, date)) continue;
      const seg = segAt(m, date);
      const tKey = normalizeTeamKey(seg?.teamId || m.dept || '');
      if (actor?.role !== 'admin' && tKey !== actorTeam) continue;
      if (teamFilter !== 'all' && tKey !== normalizeTeamKey(teamFilter)) continue;
      const c = calcDayForMember(db, m, date, today);
      items.push({
        m,
        d: date,
        seg,
        sch: c.sch,
        effIn: c.effIn,
        effOut: c.effOut,
        missingOut: c.missingOut,
        rawOt: c.rawOt,
        ot: c.ot,
        pendingOt: c.pendingOt,
        accrualStatus: c.accrualStatus,
        accrualReview: c.accrualReview,
      });
      continue;
    }

    const candidateDates = new Set();
    const capMap = db.caps?.[m.id] || {};
    for (const d of Object.keys(capMap)) {
      if (d <= yesterday && (!startCutoff || d >= startCutoff)) candidateDates.add(d);
    }
    for (const a of db.appeals || []) {
      if (a.empId === m.id && a.status === 'approved' && a.date <= yesterday && (!startCutoff || a.date >= startCutoff)) {
        candidateDates.add(a.date);
      }
    }

    for (const d of candidateDates) {
      if (!isActiveOn(m, d)) continue;
      const seg = segAt(m, d);
      const tKey = normalizeTeamKey(seg?.teamId || m.dept || '');
      if (actor?.role !== 'admin' && tKey !== actorTeam) continue;
      if (teamFilter !== 'all' && tKey !== normalizeTeamKey(teamFilter)) continue;
      const c = calcDayForMember(db, m, d, today);
      if (c.accrualStatus === 'pending' && c.pendingOt > 0) {
        items.push({
          m,
          d,
          seg,
          sch: c.sch,
          effIn: c.effIn,
          effOut: c.effOut,
          missingOut: c.missingOut,
          rawOt: c.rawOt,
          ot: c.ot,
          pendingOt: c.pendingOt,
          accrualStatus: c.accrualStatus,
          accrualReview: c.accrualReview,
        });
      }
    }
  }

  if (date) {
    return items.sort(
      (a, b) =>
        (b.pendingOt > 0 ? 1 : 0) - (a.pendingOt > 0 ? 1 : 0) ||
        (b.rawOt > 0 ? 1 : 0) - (a.rawOt > 0 ? 1 : 0) ||
        String(a.m.name).localeCompare(String(b.m.name), 'ko')
    );
  }
  return items.sort(
    (a, b) => String(b.d).localeCompare(String(a.d)) || String(a.m.name).localeCompare(String(b.m.name), 'ko')
  );
}

/**
 * Resolve the default team filter ID for the current actor (preferring active assignment over dept).
 */
export function resolveActorDefaultTeamId({ teams = [], members = [], actor = null, sessionUser = null, today = '' } = {}) {
  const validTeamIds = new Set((teams || []).map((t) => normalizeTeamKey(t.id || t.name)).filter(Boolean));
  const pickValid = (raw) => {
    const key = normalizeTeamKey(raw);
    if (!key) return '';
    return validTeamIds.size === 0 || validTeamIds.has(key) ? key : '';
  };

  if (actor && actor.id !== '__admin__') {
    const segTeam = today ? pickValid(segAt(actor, today)?.teamId) : '';
    if (segTeam) return segTeam;
    const deptTeam = pickValid(actor.dept);
    if (deptTeam) return deptTeam;
  }

  const sessionTeam = pickValid(sessionUser?.dept);
  if (sessionTeam) return sessionTeam;
  if (validTeamIds.has('사업관리 1팀')) return '사업관리 1팀';

  const firstMemberTeam = (members || []).map((m) => pickValid(m.dept)).find(Boolean);
  if (firstMemberTeam) return firstMemberTeam;
  return Array.from(validTeamIds)[0] || '사업관리 1팀';
}

/**
 * Compute horizontal scrollLeft to keep the target day cell centered past the sticky left column.
 */
export function calcDayGridScrollLeft({
  scrollWidth = 0,
  clientWidth = 0,
  stickyWidth = 0,
  cellLeft = 0,
  cellWidth = 0,
} = {}) {
  const maxScroll = Math.max(0, Number(scrollWidth || 0) - Number(clientWidth || 0));
  if (maxScroll <= 0) return 0;
  const visibleArea = Math.max(0, Number(clientWidth || 0) - Number(stickyWidth || 0));
  const centered =
    Number(cellLeft || 0) - Number(stickyWidth || 0) - Math.max(0, (visibleArea - Number(cellWidth || 0)) / 2);
  return Math.max(0, Math.min(maxScroll, Math.round(centered)));
}
