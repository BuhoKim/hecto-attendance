import fs from 'node:fs';
import path from 'node:path';
import { getAdminClient } from './supabaseClient';
import {
  fetchEmployeeSchedules,
  fetchEmployeeOvertimeRounds,
  saveEmployeeOvertimeRound,
  saveScheduleOverride,
  deleteScheduleOverride,
  saveManualCheckin,
  decideManualCheckin,
  saveAttendanceCorrection,
  saveAttendanceLogAdjustment,
} from './supabaseDb';
import { clearAttendanceCache } from './attendanceCache';
import { getKstDateKey, getKstDateTimeKey, getKstMonthKey, shiftKstDateKey } from './kstDate';
import { isExternalBusinessDept, normalizeEmpNoKey } from './dashboardUtils';
import { buildFallbackHolidayMap } from './holidayFallback.mjs';
import { pickLatestProfile, resolveEmployeeRoleFields } from './adminEmployeeProfile';
import { getFieldActionPermissionError } from './fieldAttendanceAuth';
import { getLeaveMeta, getLeaveDisplayLabel } from './leaveRules';
import {
  TWO_HOUR_LEAVE_CODES,
  toMinutes,
  normalizeTime,
  isOvernightSchedule,
  getEarlyMorningCarryoverCutoffMinutes,
} from './attendanceCalculations';
import {
  buildEmployeeScheduleMap,
  buildScheduleOverrideMap,
  buildTeamSchedulePatternMap,
  resolveSchedulePairForDate,
} from './scheduleResolver';
import {
  getAdjustmentDeductionHours,
  stripAdjustmentDeductionNote,
} from './scheduleUtils';
import {
  FIELD_TEAMS,
  addDays,
  addMonths,
  clampApprovedAccrualHours,
  formatAdjReasonWithRange,
  mergeFieldAndBaseRounds,
  normalizeTeamKey,
  parseAdjReason,
} from './fieldAttendanceEngine';

const PAYLOAD_CACHE_TTL_MS = 60 * 1000;
const MISSING_TABLE_TTL_MS = 10 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
let cachedMigrationSql = null;
import {
  payloadCache,
  missingTableCache,
  invalidateFieldAttendanceCache,
} from './fieldAttendanceCache';

export { invalidateFieldAttendanceCache };

const isMissingTableError = (error) => {
  const msg = String(error?.message || '').toLowerCase();
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
};

async function safeQuery(tableName, queryBuilder, missingSet) {
  const cachedUntil = missingTableCache.get(tableName);
  if (cachedUntil && cachedUntil > Date.now()) {
    missingSet.add(tableName);
    return [];
  }
  try {
    const { data, error } = await queryBuilder;
    if (error) {
      if (isMissingTableError(error)) {
        missingSet.add(tableName);
        missingTableCache.set(tableName, Date.now() + MISSING_TABLE_TTL_MS);
        return [];
      }
      throw error;
    }
    missingTableCache.delete(tableName);
    return data || [];
  } catch (err) {
    if (isMissingTableError(err)) {
      missingSet.add(tableName);
      missingTableCache.set(tableName, Date.now() + MISSING_TABLE_TTL_MS);
      return [];
    }
    throw err;
  }
}

export function getFieldAttendanceMigrationSql() {
  if (cachedMigrationSql !== null) return cachedMigrationSql;
  try {
    const basePath = path.join(process.cwd(), 'supabase', 'migrations', '20261214_create_field_attendance_tables.sql');
    const enhPath = path.join(process.cwd(), 'supabase', 'migrations', '20261217_field_attendance_enhancements.sql');
    const accPath = path.join(process.cwd(), 'supabase', 'migrations', '20261221064531_field_accrual_reviews_and_transfer.sql');
    const parts = [];
    if (fs.existsSync(basePath)) parts.push(fs.readFileSync(basePath, 'utf8'));
    if (fs.existsSync(enhPath)) parts.push(fs.readFileSync(enhPath, 'utf8'));
    if (fs.existsSync(accPath)) parts.push(fs.readFileSync(accPath, 'utf8'));
    if (parts.length) {
      cachedMigrationSql = parts.join('\n\n');
      return cachedMigrationSql;
    }
  } catch {
    // ignore
  }
  cachedMigrationSql = '';
  return cachedMigrationSql;
}

const getDefaultRoundForToday = (todayStr) => {
  const [y, m] = todayStr.split('-').map(Number);
  const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
  const start = `${y}-${String(qStartMonth).padStart(2, '0')}-01`;
  const end = addDays(addMonths(start, 3), -1);
  return { no: 1, start, end, auto: true, editedBy: '기본값' };
};

const parseRoundNo = (roundName = '') => {
  const m = String(roundName || '').match(/(\d+)/);
  return m ? Math.max(1, Number(m[1])) : 1;
};

const parseKstHm = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const hasTz = /([zZ]|[+-]\d{2}:\d{2})$/.test(raw);
  if (!hasTz) {
    if (raw.includes('T')) return raw.split('T')[1].slice(0, 5);
    if (raw.includes(' ')) return raw.split(' ')[1].slice(0, 5);
    return raw.slice(0, 5);
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return raw.slice(0, 5);
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(11, 16);
};

const parseLeaveEntry = (leave) => {
  const meta = getLeaveMeta(leave);
  const code = String(leave?.leaveCode || leave?.leave_code || '').trim();
  const label = leave?.leaveName || meta.label || '휴가';
  const days = parseFloat(leave?.leaveDays || '0');

  if (code === '12' || code === '60' || days >= 1.0) {
    return { code, label, hours: 8, slot: 'all' };
  }
  if (code === '16' || code === '61' || (/오전/.test(label) && days >= 0.49)) {
    return { code, label, hours: 4, slot: 'am' };
  }
  if (code === '17' || code === '62' || (/오후/.test(label) && days >= 0.49)) {
    return { code, label, hours: 4, slot: 'pm' };
  }
  if (TWO_HOUR_LEAVE_CODES.has(code) || /2시간|반반차/.test(label) || (days > 0 && days < 0.49)) {
    const slot = /오후|13|14|15|16|17/.test(label) ? 'pm' : 'am';
    return { code, label, hours: 2, slot };
  }
  const fallbackHours = days > 0 ? Math.round(days * 8 * 10) / 10 : 8;
  return {
    code,
    label,
    hours: fallbackHours,
    slot: fallbackHours >= 8 ? 'all' : /오후/.test(label) ? 'pm' : 'am',
  };
};

const listMonthsInRange = (startDate, endDate, maxMonths = 7) => {
  if (!startDate || !endDate || endDate < startDate) return [];
  const [sy, sm] = startDate.slice(0, 7).split('-').map(Number);
  const [ey, em] = endDate.slice(0, 7).split('-').map(Number);
  const list = [];
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    list.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (list.length >= maxMonths) break;
  }
  return list;
};

const parseManualNote = (note) => {
  const raw = String(note || '').trim();
  if (!raw) return { reason: '', evidence: '수동 소명' };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        reason: String(parsed.reason || '').trim(),
        evidence: String(parsed.evidence || '수동 소명').trim(),
        inTime: parsed.inTime ? String(parsed.inTime).slice(0, 5) : '',
        outTime: parsed.outTime ? String(parsed.outTime).slice(0, 5) : '',
        origOutTime: parsed.origOutTime ? String(parsed.origOutTime).slice(0, 5) : '',
        kind: parsed.kind ? String(parsed.kind) : '',
      };
    }
  } catch {
    // plain text
  }
  const evMatch = raw.match(/^\[증빙:([^\]]+)\]\s*(.*)$/);
  if (evMatch) {
    return { evidence: evMatch[1].trim(), reason: evMatch[2].trim() };
  }
  return { reason: raw, evidence: '수동 소명' };
};

const parseKstDateTime = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const hasTz = /([zZ]|[+-]\d{2}:\d{2})$/.test(raw);
  if (!hasTz) {
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
    return normalized.substring(0, 19).replace('T', ' ');
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return raw.slice(0, 19);
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
};

const formatATime = (aTime) => {
  if (!aTime || aTime.length < 14) return getKstDateTimeKey();
  return `${aTime.substring(0, 4)}-${aTime.substring(4, 6)}-${aTime.substring(6, 8)} ${aTime.substring(8, 10)}:${aTime.substring(10, 12)}:${aTime.substring(12, 14)}`;
};

const flag1ToEventType = (flag1) => {
  if (flag1 === '1') return '출근';
  if (flag1 === '4') return '퇴근';
  return '출입';
};

const chunkArray = (items, size) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
};

async function fetchRangeAttendanceData({ supabase, targetEmpNos, monthsToFetch, selectedMonth, today, empNameByKey }) {
  if (!targetEmpNos.length || !monthsToFetch.length) {
    return {
      rawLogs: [],
      rawLeaves: [],
      corrections: [],
      overrides: [],
      teamSchedulePatterns: [],
      manualCheckins: [],
    };
  }

  const sortedMonths = monthsToFetch.slice().sort();
  const firstMonth = sortedMonths[0];
  const lastMonth = sortedMonths[sortedMonths.length - 1];
  const rangeFrom = addDays(`${firstMonth}-01`, -1);
  const lastMonthEnd = addDays(addMonths(`${lastMonth}-01`, 1), -1);
  const rangeTo = addDays(lastMonthEnd > today ? lastMonthEnd : today, 1);
  const compactFrom = rangeFrom.replace(/-/g, '');
  const compactTo = rangeTo.replace(/-/g, '');
  const empChunks = chunkArray(targetEmpNos, 60);
  const attendanceEmpChunks = chunkArray(targetEmpNos, 12);

  const fetchAttendanceSlice = async (chunk, fromIso, toIso) => {
    const pageSize = 1000;
    const rows = [];
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from('sa_attendance')
        .select('id, emp_no, a_time, log_time, flag1, event_type')
        .in('emp_no', chunk)
        .gte('log_time', fromIso)
        .lte('log_time', toIso)
        .order('id', { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < pageSize) break;
      from += pageSize;
    }
    return rows;
  };

  const fetchAttendanceForMonth = async (monthStr) => {
    const isSelected = monthStr === selectedMonth;
    const isFirst = monthStr === firstMonth;
    const isLast = monthStr === lastMonth;
    const mStart = `${monthStr}-01`;
    const mEnd = addDays(addMonths(mStart, 1), -1);
    const padBefore = isSelected || isFirst ? -1 : 0;
    const padAfter = isSelected || isLast ? 1 : 0;
    const sliceStart = addDays(mStart, padBefore);
    const sliceMid = `${monthStr}-15`;
    const sliceMidNext = `${monthStr}-16`;
    const sliceEnd = addDays(mEnd, padAfter);
    const windows = [
      [`${sliceStart}T00:00:00+09:00`, `${sliceMid}T23:59:59+09:00`],
      [`${sliceMidNext}T00:00:00+09:00`, `${sliceEnd}T23:59:59+09:00`],
    ];

    const sliceRows = await Promise.all(
      windows.flatMap(([fromIso, toIso]) =>
        attendanceEmpChunks.map((chunk) => fetchAttendanceSlice(chunk, fromIso, toIso))
      )
    );
    return sliceRows.flat();
  };

  const fetchOverridesRange = async () => {
    const chunkRows = await Promise.all(
      empChunks.map(async (chunk) => {
        const { data, error } = await supabase
          .from('sa_schedule_overrides')
          .select('emp_no, work_date, schedule_start, schedule_end, allow_overtime, note')
          .in('emp_no', chunk)
          .gte('work_date', rangeFrom)
          .lte('work_date', rangeTo);
        if (!error) return (data || []).map((row) => ({ ...row, allow_overtime: row.allow_overtime !== false }));
        const msg = String(error.message || '').toLowerCase();
        if (msg.includes('allow_overtime') || error.code === '42703') {
          const fb = await supabase
            .from('sa_schedule_overrides')
            .select('emp_no, work_date, schedule_start, schedule_end, note')
            .in('emp_no', chunk)
            .gte('work_date', rangeFrom)
            .lte('work_date', rangeTo);
          if (fb.error) throw fb.error;
          return (fb.data || []).map((row) => ({ ...row, allow_overtime: false }));
        }
        throw error;
      })
    );
    return chunkRows.flat();
  };

  const fetchAdjustmentsRange = async () => {
    const chunkRows = await Promise.all(
      empChunks.map(async (chunk) => {
        const { data, error } = await supabase
          .from('sa_attendance_log_adjustments')
          .select('id, attendance_id, emp_no, work_date, adjusted_role, note')
          .in('emp_no', chunk)
          .gte('work_date', rangeFrom)
          .lte('work_date', rangeTo);
        if (error) {
          const msg = String(error.message || '').toLowerCase();
          if (msg.includes('sa_attendance_log_adjustments') || error.code === '42p01') return [];
          throw error;
        }
        return data || [];
      })
    );
    return chunkRows.flat();
  };

  const fetchTeamPatternsRange = async () => {
    const { data, error } = await supabase
      .from('sa_team_schedule_patterns')
      .select('dept_name, work_date, pattern_code, pattern_name, schedule_start, schedule_end, note')
      .gte('work_date', rangeFrom)
      .lte('work_date', rangeTo);
    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('sa_team_schedule_patterns') || msg.includes('does not exist')) return [];
      throw error;
    }
    return data || [];
  };

  const [
    attendanceByMonth,
    leavesChunks,
    adjustments,
    correctionsChunks,
    overrides,
    teamSchedulePatterns,
    manualChunks,
  ] = await Promise.all([
    Promise.all(sortedMonths.map(fetchAttendanceForMonth)),
    Promise.all(
      empChunks.map((chunk) =>
        supabase
          .from('sa_leaves')
          .select('emp_no, emp_name, start_date, end_date, leave_code, leave_name, leave_days, status')
          .in('emp_no', chunk)
          .eq('status', '40')
          .lte('start_date', compactTo)
          .gte('end_date', compactFrom)
      )
    ),
    fetchAdjustmentsRange(),
    Promise.all(
      empChunks.map((chunk) =>
        supabase
          .from('sa_attendance_corrections')
          .select('emp_no, work_date, corrected_out_time, reason')
          .in('emp_no', chunk)
          .gte('work_date', rangeFrom)
          .lte('work_date', rangeTo)
      )
    ),
    fetchOverridesRange(),
    fetchTeamPatternsRange(),
    Promise.all(
      empChunks.map((chunk) =>
        supabase
          .from('sa_manual_checkins')
          .select('id, emp_no, check_type, check_time, work_date, note, admin_decision, created_at, decided_at')
          .in('emp_no', chunk)
          .gte('work_date', rangeFrom)
          .lte('work_date', rangeTo)
      )
    ),
  ]);

  const rawLeavesRaw = leavesChunks.flatMap((r) => {
    if (r.error) throw r.error;
    return r.data || [];
  });
  const corrections = correctionsChunks.flatMap((r) => {
    if (r.error) throw r.error;
    return r.data || [];
  });
  const manualCheckins = manualChunks.flatMap((r) => {
    if (r.error) throw r.error;
    return r.data || [];
  });

  const adjustmentMap = new Map();
  adjustments.forEach((adj) => adjustmentMap.set(String(adj.attendance_id), adj));

  const seenAttendanceIds = new Set();
  const formattedLogs = [];
  attendanceByMonth.flat().forEach((r) => {
    if (r.id != null) {
      if (seenAttendanceIds.has(r.id)) return;
      seenAttendanceIds.add(r.id);
    }
    const logTime =
      r.a_time && r.a_time.length >= 14
        ? formatATime(r.a_time)
        : r.log_time
          ? parseKstDateTime(r.log_time)
          : getKstDateTimeKey();
    const dateStr = logTime.split(' ')[0];
    const adjustment = adjustmentMap.get(String(r.id || ''));
    const adjustedWorkDate = adjustment?.work_date || dateStr;
    const adjustedRole = adjustment?.adjusted_role || null;
    const timePart = String(logTime || '').split(' ')[1] || '00:00:00';
    const [hours = 0, minutes = 0] = timePart.substring(0, 5).split(':').map((v) => Number(v) || 0);
    const baseMinutes = hours * 60 + minutes;
    const adjustedRoleText = String(adjustedRole || '').trim().toLowerCase();
    const isIgnored = adjustedRoleText.includes('무시') || adjustedRoleText.includes('ignore');
    if (isIgnored) return;
    const isAdjustedCheckout = adjustedRoleText.includes('퇴') || adjustedRoleText.includes('checkout');
    const isAdjustedCheckin = adjustedRoleText.includes('출') || adjustedRoleText.includes('checkin');
    const workOrder = isAdjustedCheckout
      ? baseMinutes + 1440
      : isAdjustedCheckin
        ? baseMinutes - 1440
        : baseMinutes;

    formattedLogs.push({
      id: r.id,
      empNo: r.emp_no,
      logTime,
      workDate: adjustedWorkDate,
      eventType: adjustedRole || r.event_type || flag1ToEventType(r.flag1),
      isIgnored: false,
      isAdjustedCheckout,
      isAdjustedCheckin,
      workOrder,
    });
  });

  const normalizeManualCheckinType = (value) => {
    const rawType = String(value || '').trim();
    if (!rawType) return '';
    if (rawType.startsWith('수정요청-')) return rawType.slice('수정요청-'.length).trim();
    if (rawType === '일정조정') return '근무일정조정';
    return rawType;
  };

  const latestApprovedManualByKey = new Map();
  manualCheckins.forEach((m) => {
    if (m.admin_decision !== 'approved') return;
    const normalizedType = normalizeManualCheckinType(m.check_type);
    const key = `${String(m.emp_no || '').trim()}_${String(m.work_date || '').trim()}_${normalizedType}`;
    const decidedAt = new Date(m.decided_at || m.created_at || 0).getTime();
    const current = latestApprovedManualByKey.get(key);
    const currentDecidedAt = current ? new Date(current.decided_at || current.created_at || 0).getTime() : -1;
    if (!current || decidedAt >= currentDecidedAt) {
      latestApprovedManualByKey.set(key, m);
    }
  });

  const manualLogs = Array.from(latestApprovedManualByKey.values()).flatMap((m) => {
    const normalizedType = normalizeManualCheckinType(m.check_type);
    if (normalizedType === '근무일정조정') return [];
    const logTime = m.check_time ? parseKstDateTime(m.check_time) : `${m.work_date} 09:00:00`;
    const timePart = String(logTime || '').split(' ')[1] || '00:00:00';
    const [hours = 0, minutes = 0] = timePart.substring(0, 5).split(':').map((v) => Number(v) || 0);
    return [
      {
        empNo: m.emp_no,
        logTime,
        workOrder: hours * 60 + minutes,
        workDate: m.work_date,
        eventType: normalizedType,
        manualPriority: normalizedType === '출근' ? 0 : 2,
      },
    ];
  });

  const rawLeaves = rawLeavesRaw.map((l) => ({
    empNo: l.emp_no,
    empName: l.emp_name || empNameByKey.get(normalizeEmpNoKey(l.emp_no)) || '',
    startDate: l.start_date,
    endDate: l.end_date,
    leaveCode: l.leave_code,
    leaveName: getLeaveDisplayLabel(l),
    leaveDays: l.leave_days?.toString() || '0',
    status: l.status,
  }));

  return {
    rawLogs: [...formattedLogs, ...manualLogs],
    rawLeaves,
    corrections,
    overrides,
    teamSchedulePatterns,
    manualCheckins,
  };
}

function buildAttendanceMapsFromRange({ rangeData, empRows, employeeSchedules }) {
  const {
    rawLogs,
    rawLeaves,
    corrections,
    overrides,
    teamSchedulePatterns,
    manualCheckins,
  } = rangeData;

  const employeeScheduleMap = buildEmployeeScheduleMap(employeeSchedules);
  const employeeDeptMap = new Map(empRows.map((m) => [m.id, m.dept || '']));
  const empByKey = new Map(empRows.map((m) => [normalizeEmpNoKey(m.id), m.id]));
  const overrideMap = buildScheduleOverrideMap(overrides);
  const teamPatternMap = buildTeamSchedulePatternMap(teamSchedulePatterns);

  const getSchedulePair = (empNo, dept, dateStr) => {
    const empKey = normalizeEmpNoKey(empNo);
    const override = overrideMap.get(`${empKey}_${dateStr}`) || null;
    const normalizedDept = String(dept || '').trim().replace(/\s+/g, '');
    const teamPattern = teamPatternMap.get(`${normalizedDept}_${dateStr}`) || null;
    const baseSchedule = employeeScheduleMap.get(empKey) || {};
    return resolveSchedulePairForDate({
      dept,
      dateStr,
      baseScheduleStart: baseSchedule.start || '08:00',
      baseScheduleEnd: baseSchedule.end || '',
      override,
      teamPattern,
    });
  };

  const getWorkWindow = (workDate, schedule) => {
    if (!schedule?.start || !schedule?.end) return null;
    const start = new Date(`${workDate}T${normalizeTime(schedule.start, '08:00')}:00+09:00`);
    const end = new Date(`${workDate}T${normalizeTime(schedule.end, '17:00')}:00+09:00`);
    const overnight = toMinutes(schedule.end) <= toMinutes(schedule.start);
    if (overnight) end.setDate(end.getDate() + 1);
    return {
      start: new Date(start.getTime() - (overnight ? 3 : 0) * 60 * 60 * 1000),
      end: new Date(end.getTime() + 5 * 60 * 60 * 1000),
    };
  };

  const isLogInWindow = (logTime, workDate, schedule) => {
    const ts = new Date(`${String(logTime || '').replace(' ', 'T')}+09:00`).getTime();
    const w = getWorkWindow(workDate, schedule);
    return w ? ts >= w.start.getTime() && ts <= w.end.getTime() : false;
  };

  const assignWorkDate = (log) => {
    const actualDate = String(log.logTime || '').split(' ')[0];
    if (!actualDate) return null;
    if (log.workDate && log.workDate !== actualDate) return log.workDate;
    const dept = employeeDeptMap.get(String(log.empNo || '').trim()) || '';
    const cutoff = getEarlyMorningCarryoverCutoffMinutes(dept);
    if (cutoff !== null) {
      const timeOnly = String(log.logTime || '').split(' ')[1] || '00:00:00';
      if (toMinutes(timeOnly) < cutoff) return shiftKstDateKey(actualDate, -1);
    }
    const prevDate = shiftKstDateKey(actualDate, -1);
    const prevSch = getSchedulePair(log.empNo, dept, prevDate);
    if (isOvernightSchedule(prevSch) && isLogInWindow(log.logTime, prevDate, prevSch)) return prevDate;
    return actualDate;
  };

  const logsByEmpDate = {};
  rawLogs.forEach((log) => {
    if (log.isIgnored) return;
    const empNo = String(log.empNo || '').trim();
    const workDate = assignWorkDate(log);
    if (!empNo || !workDate) return;
    const dept = employeeDeptMap.get(empNo) || '';
    const schedulePair = getSchedulePair(empNo, dept, workDate);
    const timeOnly = String(log.logTime || '').split(' ')[1] || '00:00:00';
    const minutes = toMinutes(timeOnly);
    const scheduledOrder =
      schedulePair && schedulePair.end && toMinutes(schedulePair.end) <= toMinutes(schedulePair.start) && Math.floor(minutes / 60) < 12
        ? minutes + 1440
        : minutes;
    const workOrder = Number.isFinite(Number(log.workOrder)) && (log.isAdjustedCheckout || log.isAdjustedCheckin)
      ? Number(log.workOrder)
      : scheduledOrder;

    if (!logsByEmpDate[empNo]) logsByEmpDate[empNo] = {};
    if (!logsByEmpDate[empNo][workDate]) logsByEmpDate[empNo][workDate] = [];
    logsByEmpDate[empNo][workDate].push({ ...log, workDate, workOrder });
  });

  const correctionMap = new Map();
  corrections.forEach((c) => {
    correctionMap.set(`${String(c.emp_no).trim()}_${String(c.work_date).slice(0, 10)}`, c.corrected_out_time);
  });

  const caps = {};
  Object.entries(logsByEmpDate).forEach(([empNo, dateMap]) => {
    caps[empNo] = {};
    Object.entries(dateMap).forEach(([dateStr, list]) => {
      const sorted = list.slice().sort(
        (a, b) =>
          (Number.isFinite(Number(a.manualPriority)) ? Number(a.manualPriority) : 1) -
            (Number.isFinite(Number(b.manualPriority)) ? Number(b.manualPriority) : 1) ||
          (a.workOrder ?? 0) - (b.workOrder ?? 0) ||
          String(a.logTime || '').localeCompare(String(b.logTime || ''))
      );
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const inTime = first?.logTime ? String(first.logTime).split(' ')[1]?.slice(0, 5) : null;
      const correctedOut = correctionMap.get(`${empNo}_${dateStr}`);
      let outTime = null;
      if (correctedOut) {
        outTime = parseKstHm(correctedOut);
      } else if (sorted.length >= 2 && last?.logTime && last.logTime !== first?.logTime) {
        outTime = String(last.logTime).split(' ')[1]?.slice(0, 5);
      }
      if (inTime || outTime) {
        caps[empNo][dateStr] = { inTime, outTime };
      }
    });
  });

  correctionMap.forEach((correctedOut, key) => {
    const [empNo, dateStr] = key.split('_');
    if (!caps[empNo]) caps[empNo] = {};
    if (!caps[empNo][dateStr]) {
      caps[empNo][dateStr] = { inTime: null, outTime: parseKstHm(correctedOut) };
    }
  });

  const gwLeaves = {};
  rawLeaves.forEach((lv) => {
    const empId = empByKey.get(normalizeEmpNoKey(lv.empNo)) || String(lv.empNo).trim();
    if (!empId) return;
    const startCompact = String(lv.startDate || '').replace(/\D/g, '');
    const endCompact = String(lv.endDate || '').replace(/\D/g, '');
    if (startCompact.length !== 8 || endCompact.length !== 8) return;
    const startIso = `${startCompact.slice(0, 4)}-${startCompact.slice(4, 6)}-${startCompact.slice(6, 8)}`;
    const endIso = `${endCompact.slice(0, 4)}-${endCompact.slice(4, 6)}-${endCompact.slice(6, 8)}`;
    const parsed = parseLeaveEntry(lv);
    if (!gwLeaves[empId]) gwLeaves[empId] = {};
    for (let d = startIso; d <= endIso && d <= addDays(startIso, 60); d = addDays(d, 1)) {
      if (!gwLeaves[empId][d]) gwLeaves[empId][d] = [];
      gwLeaves[empId][d].push(parsed);
    }
  });

  const dayOverrides = {};
  const overrideDeductions = [];
  overrides.forEach((o) => {
    const empId = empByKey.get(normalizeEmpNoKey(o.emp_no)) || String(o.emp_no).trim();
    const dateStr = String(o.work_date || '').slice(0, 10);
    if (!empId || !dateStr) return;
    if (!dayOverrides[empId]) dayOverrides[empId] = {};
    const cleanNote = stripAdjustmentDeductionNote(o.note || '');
    const dedHours = getAdjustmentDeductionHours(o.note || '');
    dayOverrides[empId][dateStr] = {
      inTime: o.schedule_start ? String(o.schedule_start).slice(0, 5) : '',
      outTime: o.schedule_end ? String(o.schedule_end).slice(0, 5) : '',
      reason: cleanNote === '__SCHEDULE_REMOVED__' ? '' : cleanNote,
      removed: cleanNote === '__SCHEDULE_REMOVED__',
    };
    if (dedHours > 0) {
      overrideDeductions.push({
        id: `ovded_${empId}_${dateStr}`,
        empId,
        date: dateStr,
        slot: 'pm',
        hours: dedHours,
        reason: cleanNote || '기존 근무조정 차감',
        status: 'approved',
        by: '기존 일정조정',
        at: dateStr,
        fromOverride: true,
      });
    }
  });

  const appeals = manualCheckins
    .filter((mc) => {
      const t = String(mc.check_type || '');
      return (t.includes('출근') || t.includes('퇴근')) && !t.includes('근무일정');
    })
    .map((mc) => {
      const empId = empByKey.get(normalizeEmpNoKey(mc.emp_no)) || String(mc.emp_no).trim();
      const dateStr = String(mc.work_date || '').slice(0, 10);
      const parsed = parseManualNote(mc.note);
      const hm = parseKstHm(mc.check_time);
      const existingCaps = (caps[empId] || {})[dateStr] || {};
      const isIn = String(mc.check_type || '').includes('출근');
      return {
        id: `mc_${mc.id}`,
        manualId: mc.id,
        empId,
        date: dateStr,
        inTime: parsed.inTime || (isIn ? hm : existingCaps.inTime || '10:00'),
        outTime: parsed.outTime || (!isIn ? hm : existingCaps.outTime || '19:00'),
        origOutTime: parsed.origOutTime || '',
        kind: parsed.kind || (parsed.origOutTime ? 'checkout' : 'missing'),
        evidence: parsed.evidence || '수동 소명',
        reason: parsed.reason || String(mc.note || ''),
        status: mc.admin_decision === 'approved' ? 'approved' : mc.admin_decision === 'rejected' ? 'rejected' : 'pending',
        at: String(mc.created_at || dateStr).slice(0, 10),
      };
    })
    .sort((a, b) => Number(b.manualId || 0) - Number(a.manualId || 0));

  return { caps, gwLeaves, dayOverrides, overrideDeductions, appeals, empByKey, employeeScheduleMap };
}

export async function loadFieldAttendancePayload(
  selectedMonthParam,
  { forceRefresh = false, scope = 'month', requestedMonths = null } = {}
) {
  const supabase = getAdminClient();
  const today = getKstDateKey();
  const selectedMonth = /^\d{4}-\d{2}$/.test(String(selectedMonthParam || ''))
    ? selectedMonthParam
    : getKstMonthKey();
  const normalizedScope = scope === 'rest' || scope === 'full' ? scope : 'month';
  const normalizedRequestedMonths = Array.isArray(requestedMonths)
    ? Array.from(new Set(requestedMonths.filter((m) => /^\d{4}-\d{2}$/.test(String(m || ''))))).sort()
    : [];
  const cacheKey = `${normalizedScope}:${selectedMonth}:${normalizedScope === 'rest' ? normalizedRequestedMonths.join(',') : ''}`;

  if (forceRefresh) {
    invalidateFieldAttendanceCache();
  } else {
    const cached = payloadCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }
  }

  const missingSet = new Set();

  if (normalizedScope === 'rest') {
    if (!normalizedRequestedMonths.length) {
      return {
        partial: true,
        loadedMonths: [],
        pendingMonths: [],
        caps: {},
        gwLeaves: {},
        dayOverrides: {},
        appeals: [],
        overrideDeductions: [],
      };
    }

    const [empRes, profileRes, baseOvertimeRounds, employeeSchedules, fieldAssignments] = await Promise.all([
      supabase
        .from('sa_employees')
        .select('emp_no, name, dept, status, is_active, hr_state_date'),
      supabase
        .from('sa_profiles')
        .select('id, emp_no, rank, position, is_admin'),
      fetchEmployeeOvertimeRounds(null),
      fetchEmployeeSchedules(null),
      safeQuery('sa_field_member_assignments', supabase.from('sa_field_member_assignments').select('emp_no'), missingSet),
    ]);

    if (empRes.error) throw empRes.error;
    if (profileRes.error) throw profileRes.error;

    const roundEmpSet = new Set((baseOvertimeRounds || []).map((r) => normalizeEmpNoKey(r.emp_no)));
    const assignEmpSet = new Set((fieldAssignments || []).map((row) => normalizeEmpNoKey(row.emp_no)));
    const rawExternalEmps = (empRes.data || []).filter((emp) => {
      const empKey = normalizeEmpNoKey(emp.emp_no);
      return isExternalBusinessDept(emp.dept) || roundEmpSet.has(empKey) || assignEmpSet.has(empKey);
    });
    const targetEmpNos = rawExternalEmps.map((e) => String(e.emp_no).trim()).filter(Boolean);
    const empNameByKey = new Map(rawExternalEmps.map((e) => [normalizeEmpNoKey(e.emp_no), e.name || '']));
    const empRows = rawExternalEmps.map((e) => ({ id: String(e.emp_no).trim(), dept: e.dept || '' }));

    const rangeData = await fetchRangeAttendanceData({
      supabase,
      targetEmpNos,
      monthsToFetch: normalizedRequestedMonths,
      selectedMonth,
      today,
      empNameByKey,
    });

    const { caps, gwLeaves, dayOverrides, overrideDeductions, appeals } = buildAttendanceMapsFromRange({
      rangeData,
      empRows,
      employeeSchedules,
    });

    const restPayload = {
      partial: true,
      isRestPatch: true,
      loadedMonths: normalizedRequestedMonths,
      pendingMonths: [],
      caps,
      gwLeaves,
      dayOverrides,
      appeals,
      overrideDeductions,
    };

    payloadCache.set(cacheKey, {
      payload: restPayload,
      expiresAt: Date.now() + PAYLOAD_CACHE_TTL_MS,
    });
    return restPayload;
  }

  const [
    empRes,
    profileRes,
    baseOvertimeRounds,
    employeeSchedules,
    fieldProjects,
    fieldAssignments,
    fieldRounds,
    fieldPeriodSchedules,
    fieldAdjRequests,
    fieldTeamDays,
    fieldNotices,
    fieldMemos,
    fieldCustomHolidays,
    fieldSettingsRows,
    fieldLogs,
    fieldManualAdjustments,
    fieldAccrualReviews,
  ] = await Promise.all([
    supabase
      .from('sa_employees')
      .select('emp_no, name, dept, status, is_active, hr_state_date, rank, position')
      .order('dept', { ascending: true })
      .order('name', { ascending: true }),
    supabase
      .from('sa_profiles')
      .select('id, emp_no, rank, position, is_admin, updated_at, created_at'),
    fetchEmployeeOvertimeRounds(null),
    fetchEmployeeSchedules(null),
    safeQuery('sa_field_projects', supabase.from('sa_field_projects').select('*').order('created_at', { ascending: true }), missingSet),
    safeQuery('sa_field_member_assignments', supabase.from('sa_field_member_assignments').select('*').order('from_date', { ascending: true }).order('id', { ascending: true }), missingSet),
    safeQuery('sa_field_rounds', supabase.from('sa_field_rounds').select('*').order('start_date', { ascending: true }), missingSet),
    safeQuery('sa_field_period_schedules', supabase.from('sa_field_period_schedules').select('*').order('start_date', { ascending: true }), missingSet),
    safeQuery('sa_field_adj_requests', supabase.from('sa_field_adj_requests').select('*').order('work_date', { ascending: false }), missingSet),
    safeQuery('sa_field_team_days', supabase.from('sa_field_team_days').select('*').order('work_date', { ascending: true }), missingSet),
    safeQuery('sa_field_notices', supabase.from('sa_field_notices').select('*').order('created_at', { ascending: false }), missingSet),
    safeQuery('sa_field_memos', supabase.from('sa_field_memos').select('*'), missingSet),
    safeQuery('sa_field_custom_holidays', supabase.from('sa_field_custom_holidays').select('*').order('holiday_date', { ascending: true }), missingSet),
    safeQuery('sa_field_settings', supabase.from('sa_field_settings').select('*').eq('key', 'default'), missingSet),
    safeQuery('sa_field_logs', supabase.from('sa_field_logs').select('*').order('created_at', { ascending: false }).limit(80), missingSet),
    safeQuery('sa_field_manual_adjustments', supabase.from('sa_field_manual_adjustments').select('*').order('created_at', { ascending: false }), missingSet),
    safeQuery('sa_field_accrual_reviews', supabase.from('sa_field_accrual_reviews').select('*').order('work_date', { ascending: false }), missingSet),
  ]);

  if (empRes.error) throw empRes.error;
  if (profileRes.error) throw profileRes.error;

  const profilesByEmpNo = new Map();
  (profileRes.data || []).forEach((p) => {
    const key = normalizeEmpNoKey(p.emp_no);
    if (!key) return;
    if (!profilesByEmpNo.has(key)) profilesByEmpNo.set(key, []);
    profilesByEmpNo.get(key).push(p);
  });
  const profileByEmpNo = new Map();
  profilesByEmpNo.forEach((rows, key) => {
    const latest = pickLatestProfile(rows);
    if (latest) profileByEmpNo.set(key, latest);
  });

  const roundEmpSet = new Set((baseOvertimeRounds || []).map((r) => normalizeEmpNoKey(r.emp_no)));
  const assignByEmp = new Map();
  (fieldAssignments || []).forEach((row) => {
    const key = normalizeEmpNoKey(row.emp_no);
    if (!assignByEmp.has(key)) assignByEmp.set(key, []);
    assignByEmp.get(key).push(row);
  });

  const rawExternalEmps = (empRes.data || []).filter((emp) => {
    const empKey = normalizeEmpNoKey(emp.emp_no);
    return isExternalBusinessDept(emp.dept) || roundEmpSet.has(empKey) || assignByEmp.has(empKey);
  });

  const targetEmpNos = rawExternalEmps.map((e) => String(e.emp_no).trim()).filter(Boolean);
  const empNameByKey = new Map(rawExternalEmps.map((e) => [normalizeEmpNoKey(e.emp_no), e.name || '']));

  const baseRoundMap = new Map();
  (baseOvertimeRounds || []).forEach((r) => {
    baseRoundMap.set(normalizeEmpNoKey(r.emp_no), r);
  });

  const fieldRoundsByEmp = new Map();
  (fieldRounds || []).forEach((r) => {
    const key = normalizeEmpNoKey(r.emp_no);
    if (!fieldRoundsByEmp.has(key)) fieldRoundsByEmp.set(key, []);
    fieldRoundsByEmp.get(key).push({
      no: Number(r.round_no),
      start: String(r.start_date).slice(0, 10),
      end: String(r.end_date).slice(0, 10),
      auto: Boolean(r.is_auto),
      editedBy: r.edited_by || '관리자',
    });
  });

  const rounds = {};
  rawExternalEmps.forEach((emp) => {
    const empNo = String(emp.emp_no).trim();
    const empKey = normalizeEmpNoKey(empNo);
    const fRounds = fieldRoundsByEmp.get(empKey) || [];
    const bRound = baseRoundMap.get(empKey);
    const baseMapped = bRound
      ? {
          no: parseRoundNo(bRound.round_name),
          start: String(bRound.start_date).slice(0, 10),
          end: String(bRound.end_date).slice(0, 10),
          auto: false,
          editedBy: '기존 설정',
        }
      : null;
    rounds[empNo] = mergeFieldAndBaseRounds({
      fieldRounds: fRounds,
      baseRound: baseMapped,
      defaultRound: getDefaultRoundForToday(today),
      today,
    });
  });

  // Determine active round months; on initial scope='month', only fetch selectedMonth first
  const monthSet = new Set([selectedMonth]);
  Object.values(rounds).forEach((list) => {
    const sorted = list.slice().sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    const active =
      sorted.find((r) => r.start <= today && today <= r.end) ||
      sorted.filter((r) => r.end < today).slice(-1)[0] ||
      sorted[0];
    if (active && active.start <= today) {
      const cappedEnd = active.end > today ? today : active.end;
      listMonthsInRange(active.start, cappedEnd, 6).forEach((m) => monthSet.add(m));
    }
  });
  const accrualStartRaw = fieldSettingsRows?.[0]?.accrual_approval_start_date
    ? String(fieldSettingsRows[0].accrual_approval_start_date).slice(0, 10)
    : '2026-12-21';
  if (accrualStartRaw && accrualStartRaw <= today) {
    listMonthsInRange(accrualStartRaw, today, 6).forEach((m) => monthSet.add(m));
  }
  const allNeededMonths = Array.from(monthSet).sort().slice(-6);
  const monthsToFetch = normalizedScope === 'month' ? [selectedMonth] : allNeededMonths;
  const pendingMonths = allNeededMonths.filter((m) => !monthsToFetch.includes(m));

  const rangeData = await fetchRangeAttendanceData({
    supabase,
    targetEmpNos,
    monthsToFetch,
    selectedMonth,
    today,
    empNameByKey,
  });

  const preliminaryMaps = buildAttendanceMapsFromRange({
    rangeData,
    empRows: rawExternalEmps.map((e) => ({ id: String(e.emp_no).trim(), dept: e.dept || '' })),
    employeeSchedules,
  });
  const { caps, gwLeaves, dayOverrides, overrideDeductions, appeals, empByKey, employeeScheduleMap } = preliminaryMaps;

  const members = rawExternalEmps.map((emp) => {
    const empNo = String(emp.emp_no).trim();
    const empKey = normalizeEmpNoKey(empNo);
    const profile = profileByEmpNo.get(empKey) || {};
    const teamId = normalizeTeamKey(emp.dept || '사업관리 1팀');
    const { isAdmin, isLeader: isLead, position: effectivePosition, rank: effectiveRank } =
      resolveEmployeeRoleFields({ employee: emp, profile });
    const role = isAdmin ? 'admin' : isLead ? 'lead' : 'member';
    const baseSch = employeeScheduleMap.get(empKey) || {};
    const customAssigns = assignByEmp.get(empKey) || [];
    const resigned = emp.status === 'resigned' || emp.is_active === false;
    const leaveDate = customAssigns[0]?.leave_date
      ? String(customAssigns[0].leave_date).slice(0, 10)
      : resigned
        ? String(emp.hr_state_date || today).slice(0, 10)
        : null;
    const joinDate = customAssigns[0]?.join_date
      ? String(customAssigns[0].join_date).slice(0, 10)
      : '2025-01-01';

    const assignByFrom = new Map();
    customAssigns.forEach((a) => {
      const from = String(a.from_date).slice(0, 10);
      assignByFrom.set(from, {
        teamId: normalizeTeamKey(a.team_name || teamId),
        projectId: a.project_id || '',
        from,
        to: a.to_date ? String(a.to_date).slice(0, 10) : null,
        carryOver: Boolean(a.carry_over),
      });
    });
    const normalizedAssigns = Array.from(assignByFrom.values()).sort((a, b) => a.from.localeCompare(b.from));
    for (let i = 0; i < normalizedAssigns.length - 1; i += 1) {
      if (!normalizedAssigns[i].to || normalizedAssigns[i].to >= normalizedAssigns[i + 1].from) {
        normalizedAssigns[i].to = addDays(normalizedAssigns[i + 1].from, -1);
      }
    }
    const assign = normalizedAssigns.length
      ? normalizedAssigns
      : [{ teamId, projectId: '', from: joinDate, to: leaveDate, carryOver: false }];

    const baseStart = baseSch.start && !(baseSch.start === '08:00' && (!baseSch.end || baseSch.end === '17:00'))
      ? baseSch.start
      : '10:00';
    const baseEnd = baseStart === '10:00' ? '19:00' : (baseSch.end || '19:00');

    return {
      id: empNo,
      empNo,
      name: emp.name || empNo,
      dept: emp.dept || teamId,
      rank: effectiveRank || '매니저',
      position: effectivePosition,
      empType: customAssigns[0]?.emp_type || (isLead ? '팀장' : isAdmin ? '관리자' : '정규직'),
      role,
      joinDate,
      leaveDate,
      baseScheduleStart: baseStart,
      baseScheduleEnd: baseEnd,
      assign,
    };
  });

  // Map field adj requests + merge overrideDeductions where no field adj exists
  const adjRequests = (fieldAdjRequests || []).map((r) => {
    const parsedReason = parseAdjReason(r.reason || '');
    return {
      id: r.id,
      empId: empByKey.get(normalizeEmpNoKey(r.emp_no)) || String(r.emp_no).trim(),
      date: String(r.work_date).slice(0, 10),
      slot: r.slot || 'pm',
      timeRange: parsedReason.timeRange,
      hours: Number(r.hours || 0),
      reason: parsedReason.reason,
      status: r.status || 'pending',
      cancelReason: r.cancel_reason || '',
      cancelAt: r.cancel_at ? String(r.cancel_at).slice(0, 10) : '',
      by: r.decided_by || '',
      at: String(r.created_at || r.work_date).slice(0, 10),
    };
  });
  const adjKeySet = new Set(adjRequests.filter((a) => a.status !== 'cancelled' && a.status !== 'rejected').map((a) => `${a.empId}_${a.date}`));
  overrideDeductions.forEach((od) => {
    if (!adjKeySet.has(`${od.empId}_${od.date}`)) {
      adjRequests.push(od);
    }
  });

  // Map period schedules (sa_field_period_schedules + sa_team_schedule_patterns)
  const periodSchedules = (fieldPeriodSchedules || []).map((p) => ({
    id: p.id,
    targetType: p.target_type,
    targetId: p.target_type === 'team' ? normalizeTeamKey(p.target_id) : p.target_id,
    start: String(p.start_date).slice(0, 10),
    end: p.end_date ? String(p.end_date).slice(0, 10) : null,
    inTime: String(p.in_time).slice(0, 5),
    outTime: String(p.out_time).slice(0, 5),
    weekdaysOnly: p.weekdays_only !== false,
    reason: p.reason || '',
  }));

  // Map memos, teamDays, notices, projects, holidays, settings, logs
  const memos = {};
  (fieldMemos || []).forEach((m) => {
    const empId = empByKey.get(normalizeEmpNoKey(m.emp_no)) || String(m.emp_no).trim();
    const dt = String(m.work_date).slice(0, 10);
    if (!memos[empId]) memos[empId] = {};
    if (m.memo) memos[empId][dt] = m.memo;
  });

  const teamDays = {};
  (fieldTeamDays || []).forEach((td) => {
    const tId = normalizeTeamKey(td.team_name);
    const dt = String(td.work_date).slice(0, 10);
    if (!teamDays[tId]) teamDays[tId] = {};
    if (td.schedule_text || td.note) {
      teamDays[tId][dt] = { sch: td.schedule_text || '', note: td.note || '' };
    }
  });

  const notices = (fieldNotices || []).map((n) => ({
    id: n.id,
    teamId: n.team_name === 'all' ? 'all' : normalizeTeamKey(n.team_name),
    pinned: Boolean(n.pinned),
    title: n.title,
    content: n.content,
    authorId: n.author_emp_no || '',
    authorName: n.author_name || '관리자',
    authorRole: n.author_role || '',
    createdAt: String(n.created_at || today).slice(0, 10),
    updatedAt: n.updated_at ? String(n.updated_at).slice(0, 10) : null,
  }));

  const projects = (fieldProjects || []).map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color || '#5B88D6',
    active: p.is_active !== false,
  }));

  const customHolidays = {};
  (fieldCustomHolidays || []).forEach((h) => {
    customHolidays[String(h.holiday_date).slice(0, 10)] = h.name;
  });

  const selectedYear = Number(selectedMonth.slice(0, 4)) || Number(today.slice(0, 4));
  const baseHolidays = {
    ...buildFallbackHolidayMap(selectedYear - 1),
    ...buildFallbackHolidayMap(selectedYear),
    ...buildFallbackHolidayMap(selectedYear + 1),
  };

  const sRow = fieldSettingsRows?.[0] || {};
  const settings = {
    otBreakRule: sRow.ot_break_rule || 'none',
    approvalMode: sRow.approval_mode || 'leader',
    accrualApprovalMode: sRow.accrual_approval_mode || 'leader',
    accrualApprovalStartDate: sRow.accrual_approval_start_date
      ? String(sRow.accrual_approval_start_date).slice(0, 10)
      : '2026-12-21',
    warnDays: Number(sRow.warn_days || 20),
    hiHours: Number(sRow.hi_hours || 20),
    defaultRoundMonths: Number(sRow.default_round_months || 3),
  };

  const accrualReviews = (fieldAccrualReviews || []).map((r) => ({
    id: r.id,
    empId: empByKey.get(normalizeEmpNoKey(r.emp_no)) || String(r.emp_no).trim(),
    date: String(r.work_date).slice(0, 10),
    projectedHours: Number(r.projected_hours || 0),
    approvedHours: r.approved_hours != null ? Number(r.approved_hours) : null,
    checkoutTime: r.checkout_time || '',
    scheduleEnd: r.schedule_end || '',
    status: r.status || 'pending',
    note: r.note || '',
    by: r.decided_by || '',
    at: String(r.decided_at || r.created_at || r.work_date).slice(0, 10),
  }));

  const logs = (fieldLogs || []).map((l) => ({
    at: parseKstHm(l.created_at) ? `${String(l.created_at).slice(0, 10)} ${parseKstHm(l.created_at)}` : today,
    by: l.actor_name || '관리자',
    msg: l.message || '',
  }));

  const manualAdjustments = (fieldManualAdjustments || []).map((ma) => ({
    id: ma.id,
    empId: empByKey.get(normalizeEmpNoKey(ma.emp_no)) || String(ma.emp_no).trim(),
    roundStart: String(ma.round_start || '').slice(0, 10),
    roundNo: Number(ma.round_no || 1),
    hours: Number(ma.hours || 0),
    reason: ma.reason || '',
    by: ma.created_by || '관리자',
    at: String(ma.created_at || today).slice(0, 10),
  }));

  const payload = {
    today,
    selectedMonth,
    loadedMonths: monthsToFetch,
    pendingMonths,
    partial: pendingMonths.length > 0,
    teams: FIELD_TEAMS,
    projects,
    members,
    rounds,
    periodSchedules,
    dayOverrides,
    gwLeaves,
    caps,
    adjRequests,
    manualAdjustments,
    accrualReviews,
    appeals,
    baseHolidays,
    customHolidays,
    memos,
    teamDays,
    notices,
    logs,
    settings,
    missingFieldTables: Array.from(missingSet),
    migrationSql: missingSet.size > 0 ? getFieldAttendanceMigrationSql() : '',
  };

  payloadCache.set(cacheKey, {
    payload,
    expiresAt: Date.now() + PAYLOAD_CACHE_TTL_MS,
  });

  return payload;
}

async function appendFieldLog(supabase, actorName, message) {
  try {
    await supabase.from('sa_field_logs').insert({ actor_name: actorName || '관리자', message });
  } catch {
    // ignore if sa_field_logs not yet migrated
  }
}

export async function executeFieldAttendanceAction(session, body) {
  invalidateFieldAttendanceCache();
  return runFieldAttendanceAction(session, body);
}

async function runFieldAttendanceAction(session, body) {
  const supabase = getAdminClient();
  const action = String(body?.action || '').trim();
  const p = body?.payload || {};
  const actorName = session?.name || '관리자';

  let approvalMode = 'leader';
  let existingAdj = null;
  if (action === 'save_adj_request') {
    const [{ data: settingsRows }, { data: existingRows }] = await Promise.all([
      supabase.from('sa_field_settings').select('approval_mode').eq('key', 'default').limit(1),
      p.id
        ? supabase.from('sa_field_adj_requests').select('id, emp_no, status').eq('id', p.id).limit(1)
        : Promise.resolve({ data: null }),
    ]);
    if (settingsRows?.[0]?.approval_mode) approvalMode = settingsRows[0].approval_mode;
    existingAdj = existingRows?.[0] || null;
  }

  const permError = getFieldActionPermissionError(session, action, p, { approvalMode, existingAdj });
  if (permError) {
    const err = new Error(permError);
    err.status = 403;
    throw err;
  }

  const runFieldOp = async (tableName, fn) => {
    try {
      const result = await fn();
      if (result?.error) {
        if (isMissingTableError(result.error)) {
          return { ok: false, missingTable: tableName };
        }
        throw result.error;
      }
      return { ok: true, data: result?.data || null };
    } catch (err) {
      if (isMissingTableError(err)) {
        return { ok: false, missingTable: tableName };
      }
      throw err;
    }
  };

  if (action === 'save_override') {
    await saveScheduleOverride({
      empNo: p.empNo,
      workDate: p.workDate,
      scheduleStart: p.inTime,
      scheduleEnd: p.outTime,
      allowOvertime: true,
      note: p.reason || '단기 일정 변경',
      userId: session.userId,
      removed: false,
    });
    clearAttendanceCache();
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} ${p.workDate} 단기 근무시간 변경 (${p.inTime}~${p.outTime})`);
    return { success: true };
  }

  if (action === 'delete_override') {
    await deleteScheduleOverride({ empNo: p.empNo, workDate: p.workDate });
    clearAttendanceCache();
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} ${p.workDate} 단기 예외 해제`);
    return { success: true };
  }

  if (action === 'submit_appeal') {
    const outTime = String(p.outTime || '19:00').slice(0, 5);
    const inTimeRef = p.inTime ? String(p.inTime).slice(0, 5) : '';
    const isOvernightOut = Boolean(inTimeRef && toMinutes(outTime) <= toMinutes(inTimeRef));
    const checkDate = isOvernightOut ? addDays(p.workDate, 1) : p.workDate;
    const notePayload = JSON.stringify({
      inTime: p.inTime,
      outTime,
      origOutTime: p.origOutTime || '',
      kind: p.kind || (p.origOutTime ? 'checkout' : 'missing'),
      evidence: p.evidence || '팀장 확인',
      reason: p.reason || (p.origOutTime ? '퇴근시간 보정 요청' : '출퇴근 누락 소명'),
    });
    const checkTime = `${checkDate}T${outTime}:00+09:00`;
    await saveManualCheckin({
      empNo: p.empNo,
      checkType: '수정요청-퇴근',
      checkTime,
      workDate: p.workDate,
      note: notePayload,
    });
    clearAttendanceCache();
    await appendFieldLog(
      supabase,
      actorName,
      p.origOutTime
        ? `${p.empName || p.empNo} ${p.workDate} 퇴근 보정 요청 (${p.origOutTime}→${outTime})`
        : `${p.empName || p.empNo} ${p.workDate} 누락 소명 제출`
    );
    return { success: true };
  }

  if (action === 'decide_appeal') {
    const manualId = Number(p.manualId);
    if (!manualId) throw new Error('소명 ID가 올바르지 않습니다.');
    if (p.decision === 'approved') {
      const outTime = String(p.outTime || '19:00').slice(0, 5);
      const inTimeRef = p.inTime ? String(p.inTime).slice(0, 5) : '';
      const outDate = inTimeRef && toMinutes(outTime) <= toMinutes(inTimeRef) ? addDays(p.workDate, 1) : p.workDate;
      await saveAttendanceCorrection({
        empNo: p.empNo,
        workDate: p.workDate,
        correctedOutTime: `${outDate}T${outTime}:00+09:00`,
        reason: `MANUAL_CHECKIN:${manualId}:${p.reason || '퇴근 보정 승인'}`,
        userId: session.userId,
      });
      if (p.inTime) {
        const { data: dayLogs } = await supabase
          .from('sa_attendance')
          .select('id')
          .eq('emp_no', p.empNo)
          .gte('log_time', `${p.workDate}T00:00:00+09:00`)
          .lte('log_time', `${p.workDate}T23:59:59+09:00`)
          .limit(1);
        if (!dayLogs || dayLogs.length === 0) {
          await saveManualCheckin({
            empNo: p.empNo,
            checkType: '수정요청-출근',
            checkTime: `${p.workDate}T${String(p.inTime).slice(0, 5)}:00+09:00`,
            workDate: p.workDate,
            note: p.reason || '소명 출근 보정',
            adminDecision: 'approved',
            decidedBy: session.userId,
          });
        }
      }
    }
    await decideManualCheckin({ id: manualId, decision: p.decision, userId: session.userId });
    clearAttendanceCache();
    await appendFieldLog(supabase, actorName, `${p.workDate} 퇴근 보정·소명 ${p.decision === 'approved' ? '승인' : '반려'}`);
    return { success: true };
  }

  if (action === 'save_round') {
    const roundNo = Number(p.roundNo || 1);
    const origStart = p.origStart ? String(p.origStart).slice(0, 10) : '';
    const res = await runFieldOp('sa_field_rounds', async () => {
      if (origStart && origStart !== p.startDate) {
        const existing = await supabase
          .from('sa_field_rounds')
          .select('id')
          .eq('emp_no', p.empNo)
          .eq('start_date', origStart)
          .maybeSingle();
        if (existing?.data?.id) {
          return supabase
            .from('sa_field_rounds')
            .update({
              round_no: roundNo,
              start_date: p.startDate,
              end_date: p.endDate,
              is_auto: false,
              edited_by: actorName,
              updated_at: new Date().toISOString(),
            })
            .eq('id', existing.data.id)
            .select();
        }
      }
      return supabase
        .from('sa_field_rounds')
        .upsert(
          {
            emp_no: p.empNo,
            round_no: roundNo,
            start_date: p.startDate,
            end_date: p.endDate,
            is_auto: false,
            edited_by: actorName,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'emp_no,start_date' }
        )
        .select();
    });
    if (p.isActiveRound !== false) {
      await saveEmployeeOvertimeRound({
        empNo: p.empNo,
        roundName: `${roundNo}차`,
        startDate: p.startDate,
        endDate: p.endDate,
      });
    }
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} ${roundNo}차 기간 저장 (${p.startDate}~${p.endDate})`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'delete_round') {
    const roundNo = Number(p.roundNo);
    const startDate = p.startDate ? String(p.startDate).slice(0, 10) : '';
    const res = await runFieldOp('sa_field_rounds', () => {
      let q = supabase.from('sa_field_rounds').delete().eq('emp_no', p.empNo);
      if (startDate) q = q.eq('start_date', startDate);
      else q = q.eq('round_no', roundNo);
      return q;
    });
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} 예약 ${roundNo}차 취소`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'bulk_reserve_rounds') {
    const items = Array.isArray(p.items) ? p.items : [];
    const rows = items.map((it) => ({
      emp_no: it.empNo,
      round_no: Number(it.roundNo),
      start_date: it.startDate,
      end_date: it.endDate,
      is_auto: false,
      edited_by: actorName,
      updated_at: new Date().toISOString(),
    }));
    const res = await runFieldOp('sa_field_rounds', () =>
      supabase.from('sa_field_rounds').upsert(rows, { onConflict: 'emp_no,start_date' }).select()
    );
    await appendFieldLog(supabase, actorName, `${items.length}명 다음 차수 일괄 예약`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'bulk_reset_rounds') {
    const empNos = Array.from(
      new Set((Array.isArray(p.empNos) ? p.empNos : []).map((x) => String(x).trim()).filter(Boolean))
    );
    const startDate = String(p.startDate || '2027-01-01').slice(0, 10);
    const endDate = String(p.endDate || '2027-03-31').slice(0, 10);
    const roundNo = Number(p.roundNo || 1);
    if (!empNos.length) throw new Error('대상 인원을 선택해 주세요.');

    const res = await runFieldOp('sa_field_rounds', async () => {
      const { data: existingRows, error: fetchErr } = await supabase
        .from('sa_field_rounds')
        .select('id, emp_no, round_no, start_date, end_date')
        .in('emp_no', empNos);
      if (fetchErr) return { error: fetchErr };

      const prevEnd = addDays(startDate, -1);
      const toCap = (existingRows || []).filter(
        (r) => String(r.start_date).slice(0, 10) < startDate && String(r.end_date).slice(0, 10) >= startDate
      );
      for (const row of toCap) {
        const { error: capErr } = await supabase
          .from('sa_field_rounds')
          .update({ end_date: prevEnd, edited_by: actorName, updated_at: new Date().toISOString() })
          .eq('id', row.id);
        if (capErr) return { error: capErr };
      }

      const toDropIds = (existingRows || [])
        .filter((r) => String(r.start_date).slice(0, 10) >= startDate)
        .map((r) => r.id);
      if (toDropIds.length) {
        const { error: delErr } = await supabase.from('sa_field_rounds').delete().in('id', toDropIds);
        if (delErr) return { error: delErr };
      }

      const rows = empNos.map((empNo) => ({
        emp_no: empNo,
        round_no: roundNo,
        start_date: startDate,
        end_date: endDate,
        is_auto: false,
        edited_by: actorName,
        updated_at: new Date().toISOString(),
      }));
      return supabase.from('sa_field_rounds').upsert(rows, { onConflict: 'emp_no,start_date' }).select();
    });
    await appendFieldLog(supabase, actorName, `${empNos.length}명 ${startDate} 기준 ${roundNo}차 일괄 예약 (${startDate}~${endDate})`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_manual_adj') {
    const hours = Math.round(Number(p.hours) * 10) / 10;
    if (!Number.isFinite(hours) || hours === 0) throw new Error('수동 보정 시간을 0이 아닌 0.5시간 단위로 입력해 주세요.');
    const id = p.id || `ma_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const roundStart = String(p.roundStart || '').slice(0, 10);
    if (!roundStart) throw new Error('대상 차수 시작일이 필요합니다.');
    const res = await runFieldOp('sa_field_manual_adjustments', () =>
      supabase
        .from('sa_field_manual_adjustments')
        .insert({
          id,
          emp_no: p.empNo,
          round_start: roundStart,
          round_no: Number(p.roundNo || 1),
          hours,
          reason: String(p.reason || '').trim() || '잔여 조정 수동보정',
          created_by: actorName,
        })
        .select()
    );
    await appendFieldLog(
      supabase,
      actorName,
      `${p.empName || p.empNo} ${p.roundNo || 1}차(${roundStart}) 수동보정 (${hours >= 0 ? '+' : ''}${hours}h · ${p.reason || '수동보정'})`
    );
    return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'delete_manual_adj') {
    const id = String(p.id || '').trim();
    if (!id) throw new Error('삭제할 수동보정 ID가 없습니다.');
    const res = await runFieldOp('sa_field_manual_adjustments', () =>
      supabase.from('sa_field_manual_adjustments').delete().eq('id', id)
    );
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} 수동보정 삭제 (${Number(p.hours) >= 0 ? '+' : ''}${p.hours}h)`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_adj_request') {
    const id = p.id || `ar_${Date.now()}`;
    const storedReason = formatAdjReasonWithRange(p.reason || '', p.timeRange || '');
    const res = await runFieldOp('sa_field_adj_requests', () =>
      supabase
        .from('sa_field_adj_requests')
        .upsert(
          {
            id,
            emp_no: p.empNo,
            work_date: p.workDate,
            slot: p.slot || 'pm',
            hours: Number(p.hours),
            reason: storedReason,
            status: p.status || 'pending',
            cancel_reason: p.cancelReason || null,
            cancel_at: p.cancelAt || null,
            decided_by: p.by || null,
            decided_at: p.status === 'approved' || p.status === 'rejected' ? new Date().toISOString() : null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        )
        .select()
    );
    await appendFieldLog(
      supabase,
      actorName,
      `${p.empName || p.empNo} ${p.workDate} 근무조정 (-${p.hours}h${p.timeRange ? ` · ${p.timeRange}` : ''}) ${p.status}`
    );
    return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'bulk_approve_adj') {
    const ids = Array.isArray(p.ids) ? p.ids : [];
    const cancelIds = Array.isArray(p.cancelIds) ? p.cancelIds : [];
    let res = { ok: true };
    if (ids.length) {
      res = await runFieldOp('sa_field_adj_requests', () =>
        supabase
          .from('sa_field_adj_requests')
          .update({ status: 'approved', decided_by: actorName, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .in('id', ids)
      );
    }
    if (cancelIds.length) {
      const r2 = await runFieldOp('sa_field_adj_requests', () =>
        supabase
          .from('sa_field_adj_requests')
          .update({ status: 'cancelled', decided_by: actorName, decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .in('id', cancelIds)
      );
      if (!r2.ok) res = r2;
    }
    await appendFieldLog(supabase, actorName, `대기 근무조정·취소 일괄 승인 (${ids.length + cancelIds.length}건)`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_memo') {
    const res = p.memo
      ? await runFieldOp('sa_field_memos', () =>
          supabase
            .from('sa_field_memos')
            .upsert(
              { emp_no: p.empNo, work_date: p.workDate, memo: p.memo, updated_by: actorName, updated_at: new Date().toISOString() },
              { onConflict: 'emp_no,work_date' }
            )
            .select()
        )
      : await runFieldOp('sa_field_memos', () =>
          supabase.from('sa_field_memos').delete().eq('emp_no', p.empNo).eq('work_date', p.workDate)
        );
    await appendFieldLog(supabase, actorName, `${p.empName || p.empNo} ${p.workDate} 메모 ${p.memo ? '저장' : '삭제'}`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_team_day') {
    const teamName = normalizeTeamKey(p.teamId);
    const hasData = Boolean(String(p.sch || '').trim() || String(p.note || '').trim());
    const res = hasData
      ? await runFieldOp('sa_field_team_days', () =>
          supabase
            .from('sa_field_team_days')
            .upsert(
              {
                team_name: teamName,
                work_date: p.workDate,
                schedule_text: p.sch || '',
                note: p.note || '',
                updated_by: actorName,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'team_name,work_date' }
            )
            .select()
        )
      : await runFieldOp('sa_field_team_days', () =>
          supabase.from('sa_field_team_days').delete().eq('team_name', teamName).eq('work_date', p.workDate)
        );
    await appendFieldLog(supabase, actorName, `${teamName} ${p.workDate} 팀 일정 ${hasData ? '저장' : '삭제'}`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_notice') {
    const id = p.id || `nt_${Date.now()}`;
    const res = await runFieldOp('sa_field_notices', () =>
      supabase
        .from('sa_field_notices')
        .upsert(
          {
            id,
            team_name: p.teamId === 'all' ? 'all' : normalizeTeamKey(p.teamId),
            pinned: Boolean(p.pinned),
            title: p.title,
            content: p.content,
            author_emp_no: session.empNo || '',
            author_name: actorName,
            author_role: session.rank || (session.isAdmin ? '관리자' : '팀장'),
            created_at: p.createdAt || getKstDateKey(),
            updated_at: p.id ? getKstDateKey() : null,
          },
          { onConflict: 'id' }
        )
        .select()
    );
    await appendFieldLog(supabase, actorName, `공지 ${p.id ? '수정' : '등록'}: ${p.title}`);
    return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'delete_notice') {
    const res = await runFieldOp('sa_field_notices', () => supabase.from('sa_field_notices').delete().eq('id', p.id));
    await appendFieldLog(supabase, actorName, `공지 삭제: ${p.title || p.id}`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_period_schedule') {
    const id = p.id || `ps_${Date.now()}`;
    const res = await runFieldOp('sa_field_period_schedules', () =>
      supabase
        .from('sa_field_period_schedules')
        .insert({
          id,
          target_type: p.targetType,
          target_id: p.targetId,
          start_date: p.start,
          end_date: p.end || null,
          in_time: p.inTime,
          out_time: p.outTime,
          weekdays_only: p.weekdaysOnly !== false,
          reason: p.reason || '',
          created_by: session.userId,
        })
        .select()
    );
    await appendFieldLog(supabase, actorName, `기간 근무일정 등록 (${p.inTime}~${p.outTime})`);
    return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'delete_period_schedule') {
    const res = await runFieldOp('sa_field_period_schedules', () =>
      supabase.from('sa_field_period_schedules').delete().eq('id', p.id)
    );
    await appendFieldLog(supabase, actorName, '기간 근무일정 삭제');
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'add_project' || action === 'toggle_project' || action === 'delete_project') {
    if (action === 'add_project') {
      const id = `pj_${Date.now()}`;
      const res = await runFieldOp('sa_field_projects', () =>
        supabase.from('sa_field_projects').insert({ id, name: p.name, color: p.color || '#5B88D6', is_active: true }).select()
      );
      await appendFieldLog(supabase, actorName, `프로젝트 추가: ${p.name}`);
      return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
    }
    if (action === 'delete_project') {
      if (!p.id) return { success: false, error: '프로젝트 ID가 필요합니다.' };
      await runFieldOp('sa_field_member_assignments', () =>
        supabase
          .from('sa_field_member_assignments')
          .update({ project_id: null, updated_at: new Date().toISOString() })
          .eq('project_id', p.id)
      );
      const res = await runFieldOp('sa_field_projects', () =>
        supabase.from('sa_field_projects').delete().eq('id', p.id)
      );
      await appendFieldLog(supabase, actorName, `프로젝트 삭제: ${p.name || p.id}`);
      return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
    }
    const res = await runFieldOp('sa_field_projects', () =>
      supabase.from('sa_field_projects').update({ is_active: Boolean(p.active), updated_at: new Date().toISOString() }).eq('id', p.id)
    );
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_custom_holiday') {
    const res = await runFieldOp('sa_field_custom_holidays', () =>
      supabase
        .from('sa_field_custom_holidays')
        .upsert({ holiday_date: p.date, name: p.name, created_by: actorName }, { onConflict: 'holiday_date' })
        .select()
    );
    await appendFieldLog(supabase, actorName, `회사 휴무일 추가: ${p.date} (${p.name})`);
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'delete_custom_holiday') {
    const res = await runFieldOp('sa_field_custom_holidays', () =>
      supabase.from('sa_field_custom_holidays').delete().eq('holiday_date', p.date)
    );
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'decide_accrual') {
    const empNo = String(p.empNo || '').trim();
    const workDate = String(p.workDate || '').slice(0, 10);
    const status = String(p.status || 'approved');
    if (!empNo || !workDate) throw new Error('대상 직원과 날짜가 필요합니다.');
    if (status === 'pending') {
      const res = await runFieldOp('sa_field_accrual_reviews', () =>
        supabase.from('sa_field_accrual_reviews').delete().eq('emp_no', empNo).eq('work_date', workDate)
      );
      await appendFieldLog(supabase, actorName, `${p.empName || empNo} ${workDate} 조정 발생 승인 대기 초기화`);
      return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
    }
    if (status !== 'approved' && status !== 'rejected') {
      throw new Error('올바르지 않은 승인 상태입니다.');
    }
    const projectedHours = Math.round(Number(p.projectedHours || 0) * 10) / 10;
    const approvedHours =
      status === 'approved'
        ? clampApprovedAccrualHours(projectedHours, p.approvedHours)
        : 0;
    const id = p.id || `ac_${empNo}_${workDate}`;
    const res = await runFieldOp('sa_field_accrual_reviews', () =>
      supabase
        .from('sa_field_accrual_reviews')
        .upsert(
          {
            id,
            emp_no: empNo,
            work_date: workDate,
            projected_hours: projectedHours,
            approved_hours: approvedHours,
            checkout_time: p.checkoutTime || null,
            schedule_end: p.scheduleEnd || null,
            status,
            note: String(p.note || '').trim(),
            decided_by: actorName,
            decided_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'emp_no,work_date' }
        )
        .select()
    );
    await appendFieldLog(
      supabase,
      actorName,
      `${p.empName || empNo} ${workDate} 조정 발생 ${
        status === 'approved'
          ? `+${approvedHours}h 승인${approvedHours < projectedHours ? ` (예상 +${projectedHours}h)` : ''}`
          : '반려'
      }`
    );
    return { success: true, id, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'bulk_decide_accrual') {
    const items = Array.isArray(p.items) ? p.items : [];
    const status = p.status === 'rejected' ? 'rejected' : 'approved';
    if (!items.length) return { success: true };
    const nowIso = new Date().toISOString();
    const rows = items.map((it) => {
      const projected = Math.round(Number(it.projectedHours || 0) * 10) / 10;
      return {
        id: it.id || `ac_${it.empNo}_${it.workDate}`,
        emp_no: String(it.empNo).trim(),
        work_date: String(it.workDate).slice(0, 10),
        projected_hours: projected,
        approved_hours: status === 'approved' ? clampApprovedAccrualHours(projected, it.approvedHours) : 0,
        checkout_time: it.checkoutTime || null,
        schedule_end: it.scheduleEnd || null,
        status,
        note: String(it.note || '').trim(),
        decided_by: actorName,
        decided_at: nowIso,
        updated_at: nowIso,
      };
    });
    const res = await runFieldOp('sa_field_accrual_reviews', () =>
      supabase.from('sa_field_accrual_reviews').upsert(rows, { onConflict: 'emp_no,work_date' }).select()
    );
    await appendFieldLog(
      supabase,
      actorName,
      `발생 조정 ${rows.length}건 일괄 ${status === 'approved' ? '승인' : '반려'}`
    );
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'move_members') {
    const moves = Array.isArray(p.moves) ? p.moves : [];
    const carryOver = Boolean(p.carryOver);
    const todayStr = getKstDateKey();
    const rows = moves.map((mv) => ({
      emp_no: mv.empNo,
      team_name: normalizeTeamKey(mv.teamId),
      project_id: mv.projectId || null,
      emp_type: mv.empType || '정규직',
      join_date: mv.joinDate || null,
      leave_date: mv.leaveDate || null,
      from_date: mv.from,
      to_date: mv.to || null,
      carry_over: Boolean(mv.carryOver ?? carryOver),
      created_by: session.userId,
    }));
    const res = await runFieldOp('sa_field_member_assignments', async () => {
      for (const mv of moves) {
        await supabase
          .from('sa_field_member_assignments')
          .delete()
          .eq('emp_no', mv.empNo)
          .eq('from_date', mv.from);
        await supabase
          .from('sa_field_member_assignments')
          .update({ to_date: addDays(mv.from, -1), updated_at: new Date().toISOString() })
          .eq('emp_no', mv.empNo)
          .is('to_date', null)
          .lt('from_date', mv.from);
      }
      return supabase.from('sa_field_member_assignments').insert(rows).select();
    });

    for (const mv of moves) {
      const mvCarryOver = Boolean(mv.carryOver ?? carryOver);
      if (!mvCarryOver && mv.activeRound && mv.activeRound.start < mv.from && mv.from <= mv.activeRound.end) {
        const cappedEnd = addDays(mv.from, -1);
        const newEnd = mv.newRoundEnd || mv.activeRound.end;
        const nextNo = Number(mv.newRoundNo || Number(mv.activeRound.no || 1) + 1);
        await runFieldOp('sa_field_rounds', () =>
          supabase
            .from('sa_field_rounds')
            .upsert(
              [
                {
                  emp_no: mv.empNo,
                  round_no: Number(mv.activeRound.no || 1),
                  start_date: mv.activeRound.start,
                  end_date: cappedEnd,
                  is_auto: false,
                  edited_by: actorName,
                  updated_at: new Date().toISOString(),
                },
                {
                  emp_no: mv.empNo,
                  round_no: nextNo,
                  start_date: mv.from,
                  end_date: newEnd,
                  is_auto: false,
                  edited_by: actorName,
                  updated_at: new Date().toISOString(),
                },
              ],
              { onConflict: 'emp_no,start_date' }
            )
            .select()
        );
        if (mv.from <= todayStr) {
          await saveEmployeeOvertimeRound({
            empNo: mv.empNo,
            roundName: `${nextNo}차`,
            startDate: mv.from,
            endDate: newEnd,
          });
        }
      } else if (mvCarryOver && Number(mv.carryOverBalance || 0) !== 0 && mv.targetRoundStart) {
        const bal = Math.round(Number(mv.carryOverBalance) * 10) / 10;
        await runFieldOp('sa_field_manual_adjustments', () =>
          supabase
            .from('sa_field_manual_adjustments')
            .insert({
              id: `ma_tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              emp_no: mv.empNo,
              round_start: mv.targetRoundStart,
              round_no: Number(mv.targetRoundNo || 1),
              hours: bal,
              reason: '부서·프로젝트 이동 이관',
              created_by: actorName,
            })
            .select()
        );
      }
    }

    await appendFieldLog(
      supabase,
      actorName,
      `${moves.length}명 팀·프로젝트 구간 이동 (${carryOver ? '기존 조정시간 이관' : '새 차수로 시작'})`
    );
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  if (action === 'save_settings') {
    const res = await runFieldOp('sa_field_settings', () =>
      supabase
        .from('sa_field_settings')
        .upsert(
          {
            key: 'default',
            ot_break_rule: p.otBreakRule || 'none',
            approval_mode: p.approvalMode || 'leader',
            accrual_approval_mode: p.accrualApprovalMode || 'leader',
            accrual_approval_start_date: p.accrualApprovalStartDate || '2026-12-21',
            warn_days: Number(p.warnDays || 20),
            hi_hours: Number(p.hiHours || 20),
            default_round_months: Number(p.defaultRoundMonths || 3),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'key' }
        )
        .select()
    );
    return { success: true, fallbackLocal: !res.ok, missingTable: res.missingTable };
  }

  throw new Error(`지원하지 않는 작업입니다: ${action}`);
}
