'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Clock, RefreshCw, Sliders, Smartphone, Monitor, Users } from 'lucide-react';
import EmployeeAdminShell from '../employees/EmployeeAdminShell';
import './field-attendance.css';
import {
  accrualItemsForLead,
  addDays,
  addMonths,
  clampApprovedAccrualHours,
  curRound,
  expiringForLead,
  fh,
  isActiveOn,
  nextRound,
  normalizeTeamKey,
  resolveActorDefaultTeamId,
  roundStatsForMember,
  segAt,
  sortedRounds,
} from '@/lib/fieldAttendanceEngine';
import { normalizeEmpNoKey } from '@/lib/dashboardUtils';
import { isExecutivePosition, isLeaderPosition } from '@/lib/roleUtils';
import {
  MyAttendanceView,
  TeamAttendanceView,
  OvertimeView,
  AdminManageView,
} from '@/components/field-attendance/FieldSubViews';
import {
  DayDetailModal,
  CancelAdjModal,
  PeriodScheduleModal,
  RoundManageModal,
  BulkRoundModal,
  NewYearResetModal,
  MoveMemberModal,
  NoticeFormModal,
  NoticeDetailModal,
  TeamDayModal,
  MigrationSqlModal,
} from '@/components/field-attendance/FieldModals';

const OVERLAY_STORAGE_KEY = 'hecto-field-attendance-local-overlay-v1';
const SESSION_CACHE_KEY = 'hecto-field-attendance-cache-v2';
const SESSION_CACHE_TTL_MS = 3 * 60 * 1000;

function readSessionCache(monthKey) {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.expiresAt < Date.now()) return null;
    if (!parsed.data?.loadedMonths?.includes(monthKey)) return null;
    const curEmpNo = localStorage.getItem('user-emp-no') || '';
    if (curEmpNo && parsed.data?.sessionUser?.empNo && normalizeEmpNoKey(curEmpNo) !== normalizeEmpNoKey(parsed.data.sessionUser.empNo)) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeSessionCache(data) {
  if (typeof window === 'undefined' || !data) return;
  try {
    sessionStorage.setItem(
      SESSION_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), expiresAt: Date.now() + SESSION_CACHE_TTL_MS, data })
    );
  } catch {
    // ignore storage quota errors
  }
}

function clearSessionCache() {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SESSION_CACHE_KEY);
  } catch {
    // ignore
  }
}

function mergeEmpDateDict(prevDict = {}, nextDict = {}) {
  const out = { ...prevDict };
  Object.entries(nextDict || {}).forEach(([empId, dateMap]) => {
    out[empId] = { ...(out[empId] || {}), ...(dateMap || {}) };
  });
  return out;
}

function mergeServerPayloads(prev, incoming) {
  if (!prev) return incoming;
  const loadedMonths = Array.from(
    new Set([...(prev.loadedMonths || []), ...(incoming.loadedMonths || [])])
  ).sort();

  const appealMap = new Map((prev.appeals || []).map((a) => [a.id, a]));
  (incoming.appeals || []).forEach((a) => appealMap.set(a.id, a));

  const adjRequests = [...(incoming.adjRequests || prev.adjRequests || [])];
  if (Array.isArray(incoming.overrideDeductions) && incoming.overrideDeductions.length) {
    const activeKeys = new Set(
      adjRequests
        .filter((a) => a.status !== 'cancelled' && a.status !== 'rejected')
        .map((a) => `${a.empId}_${a.date}`)
    );
    const idSet = new Set(adjRequests.map((a) => a.id));
    incoming.overrideDeductions.forEach((od) => {
      if (!idSet.has(od.id) && !activeKeys.has(`${od.empId}_${od.date}`)) {
        adjRequests.push(od);
        idSet.add(od.id);
      }
    });
  }

  return {
    ...prev,
    ...(incoming.isRestPatch ? {} : incoming),
    loadedMonths,
    pendingMonths: incoming.isRestPatch
      ? (prev.pendingMonths || []).filter((m) => !loadedMonths.includes(m))
      : incoming.pendingMonths || [],
    caps: mergeEmpDateDict(prev.caps, incoming.caps),
    gwLeaves: mergeEmpDateDict(prev.gwLeaves, incoming.gwLeaves),
    dayOverrides: mergeEmpDateDict(prev.dayOverrides, incoming.dayOverrides),
    appeals: Array.from(appealMap.values()),
    adjRequests,
  };
}

function readOverlay() {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(OVERLAY_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function writeOverlay(next) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(OVERLAY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

function mergeOverlay(serverDb) {
  if (!serverDb) return null;
  const missing = new Set(serverDb.missingFieldTables || []);
  if (missing.size === 0) return serverDb;

  const ov = readOverlay();
  const next = { ...serverDb };

  if (missing.has('sa_field_adj_requests') && Array.isArray(ov.adjRequests)) {
    const map = new Map((serverDb.adjRequests || []).map((a) => [a.id, a]));
    ov.adjRequests.forEach((a) => map.set(a.id, a));
    next.adjRequests = Array.from(map.values());
  }
  if (missing.has('sa_field_memos') && ov.memos) {
    const merged = { ...(serverDb.memos || {}) };
    Object.entries(ov.memos).forEach(([empId, dates]) => {
      merged[empId] = { ...(merged[empId] || {}), ...dates };
    });
    next.memos = merged;
  }
  if (missing.has('sa_field_team_days') && ov.teamDays) {
    const merged = { ...(serverDb.teamDays || {}) };
    Object.entries(ov.teamDays).forEach(([tId, dates]) => {
      merged[tId] = { ...(merged[tId] || {}), ...dates };
    });
    next.teamDays = merged;
  }
  if (missing.has('sa_field_notices') && Array.isArray(ov.notices)) {
    const deleted = new Set(ov.deletedNoticeIds || []);
    const map = new Map((serverDb.notices || []).filter((n) => !deleted.has(n.id)).map((n) => [n.id, n]));
    ov.notices.forEach((n) => {
      if (!deleted.has(n.id)) map.set(n.id, n);
    });
    next.notices = Array.from(map.values());
  }
  if (missing.has('sa_field_period_schedules') && Array.isArray(ov.periodSchedules)) {
    const deleted = new Set(ov.deletedPeriodIds || []);
    const map = new Map((serverDb.periodSchedules || []).filter((p) => !deleted.has(p.id)).map((p) => [p.id, p]));
    ov.periodSchedules.forEach((p) => {
      if (!deleted.has(p.id)) map.set(p.id, p);
    });
    next.periodSchedules = Array.from(map.values());
  }
  if (missing.has('sa_field_rounds') && ov.rounds) {
    const merged = { ...(serverDb.rounds || {}) };
    Object.entries(ov.rounds).forEach(([empId, list]) => {
      merged[empId] = list;
    });
    next.rounds = merged;
  }
  if (missing.has('sa_field_manual_adjustments') && Array.isArray(ov.manualAdjustments)) {
    const deleted = new Set(ov.deletedManualAdjIds || []);
    const map = new Map((serverDb.manualAdjustments || []).filter((m) => !deleted.has(m.id)).map((m) => [m.id, m]));
    ov.manualAdjustments.forEach((m) => {
      if (!deleted.has(m.id)) map.set(m.id, m);
    });
    next.manualAdjustments = Array.from(map.values());
  }
  if (missing.has('sa_field_accrual_reviews') && Array.isArray(ov.accrualReviews)) {
    const deleted = new Set(ov.deletedAccrualKeys || []);
    const map = new Map(
      (serverDb.accrualReviews || [])
        .filter((r) => !deleted.has(`${r.empId}|${r.date}`))
        .map((r) => [`${r.empId}|${r.date}`, r])
    );
    ov.accrualReviews.forEach((r) => {
      if (!deleted.has(`${r.empId}|${r.date}`)) map.set(`${r.empId}|${r.date}`, r);
    });
    next.accrualReviews = Array.from(map.values());
  }
  if (missing.has('sa_field_projects') && (Array.isArray(ov.projects) || Array.isArray(ov.deletedProjectIds))) {
    const deleted = new Set(ov.deletedProjectIds || []);
    const map = new Map((serverDb.projects || []).filter((p) => !deleted.has(p.id)).map((p) => [p.id, p]));
    (ov.projects || []).forEach((p) => {
      if (!deleted.has(p.id)) map.set(p.id, p);
    });
    next.projects = Array.from(map.values());
  }
  if (missing.has('sa_field_custom_holidays') && ov.customHolidays) {
    next.customHolidays = { ...(serverDb.customHolidays || {}), ...ov.customHolidays };
  }
  if (missing.has('sa_field_settings') && ov.settings) {
    next.settings = { ...(serverDb.settings || {}), ...ov.settings };
  }
  if (missing.has('sa_field_member_assignments') && ov.assigns) {
    next.members = (serverDb.members || []).map((m) => (ov.assigns[m.id] ? { ...m, assign: ov.assigns[m.id] } : m));
  }

  return next;
}

export default function FieldAttendanceAdminPage() {
  const [db, setDb] = useState(null);
  const [sessionUser, setSessionUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [hydratingHistory, setHydratingHistory] = useState(false);
  const [error, setError] = useState('');

  const [ym, setYm] = useState(() => {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return [kst.getUTCFullYear(), kst.getUTCMonth() + 1];
  });
  const [tab, setTab] = useState('my');
  const [actorId, setActorId] = useState('__admin__');
  const [activeTeamId, setActiveTeamId] = useState('');
  const [teamMode, setTeamMode] = useState('day');
  const [memoOpen, setMemoOpen] = useState(false);
  const [memoTab, setMemoTab] = useState('all');
  const [noticeAll, setNoticeAll] = useState(false);
  const [otTeam, setOtTeam] = useState('all');
  const [adminTab, setAdminTab] = useState('board');
  const [selIds, setSelIds] = useState([]);

  const [mobilePreview, setMobilePreview] = useState(false);
  const [windowMobile, setWindowMobile] = useState(false);
  const [mobPolicyOpen, setMobPolicyOpen] = useState(false);
  const [mobNoticeOpen, setMobNoticeOpen] = useState(false);

  const [modal, setModal] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [hoverTip, setHoverTip] = useState({ visible: false, text: '', x: 0, y: 0 });
  const shellRef = useRef(null);
  const rawServerRef = useRef(null);
  const fetchSeqRef = useRef(0);
  const actorIdRef = useRef('__admin__');
  const manualTeamRef = useRef(false);

  const handleChangeTeam = useCallback((nextTeamId) => {
    manualTeamRef.current = true;
    setActiveTeamId(nextTeamId);
  }, []);

  const notify = useCallback((msg) => {
    const id = `${Date.now()}_${Math.random()}`;
    setToasts((prev) => [...prev, { id, msg }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
  }, []);

  useEffect(() => {
    const check = () => setWindowMobile(window.innerWidth <= 768);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const isMob = mobilePreview || windowMobile;

  const monthKey = `${ym[0]}-${String(ym[1]).padStart(2, '0')}`;

  const applyServerSnapshot = useCallback((snapshot) => {
    rawServerRef.current = snapshot;
    const su = snapshot?.sessionUser;
    if (su) setSessionUser(su);
    const merged = mergeOverlay(snapshot);
    setDb(merged);

    let matchedSelf = null;
    if (su && !su.isAdmin) {
      const selfKey = normalizeEmpNoKey(su.empNo);
      matchedSelf = (merged?.members || []).find((m) => normalizeEmpNoKey(m.id) === selfKey) || null;
      const resolvedActorId = matchedSelf ? matchedSelf.id : su.empNo || '__self__';
      actorIdRef.current = resolvedActorId;
      setActorId(resolvedActorId);
    }

    if (merged?.members?.length) {
      const snapToday = merged?.today || '';
      const targetActor =
        su && !su.isAdmin
          ? matchedSelf
          : actorIdRef.current !== '__admin__'
            ? (merged.members || []).find((m) => m.id === actorIdRef.current) || null
            : null;
      const preferredTeam = resolveActorDefaultTeamId({
        teams: merged.teams,
        members: merged.members,
        actor: targetActor,
        sessionUser: su,
        today: snapToday,
      });
      setActiveTeamId((cur) => {
        const curKey = cur ? normalizeTeamKey(cur) : '';
        const curValid = Boolean(curKey && (merged.teams || []).some((t) => normalizeTeamKey(t.id) === curKey));
        if (manualTeamRef.current && curValid) return curKey;
        return preferredTeam;
      });
    }
    writeSessionCache(snapshot);
  }, []);

  const fetchData = useCallback(
    async (targetMonth, { force = false, background = false } = {}) => {
      if (!force && !background && rawServerRef.current?.loadedMonths?.includes(targetMonth)) {
        return;
      }

      if (!force && !background && !rawServerRef.current) {
        const cached = readSessionCache(targetMonth);
        if (cached) {
          applyServerSnapshot(cached);
          setLoading(false);
          background = true;
        }
      }

      const seq = ++fetchSeqRef.current;
      if (!background && !rawServerRef.current) setLoading(true);
      setError('');

      try {
        const url = `/api/admin/field-attendance?month=${targetMonth}&scope=month${force ? '&refresh=1' : ''}&t=${Date.now()}`;
        const res = await fetch(url, {
          cache: 'no-store',
          credentials: 'include',
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || '데이터를 불러오지 못했습니다.');
        }
        if (seq !== fetchSeqRef.current) return;

        const baseSnapshot = force ? json : mergeServerPayloads(rawServerRef.current, json);
        applyServerSnapshot(baseSnapshot);
        setLoading(false);

        const pending = (json.pendingMonths || []).filter(
          (m) => force || !baseSnapshot.loadedMonths?.includes(m)
        );
        if (pending.length > 0) {
          setHydratingHistory(true);
          try {
            const restUrl = `/api/admin/field-attendance?month=${targetMonth}&scope=rest&months=${encodeURIComponent(
              pending.join(',')
            )}${force ? '&refresh=1' : ''}&t=${Date.now()}`;
            const restRes = await fetch(restUrl, {
              cache: 'no-store',
              credentials: 'include',
            });
            const restJson = await restRes.json();
            if (restRes.ok && restJson.success && seq === fetchSeqRef.current) {
              const combined = mergeServerPayloads(rawServerRef.current, restJson);
              applyServerSnapshot(combined);
            }
          } catch {
            // background hydration failure does not block rendered current month
          } finally {
            if (seq === fetchSeqRef.current) setHydratingHistory(false);
          }
        } else {
          setHydratingHistory(false);
        }
      } catch (err) {
        if (!background || !rawServerRef.current) {
          setError(err.message || '데이터 조회 중 오류가 발생했습니다.');
        }
      } finally {
        if (seq === fetchSeqRef.current) setLoading(false);
      }
    },
    [applyServerSnapshot]
  );

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) fetchData(monthKey);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchData, monthKey]);

  // Hover tooltip delegation
  useEffect(() => {
    const root = shellRef.current;
    if (!root) return undefined;
    const placeTip = (e, text) => {
      const x = Math.max(8, Math.min(window.innerWidth - 305, e.clientX + 14));
      const y = Math.max(8, Math.min(window.innerHeight - 120, e.clientY + 14));
      setHoverTip({ visible: true, text, x, y });
    };
    const onOver = (e) => {
      const host = e.target.closest('[data-tip]');
      const tip = host?.getAttribute('data-tip');
      if (!tip) {
        setHoverTip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      placeTip(e, tip);
    };
    const onMove = (e) => {
      const host = e.target.closest('[data-tip]');
      const tip = host?.getAttribute('data-tip');
      if (tip) placeTip(e, tip);
    };
    const onOut = (e) => {
      if (!e.relatedTarget || !e.relatedTarget.closest || !e.relatedTarget.closest('[data-tip]')) {
        setHoverTip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      }
    };
    root.addEventListener('mouseover', onOver);
    root.addEventListener('mousemove', onMove);
    root.addEventListener('mouseout', onOut);
    return () => {
      root.removeEventListener('mouseover', onOver);
      root.removeEventListener('mousemove', onMove);
      root.removeEventListener('mouseout', onOut);
    };
  }, [db, tab, teamMode, memoOpen]);

  const today = db?.today || monthKey + '-01';

  const isSessionAdmin = !!sessionUser?.isAdmin;

  const actor = useMemo(() => {
    if (!db) return null;
    if (isSessionAdmin && actorId === '__admin__') {
      const own = sessionUser?.empNo ? (db.members || []).find((m) => m.id === sessionUser.empNo) : null;
      if (own) return { ...own, role: 'admin' };
      return {
        id: sessionUser?.empNo || '__admin__',
        empNo: sessionUser?.empNo || '__admin__',
        name: sessionUser?.name || '관리자',
        rank: sessionUser?.rank || '관리자',
        empType: '관리자',
        role: 'admin',
        dept: sessionUser?.dept || activeTeamId || '사업관리 1팀',
        joinDate: '2024-01-01',
        leaveDate: null,
        baseScheduleStart: '10:00',
        baseScheduleEnd: '19:00',
        assign: [{ teamId: activeTeamId || '사업관리 1팀', projectId: '', from: '2024-01-01', to: null }],
      };
    }

    const targetKey = normalizeEmpNoKey(isSessionAdmin ? actorId : sessionUser?.empNo || actorId);
    const matched = (db.members || []).find((m) => normalizeEmpNoKey(m.id) === targetKey || m.id === actorId);
    if (matched) return matched;
    if (isSessionAdmin) return db.members?.[0] || null;

    const leadFallback =
      Boolean(sessionUser?.isLeader) ||
      isLeaderPosition(sessionUser?.position) ||
      isExecutivePosition(sessionUser?.position);
    return {
      id: sessionUser?.empNo || '__self__',
      empNo: sessionUser?.empNo || '__self__',
      name: sessionUser?.name || '직원',
      rank: sessionUser?.rank || '',
      empType: leadFallback ? '팀장' : '정규직',
      role: leadFallback ? 'lead' : 'member',
      dept: sessionUser?.dept || activeTeamId || '사업관리 1팀',
      joinDate: '2025-01-01',
      leaveDate: null,
      baseScheduleStart: '10:00',
      baseScheduleEnd: '19:00',
      assign: [{ teamId: normalizeTeamKey(sessionUser?.dept || activeTeamId || '사업관리 1팀'), projectId: '', from: '2025-01-01', to: null }],
      notInFieldTeam: true,
    };
  }, [db, actorId, sessionUser, activeTeamId, isSessionAdmin]);

  const postAction = useCallback(
    async (action, payload, localFallbackFn) => {
      const res = await fetch('/api/admin/field-attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action, payload }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '저장에 실패했습니다.');
      }
      if (json.fallbackLocal && typeof localFallbackFn === 'function') {
        const ov = readOverlay();
        localFallbackFn(ov, json);
        writeOverlay(ov);
        if (rawServerRef.current) {
          clearSessionCache();
          setDb(mergeOverlay(rawServerRef.current));
          return json;
        }
      }
      clearSessionCache();
      await fetchData(monthKey, { force: true });
      return json;
    },
    [fetchData, monthKey]
  );

  const isLead = actor ? actor.role === 'lead' || actor.role === 'admin' : false;

  const pendCount = useMemo(() => {
    if (!db) return 0;
    const base =
      (db.adjRequests || []).filter((a) => a.status === 'pending' || a.status === 'cancel_pending').length +
      (db.appeals || []).filter((a) => a.status === 'pending').length;
    if (!isLead || !actor) return base;
    return base + accrualItemsForLead(db, actor, today).length;
  }, [db, isLead, actor, today]);

  const expCount = useMemo(() => {
    if (!db || !actor || !isLead) return 0;
    return expiringForLead(db, actor, today).filter((x) => x.st.bal !== 0 || !x.nxt).length;
  }, [db, actor, isLead, today]);

  const otBadgeCount = pendCount + expCount;

  const shiftMonth = (delta) => {
    setYm(([y, m]) => {
      let nm = m + delta;
      let ny = y;
      if (nm < 1) {
        nm = 12;
        ny -= 1;
      }
      if (nm > 12) {
        nm = 1;
        ny += 1;
      }
      return [ny, nm];
    });
  };

  // Action handlers
  const handleSaveOverride = async (member, date, inTime, outTime, reason) => {
    await postAction('save_override', {
      empNo: member.id,
      empName: member.name,
      workDate: date,
      inTime,
      outTime,
      reason,
    });
    setModal(null);
    notify(`${date} 근무시간을 변경했어요`);
  };

  const handleDeleteOverride = async (member, date) => {
    await postAction('delete_override', { empNo: member.id, empName: member.name, workDate: date });
    setModal(null);
    notify('단기 예외를 해제했어요');
  };

  const handleSubmitAppeal = async (member, date, inTime, outTime, evidence, reason, origOutTime = '') => {
    if (!reason.trim()) {
      notify(origOutTime ? '보정 사유를 입력해 주세요' : '소명 사유를 입력해 주세요');
      return;
    }
    await postAction('submit_appeal', {
      empNo: member.id,
      empName: member.name,
      workDate: date,
      inTime,
      outTime,
      origOutTime,
      kind: origOutTime ? 'checkout' : 'missing',
      evidence,
      reason: reason.trim(),
    });
    setModal(null);
    notify(origOutTime ? '퇴근시간 보정 요청을 제출했어요' : '소명 요청을 Supabase에 제출했어요');
  };

  const handleDecideAppeal = async (appeal, decision) => {
    await postAction('decide_appeal', {
      manualId: appeal.manualId,
      empNo: appeal.empId,
      workDate: appeal.date,
      inTime: appeal.inTime,
      outTime: appeal.outTime,
      reason: appeal.reason,
      decision,
    });
    notify(decision === 'approved' ? '보정 요청을 승인하고 퇴근·조정 시간을 반영했어요' : '보정 요청을 반려했어요');
  };

  const handleDecideAccrual = async (item, status, note = '', approvedHours = null) => {
    const empId = item.m?.id || item.empId;
    const empName = item.m?.name || item.empName || empId;
    const workDate = item.d || item.date;
    const projectedHours = item.rawOt ?? item.projectedHours ?? 0;
    const finalApproved = status === 'approved' ? clampApprovedAccrualHours(projectedHours, approvedHours) : 0;
    await postAction(
      'decide_accrual',
      {
        empNo: empId,
        empName,
        workDate,
        projectedHours,
        approvedHours: finalApproved,
        checkoutTime: item.effOut || item.checkoutTime || '',
        scheduleEnd: item.sch?.outTime || item.scheduleEnd || '',
        status,
        note,
      },
      (ov) => {
        ov.accrualReviews = ov.accrualReviews || [];
        ov.deletedAccrualKeys = (ov.deletedAccrualKeys || []).filter((k) => k !== `${empId}|${workDate}`);
        if (status === 'pending') {
          ov.accrualReviews = ov.accrualReviews.filter((r) => !(r.empId === empId && r.date === workDate));
          ov.deletedAccrualKeys.push(`${empId}|${workDate}`);
        } else {
          const nextRow = {
            id: `ac_${empId}_${workDate}`,
            empId,
            date: workDate,
            projectedHours,
            approvedHours: status === 'approved' ? finalApproved : 0,
            checkoutTime: item.effOut || '',
            scheduleEnd: item.sch?.outTime || '',
            status,
            note,
            by: actor?.name || '팀장',
            at: today,
          };
          const idx = ov.accrualReviews.findIndex((r) => r.empId === empId && r.date === workDate);
          if (idx >= 0) ov.accrualReviews[idx] = nextRow;
          else ov.accrualReviews.push(nextRow);
        }
      }
    );
    notify(
      status === 'approved'
        ? finalApproved < projectedHours
          ? `${empName} ${workDate} 조정을 +${fh(finalApproved)}h로 수정 승인했어요 (예상 +${fh(projectedHours)}h)`
          : `${empName} ${workDate} 조정 +${fh(finalApproved)}h를 승인했어요`
        : status === 'rejected'
          ? `${empName} ${workDate} 조정 발생을 반려했어요`
          : `${empName} ${workDate} 발생 심사를 대기 상태로 되돌렸어요`
    );
  };

  const handleBulkDecideAccrual = async (items, status = 'approved') => {
    const targets = (items || []).filter((it) => (it.rawOt ?? 0) > 0);
    if (!targets.length) return;
    await postAction(
      'bulk_decide_accrual',
      {
        status,
        items: targets.map((it) => ({
          empNo: it.m.id,
          empName: it.m.name,
          workDate: it.d,
          projectedHours: it.rawOt,
          approvedHours: it.rawOt,
          checkoutTime: it.effOut || '',
          scheduleEnd: it.sch?.outTime || '',
        })),
      },
      (ov) => {
        ov.accrualReviews = ov.accrualReviews || [];
        targets.forEach((it) => {
          const nextRow = {
            id: `ac_${it.m.id}_${it.d}`,
            empId: it.m.id,
            date: it.d,
            projectedHours: it.rawOt,
            approvedHours: status === 'approved' ? it.rawOt : 0,
            checkoutTime: it.effOut || '',
            scheduleEnd: it.sch?.outTime || '',
            status,
            note: '',
            by: actor?.name || '팀장',
            at: today,
          };
          const idx = ov.accrualReviews.findIndex((r) => r.empId === it.m.id && r.date === it.d);
          if (idx >= 0) ov.accrualReviews[idx] = nextRow;
          else ov.accrualReviews.push(nextRow);
        });
      }
    );
    notify(`예상 발생 조정 ${targets.length}건을 일괄 ${status === 'approved' ? '승인' : '반려'}했어요`);
  };

  const handleSubmitAdj = async (member, date, slot, hours, reason, curBal, timeRange = '') => {
    const willBeNegative = curBal - hours < 0;
    const st = db?.settings?.approvalMode === 'auto' && !willBeNegative ? 'approved' : 'pending';
    const id = `ar_${Date.now()}`;
    const cleanReason = reason.trim() || '개인 근무조정 사용';
    await postAction(
      'save_adj_request',
      {
        id,
        empNo: member.id,
        empName: member.name,
        workDate: date,
        slot,
        timeRange,
        hours,
        reason: cleanReason,
        status: st,
        by: st === 'approved' ? actor?.name : '',
      },
      (ov) => {
        ov.adjRequests = ov.adjRequests || [];
        ov.adjRequests.push({
          id,
          empId: member.id,
          date,
          slot,
          timeRange,
          hours,
          reason: cleanReason,
          status: st,
          by: st === 'approved' ? actor?.name : '',
          at: today,
        });
      }
    );
    setModal(null);
    notify(
      st === 'approved'
        ? '근무조정이 반영됐어요'
        : willBeNegative
          ? '선사용(마이너스) 조정 요청을 팀장에게 보냈어요'
          : '조정 사용 요청을 보냈어요'
    );
  };

  const updateAdjStatusLocal = (ov, adj, nextFields) => {
    ov.adjRequests = ov.adjRequests || [];
    const idx = ov.adjRequests.findIndex((x) => x.id === adj.id);
    const updated = { ...adj, ...nextFields };
    if (idx >= 0) ov.adjRequests[idx] = updated;
    else ov.adjRequests.push(updated);
  };

  const buildAdjActionPayload = (adj, extra = {}) => {
    const member = (db.members || []).find((m) => m.id === adj.empId);
    return {
      id: adj.id,
      empNo: adj.empId,
      empName: member?.name,
      workDate: adj.date,
      slot: adj.slot,
      timeRange: adj.timeRange || '',
      hours: adj.hours,
      reason: adj.reason,
      ...extra,
    };
  };

  const handleApproveAdj = async (adj) => {
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, { status: 'approved', by: actor?.name }),
      (ov) => updateAdjStatusLocal(ov, adj, { status: 'approved', by: actor?.name })
    );
    setModal(null);
    notify('근무조정을 승인했어요');
  };

  const handleRejectAdj = async (adj) => {
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, { status: 'rejected', by: actor?.name }),
      (ov) => updateAdjStatusLocal(ov, adj, { status: 'rejected', by: actor?.name })
    );
    setModal(null);
    notify('근무조정을 반려했어요');
  };

  const handleWithdrawAdj = async (adj) => {
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, { status: 'cancelled' }),
      (ov) => updateAdjStatusLocal(ov, adj, { status: 'cancelled' })
    );
    setModal(null);
    notify('대기 중인 신청을 철회했어요');
  };

  const handleConfirmCancelAdj = async (adj, cancelReason, autoNow) => {
    const status = autoNow ? 'cancelled' : 'cancel_pending';
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, { status, cancelReason, cancelAt: today }),
      (ov) => updateAdjStatusLocal(ov, adj, { status, cancelReason, cancelAt: today })
    );
    setModal(null);
    notify(autoNow ? `${fh(adj.hours)}시간을 복원하고 정상근무로 되돌렸어요` : '팀장에게 조정 취소 요청을 보냈어요');
  };

  const handleApproveCancelAdj = async (adj) => {
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, {
        status: 'cancelled',
        cancelReason: adj.cancelReason,
        cancelAt: adj.cancelAt,
        by: actor?.name,
      }),
      (ov) => updateAdjStatusLocal(ov, adj, { status: 'cancelled', by: actor?.name })
    );
    setModal(null);
    notify('취소를 승인해 잔여 시간을 복원했어요');
  };

  const handleKeepCancelAdj = async (adj) => {
    await postAction(
      'save_adj_request',
      buildAdjActionPayload(adj, { status: 'approved', cancelReason: '', by: actor?.name }),
      (ov) => updateAdjStatusLocal(ov, adj, { status: 'approved', cancelReason: '' })
    );
    setModal(null);
    notify('기존 조정을 유지했어요');
  };

  const handleBulkApproveAdj = async (pAdj) => {
    const ids = pAdj.filter((a) => a.status === 'pending').map((a) => a.id);
    const cancelIds = pAdj.filter((a) => a.status === 'cancel_pending').map((a) => a.id);
    await postAction('bulk_approve_adj', { ids, cancelIds }, (ov) => {
      pAdj.forEach((a) => {
        updateAdjStatusLocal(ov, a, {
          status: a.status === 'cancel_pending' ? 'cancelled' : 'approved',
          by: actor?.name,
        });
      });
    });
    notify('일괄 승인했어요');
  };

  const handleSaveMemo = async (member, date, memo) => {
    await postAction(
      'save_memo',
      { empNo: member.id, empName: member.name, workDate: date, memo },
      (ov) => {
        ov.memos = ov.memos || {};
        ov.memos[member.id] = ov.memos[member.id] || {};
        if (memo) ov.memos[member.id][date] = memo;
        else delete ov.memos[member.id][date];
      }
    );
    setModal(null);
    notify(memo ? '메모를 저장했어요' : '메모를 삭제했어요');
  };

  const handleSaveTeamDay = async (teamId, workDate, sch, note) => {
    await postAction(
      'save_team_day',
      { teamId, workDate, sch, note },
      (ov) => {
        ov.teamDays = ov.teamDays || {};
        ov.teamDays[teamId] = ov.teamDays[teamId] || {};
        if (!sch && !note) delete ov.teamDays[teamId][workDate];
        else ov.teamDays[teamId][workDate] = { sch, note };
      }
    );
    setModal(null);
    notify(!sch && !note ? '팀 일정을 삭제했어요' : '팀 일정을 저장했어요');
  };

  const handleSaveRound = async (member, roundNo, startDate, endDate, isActiveRound, origStart) => {
    await postAction(
      'save_round',
      { empNo: member.id, empName: member.name, roundNo, startDate, endDate, origStart, isActiveRound },
      (ov) => {
        ov.rounds = ov.rounds || {};
        const list = (ov.rounds[member.id] || db.rounds[member.id] || []).map((r) => ({ ...r }));
        const found = list.find((r) => r.start === (origStart || startDate));
        if (found) {
          found.no = roundNo;
          found.start = startDate;
          found.end = endDate;
          found.editedBy = actor?.name;
        } else {
          list.push({ no: roundNo, start: startDate, end: endDate, auto: false, editedBy: actor?.name });
        }
        ov.rounds[member.id] = list;
      }
    );
    setModal(null);
    notify(`${roundNo}차 기간을 저장했어요`);
  };

  const handleDeleteRound = async (member, roundNo, startDate) => {
    await postAction(
      'delete_round',
      { empNo: member.id, empName: member.name, roundNo, startDate },
      (ov) => {
        ov.rounds = ov.rounds || {};
        const list = (ov.rounds[member.id] || db.rounds[member.id] || []).filter(
          (r) => !(r.no === roundNo && (!startDate || r.start === startDate))
        );
        ov.rounds[member.id] = list;
      }
    );
    setModal(null);
    notify(`예약된 ${roundNo}차를 취소했어요`);
  };

  const handleBulkNewYearReset = async (empNos, startDate, endDate) => {
    const uniqEmpNos = Array.from(new Set((empNos || []).map((x) => String(x).trim()).filter(Boolean)));
    await postAction(
      'bulk_reset_rounds',
      { empNos: uniqEmpNos, startDate, endDate, roundNo: 1 },
      (ov) => {
        ov.rounds = ov.rounds || {};
        const prevEnd = addDays(startDate, -1);
        uniqEmpNos.forEach((empNo) => {
          const base = (ov.rounds[empNo] || db.rounds[empNo] || [])
            .filter((r) => r.start < startDate)
            .map((r) => (r.end >= startDate ? { ...r, end: prevEnd } : { ...r }));
          base.push({ no: 1, start: startDate, end: endDate, auto: false, editedBy: actor?.name });
          ov.rounds[empNo] = base;
        });
      }
    );
    setModal(null);
    notify(`${uniqEmpNos.length}명의 ${startDate} 1차 예약을 완료했어요`);
  };

  const handleSaveManualAdj = async (member, roundStart, roundNo, hours, reason) => {
    const id = `ma_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await postAction(
      'save_manual_adj',
      { id, empNo: member.id, empName: member.name, roundStart, roundNo, hours, reason },
      (ov) => {
        ov.manualAdjustments = ov.manualAdjustments || [];
        ov.manualAdjustments.unshift({
          id,
          empId: member.id,
          roundStart,
          roundNo,
          hours,
          reason,
          by: actor?.name || '관리자',
          at: today,
        });
      }
    );
    notify(`${member.name} 수동보정 (${hours >= 0 ? '+' : ''}${fh(hours)}h)을 반영했어요`);
  };

  const handleDeleteManualAdj = async (member, ma) => {
    await postAction(
      'delete_manual_adj',
      { id: ma.id, empNo: member.id, empName: member.name, hours: ma.hours },
      (ov) => {
        ov.deletedManualAdjIds = [...(ov.deletedManualAdjIds || []), ma.id];
        ov.manualAdjustments = (ov.manualAdjustments || []).filter((x) => x.id !== ma.id);
      }
    );
    notify('수동보정 내역을 삭제했어요');
  };

  const handleStartImmediateRound = async (member, startDate, months) => {
    const cur = curRound(db.rounds, member.id, today);
    const list = (db.rounds[member.id] || []).filter((x) => x.start < startDate).map((x) => ({ ...x }));
    if (cur && cur.start < startDate && startDate <= cur.end) {
      const target = list.find((x) => x.no === cur.no);
      if (target) target.end = addDays(startDate, -1);
    }
    const newNo = list.reduce((mx, x) => Math.max(mx, x.no), 0) + 1;
    const endDate = addDays(addMonths(startDate, months), -1);
    await postAction(
      'save_round',
      { empNo: member.id, empName: member.name, roundNo: newNo, startDate, endDate, isActiveRound: true },
      (ov) => {
        ov.rounds = ov.rounds || {};
        list.push({ no: newNo, start: startDate, end: endDate, auto: false, editedBy: actor?.name });
        ov.rounds[member.id] = list;
      }
    );
    setModal(null);
    notify(`${newNo}차를 즉시 시작했어요`);
  };

  const handleBulkReserve = async (pickedIds, months) => {
    const items = pickedIds
      .map((id) => {
        const m = (db.members || []).find((x) => x.id === id);
        const r = m ? curRound(db.rounds, m.id, today) : null;
        if (!m || !r || nextRound(db.rounds, m.id, today)) return null;
        const ns = addDays(r.end, 1);
        const ne = addDays(addMonths(ns, months), -1);
        const no = (db.rounds[id] || []).reduce((mx, x) => Math.max(mx, x.no), 0) + 1;
        return { empNo: id, roundNo: no, startDate: ns, endDate: ne };
      })
      .filter(Boolean);

    if (!items.length) return;
    await postAction('bulk_reserve_rounds', { items }, (ov) => {
      ov.rounds = ov.rounds || {};
      items.forEach((it) => {
        const list = (ov.rounds[it.empNo] || db.rounds[it.empNo] || []).map((r) => ({ ...r }));
        list.push({ no: it.roundNo, start: it.startDate, end: it.endDate, auto: false, editedBy: actor?.name });
        ov.rounds[it.empNo] = list;
      });
    });
    setModal(null);
    notify(`${items.length}명의 다음 차수를 예약했어요`);
  };

  const handleSavePeriod = async (payload) => {
    const id = `ps_${Date.now()}`;
    await postAction('save_period_schedule', { id, ...payload }, (ov) => {
      ov.periodSchedules = ov.periodSchedules || [];
      ov.periodSchedules.push({ id, ...payload });
    });
    setModal(null);
    notify('기간 근무일정을 등록했어요');
  };

  const handleDeletePeriod = async (id) => {
    await postAction('delete_period_schedule', { id }, (ov) => {
      ov.deletedPeriodIds = [...(ov.deletedPeriodIds || []), id];
      ov.periodSchedules = (ov.periodSchedules || []).filter((p) => p.id !== id);
    });
    notify('기간 근무일정을 삭제했어요');
  };

  const handleSaveNotice = async (payload) => {
    const id = payload.id || `nt_${Date.now()}`;
    await postAction('save_notice', { ...payload, id }, (ov) => {
      ov.notices = ov.notices || [];
      const idx = ov.notices.findIndex((n) => n.id === id);
      const item = {
        ...payload,
        id,
        authorId: actor?.id,
        authorName: actor?.name,
        authorRole: actor?.rank || '관리자',
        createdAt: payload.createdAt || today,
        updatedAt: payload.id ? today : null,
      };
      if (idx >= 0) ov.notices[idx] = item;
      else ov.notices.unshift(item);
    });
    setModal(null);
    notify(payload.id ? '공지를 수정했어요' : '팀장 공지를 등록했어요');
  };

  const handleTogglePinNotice = async (notice) => {
    await handleSaveNotice({ ...notice, pinned: !notice.pinned });
  };

  const handleDeleteNotice = async (notice) => {
    await postAction('delete_notice', { id: notice.id, title: notice.title }, (ov) => {
      ov.deletedNoticeIds = [...(ov.deletedNoticeIds || []), notice.id];
      ov.notices = (ov.notices || []).filter((n) => n.id !== notice.id);
    });
    setModal(null);
    notify('공지를 삭제했어요');
  };

  const handleMoveMembers = async (movers, teamId, projectId, fromDate, carryOver = false) => {
    const moves = movers.map((m) => {
      const last = m.assign?.[m.assign.length - 1];
      const nextProj = projectId === '__keep' ? last?.projectId || '' : projectId;
      const empRounds = sortedRounds(db?.rounds, m.id);
      const activeR = empRounds.find((r) => r.start <= fromDate && fromDate <= r.end) || null;
      const prevEndedR = empRounds.filter((r) => r.end < fromDate).slice(-1)[0] || null;
      const nextNo = empRounds.reduce((mx, x) => Math.max(mx, x.no), 0) + 1;
      const prevBal =
        carryOver && prevEndedR && activeR && activeR.start === fromDate
          ? roundStatsForMember(db, m, prevEndedR, today).bal
          : 0;
      return {
        empNo: m.id,
        empName: m.name,
        teamId,
        projectId: nextProj,
        empType: m.empType,
        joinDate: m.joinDate,
        leaveDate: m.leaveDate,
        from: fromDate,
        to: null,
        carryOver: Boolean(carryOver),
        activeRound: activeR ? { no: activeR.no, start: activeR.start, end: activeR.end } : null,
        newRoundNo: nextNo,
        newRoundEnd: activeR?.end || null,
        carryOverBalance: prevBal,
        targetRoundStart: activeR?.start || fromDate,
        targetRoundNo: activeR?.no || 1,
      };
    });
    await postAction('move_members', { moves, carryOver: Boolean(carryOver) }, (ov) => {
      ov.assigns = ov.assigns || {};
      ov.rounds = ov.rounds || {};
      ov.manualAdjustments = ov.manualAdjustments || [];
      movers.forEach((m, idx) => {
        const mv = moves[idx];
        const list = (ov.assigns[m.id] || m.assign || [])
          .filter((a) => a.from !== fromDate)
          .map((a) => ({ ...a }));
        const last = list[list.length - 1];
        if (last && (!last.from || last.from < fromDate)) last.to = addDays(fromDate, -1);
        list.push({ teamId, projectId: mv.projectId, from: fromDate, to: null, carryOver: Boolean(carryOver) });
        ov.assigns[m.id] = list;

        if (!carryOver && mv.activeRound && mv.activeRound.start < fromDate && fromDate <= mv.activeRound.end) {
          const rList = (ov.rounds[m.id] || db.rounds[m.id] || []).map((r) => ({ ...r }));
          const target = rList.find((r) => r.start === mv.activeRound.start);
          if (target) target.end = addDays(fromDate, -1);
          rList.push({ no: mv.newRoundNo, start: fromDate, end: mv.newRoundEnd, auto: false, editedBy: actor?.name });
          ov.rounds[m.id] = rList;
        } else if (carryOver && mv.carryOverBalance) {
          ov.manualAdjustments.unshift({
            id: `ma_tr_${Date.now()}_${idx}`,
            empId: m.id,
            roundStart: mv.targetRoundStart,
            roundNo: mv.targetRoundNo,
            hours: mv.carryOverBalance,
            reason: '부서·프로젝트 이동 이관',
            by: actor?.name || '관리자',
            at: today,
          });
        }
      });
    });
    setSelIds([]);
    setModal(null);
    notify(`${movers.length}명을 이동했어요 (${carryOver ? '기존 조정시간 이관' : '새 차수 시작'})`);
  };

  const handleSaveSettings = async (patch) => {
    const next = { ...(db?.settings || {}), ...patch };
    await postAction('save_settings', next, (ov) => {
      ov.settings = next;
    });
    notify('기준 설정을 저장했어요');
  };

  const handleAddProject = async (name, color) => {
    const id = `pj_${Date.now()}`;
    await postAction('add_project', { id, name, color }, (ov) => {
      ov.projects = ov.projects || [];
      ov.projects.push({ id, name, color, active: true });
    });
    notify(`프로젝트(${name})를 추가했어요`);
  };

  const handleToggleProject = async (proj) => {
    await postAction('toggle_project', { id: proj.id, active: !proj.active }, (ov) => {
      ov.projects = ov.projects || [];
      const idx = ov.projects.findIndex((p) => p.id === proj.id);
      const next = { ...proj, active: !proj.active };
      if (idx >= 0) ov.projects[idx] = next;
      else ov.projects.push(next);
    });
  };

  const handleDeleteProject = async (proj, assignedCount = 0) => {
    const msg =
      assignedCount > 0
        ? `'${proj.name}' 프로젝트에 현재 ${assignedCount}명이 배정되어 있습니다.\n삭제하면 해당 인원은 '프로젝트 미배정' 상태로 변경됩니다. 삭제할까요?`
        : `'${proj.name}' 프로젝트를 삭제할까요?`;
    if (typeof window !== 'undefined' && !window.confirm(msg)) return;
    await postAction('delete_project', { id: proj.id, name: proj.name }, (ov) => {
      ov.deletedProjectIds = [...(ov.deletedProjectIds || []), proj.id];
      ov.projects = (ov.projects || []).filter((p) => p.id !== proj.id);
      if (ov.assigns) {
        Object.keys(ov.assigns).forEach((empId) => {
          ov.assigns[empId] = ov.assigns[empId].map((seg) =>
            seg.projectId === proj.id ? { ...seg, projectId: '' } : seg
          );
        });
      }
    });
    notify(`프로젝트(${proj.name})를 삭제했어요`);
  };

  const handleAddHoliday = async (date, name) => {
    await postAction('save_custom_holiday', { date, name }, (ov) => {
      ov.customHolidays = ov.customHolidays || {};
      ov.customHolidays[date] = name;
    });
    notify(`${date} (${name}) 휴무일을 추가했어요`);
  };

  const handleDeleteHoliday = async (date) => {
    await postAction('delete_custom_holiday', { date }, (ov) => {
      if (ov.customHolidays) delete ov.customHolidays[date];
    });
    notify('회사 휴무일을 삭제했어요');
  };

  const openBulkRoundModal = (preIds) => {
    if (!db || !actor) return;
    const actorTeam = normalizeTeamKey(actor.dept || activeTeamId);
    const candidates = (db.members || [])
      .filter((m) => m.role !== 'admin' && (actor.role === 'admin' || normalizeTeamKey(m.dept) === actorTeam))
      .filter((m) => !nextRound(db.rounds, m.id, today))
      .map((m) => {
        const r = curRound(db.rounds, m.id, today);
        if (!r) return null;
        const left = Math.round((new Date(`${r.end}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
        return { m, r, left };
      })
      .filter(Boolean)
      .sort((a, b) => a.left - b.left);

    if (!candidates.length) {
      notify('다음 차수가 미예약된 인원이 없습니다');
      return;
    }
    setModal({ type: 'bulkRound', candidates, preIds });
  };

  const openNewYearResetModal = () => {
    if (!db || !actor) return;
    const actorTeam = normalizeTeamKey(segAt(actor, today)?.teamId || actor.dept || activeTeamId);
    const members = (db.members || []).filter(
      (m) =>
        m.role !== 'admin' &&
        isActiveOn(m, today) &&
        (actor.role === 'admin' || normalizeTeamKey(segAt(m, today)?.teamId || m.dept) === actorTeam)
    );
    if (!members.length) {
      notify('대상 인원이 없습니다');
      return;
    }
    setModal({ type: 'newYearReset', members });
  };

  const tabs = isLead
    ? [
        ['my', '내 근태', Calendar],
        ['team', '팀 근태', Users],
        ['ot', '초과시간', Clock, otBadgeCount],
        ['admin', '관리', Sliders],
      ]
    : [
        ['my', '내 근태', Calendar],
        ['team', '팀 근태', Users],
        ['ot', '초과시간', Clock, 0],
      ];

  return (
    <EmployeeAdminShell
      title="외부사업 근태·조정"
      activeHref="/admin/field-attendance"
      onRefresh={() => fetchData(monthKey, { force: true })}
    >
      <div
        ref={shellRef}
        className={`fa-shell ${isMob ? 'is-mobile' : ''} ${mobilePreview && !windowMobile ? 'is-mobile-frame' : ''}`}
      >
        <div className="fa-toolbar">
          {(hydratingHistory || (isSessionAdmin && db?.missingFieldTables?.length > 0)) && (
            <div className="fa-db-pill">
              <span className={`fa-status-dot ${db?.missingFieldTables?.length ? 'warn' : ''}`} />
              <span>
                {hydratingHistory
                  ? '이전 월 차수 합산 중...'
                  : '캡스·휴가·차수 DB 연동됨 (확장 테이블 일부 로컬 폴백)'}
              </span>
              {isSessionAdmin && db?.missingFieldTables?.length > 0 && (
                <button
                  type="button"
                  className="fa-btn sm"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => setModal({ type: 'sql' })}
                >
                  SQL 안내
                </button>
              )}
            </div>
          )}

          <div className="fa-toolbar-actions">
            {db && isSessionAdmin && (
              <select
                className="fa-select"
                aria-label="기준 계정 전환"
                value={actorId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  actorIdRef.current = nextId;
                  manualTeamRef.current = false;
                  setActorId(nextId);
                  setOtTeam('all');
                  const targetMember =
                    nextId === '__admin__' ? null : (db.members || []).find((x) => x.id === nextId) || null;
                  setActiveTeamId(
                    resolveActorDefaultTeamId({
                      teams: db.teams,
                      members: db.members,
                      actor: targetMember,
                      sessionUser,
                      today,
                    })
                  );
                  if (targetMember && targetMember.role === 'member' && tab === 'admin') setTab('my');
                }}
              >
                <option value="__admin__">{sessionUser?.name || '관리자'} (관리자 전체 뷰)</option>
                {(db.members || []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.dept}{m.empType && m.empType !== '정규직' ? ` · ${m.empType}` : ''})
                  </option>
                ))}
              </select>
            )}

            {isSessionAdmin && isMob && (
              <button
                type="button"
                className={`fa-btn sm ${mobPolicyOpen ? 'primary' : ''}`}
                onClick={() => setMobPolicyOpen((v) => !v)}
              >
                협의 비교 {mobPolicyOpen ? '▴' : '▾'}
              </button>
            )}

            {!windowMobile && (
              <button
                type="button"
                className="fa-btn sm"
                onClick={() => setMobilePreview((v) => !v)}
              >
                {mobilePreview ? <Monitor size={14} /> : <Smartphone size={14} />}
                <span>{mobilePreview ? 'PC 보기' : '모바일 보기'}</span>
              </button>
            )}

            <button type="button" className="fa-btn sm fa-local-refresh" onClick={() => fetchData(monthKey, { force: true })} disabled={loading}>
              <RefreshCw size={14} />
              <span>새로고침</span>
            </button>
          </div>
        </div>

        {db && (
          <div className="fa-subnav-row">
            <div className="fa-filter-tabs fa-top-tabs" role="tablist">
              {tabs.map(([k, lbl, , badge]) => (
                <button
                  key={k}
                  type="button"
                  className={`fa-filter-tab ${tab === k ? 'active' : ''}`}
                  onClick={() => setTab(k)}
                >
                  <span>{lbl}</span>
                  {badge > 0 && <span className={`fa-tab-pill ${pendCount ? '' : 'amber'}`}>{badge}</span>}
                </button>
              ))}
            </div>

            {isSessionAdmin && (!isMob || mobPolicyOpen) && (
              <div className="fa-policy-bar">
                <span className="fa-badge purple">인사팀 협의 비교</span>
                <label>
                  휴게 차감:
                  <select
                    className="fa-select"
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                    value={db.settings?.otBreakRule || 'none'}
                    onChange={(e) => handleSaveSettings({ otBreakRule: e.target.value })}
                  >
                    <option value="none">없음 (현 시스템 30분 내림)</option>
                    <option value="break48">4h↑30m · 8h↑1h (현업안)</option>
                  </select>
                </label>
                <label>
                  조정 사용:
                  <select
                    className="fa-select"
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                    value={db.settings?.approvalMode || 'leader'}
                    onChange={(e) => handleSaveSettings({ approvalMode: e.target.value })}
                  >
                    <option value="leader">팀장 1클릭 승인</option>
                    <option value="auto">잔여내 즉시 반영</option>
                  </select>
                </label>
                <label>
                  조정 발생:
                  <select
                    className="fa-select"
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }}
                    value={db.settings?.accrualApprovalMode || 'leader'}
                    onChange={(e) => handleSaveSettings({ accrualApprovalMode: e.target.value })}
                  >
                    <option value="leader">팀장 승인 후 적립</option>
                    <option value="auto">캡스 자동 적립</option>
                  </select>
                </label>
              </div>
            )}
          </div>
        )}

        {actor?.notInFieldTeam && (
          <div className="fa-info-banner">
            <span>
              현재 소속({actor.dept || '미지정'})은 외부사업 근태·조정 대상 부서가 아닙니다. 팀 근태 조회만 가능하며 개인 차수는 표시되지 않습니다.
            </span>
          </div>
        )}

        {error && (
          <div className="fa-error-banner">
            <span>{error}</span>
          </div>
        )}

        {loading && !db ? (
          <div className="fa-card" style={{ padding: 48, textAlign: 'center', color: 'var(--text-2)' }}>
            실제 근태·초과근무·휴가 데이터를 불러오는 중입니다...
          </div>
        ) : db && actor ? (
          <>
            {tab === 'my' && (
              <MyAttendanceView
                db={db}
                actor={actor}
                ym={ym}
                today={today}
                activeTeamId={activeTeamId}
                isMob={isMob}
                noticeAll={noticeAll}
                mobNoticeOpen={mobNoticeOpen}
                onToggleNoticeAll={() => setNoticeAll((v) => !v)}
                onToggleMobNotice={() => setMobNoticeOpen((v) => !v)}
                onShiftMonth={shiftMonth}
                onOpenDay={(empId, date) => setModal({ type: 'day', empId, date })}
                onOpenPeriod={() => isLead && setModal({ type: 'period' })}
                onOpenRoundModal={(empId) => setModal({ type: 'round', empId })}
                onOpenBulkRound={openBulkRoundModal}
                onOpenCancelAdj={(adjId) => setModal({ type: 'cancelAdj', adjId })}
                onWithdrawAdj={handleWithdrawAdj}
                onOpenNoticeForm={(notice, defaultTeamId) => setModal({ type: 'noticeForm', notice, defaultTeamId })}
                onViewNotice={(notice) => setModal({ type: 'noticeDetail', notice })}
                onBulkDecideAccrual={handleBulkDecideAccrual}
                onSwitchTab={setTab}
              />
            )}

            {tab === 'team' && (
              <TeamAttendanceView
                db={db}
                actor={actor}
                ym={ym}
                today={today}
                activeTeamId={activeTeamId}
                teamMode={teamMode}
                memoOpen={memoOpen}
                memoTab={memoTab}
                isMob={isMob}
                noticeAll={noticeAll}
                mobNoticeOpen={mobNoticeOpen}
                onChangeTeam={handleChangeTeam}
                onShiftMonth={shiftMonth}
                onChangeTeamMode={setTeamMode}
                onToggleMemoOpen={() => setMemoOpen((v) => !v)}
                onChangeMemoTab={setMemoTab}
                onToggleNoticeAll={() => setNoticeAll((v) => !v)}
                onToggleMobNotice={() => setMobNoticeOpen((v) => !v)}
                onOpenDay={(empId, date) => setModal({ type: 'day', empId, date })}
                onOpenTeamDay={(initDate) => setModal({ type: 'teamDay', initDate })}
                onOpenRoundModal={(empId) => setModal({ type: 'round', empId })}
                onOpenBulkRound={openBulkRoundModal}
                onOpenNoticeForm={(notice, defaultTeamId) => setModal({ type: 'noticeForm', notice, defaultTeamId })}
                onViewNotice={(notice) => setModal({ type: 'noticeDetail', notice })}
                onBulkDecideAccrual={handleBulkDecideAccrual}
                onSwitchTab={setTab}
              />
            )}

            {tab === 'ot' && (
              <OvertimeView
                db={db}
                actor={actor}
                today={today}
                otTeam={otTeam}
                isMob={isMob}
                onChangeOtTeam={setOtTeam}
                onBulkApproveAdj={handleBulkApproveAdj}
                onApproveAdj={handleApproveAdj}
                onRejectAdj={handleRejectAdj}
                onApproveCancelAdj={handleApproveCancelAdj}
                onKeepCancelAdj={handleKeepCancelAdj}
                onDecideAppeal={handleDecideAppeal}
                onDecideAccrual={handleDecideAccrual}
                onBulkDecideAccrual={handleBulkDecideAccrual}
                onSaveSettings={handleSaveSettings}
                onOpenRoundModal={(empId) => setModal({ type: 'round', empId })}
                onOpenBulkRound={openBulkRoundModal}
                onOpenNewYearReset={openNewYearResetModal}
              />
            )}

            {tab === 'admin' && isLead && (
              <AdminManageView
                db={db}
                today={today}
                activeTeamId={activeTeamId}
                adminTab={adminTab}
                selIds={selIds}
                onChangeAdminTab={setAdminTab}
                onTogglePick={(id, checked) =>
                  setSelIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)))
                }
                onClearPick={() => setSelIds([])}
                onOpenMoveModal={(ids, defaultTeam) => setModal({ type: 'move', ids, defaultTeam })}
                onOpenPeriodModal={() => setModal({ type: 'period' })}
                onDeletePeriodSchedule={handleDeletePeriod}
                onOpenNoticeForm={(notice, defaultTeamId) => setModal({ type: 'noticeForm', notice, defaultTeamId })}
                onTogglePinNotice={handleTogglePinNotice}
                onDeleteNotice={handleDeleteNotice}
                onAddProject={handleAddProject}
                onToggleProject={handleToggleProject}
                onDeleteProject={handleDeleteProject}
                onAddHoliday={handleAddHoliday}
                onDeleteHoliday={handleDeleteHoliday}
              />
            )}
          </>
        ) : null}
      </div>

      {/* Keep dialogs outside the scrolling grid, including in mobile preview. */}
      <div className={isMob ? 'fa-dialogs is-mobile' : 'fa-dialogs'}>
        {modal?.type === 'day' && db && actor && (() => {
          const member = (db.members || []).find((m) => m.id === modal.empId);
          if (!member) return null;
          return (
            <DayDetailModal
              isMob={isMob}
              db={db}
              actor={actor}
              member={member}
              date={modal.date}
              today={today}
              onClose={() => setModal(null)}
              onSaveOverride={handleSaveOverride}
              onDeleteOverride={handleDeleteOverride}
              onSubmitAppeal={handleSubmitAppeal}
              onDecideAppeal={handleDecideAppeal}
              onDecideAccrual={handleDecideAccrual}
              onSubmitAdj={handleSubmitAdj}
              onApproveAdj={handleApproveAdj}
              onRejectAdj={handleRejectAdj}
              onWithdrawAdj={handleWithdrawAdj}
              onOpenCancelAdj={(adjId) => setModal({ type: 'cancelAdj', adjId })}
              onApproveCancelAdj={handleApproveCancelAdj}
              onKeepCancelAdj={handleKeepCancelAdj}
              onSaveMemo={handleSaveMemo}
            />
          );
        })()}

        {modal?.type === 'cancelAdj' && db && (() => {
          const adj = (db.adjRequests || []).find((a) => a.id === modal.adjId);
          if (!adj) return null;
          const member = (db.members || []).find((m) => m.id === adj.empId);
          return (
            <CancelAdjModal
              db={db}
              adj={adj}
              member={member}
              today={today}
              onClose={() => setModal(null)}
              onConfirmCancel={handleConfirmCancelAdj}
            />
          );
        })()}

        {modal?.type === 'period' && isLead && db && actor && (
          <PeriodScheduleModal
            db={db}
            actor={actor}
            activeTeamId={activeTeamId}
            today={today}
            onClose={() => setModal(null)}
            onSave={handleSavePeriod}
          />
        )}

        {modal?.type === 'round' && db && (() => {
          const member = (db.members || []).find((m) => m.id === modal.empId);
          if (!member) return null;
          return (
            <RoundManageModal
              db={db}
              member={member}
              today={today}
              onClose={() => setModal(null)}
              onSaveRound={handleSaveRound}
              onDeleteRound={handleDeleteRound}
              onReserveRound={(m, no, s, e) => handleSaveRound(m, no, s, e, false, null)}
              onStartImmediate={handleStartImmediateRound}
              onSaveManualAdj={handleSaveManualAdj}
              onDeleteManualAdj={handleDeleteManualAdj}
              notify={notify}
            />
          );
        })()}

        {modal?.type === 'bulkRound' && db && (
          <BulkRoundModal
            db={db}
            candidates={modal.candidates}
            preIds={modal.preIds}
            today={today}
            onClose={() => setModal(null)}
            onConfirm={handleBulkReserve}
          />
        )}

        {modal?.type === 'newYearReset' && db && (
          <NewYearResetModal
            db={db}
            members={modal.members}
            today={today}
            onClose={() => setModal(null)}
            onConfirm={handleBulkNewYearReset}
          />
        )}

        {modal?.type === 'move' && db && (
          <MoveMemberModal
            db={db}
            movers={(modal.ids || []).map((id) => (db.members || []).find((m) => m.id === id)).filter(Boolean)}
            defaultTeam={modal.defaultTeam}
            today={today}
            onClose={() => setModal(null)}
            onConfirm={handleMoveMembers}
          />
        )}

        {modal?.type === 'noticeForm' && db && (
          <NoticeFormModal
            db={db}
            notice={modal.notice}
            defaultTeamId={modal.defaultTeamId}
            onClose={() => setModal(null)}
            onSave={handleSaveNotice}
            onDelete={handleDeleteNotice}
            notify={notify}
          />
        )}

        {modal?.type === 'noticeDetail' && modal.notice && (
          <NoticeDetailModal
            notice={modal.notice}
            isLead={isLead}
            onClose={() => setModal(null)}
            onTogglePin={handleTogglePinNotice}
            onEdit={(n) => setModal({ type: 'noticeForm', notice: n, defaultTeamId: n.teamId })}
            onDelete={handleDeleteNotice}
          />
        )}

        {modal?.type === 'teamDay' && db && (
          <TeamDayModal
            db={db}
            teamId={activeTeamId}
            initDate={modal.initDate || today}
            isLead={isLead}
            onClose={() => setModal(null)}
            onSave={handleSaveTeamDay}
          />
        )}

        {modal?.type === 'sql' && db && (
          <MigrationSqlModal
            missingTables={db.missingFieldTables || []}
            sqlText={db.migrationSql || ''}
            onClose={() => setModal(null)}
            notify={notify}
          />
        )}
      </div>

      {!isMob && hoverTip.visible && (
        <div className="fa-hover-tip" style={{ left: hoverTip.x, top: hoverTip.y }}>
          {hoverTip.text}
        </div>
      )}

      <div className="fa-toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="fa-toast">
            {t.msg}
          </div>
        ))}
      </div>
    </EmployeeAdminShell>
  );
}
