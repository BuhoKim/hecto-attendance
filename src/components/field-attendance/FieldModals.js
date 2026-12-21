'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  WEEKDAY_LABELS,
  addDays,
  addMonths,
  buildAccrualHourOptions,
  buildWorkSlotsForSchedule,
  calcDayForMember,
  calcProjectedOtForTimes,
  curRound,
  diffDays,
  dow,
  fh,
  formatAdjSlotLabel,
  getDayKind,
  getHolidayNameFromMaps,
  nextRound,
  pad2,
  parseTimeRangesToIntervals,
  resolveMoveModalDefaults,
  roundMonthsLabel,
  roundPeriodBadge,
  roundStatsForMember,
  roundStatus,
  segAt,
  sortedRounds,
  suggestShortfallSlotStarts,
  summarizeSelectedSlots,
  toMin,
} from '@/lib/fieldAttendanceEngine';

function ModalWrap({ wide = false, xl = false, onClose, children }) {
  return (
    <div
      className="fa-modal-wrap"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`fa-modal ${xl ? 'xl' : wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        {children}
      </div>
    </div>
  );
}

export function DayDetailModal({
  isMob = false,
  db,
  actor,
  member,
  date,
  today,
  onClose,
  onSaveOverride,
  onDeleteOverride,
  onSubmitAppeal,
  onDecideAppeal,
  onDecideAccrual,
  onSubmitAdj,
  onApproveAdj,
  onRejectAdj,
  onWithdrawAdj,
  onOpenCancelAdj,
  onApproveCancelAdj,
  onKeepCancelAdj,
  onSaveMemo,
}) {
  const c = calcDayForMember(db, member, date, today);
  const r = curRound(db.rounds, member.id, today);
  const rs = r ? roundStatsForMember(db, member, r, today) : { bal: 0 };
  const canEdit = actor.id === member.id || actor.role === 'lead' || actor.role === 'admin';
  const isLead = actor.role === 'lead' || actor.role === 'admin';
  const empSeg = segAt(member, date);
  const td = empSeg ? (db.teamDays?.[empSeg.teamId] || {})[date] : null;
  const existingOverride = (db.dayOverrides?.[member.id] || {})[date];

  const [ovIn, setOvIn] = useState(c.sch ? c.sch.inTime : '10:00');
  const [ovOut, setOvOut] = useState(c.sch ? c.sch.outTime : '19:00');
  const [ovReason, setOvReason] = useState(existingOverride?.reason || '');

  const [apIn, setApIn] = useState(c.appeal?.inTime || c.caps?.inTime || '10:00');
  const [apOut, setApOut] = useState(c.appeal?.outTime || c.caps?.outTime || '19:00');
  const [apEv, setApEv] = useState(c.appeal?.evidence || '팀장 확인');
  const [apReason, setApReason] = useState(c.appeal?.reason || '');
  const [editOutOpen, setEditOutOpen] = useState(Boolean(c.missingOut || c.appeal));

  const accrualHourOpts = buildAccrualHourOptions(c.rawOt);
  const accrualDraftKey = `${member?.id || ''}|${date}|${c.accrualStatus}|${c.ot}|${c.accrualReview?.note || ''}`;
  const [accrualDraftState, setAccrualDraftState] = useState(null);
  const activeAccrualDraft = accrualDraftState?.key === accrualDraftKey ? accrualDraftState : null;
  const accrualHours =
    activeAccrualDraft?.hours ?? (c.accrualStatus === 'approved' ? Math.min(c.rawOt, c.ot) : c.rawOt);
  const accrualNote = activeAccrualDraft?.note ?? (c.accrualReview?.note || '');

  const [adjReason, setAdjReason] = useState('');
  const [hoverSlotStart, setHoverSlotStart] = useState(null);
  const dragRef = useRef(null);
  const touchDrag = useRef(null);
  const slotScroll = useRef(null);
  const [rangeMode, setRangeMode] = useState(false);
  const tapToSelect = isMob && !rangeMode;
  const shiftSlots = (direction) => {
    const scroller = slotScroll.current;
    const cell = scroller?.querySelector('.fa-slot-cell');
    if (!cell) return;
    // Leave one interval in view so it's easy to follow the timeline.
    const width = cell.getBoundingClientRect().width;
    const step = Math.max(1, Math.round(scroller.clientWidth / width) - 1);
    scroller.scrollBy({ left: direction * step * width });
  };

  const workSlots = buildWorkSlotsForSchedule(c.sch);
  const coveredSlotMap = new Map();
  if (workSlots.length) {
    const selectable = workSlots.filter((s) => !s.isLunch);
    const amLeaves = c.leaves.filter((l) => l.slot === 'am').reduce((s, l) => s + Number(l.hours || 0), 0);
    const pmLeaves = c.leaves.filter((l) => l.slot === 'pm').reduce((s, l) => s + Number(l.hours || 0), 0);
    for (let i = 0; i < Math.round(amLeaves * 2) && i < selectable.length; i += 1) {
      coveredSlotMap.set(selectable[i].startMin, { kind: 'leave', label: '휴가' });
    }
    for (let i = 0; i < Math.round(pmLeaves * 2) && i < selectable.length; i += 1) {
      coveredSlotMap.set(selectable[selectable.length - 1 - i].startMin, { kind: 'leave', label: '휴가' });
    }
    for (const a of c.adjs) {
      if (a.timeRange) {
        const ivs = parseTimeRangesToIntervals(a.timeRange, c.sch);
        for (const sl of selectable) {
          if (ivs.some(([s, e]) => sl.startMin >= s && sl.endMin <= e)) {
            coveredSlotMap.set(sl.startMin, { kind: 'adj', label: a.status === 'pending' ? '대기' : '신청' });
          }
        }
      } else {
        const cnt = Math.round(Number(a.hours || 0) * 2);
        if (a.slot === 'am') {
          let left = cnt;
          for (const sl of selectable) {
            if (left <= 0) break;
            if (!coveredSlotMap.has(sl.startMin)) {
              coveredSlotMap.set(sl.startMin, { kind: 'adj', label: a.status === 'pending' ? '대기' : '신청' });
              left -= 1;
            }
          }
        } else if (a.slot === 'pm') {
          let left = cnt;
          for (let i = selectable.length - 1; i >= 0 && left > 0; i -= 1) {
            const sl = selectable[i];
            if (!coveredSlotMap.has(sl.startMin)) {
              coveredSlotMap.set(sl.startMin, { kind: 'adj', label: a.status === 'pending' ? '대기' : '신청' });
              left -= 1;
            }
          }
        }
      }
    }
  }
  const disabledSlotSet = new Set(coveredSlotMap.keys());
  const [selectedStarts, setSelectedStarts] = useState(() =>
    suggestShortfallSlotStarts({
      sch: c.sch,
      leaves: c.leaves,
      adjs: c.adjs,
      effIn: c.effIn,
      effOut: c.effOut,
      shortfall: c.shortfall,
      disabledSet: disabledSlotSet,
    })
  );

  useEffect(() => {
    const endDrag = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    return () => {
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    };
  }, []);

  const slotSummary = summarizeSelectedSlots(workSlots, selectedStarts, c.sch);
  const selH = slotSummary.hours;
  const adjSlot = slotSummary.slot;
  const adjTimeRange = slotSummary.timeRange;

  const setSlotSelected = (startMin, shouldSelect) => {
    setSelectedStarts((prev) => {
      const has = prev.includes(startMin);
      if (shouldSelect && !has) return [...prev, startMin].sort((a, b) => a - b);
      if (!shouldSelect && has) return prev.filter((x) => x !== startMin);
      return prev;
    });
  };

  // Touch has implicit pointer capture, so it won't enter each button like a mouse.
  // Rebuild the range from the initial selection even if a fast swipe skips cells.
  const moveTouch = (e) => {
    const drag = touchDrag.current;
    if (!drag || drag.id !== e.pointerId) return;
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const index = Math.max(0, Math.min(workSlots.length - 1, Math.floor((e.clientX - left) * workSlots.length / width)));
    if (index === drag.last) return;
    drag.last = index;
    const from = Math.min(drag.anchor, index);
    const to = Math.max(drag.anchor, index);
    const next = new Set(drag.before);
    for (const slot of workSlots.slice(from, to + 1)) {
      if (slot.isLunch || disabledSlotSet.has(slot.startMin)) continue;
      if (drag.select) next.add(slot.startMin);
      else next.delete(slot.startMin);
    }
    setSelectedStarts([...next].sort((a, b) => a - b));
  };

  const endTouch = (e) => {
    const drag = touchDrag.current;
    if (!drag || drag.id !== e.pointerId) return;
    if (e.type === 'pointerup') moveTouch(e);
    else setSelectedStarts(drag.before); // A vertical scroll or interrupted gesture cancels selection.
    touchDrag.current = null;
    setHoverSlotStart(null);
  };

  const [memoText, setMemoText] = useState(c.memo || '');
  const [busy, setBusy] = useState(false);

  const holidayTitle = getHolidayNameFromMaps(date, db.baseHolidays, db.customHolidays);
  const minToStr = (min) => `${pad2(Math.floor(min / 60) % 24)}:${pad2(min % 60)}`;
  const amCov =
    c.leaves.filter((l) => l.slot === 'am').reduce((s, l) => s + l.hours, 0) +
    c.adjs.filter((a) => a.slot === 'am').reduce((s, a) => s + a.hours, 0);
  const pmCov =
    c.leaves.filter((l) => l.slot === 'pm').reduce((s, l) => s + l.hours, 0) +
    c.adjs.filter((a) => a.slot === 'pm').reduce((s, a) => s + a.hours, 0);

  let expIn = c.sch ? toMin(c.sch.inTime) + amCov * 60 : null;
  let expOut = c.sch ? toMin(c.sch.outTime) - pmCov * 60 : null;
  if (expIn != null && expOut != null && expOut <= expIn) expOut += 1440;
  const inM = c.effIn ? toMin(c.effIn) : null;
  let outM = c.effOut ? toMin(c.effOut) : null;
  if (inM != null && outM != null && outM <= inM) outM += 1440;

  const isLate = c.kind === 'work' && c.leaveH < 8 && expIn != null && inM != null && inM > expIn + 10;
  const inTone = !c.effIn ? 'mute' : isLate ? 'amber' : 'blue';
  const inBadge = !c.effIn
    ? { cls: 'gray', label: '미기록' }
    : isLate
      ? { cls: 'amber', label: `지각 +${inM - expIn}분` }
      : { cls: 'blue', label: '정상 출근' };
  const inSub =
    expIn != null && c.leaveH < 8
      ? `기준 ${minToStr(expIn)}${amCov ? ` (오전 ${fh(amCov)}h 반영)` : ''}`
      : c.kind === 'work'
        ? '휴가일'
        : '휴일 출입';

  const isEarly = c.kind === 'work' && c.leaveH < 8 && expOut != null && outM != null && outM < expOut - 10 && c.shortfall > 0;
  const outTone = c.missingOut ? 'red' : !c.effOut ? 'mute' : c.ot > 0 ? 'amber' : isEarly ? 'red' : 'green';
  const outBadge = c.missingOut
    ? { cls: 'red', label: '미태그 · 소명 필요' }
    : !c.effOut
      ? { cls: 'gray', label: date === today ? '근무 중' : '미기록' }
      : c.ot > 0
        ? { cls: 'amber', label: `초과 +${fh(c.ot)}h` }
        : isEarly
          ? { cls: 'red', label: `조기 · ${fh(c.shortfall)}h 부족` }
          : { cls: 'green', label: '정상 퇴근' };
  const outSub =
    expOut != null && c.leaveH < 8
      ? `기준 ${minToStr(expOut)}${pmCov ? ` (오후 ${fh(pmCov)}h 반영)` : ''}`
      : c.ot > 0
        ? '휴일 초과 적립'
        : '휴일 출입';

  const afterBal = rs.bal - selH;

  const runBusy = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalWrap wide onClose={onClose}>
      <h3>
        {date} ({WEEKDAY_LABELS[dow(date)]}) <span className="fa-mute">· {member.name}</span>
      </h3>
      <p className="fa-small fa-subt">
        {c.kind === 'work' ? '근무일' : c.kind === 'holiday' ? `공휴일(${holidayTitle})` : '주말'} · 현재 차수 잔여{' '}
        <b>{fh(rs.bal)}시간</b>
      </p>

      {td && (td.sch || td.note) && (
        <div className="fa-amber-banner" style={{ marginTop: 8, padding: '7px 11px', fontSize: 12.5 }}>
          <span>
            <b>팀 일정:</b> {td.sch || '-'}
            {td.note ? <span className="fa-mute"> · {td.note}</span> : null}
          </span>
        </div>
      )}

      {isLead && (
        <div className="fa-modal-box">
          <h4>
            <span>1. 적용 근무시간 ({c.sch ? c.sch.source : '휴무'})</span>
            <span className="fa-badge purple">{c.sch ? `${c.sch.inTime}~${c.sch.outTime}` : '0시간'}</span>
          </h4>
          {c.kind === 'work' && (
            <div className="fa-field-row">
              <label className="fa-label">
                이 날만(1~2일 단기) 출근
                <input type="time" className="fa-input" value={ovIn} onChange={(e) => setOvIn(e.target.value)} />
              </label>
              <label className="fa-label">
                퇴근
                <input type="time" className="fa-input" value={ovOut} onChange={(e) => setOvOut(e.target.value)} />
              </label>
              <label className="fa-label" style={{ flex: 1 }}>
                사유
                <input
                  className="fa-input"
                  placeholder="예: 고객사 점검"
                  value={ovReason}
                  onChange={(e) => setOvReason(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="fa-btn primary sm"
                disabled={busy}
                onClick={() => runBusy(() => onSaveOverride(member, date, ovIn, ovOut, ovReason))}
              >
                저장
              </button>
              {existingOverride && !existingOverride.removed && (
                <button
                  type="button"
                  className="fa-btn sm"
                  disabled={busy}
                  onClick={() => runBusy(() => onDeleteOverride(member, date))}
                >
                  해제
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <div className="fa-modal-box">
        <h4>
          <span>{isLead ? '2' : '1'}. 캡스(안면인식) 출입기록</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              className={`fa-badge ${
                c.appeal?.status === 'approved' ? 'green' : c.appeal?.status === 'pending' ? 'wait' : 'gray'
              }`}
            >
              {c.appeal?.status === 'approved'
                ? c.appeal.origOutTime
                  ? '퇴근 보정 반영'
                  : '소명 보정 반영'
                : c.appeal?.status === 'pending'
                  ? '보정 심사중'
                  : '원본 자동연동'}
            </span>
            {canEdit && !c.missingOut && (c.caps?.inTime || c.caps?.outTime || c.kind === 'work') && (
              <button
                type="button"
                className={`fa-btn sm ${editOutOpen ? '' : 'amber'}`}
                style={{ minHeight: 24, padding: '2px 8px', fontSize: 11.5 }}
                onClick={() => setEditOutOpen((v) => !v)}
              >
                {editOutOpen ? '보정 닫기' : '퇴근시간 수정 요청'}
              </button>
            )}
          </div>
        </h4>
        <div className="fa-caps-grid">
          <div className={`fa-caps-tile tone-${inTone}`}>
            <div className="fa-caps-top">
              <span className="fa-caps-label">출근 시각</span>
              <span className={`fa-badge ${inBadge.cls}`}>{inBadge.label}</span>
            </div>
            <div className="fa-caps-time">{c.effIn || '기록 없음'}</div>
            <div className="fa-caps-sub">{inSub}</div>
          </div>
          <div className={`fa-caps-tile tone-${outTone}`}>
            <div className="fa-caps-top">
              <span className="fa-caps-label">퇴근 시각</span>
              <span className={`fa-badge ${outBadge.cls}`}>{outBadge.label}</span>
            </div>
            <div className="fa-caps-time">{c.effOut || (c.missingOut ? '미태그' : '기록 없음')}</div>
            <div className="fa-caps-sub">{outSub}</div>
          </div>
        </div>

        {(c.rawOt > 0 || c.accrualReview) && (
          <div className="fa-accrual-strip">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="fa-small" style={{ fontWeight: 700 }}>
                발생 조정시간:
              </span>
              <span className="fa-badge amber">예상 +{fh(c.rawOt)}h</span>
              {c.accrualStatus === 'approved' && (
                <span className="fa-badge green">
                  팀장 승인 (+{fh(c.ot)}h 반영{c.ot < c.rawOt ? ' · 감액 조정' : ''})
                </span>
              )}
              {c.accrualStatus === 'pending' && (
                <span className="fa-badge wait">팀장 승인 대기중 (미반영)</span>
              )}
              {c.accrualStatus === 'rejected' && (
                <span className="fa-badge red">발생 반려 (0.0h)</span>
              )}
              {c.accrualStatus === 'auto' && (
                <span className="fa-badge gray">기존 자동 적립 (+{fh(c.ot)}h)</span>
              )}
              {c.accrualReview?.note && (
                <span className="fa-small fa-mute">사유: {c.accrualReview.note}</span>
              )}
            </div>
            {isLead && onDecideAccrual && c.accrualStatus !== 'auto' && (() => {
              const savedNote = (c.accrualReview?.note || '').trim();
              const isChanged =
                c.accrualStatus === 'approved' &&
                (accrualHours !== c.ot || accrualNote.trim() !== savedNote);
              return (
                <div className="fa-accrual-modal-controls">
                  {accrualHourOpts.length > 0 && (
                    <select
                      className="fa-select fa-accrual-hour-select"
                      aria-label="승인 조정시간 선택"
                      value={accrualHours}
                      disabled={busy}
                      onChange={(e) =>
                        setAccrualDraftState({
                          key: accrualDraftKey,
                          hours: Number(e.target.value),
                          note: accrualNote,
                        })
                      }
                    >
                      {accrualHourOpts.map((h) => (
                        <option key={h} value={h}>
                          +{fh(h)}h{h === c.rawOt ? ' (전체)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    className="fa-input fa-accrual-note-input"
                    placeholder="조정·반려 사유 (선택)"
                    value={accrualNote}
                    disabled={busy}
                    onChange={(e) =>
                      setAccrualDraftState({
                        key: accrualDraftKey,
                        hours: accrualHours,
                        note: e.target.value,
                      })
                    }
                  />
                  {c.accrualStatus !== 'approved' && c.rawOt > 0 && (
                    <button
                      type="button"
                      className="fa-approve-btn"
                      disabled={busy}
                      onClick={() =>
                        runBusy(() =>
                          onDecideAccrual(
                            { m: member, d: date, rawOt: c.rawOt, effOut: c.effOut, sch: c.sch },
                            'approved',
                            accrualNote,
                            accrualHours
                          )
                        )
                      }
                    >
                      발생 승인
                    </button>
                  )}
                  {isChanged && (
                    <button
                      type="button"
                      className="fa-approve-btn"
                      disabled={busy}
                      onClick={() =>
                        runBusy(() =>
                          onDecideAccrual(
                            { m: member, d: date, rawOt: c.rawOt, effOut: c.effOut, sch: c.sch },
                            'approved',
                            accrualNote,
                            accrualHours
                          )
                        )
                      }
                    >
                      변경 저장
                    </button>
                  )}
                  {c.accrualStatus !== 'rejected' && (
                    <button
                      type="button"
                      className="fa-reject-btn"
                      disabled={busy}
                      onClick={() =>
                        runBusy(() =>
                          onDecideAccrual(
                            { m: member, d: date, rawOt: c.rawOt, effOut: c.effOut, sch: c.sch },
                            'rejected',
                            accrualNote,
                            0
                          )
                        )
                      }
                    >
                      반려
                    </button>
                  )}
                  {(c.accrualStatus === 'approved' || c.accrualStatus === 'rejected') && (
                    <button
                      type="button"
                      className="fa-btn sm"
                      style={{ minHeight: 28, padding: '2px 8px', fontSize: 11.5 }}
                      disabled={busy}
                      onClick={() =>
                        runBusy(() =>
                          onDecideAccrual(
                            { m: member, d: date, rawOt: c.rawOt, effOut: c.effOut, sch: c.sch },
                            'pending'
                          )
                        )
                      }
                    >
                      대기 복원
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {canEdit && editOutOpen && (() => {
          const refIn = apIn || c.effIn || '10:00';
          const apInM = toMin(refIn);
          const apOutM = toMin(apOut);
          const isOvernightOut = apInM != null && apOutM != null && apOutM <= apInM;
          const previewOt = calcProjectedOtForTimes(db, member, date, refIn, apOut);
          const otDelta = Math.round((previewOt - c.ot) * 10) / 10;
          return (
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                <b className="fa-small" style={{ color: c.missingOut ? 'var(--red)' : 'var(--amber)' }}>
                  {c.missingOut ? '수동 보정 소명 (퇴근 미태그)' : '퇴근시간 보정 요청 (팀장 승인 후 조정 재계산)'}
                </b>
                {c.appeal?.status === 'pending' && isLead && onDecideAppeal && (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="fa-approve-btn" disabled={busy} onClick={() => runBusy(() => onDecideAppeal(c.appeal, 'approved'))}>
                      요청 승인
                    </button>
                    <button type="button" className="fa-reject-btn" disabled={busy} onClick={() => runBusy(() => onDecideAppeal(c.appeal, 'rejected'))}>
                      반려
                    </button>
                  </div>
                )}
              </div>
              <div className="fa-field-row">
                <label className="fa-label">
                  출근
                  <input type="time" className="fa-input" value={apIn} onChange={(e) => setApIn(e.target.value)} />
                </label>
                <label className="fa-label">
                  수정 퇴근 {isOvernightOut && <span className="fa-badge purple" style={{ fontSize: 10, padding: '0 5px' }}>익일</span>}
                  <input type="time" className="fa-input" value={apOut} onChange={(e) => setApOut(e.target.value)} />
                </label>
                <label className="fa-label">
                  증빙
                  <select className="fa-select" value={apEv} onChange={(e) => setApEv(e.target.value)}>
                    <option>팀장 확인</option>
                    <option>윈도우 이벤트 로그</option>
                    <option>업무 메신저·커밋</option>
                    <option>기타 증빙</option>
                  </select>
                </label>
              </div>
              <p className="fa-small" style={{ margin: '4px 0' }}>
                예상 조정 적립:{' '}
                <b>
                  {fh(c.ot)}h → {fh(previewOt)}h
                </b>
                {otDelta !== 0 && (
                  <span style={{ color: otDelta > 0 ? 'var(--blue)' : 'var(--red)', fontWeight: 700, marginLeft: 5 }}>
                    ({otDelta > 0 ? '+' : ''}
                    {fh(otDelta)}h)
                  </span>
                )}
              </p>
              <div className="fa-field-row">
                <label className="fa-label" style={{ flex: 1 }}>
                  보정 사유
                  <input
                    className="fa-input"
                    placeholder={c.missingOut ? '예: 외부 미팅 직퇴' : '예: 18시 외출 태그 후 22시까지 재택·외근'}
                    value={apReason}
                    onChange={(e) => setApReason(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="fa-btn amber sm"
                  disabled={busy}
                  onClick={() => runBusy(() => onSubmitAppeal(member, date, apIn, apOut, apEv, apReason, c.caps?.outTime || ''))}
                >
                  {c.missingOut ? '소명 제출' : '퇴근 보정 요청'}
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      <div className="fa-modal-box">
        <h4>
          <span>{isLead ? '3' : '2'}. 그룹웨어 휴가 내역</span>
          <span className="fa-badge cyan">자동 연동 · 캘린더 동기화됨</span>
        </h4>
        {c.leaves.length ? (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {c.leaves.map((l, i) => (
              <span key={i} className="fa-badge cyan">
                {l.label} ({l.hours}h 인정)
              </span>
            ))}
          </div>
        ) : (
          <span className="fa-small fa-mute">그룹웨어에 등록된 휴가가 없습니다.</span>
        )}
      </div>

      {canEdit && c.kind === 'work' && c.leaveH < 8 && (
        <div className="fa-modal-box">
          <h4>
            <span>{isLead ? '4' : '3'}. 근무조정(사용) 수기 신청</span>
            <span className="fa-small fa-mute">30분 단위 · 점심 12~13시 자동 제외</span>
          </h4>
          {c.adjs.length > 0 && (
            <div className="fa-req-list">
              {c.adjs.map((a) => (
                <div key={a.id} className="fa-req-row">
                  <div>
                    <span className={`fa-badge ${a.status === 'approved' ? 'blue' : 'wait'}`}>
                      {a.status === 'approved' ? '승인완료' : a.status === 'cancel_pending' ? '취소대기' : '승인대기'}
                    </span>{' '}
                    <b>-{fh(a.hours)}h</b> ({formatAdjSlotLabel(a)})
                    <span style={{ marginLeft: 5 }}>{a.reason || '사유 없음'}</span>
                    {a.status === 'cancel_pending' && (
                      <div className="fa-small" style={{ color: 'var(--amber)', marginTop: 3 }}>
                        취소 사유: {a.cancelReason || '정상근무 복귀'}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {a.status === 'approved' && !a.fromOverride && (
                      <button type="button" className="fa-btn sm amber" onClick={() => onOpenCancelAdj(a.id)}>
                        취소 신청
                      </button>
                    )}
                    {a.status === 'pending' && (
                      <button
                        type="button"
                        className="fa-btn sm"
                        disabled={busy}
                        onClick={() => runBusy(() => onWithdrawAdj(a))}
                      >
                        신청 철회
                      </button>
                    )}
                    {isLead && a.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          className="fa-approve-btn"
                          disabled={busy}
                          onClick={() => runBusy(() => onApproveAdj(a))}
                        >
                          승인
                        </button>
                        <button
                          type="button"
                          className="fa-reject-btn"
                          disabled={busy}
                          onClick={() => runBusy(() => onRejectAdj(a))}
                        >
                          반려
                        </button>
                      </>
                    )}
                    {isLead && a.status === 'cancel_pending' && (
                      <>
                        <button
                          type="button"
                          className="fa-approve-btn"
                          disabled={busy}
                          onClick={() => runBusy(() => onApproveCancelAdj(a))}
                        >
                          취소 승인
                        </button>
                        <button
                          type="button"
                          className="fa-reject-btn"
                          disabled={busy}
                          onClick={() => runBusy(() => onKeepCancelAdj(a))}
                        >
                          유지
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {c.shortfall > 0 && (
            <p className="fa-small" style={{ color: 'var(--red)', fontWeight: 700, marginBottom: 4 }}>
              캡스 기준 약 {fh(c.shortfall)}시간 부족 감지{' '}
              <button
                type="button"
                className="fa-btn sm"
                onClick={() =>
                  setSelectedStarts(
                    suggestShortfallSlotStarts({
                      sch: c.sch,
                      leaves: c.leaves,
                      adjs: c.adjs,
                      effIn: c.effIn,
                      effOut: c.effOut,
                      shortfall: c.shortfall,
                      disabledSet: disabledSlotSet,
                    })
                  )
                }
              >
                부족분 {fh(c.shortfall)}h 자동 선택
              </button>
            </p>
          )}

          {isMob && (
            <div className="fa-slot-tools">
              <button type="button" className="fa-btn sm" aria-label="이전 시간대" onClick={() => shiftSlots(-1)}>‹</button>
              <label>
                <input type="checkbox" checked={rangeMode} onChange={(e) => setRangeMode(e.target.checked)} />
                드래그로 구간 선택
              </label>
              <button type="button" className="fa-btn sm" aria-label="다음 시간대" onClick={() => shiftSlots(1)}>›</button>
            </div>
          )}
          {(() => {
            const hourGroups = [];
            for (const sl of workSlots) {
              const last = hourGroups[hourGroups.length - 1];
              if (!isMob && last && last.hour === sl.hour) last.span += 1;
              else hourGroups.push({ hour: isMob ? sl.startStr : sl.hour, span: 1 });
            }
            const colTemplate = `repeat(${workSlots.length}, minmax(0, 1fr))`;
            const selectedSet = new Set(selectedStarts);
            const activeSlotMap = new Map();
            workSlots.forEach((sl) => {
              if (!sl.isLunch && selectedSet.has(sl.startMin)) activeSlotMap.set(sl.startMin, true);
            });

            return (
              <div ref={slotScroll} className="fa-slot-scroll">
                <div
                  className="fa-slot-picker"
                  style={{ '--slot-count': workSlots.length }}
                  onMouseLeave={() => setHoverSlotStart(null)}
                >
                  <div className="fa-slot-hours" style={{ gridTemplateColumns: colTemplate }}>
                    {hourGroups.map((hg, idx) => (
                      <div key={`${hg.hour}-${idx}`} className="fa-slot-hour" style={{ gridColumn: `span ${hg.span}` }}>
                        {hg.hour}
                      </div>
                    ))}
                  </div>
                  <div
                    className={isMob && rangeMode ? 'fa-slot-cells is-range-mode' : 'fa-slot-cells'}
                    style={{ gridTemplateColumns: colTemplate }}
                    onPointerMove={moveTouch}
                    onPointerUp={endTouch}
                    onPointerCancel={endTouch}
                    onLostPointerCapture={endTouch}
                  >
                    {workSlots.map((sl, idx) => {
                      const covered = coveredSlotMap.get(sl.startMin);
                      const disabled = sl.isLunch || Boolean(covered);
                      const isSel = activeSlotMap.has(sl.startMin);
                      const prevSl = idx > 0 ? workSlots[idx - 1] : null;
                      const isBlockStart = isSel && (!prevSl || !activeSlotMap.has(prevSl.startMin));
                      const nextSl = idx + 1 < workSlots.length ? workSlots[idx + 1] : null;
                      const isBlockEnd = isSel && (!nextSl || !activeSlotMap.has(nextSl.startMin));
                      const isHourEnd = nextSl && nextSl.hour !== sl.hour;
                      const isHovered = hoverSlotStart === sl.startMin;
                      const pillAlignClass =
                        idx <= 1 ? 'pill-left' : idx >= workSlots.length - 2 ? 'pill-right' : '';

                      return (
                        <button
                          key={sl.startMin}
                          type="button"
                          disabled={disabled}
                          aria-pressed={isSel}
                          aria-label={`${sl.label}${sl.isLunch ? ' (점심시간)' : covered ? ` (${covered.label})` : ''}`}
                          className={[
                            'fa-slot-cell',
                            isHourEnd ? 'hour-end' : '',
                            sl.isLunch ? 'is-lunch' : '',
                            covered?.kind === 'leave' ? 'is-covered-leave' : '',
                            covered?.kind === 'adj' ? 'is-covered-adj' : '',
                            isSel ? 'is-selected' : '',
                            isBlockStart ? 'is-block-start' : '',
                            isBlockEnd ? 'is-block-end' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onMouseEnter={() => setHoverSlotStart(sl.startMin)}
                          onFocus={() => setHoverSlotStart(sl.startMin)}
                          onBlur={() => setHoverSlotStart(null)}
                          onClick={() => {
                            // Native scrolling cancels the click, so a swipe never changes a slot.
                            if (tapToSelect) setSlotSelected(sl.startMin, !isSel);
                          }}
                          onPointerDown={(e) => {
                            if (tapToSelect || disabled || e.button !== 0 || e.isPrimary === false || touchDrag.current) return;
                            const shouldSelect = !selectedSet.has(sl.startMin);
                            if (e.pointerType === 'touch') {
                              touchDrag.current = {
                                id: e.pointerId, anchor: idx, last: idx, before: selectedStarts, select: shouldSelect,
                              };
                              setSlotSelected(sl.startMin, shouldSelect);
                              return;
                            }
                            e.preventDefault();
                            dragRef.current = { active: true, mode: shouldSelect };
                            setSlotSelected(sl.startMin, shouldSelect);
                            setHoverSlotStart(sl.startMin);
                          }}
                          onPointerEnter={() => {
                            setHoverSlotStart(sl.startMin);
                            if (!disabled && dragRef.current?.active) {
                              setSlotSelected(sl.startMin, dragRef.current.mode);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (tapToSelect || disabled) return;
                            if (e.key === ' ' || e.key === 'Enter') {
                              e.preventDefault();
                              setSlotSelected(sl.startMin, !selectedSet.has(sl.startMin));
                            }
                          }}
                        >
                          {disabled && <span className="fa-slot-status">{sl.isLunch ? '점심' : covered.label}</span>}
                          {isHovered && (
                            <span className={`fa-slot-pill ${pillAlignClass}`}>
                              {sl.label}
                              {sl.isLunch ? ' (점심)' : covered ? ` (${covered.label})` : ''}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="fa-slot-summary" aria-live="polite">
            <span>
              {selH > 0 ? (
                <>
                  선택 시간: <b style={{ color: 'var(--blue)' }}>{adjTimeRange}</b> (<b>{fh(selH)}h</b>)
                </>
              ) : (
                <span className="fa-mute">
                  {!isMob ? '위 시간표에서 조정할 30분 박스를 클릭하거나 드래그해 선택하세요.'
                    : rangeMode ? '칸을 드래그해 선택·해제하고, 위 시간 눈금을 밀어 이동하세요.'
                      : '좌우로 밀어 이동하세요. 한 칸을 누르면 30분씩 선택하거나 해제할 수 있습니다.'}
                </span>
              )}
            </span>
            {selH > 0 && (
              <button type="button" className="fa-btn sm" onClick={() => setSelectedStarts([])}>
                선택 초기화
              </button>
            )}
          </div>

          <p className="fa-small" style={{ margin: '6px 0 4px' }}>
            사용 후 예상 잔여:{' '}
            <b style={{ color: afterBal < 0 ? 'var(--red)' : 'var(--blue)' }}>
              {fh(rs.bal)}h → {fh(afterBal)}h
            </b>
            {afterBal < 0 ? ' (선사용 마이너스 · 팀장 승인 후 반영)' : ''}
          </p>
          <div className="fa-field-row">
            <label className="fa-label" style={{ flex: 1 }}>
              사용 사유
              <input
                className="fa-input"
                placeholder="예: 개인 용무로 17시 퇴근"
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="fa-btn primary"
              disabled={busy || selH <= 0}
              onClick={() => runBusy(() => onSubmitAdj(member, date, adjSlot, selH, adjReason, rs.bal, adjTimeRange))}
            >
              {db.settings?.approvalMode === 'auto' && afterBal >= 0 ? '즉시 사용' : '조정 사용 요청'}
            </button>
          </div>
        </div>
      )}

      <div className="fa-modal-box">
        <h4>
          <span>{isLead ? '5' : '4'}. 날짜 메모</span>
          <span className="fa-small fa-mute">팀 근태와 사유 모아보기에 함께 표시됩니다.</span>
        </h4>
        {canEdit ? (
          <div className="fa-field-row">
            <input
              className="fa-input"
              style={{ flex: 1 }}
              placeholder="예: 고객사 미팅, 외근 특이사항 등 메모 입력"
              value={memoText}
              onChange={(e) => setMemoText(e.target.value)}
            />
            <button
              type="button"
              className="fa-btn primary sm"
              disabled={busy}
              onClick={() => runBusy(() => onSaveMemo(member, date, memoText.trim()))}
            >
              저장
            </button>
            {c.memo && (
              <button
                type="button"
                className="fa-btn sm"
                disabled={busy}
                onClick={() => runBusy(() => onSaveMemo(member, date, ''))}
              >
                삭제
              </button>
            )}
          </div>
        ) : (
          <span className={`fa-small ${c.memo ? '' : 'fa-mute'}`}>{c.memo || '등록된 메모가 없습니다.'}</span>
        )}
      </div>

      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          닫기
        </button>
      </footer>
    </ModalWrap>
  );
}

export function CancelAdjModal({ db, adj, member, today, onClose, onConfirmCancel }) {
  const r = member ? curRound(db.rounds, member.id, today) : null;
  const rs = r ? roundStatsForMember(db, member, r, today) : { bal: 0 };
  const autoNow = db.settings?.approvalMode === 'auto';
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <ModalWrap onClose={onClose}>
      <h3>승인된 근무조정 취소 신청</h3>
      <p className="fa-small fa-subt">
        취소 승인 시 해당 날은 정상 근무 기준으로 돌아가며, 차감된 <b>{fh(adj.hours)}시간</b>이 현재 차수 잔여로 복원됩니다.
      </p>
      <div className="fa-modal-box">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <b>{member?.name}</b>
          <span className="fa-nw">{adj.date}</span>
          <span className="fa-badge blue">
            -{fh(adj.hours)}h ({formatAdjSlotLabel(adj)})
          </span>
        </div>
        <div className="fa-small fa-mute" style={{ marginTop: 4 }}>
          기존 사유: {adj.reason}
        </div>
        <div className="fa-small" style={{ marginTop: 6 }}>
          복원 후 예상 잔여:{' '}
          <b style={{ color: 'var(--green)' }}>
            {fh(rs.bal)}h → {fh(rs.bal + adj.hours)}h
          </b>
        </div>
      </div>
      <div className="fa-modal-box">
        <label className="fa-label">
          취소 사유
          <input
            className="fa-input"
            placeholder="예: 일정 변경으로 정상 근무 복귀"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      </div>
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          닫기
        </button>
        <button
          type="button"
          className="fa-btn amber"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirmCancel(adj, reason.trim() || '일정 변경으로 정상 근무 복귀', autoNow);
            } finally {
              setBusy(false);
            }
          }}
        >
          {autoNow ? '즉시 취소 및 시간 복원' : '취소 승인 요청'}
        </button>
      </footer>
    </ModalWrap>
  );
}

export function PeriodScheduleModal({ db, actor, activeTeamId, today, onClose, onSave }) {
  const isLead = actor.role === 'lead' || actor.role === 'admin';
  const [targetType, setTargetType] = useState('member');
  const [targetId, setTargetId] = useState(actor.id);
  const [start, setStart] = useState(`${today.slice(0, 7)}-01`);
  const [end, setEnd] = useState(addDays(addMonths(`${today.slice(0, 7)}-01`, 1), -1));
  const [inTime, setInTime] = useState('09:00');
  const [outTime, setOutTime] = useState('18:00');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const activeProjects = (db.projects || []).filter((p) => p.active);

  return (
    <ModalWrap onClose={onClose}>
      <h3>장기 근무시간 변경 (기간 일정 등록)</h3>
      <p className="fa-small fa-subt">
        한 달 이상 고객사 요청으로 근무시간이 바뀔 때 한 번만 등록합니다. 종료 후에는 기본 10:00~19:00으로 복귀합니다.
      </p>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label">
            적용 대상 구분
            <select
              className="fa-select"
              value={targetType}
              onChange={(e) => {
                const tp = e.target.value;
                setTargetType(tp);
                if (tp === 'member') setTargetId(actor.id);
                else if (tp === 'team') setTargetId(activeTeamId);
                else setTargetId(activeProjects[0]?.id || '');
              }}
            >
              <option value="member">개인</option>
              {isLead && <option value="team">팀 전체</option>}
              {isLead && activeProjects.length > 0 && <option value="project">프로젝트</option>}
            </select>
          </label>
          <label className="fa-label" style={{ flex: 1 }}>
            세부 대상
            <select className="fa-select" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              {targetType === 'member' &&
                (isLead ? db.members || [] : [actor]).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.dept})
                  </option>
                ))}
              {targetType === 'team' &&
                (db.teams || []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              {targetType === 'project' &&
                activeProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label">
            시작일
            <input type="date" className="fa-input" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="fa-label">
            종료일 (비우면 계속)
            <input type="date" className="fa-input" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label">
            출근
            <input type="time" className="fa-input" value={inTime} onChange={(e) => setInTime(e.target.value)} />
          </label>
          <label className="fa-label">
            퇴근
            <input type="time" className="fa-input" value={outTime} onChange={(e) => setOutTime(e.target.value)} />
          </label>
          <label className="fa-label" style={{ flex: 1 }}>
            사유
            <input
              className="fa-input"
              placeholder="예: 12월 고객사 오픈 지원"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        </div>
      </div>
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          취소
        </button>
        <button
          type="button"
          className="fa-btn primary"
          disabled={busy || !targetId || !start}
          onClick={async () => {
            setBusy(true);
            try {
              await onSave({ targetType, targetId, start, end: end || null, inTime, outTime, weekdaysOnly: true, reason: reason.trim() || '고객사 일정 변경' });
            } finally {
              setBusy(false);
            }
          }}
        >
          기간 일정 적용
        </button>
      </footer>
    </ModalWrap>
  );
}

export function RoundManageModal({
  db,
  member,
  today,
  onClose,
  onSaveRound,
  onDeleteRound,
  onReserveRound,
  onStartImmediate,
  onSaveManualAdj,
  onDeleteManualAdj,
  notify,
}) {
  const list = sortedRounds(db.rounds, member.id);
  const lastR = list[list.length - 1];
  const cur = curRound(db.rounds, member.id, today);
  const nxt = nextRound(db.rounds, member.id, today);
  const defStart = lastR ? addDays(lastR.end, 1) : today;
  const defMo = db.settings?.defaultRoundMonths || 3;
  const nextNo = list.reduce((mx, x) => Math.max(mx, x.no), 0) + 1;
  const hiHours = Number(db.settings?.hiHours ?? 20);

  const [edits, setEdits] = useState(() =>
    Object.fromEntries(list.map((r) => [r.start, { start: r.start, end: r.end }]))
  );
  const [rvStart, setRvStart] = useState(defStart);
  const [rvMonths, setRvMonths] = useState(defMo);
  const [rvEnd, setRvEnd] = useState(addDays(addMonths(defStart, defMo), -1));
  const [nrStart, setNrStart] = useState(today);
  const [nrMonths, setNrMonths] = useState(defMo);

  const defaultManualTarget = nxt?.start || cur?.start || lastR?.start || '';
  const [maRoundStart, setMaRoundStart] = useState(defaultManualTarget);
  const [maHours, setMaHours] = useState(1);
  const [maReason, setMaReason] = useState('');
  const [busy, setBusy] = useState(false);

  const myManuals = (db.manualAdjustments || []).filter((ma) => ma.empId === member.id);

  const handleRvChange = (nextS, nextM) => {
    setRvStart(nextS);
    setRvMonths(nextM);
    if (nextS) setRvEnd(addDays(addMonths(nextS, nextM), -1));
  };

  return (
    <ModalWrap xl onClose={onClose}>
      <h3>{member.name} · 초과시간 차수 · 수동보정 관리</h3>
      <p className="fa-small fa-subt">
        정산 기간은 기본 3~4개월이며, 법적 정산 이슈 방지를 위해 <b>시작일 + 최대 6개월 이내</b>로만 지정할 수 있습니다. 지난 차수 잔여는 자동 이월되지 않으며 필요 시 아래 수동보정으로 추가할 수 있습니다.
      </p>

      <div className="fa-table-wrap m-card-wrap" style={{ marginTop: 10 }}>
        <table className="fa-table m-cards">
          <thead>
            <tr>
              <th>차수</th>
              <th>상태</th>
              <th>시작일</th>
              <th>종료일 (최대 6개월)</th>
              <th className="n">적립/수동/사용</th>
              <th className="n">잔여</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.slice().reverse().map((r) => {
              const st = roundStatsForMember(db, member, r, today);
              const rb = roundPeriodBadge(r, today);
              const val = edits[r.start] || { start: r.start, end: r.end };
              const maxEnd = addDays(addMonths(val.start, 6), -1);
              return (
                <tr key={`${r.no}_${r.start}`}>
                  <td className="m-head fa-nw" data-label="차수">
                    <b>{r.no}차</b> <small className="fa-mute">{roundMonthsLabel(r)}</small>
                  </td>
                  <td className="fa-nw" data-label="상태">
                    <span className={`fa-badge ${rb.status === 'active' ? 'green' : rb.badgeClass}`}>
                      {rb.status === 'active' ? `진행중 ${rb.label}` : rb.label}
                    </span>
                  </td>
                  <td data-label="시작일">
                    <input
                      type="date"
                      className="fa-input"
                      style={{ width: 140 }}
                      value={val.start}
                      onChange={(e) => setEdits((prev) => ({ ...prev, [r.start]: { ...val, start: e.target.value } }))}
                    />
                  </td>
                  <td data-label="종료일">
                    <input
                      type="date"
                      className="fa-input"
                      style={{ width: 140 }}
                      max={maxEnd}
                      value={val.end}
                      onChange={(e) => setEdits((prev) => ({ ...prev, [r.start]: { ...val, end: e.target.value } }))}
                    />
                  </td>
                  <td className="n fa-nw fa-small" data-label="내역">
                    +{fh(st.ot)} / {st.manual >= 0 ? '+' : ''}
                    {fh(st.manual)} / -{fh(st.used)}
                  </td>
                  <td className="n" data-label="잔여">
                    <span className={`fa-badge ${st.bal > hiHours ? 'amber' : st.bal < 0 ? 'red' : 'blue'}`}>
                      {fh(st.bal)}h
                    </span>
                  </td>
                  <td className="fa-nw m-actions" data-label="관리">
                    <button
                      type="button"
                      className="fa-btn sm"
                      disabled={busy}
                      onClick={async () => {
                        if (!val.start || !val.end || val.end < val.start) return notify('날짜를 확인해 주세요');
                        if (val.end > maxEnd) return notify(`최대 6개월 한도(${maxEnd} 이내)를 초과했습니다`);
                        setBusy(true);
                        try {
                          await onSaveRound(member, r.no, val.start, val.end, sc === 'active', r.start);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      저장
                    </button>
                    {sc === 'reserved' && (
                      <button
                        type="button"
                        className="fa-btn sm danger"
                        style={{ marginLeft: 4 }}
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onDeleteRound(member, r.no, r.start);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        취소
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {onSaveManualAdj && (
        <div className="fa-modal-box">
          <h4>
            <span>조정시간 수동 보정 (+ / −)</span>
            <span className="fa-small fa-mute">연말 미소진 잔여 이월 등 수동 가감 · 이력 기록</span>
          </h4>
          <div className="fa-field-row">
            <label className="fa-label">
              대상 차수
              <select className="fa-select" value={maRoundStart} onChange={(e) => setMaRoundStart(e.target.value)}>
                {list.slice().reverse().map((r) => (
                  <option key={`opt_${r.no}_${r.start}`} value={r.start}>
                    {r.no}차 ({r.start} ~ {r.end})
                  </option>
                ))}
              </select>
            </label>
            <label className="fa-label">
              보정 시간 (+/−)
              <input
                type="number"
                className="fa-input"
                style={{ width: 92 }}
                step={0.5}
                value={maHours}
                onChange={(e) => setMaHours(e.target.value)}
              />
            </label>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignSelf: 'flex-end' }}>
              {[1, 2, 4, 8, -1, -2].map((h) => (
                <button
                  key={h}
                  type="button"
                  className="fa-btn sm"
                  style={{ minHeight: 30, padding: '2px 8px', fontSize: 11.5 }}
                  onClick={() => setMaHours(h)}
                >
                  {h > 0 ? `+${h}h` : `${h}h`}
                </button>
              ))}
            </div>
          </div>
          <div className="fa-field-row">
            <label className="fa-label" style={{ flex: 1 }}>
              보정 사유
              <input
                className="fa-input"
                placeholder="예: 2026년 미소진 잔여 이월"
                value={maReason}
                onChange={(e) => setMaReason(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="fa-btn primary sm"
              disabled={busy || !maRoundStart}
              onClick={async () => {
                const parsedH = Math.round(Number(maHours) * 10) / 10;
                if (!Number.isFinite(parsedH) || parsedH === 0) return notify('0이 아닌 0.5시간 단위 숫자를 입력해 주세요');
                const targetRound = list.find((r) => r.start === maRoundStart);
                setBusy(true);
                try {
                  await onSaveManualAdj(member, maRoundStart, targetRound?.no || 1, parsedH, maReason.trim() || '잔여 조정 수동보정');
                  setMaReason('');
                } finally {
                  setBusy(false);
                }
              }}
            >
              수동보정 추가
            </button>
          </div>
          {myManuals.length > 0 && (
            <div className="fa-req-list" style={{ marginTop: 8 }}>
              {myManuals.map((ma) => (
                <div key={ma.id} className="fa-req-row">
                  <div>
                    <span className={`fa-badge ${ma.hours >= 0 ? 'green' : 'red'}`}>
                      {ma.hours >= 0 ? '+' : ''}
                      {fh(ma.hours)}h
                    </span>{' '}
                    <b>{ma.roundNo}차</b> <small className="fa-mute">({ma.roundStart})</small>{' '}
                    <span>{ma.reason}</span>{' '}
                    <small className="fa-mute">· {ma.by} ({ma.at})</small>
                  </div>
                  {onDeleteManualAdj && (
                    <button
                      type="button"
                      className="fa-btn sm danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onDeleteManualAdj(member, ma);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      삭제
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="fa-modal-box">
        <h4>
          <span>다음 차수 기간 예약 ({nextNo}차)</span>
          <span className="fa-badge purple">현재 차수 유지 · 종료 다음 날 자동 전환</span>
        </h4>
        <div className="fa-field-row">
          <label className="fa-label">
            시작일
            <input type="date" className="fa-input" value={rvStart} onChange={(e) => handleRvChange(e.target.value, rvMonths)} />
          </label>
          <label className="fa-label">
            기간
            <select className="fa-select" value={rvMonths} onChange={(e) => handleRvChange(rvStart, Number(e.target.value))}>
              <option value={3}>3개월(기본)</option>
              <option value={4}>4개월(권장)</option>
              <option value={5}>5개월</option>
              <option value={6}>6개월(최대)</option>
            </select>
          </label>
          <label className="fa-label">
            종료 예정일
            <input type="date" className="fa-input" value={rvEnd} onChange={(e) => setRvEnd(e.target.value)} />
          </label>
          <button
            type="button"
            className="fa-btn primary"
            disabled={busy}
            onClick={async () => {
              if (!rvStart || !rvEnd || rvEnd < rvStart) return notify('예약 날짜를 확인해 주세요');
              const maxEnd = addDays(addMonths(rvStart, 6), -1);
              if (rvEnd > maxEnd) return notify(`최대 6개월 한도(${maxEnd} 이내)를 초과했습니다`);
              if (lastR && rvStart <= lastR.end) return notify(`이전 ${lastR.no}차 종료일(${lastR.end}) 이후 날짜로 예약해 주세요`);
              setBusy(true);
              try {
                await onReserveRound(member, nextNo, rvStart, rvEnd);
              } finally {
                setBusy(false);
              }
            }}
          >
            {nextNo}차 예약하기
          </button>
        </div>
        {nxt && (
          <p className="fa-small" style={{ color: 'var(--purple)', marginTop: 6 }}>
            이미 {nxt.no}차({nxt.start}~{nxt.end})가 예약되어 있습니다. 위 표에서 수정하거나 취소할 수 있습니다.
          </p>
        )}
      </div>

      <div className="fa-modal-box">
        <h4>
          <span>예외: 즉시 새 차수 전환</span>
          <span className="fa-small fa-mute">오늘({today}) 등 지정일 기준 즉시 전환 시 현재 차수 전날 종료</span>
        </h4>
        <div className="fa-field-row">
          <label className="fa-label">
            시작일
            <input type="date" className="fa-input" value={nrStart} onChange={(e) => setNrStart(e.target.value)} />
          </label>
          <label className="fa-label">
            기간
            <select className="fa-select" value={nrMonths} onChange={(e) => setNrMonths(Number(e.target.value))}>
              <option value={3}>3개월(기본)</option>
              <option value={4}>4개월(권장)</option>
              <option value={5}>5개월</option>
              <option value={6}>6개월(최대)</option>
            </select>
          </label>
          <button
            type="button"
            className="fa-btn sm"
            disabled={busy}
            onClick={async () => {
              if (!nrStart) return;
              setBusy(true);
              try {
                await onStartImmediate(member, nrStart, nrMonths);
              } finally {
                setBusy(false);
              }
            }}
          >
            즉시 새 차수 시작
          </button>
        </div>
      </div>

      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          닫기
        </button>
      </footer>
    </ModalWrap>
  );
}

export function BulkRoundModal({ db, candidates, preIds, today, onClose, onConfirm }) {
  const defMo = db.settings?.defaultRoundMonths || 3;
  const [months, setMonths] = useState(defMo);
  const [selected, setSelected] = useState(() => {
    const base = preIds?.length
      ? preIds
      : candidates.filter((c) => c.left <= (db.settings?.warnDays ?? 20)).map((c) => c.m.id);
    return new Set(base.length ? base : candidates.map((c) => c.m.id));
  });
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const toggleAll = (checked) => {
    setSelected(checked ? new Set(candidates.map((c) => c.m.id)) : new Set());
  };

  return (
    <ModalWrap wide onClose={onClose}>
      <h3>팀원 다음 차수 일괄 예약</h3>
      <p className="fa-small fa-subt">
        각 직원의 현재 차수 종료 다음 날부터 이어지는 차수를 한 번에 예약합니다. (최대 6개월 상한)
      </p>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label">
            예약 기간
            <select className="fa-select" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
              <option value={3}>3개월(기본)</option>
              <option value={4}>4개월(권장)</option>
              <option value={5}>5개월</option>
              <option value={6}>6개월(최대)</option>
            </select>
          </label>
          <span className="fa-small fa-mute">각 직원 현재 차수 종료 다음 날부터 {months}개월 자동 예약</span>
        </div>
      </div>
      <div className="fa-table-wrap m-card-wrap" style={{ marginTop: 10, maxHeight: 280, overflow: 'auto' }}>
        <table className="fa-table m-cards">
          <thead>
            <tr>
              <th className="fa-select-all">
                <label>
                  <input
                    type="checkbox"
                    aria-label="전체 선택"
                    checked={selected.size === candidates.length && candidates.length > 0}
                    onChange={(e) => toggleAll(e.target.checked)}
                  />
                  <span>전체 선택</span>
                </label>
              </th>
              <th>이름</th>
              <th>현재 차수</th>
              <th>종료일</th>
              <th>예약될 다음 차수</th>
            </tr>
          </thead>
          <tbody>
            {candidates.map((c) => {
              const ns = addDays(c.r.end, 1);
              const ne = addDays(addMonths(ns, months), -1);
              const rb = roundPeriodBadge(c.r, today, db.settings?.warnDays ?? 20);
              return (
                <tr key={c.m.id}>
                  <td data-label="선택">
                    <input
                      type="checkbox"
                      aria-label={`${c.m.name} 선택`}
                      checked={selected.has(c.m.id)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(c.m.id);
                        else next.delete(c.m.id);
                        setSelected(next);
                      }}
                    />
                  </td>
                  <td className="m-head" data-label="이름">
                    <b>{c.m.name}</b>
                  </td>
                  <td data-label="현재 차수">
                    {c.r.no}차{' '}
                    <span className={`fa-badge ${rb.badgeClass}`} style={{ fontSize: 10 }}>
                      {rb.label}
                    </span>
                  </td>
                  <td className="fa-nw" data-label="종료일">
                    {c.r.end}
                  </td>
                  <td className="fa-nw" data-label="다음 차수">
                    <b>{c.r.no + 1}차</b> · {ns} ~ {ne}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {errMsg && (
        <div className="fa-red-banner" style={{ marginTop: 10 }}>
          <span>{errMsg}</span>
        </div>
      )}
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" disabled={busy} onClick={onClose}>
          취소
        </button>
        <button
          type="button"
          className="fa-btn primary"
          disabled={busy || selected.size === 0}
          onClick={async () => {
            setErrMsg('');
            setBusy(true);
            try {
              await onConfirm(Array.from(selected), months);
            } catch (err) {
              setErrMsg(err?.message || '일괄 예약 저장에 실패했습니다.');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? '일괄 예약 처리 중...' : `선택 인원 다음 차수 일괄 예약 (${selected.size}명)`}
        </button>
      </footer>
    </ModalWrap>
  );
}

export function NewYearResetModal({ db, members, today, onClose, onConfirm }) {
  const defMo = db.settings?.defaultRoundMonths || 3;
  const [startDate, setStartDate] = useState('2027-01-01');
  const [months, setMonths] = useState(defMo);
  const [endDate, setEndDate] = useState(() => addDays(addMonths('2027-01-01', defMo), -1));
  const [selected, setSelected] = useState(() => new Set(members.map((m) => m.id)));
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const handleRangeChange = (nextStart, nextMo) => {
    setStartDate(nextStart);
    setMonths(nextMo);
    if (nextStart) setEndDate(addDays(addMonths(nextStart, nextMo), -1));
  };

  const toggleAll = (checked) => {
    setSelected(checked ? new Set(members.map((m) => m.id)) : new Set());
  };

  return (
    <ModalWrap wide onClose={onClose}>
      <h3>2027년 1월 1일 전원 1차 일괄 예약</h3>
      <p className="fa-small fa-subt">
        기존 차수는 시작일 전날({startDate ? addDays(startDate, -1) : '2026-12-31'})까지만 유지하고, 선택한 모든 직원의 다음 차수를 <b>{startDate}</b>부터 시작하는 <b>1차</b>로 일괄 예약합니다. 소진이 불가능한 직원의 미소진 잔여는 예약 후 각 직원의 <b>차수 · 수동보정</b>에서 직접 추가할 수 있습니다.
      </p>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label">
            1차 시작일
            <input type="date" className="fa-input" value={startDate} onChange={(e) => handleRangeChange(e.target.value, months)} />
          </label>
          <label className="fa-label">
            기간
            <select className="fa-select" value={months} onChange={(e) => handleRangeChange(startDate, Number(e.target.value))}>
              <option value={3}>3개월 (기본)</option>
              <option value={4}>4개월 (권장)</option>
              <option value={5}>5개월</option>
              <option value={6}>6개월 (최대)</option>
            </select>
          </label>
          <label className="fa-label">
            종료 예정일
            <input type="date" className="fa-input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </label>
        </div>
      </div>
      <div className="fa-table-wrap m-card-wrap" style={{ marginTop: 10, maxHeight: 280, overflow: 'auto' }}>
        <table className="fa-table m-cards">
          <thead>
            <tr>
              <th className="fa-select-all">
                <label>
                  <input
                    type="checkbox"
                    aria-label="전체 선택"
                    checked={selected.size === members.length && members.length > 0}
                    onChange={(e) => toggleAll(e.target.checked)}
                  />
                  <span>전체 선택</span>
                </label>
              </th>
              <th>이름</th>
              <th>팀</th>
              <th>현재 차수 · 잔여</th>
              <th>예약될 1차</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const r = curRound(db.rounds, m.id, today);
              const st = r ? roundStatsForMember(db, m, r, today) : { bal: 0 };
              const seg = segAt(m, today);
              const alreadyReserved = (db.rounds[m.id] || []).find((x) => x.start === startDate);
              return (
                <tr key={m.id}>
                  <td data-label="선택">
                    <input
                      type="checkbox"
                      aria-label={`${m.name} 선택`}
                      checked={selected.has(m.id)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(m.id);
                        else next.delete(m.id);
                        setSelected(next);
                      }}
                    />
                  </td>
                  <td className="m-head" data-label="이름">
                    <b>{m.name}</b>
                  </td>
                  <td data-label="팀">{seg?.teamId || m.dept}</td>
                  <td className="fa-nw" data-label="현재">
                    {r ? `${r.no}차 (~${r.end})` : '-'} · <b>{fh(st.bal)}h</b>
                  </td>
                  <td className="fa-nw" data-label="예약">
                    <span className="fa-badge purple">1차</span> {startDate} ~ {endDate}
                    {alreadyReserved && (
                      <span className="fa-badge green" style={{ marginLeft: 5, fontSize: 10 }}>
                        기예약 (~{alreadyReserved.end})
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {errMsg && (
        <div className="fa-red-banner" style={{ marginTop: 10 }}>
          <span>{errMsg}</span>
        </div>
      )}
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" disabled={busy} onClick={onClose}>
          취소
        </button>
        <button
          type="button"
          className="fa-btn primary"
          disabled={busy || selected.size === 0 || !startDate || !endDate || endDate < startDate}
          onClick={async () => {
            setErrMsg('');
            setBusy(true);
            try {
              await onConfirm(Array.from(selected), startDate, endDate);
            } catch (err) {
              setErrMsg(err?.message || '일괄 예약 저장에 실패했습니다.');
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? '일괄 예약 처리 중...' : `${selected.size}명 1차 일괄 예약 (${startDate})`}
        </button>
      </footer>
    </ModalWrap>
  );
}

export function MoveMemberModal({ db, movers, defaultTeam, today, onClose, onConfirm }) {
  const initialMove = resolveMoveModalDefaults({
    movers,
    defaultTeam,
    projects: db.projects,
    teams: db.teams,
    today,
  });
  const [teamId, setTeamId] = useState(initialMove.teamId);
  const [projectId, setProjectId] = useState(initialMove.projectId);
  const [fromDate, setFromDate] = useState(today);
  const [carryOver, setCarryOver] = useState(true);
  const [busy, setBusy] = useState(false);
  const nextMonthStart = addMonths(`${today.slice(0, 7)}-01`, 1);

  const moverSummaries = movers.map((m) => {
    const r = curRound(db.rounds, m.id, fromDate) || curRound(db.rounds, m.id, today);
    const st = r ? roundStatsForMember(db, m, r, today) : { ot: 0, manual: 0, used: 0, bal: 0 };
    return { m, r, st };
  });

  return (
    <ModalWrap onClose={onClose}>
      <h3>{movers.length}명 팀 · 프로젝트 구간 이동</h3>
      <p className="fa-small fa-subt">
        적용일 전날까지의 근태·초과기록은 기존 팀에 남고, 적용일부터 새 팀/프로젝트로 집계됩니다.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {movers.map((m) => (
          <span key={m.id} className="fa-badge blue">
            {m.name} ({segAt(m, today)?.teamId || m.dept})
          </span>
        ))}
      </div>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label">
            이동할 팀
            <select className="fa-select" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              {db.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="fa-label">
            프로젝트
            <select className="fa-select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="__keep">현재 프로젝트 유지</option>
              <option value="">프로젝트 미배정</option>
              {(db.projects || []).filter((p) => p.active).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="fa-label">
            적용 시작일
            <input type="date" className="fa-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </label>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <button type="button" className="fa-btn sm" onClick={() => setFromDate(today)}>
            오늘 ({today})
          </button>
          <button type="button" className="fa-btn sm" onClick={() => setFromDate(nextMonthStart)}>
            다음 달 1일 ({nextMonthStart})
          </button>
        </div>
      </div>
      <div className="fa-modal-box">
        <label className="fa-transfer-check">
          <input type="checkbox" checked={carryOver} onChange={(e) => setCarryOver(e.target.checked)} />
          <span>
            <b>기존 부서·프로젝트의 조정시간(발생·사용 잔여) 전부 이관하기</b>
          </span>
        </label>
        <p className="fa-small fa-subt" style={{ margin: '6px 0 0' }}>
          {carryOver
            ? '체크됨: 기존 부서·프로젝트에서 발생하고 사용한 조정시간을 초기화하지 않고 이동 후에도 그대로 유지·이관합니다.'
            : `미체크: 이동 전날(${addDays(fromDate, -1)})로 기존 차수를 마감해 두고, ${fromDate}부터 0.0h 새 차수로 시작합니다.`}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          {moverSummaries.map(({ m, st }) => (
            <span key={m.id} className={`fa-badge ${carryOver ? 'green' : 'gray'}`} style={{ fontSize: 11 }}>
              {m.name}: 현재 {fh(st.bal)}h (발생 +{fh(st.ot)}h / 사용 -{fh(st.used)}h) →{' '}
              {carryOver ? '전부 이관' : '0.0h 새로 시작'}
            </span>
          ))}
        </div>
      </div>
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          취소
        </button>
        <button
          type="button"
          className="fa-btn primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm(movers, teamId, projectId, fromDate, carryOver);
            } finally {
              setBusy(false);
            }
          }}
        >
          이동 적용
        </button>
      </footer>
    </ModalWrap>
  );
}

export function NoticeFormModal({ db, notice, defaultTeamId, onClose, onSave, onDelete, notify }) {
  const [teamId, setTeamId] = useState(notice ? notice.teamId : defaultTeamId || 'all');
  const [pinned, setPinned] = useState(notice ? !!notice.pinned : true);
  const [title, setTitle] = useState(notice?.title || '');
  const [content, setContent] = useState(notice?.content || '');
  const [busy, setBusy] = useState(false);

  return (
    <ModalWrap onClose={onClose}>
      <h3>{notice ? '팀장 공지 수정' : '새 팀장 공지 등록'}</h3>
      <p className="fa-small fa-subt">등록한 공지는 대상 팀원의 내 근태 · 팀 근태 상단에 즉시 표시됩니다.</p>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label" style={{ minWidth: 160 }}>
            대상 범위
            <select className="fa-select" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              <option value="all">전체 팀</option>
              {db.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, padding: '8px 4px', cursor: 'pointer' }}>
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
            중요 공지 상단 고정
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label" style={{ flex: 1 }}>
            공지 제목
            <input
              className="fa-input"
              placeholder="예: 연말 차수 마감 및 근무조정 신청 안내"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label" style={{ flex: 1 }}>
            공지 내용
            <textarea
              className="fa-input"
              rows={4}
              style={{ minHeight: 92, resize: 'vertical', lineHeight: 1.5 }}
              placeholder="팀원들이 확인할 안내 내용을 입력해 주세요"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </label>
        </div>
      </div>
      <footer>
        {notice && (
          <button
            type="button"
            className="fa-btn danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onDelete(notice);
              } finally {
                setBusy(false);
              }
            }}
          >
            삭제
          </button>
        )}
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          취소
        </button>
        <button
          type="button"
          className="fa-btn primary"
          disabled={busy}
          onClick={async () => {
            if (!title.trim()) return notify('공지 제목을 입력해 주세요');
            if (!content.trim()) return notify('공지 내용을 입력해 주세요');
            setBusy(true);
            try {
              await onSave({ ...notice, teamId, pinned, title: title.trim(), content: content.trim() });
            } finally {
              setBusy(false);
            }
          }}
        >
          {notice ? '공지 수정' : '공지 등록'}
        </button>
      </footer>
    </ModalWrap>
  );
}

export function NoticeDetailModal({ notice, isLead, onClose, onTogglePin, onEdit, onDelete }) {
  const tLabel = notice.teamId === 'all' ? '전체 팀' : notice.teamId;
  return (
    <ModalWrap onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        {notice.pinned && <span className="fa-badge amber">중요</span>}
        <span className={`fa-badge ${notice.teamId === 'all' ? 'purple' : 'blue'}`}>{tLabel}</span>
        <span className="fa-small fa-mute">
          {notice.authorName} {notice.authorRole} · {notice.createdAt}
          {notice.updatedAt && notice.updatedAt !== notice.createdAt ? ` (수정 ${notice.updatedAt})` : ''}
        </span>
      </div>
      <h3>{notice.title}</h3>
      <div className="fa-modal-box" style={{ whiteSpace: 'pre-line', fontSize: 13.5, lineHeight: 1.6 }}>
        {notice.content}
      </div>
      <footer>
        {isLead && (
          <>
            <button type="button" className="fa-btn sm" onClick={() => onTogglePin(notice)}>
              {notice.pinned ? '고정 해제' : '상단 고정'}
            </button>
            <button type="button" className="fa-btn sm" onClick={() => onEdit(notice)}>
              수정
            </button>
            <button type="button" className="fa-btn sm danger" onClick={() => onDelete(notice)}>
              삭제
            </button>
          </>
        )}
        <span className="fa-sp" />
        <button type="button" className="fa-btn primary" onClick={onClose}>
          확인
        </button>
      </footer>
    </ModalWrap>
  );
}

export function TeamDayModal({ db, teamId, initDate, isLead, onClose, onSave }) {
  const getTd = (dt) => ((db.teamDays || {})[teamId] || {})[dt] || { sch: '', note: '' };
  const [dt, setDt] = useState(initDate);
  const [sch, setSch] = useState(getTd(initDate).sch || '');
  const [note, setNote] = useState(getTd(initDate).note || '');
  const [busy, setBusy] = useState(false);
  const hasCur = Boolean(getTd(dt).sch || getTd(dt).note);

  return (
    <ModalWrap onClose={onClose}>
      <h3>
        팀 일정 · 특이사항 <span className="fa-mute">· {teamId}</span>
      </h3>
      <p className="fa-small fa-subt">
        {isLead ? '팀 근태 상단 팀 일정 줄에 표시할 일정과 특이사항(!)을 등록합니다.' : '팀장이 등록한 팀 일정과 특이사항입니다.'}
      </p>
      <div className="fa-modal-box">
        <div className="fa-field-row">
          <label className="fa-label">
            날짜
            <input
              type="date"
              className="fa-input"
              value={dt}
              disabled={!isLead}
              onChange={(e) => {
                const nextDt = e.target.value;
                setDt(nextDt);
                const next = getTd(nextDt);
                setSch(next.sch || '');
                setNote(next.note || '');
              }}
            />
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label" style={{ flex: 1 }}>
            팀 일정 <small className="fa-mute">(한 줄 · 상단 팀 일정 줄 표시)</small>
            <input
              className="fa-input"
              maxLength={40}
              placeholder="예: 정기 업데이트 QA, 주간 보고"
              value={sch}
              readOnly={!isLead}
              onChange={(e) => setSch(e.target.value)}
            />
          </label>
        </div>
        <div className="fa-field-row">
          <label className="fa-label" style={{ flex: 1 }}>
            특이사항 <small className="fa-mute">(일별 공유 사항 · 셀 우측 ! 표시)</small>
            <textarea
              className="fa-input"
              rows={3}
              maxLength={300}
              style={{ minHeight: 76, resize: 'vertical', lineHeight: 1.5 }}
              placeholder="예: 서버 점검 09:00~11:00, 고객사 검수 미팅"
              value={note}
              readOnly={!isLead}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>
      </div>
      <footer>
        {isLead && hasCur && (
          <button
            type="button"
            className="fa-btn danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(teamId, dt, '', '');
              } finally {
                setBusy(false);
              }
            }}
          >
            일정 삭제
          </button>
        )}
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          {isLead ? '취소' : '닫기'}
        </button>
        {isLead && (
          <button
            type="button"
            className="fa-btn primary"
            disabled={busy || !dt}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(teamId, dt, sch.trim(), note.trim());
              } finally {
                setBusy(false);
              }
            }}
          >
            일정 저장
          </button>
        )}
      </footer>
    </ModalWrap>
  );
}

export function MigrationSqlModal({ missingTables, sqlText, onClose, notify }) {
  return (
    <ModalWrap wide onClose={onClose}>
      <h3>Supabase 확장 테이블 SQL 안내</h3>
      <p className="fa-small fa-subt">
        캡스 출입·그룹웨어 휴가·단기 근무시간 예외·소명·현재 차수는 이미 Supabase와 실시간 연동 중입니다. 아래 확장 테이블(
        {missingTables.join(', ')})을 Supabase SQL Editor에서 한 번 실행하면 공지·팀 일정·조정 사용 신청·메모까지 DB에 영구 저장됩니다.
      </p>
      <div className="fa-modal-box">
        <pre
          style={{
            maxHeight: 320,
            overflow: 'auto',
            fontSize: 11.5,
            lineHeight: 1.45,
            whiteSpace: 'pre-wrap',
            fontFamily: 'var(--mono)',
          }}
        >
          {sqlText || '-- supabase/migrations/20261214_create_field_attendance_tables.sql 파일을 참고하세요.'}
        </pre>
      </div>
      <footer>
        <span className="fa-sp" />
        <button type="button" className="fa-btn" onClick={onClose}>
          닫기
        </button>
        <button
          type="button"
          className="fa-btn primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(sqlText || '');
              notify('SQL을 클립보드에 복사했습니다');
            } catch {
              notify('복사하지 못했습니다. 위 내용을 직접 선택해 복사해 주세요');
            }
          }}
        >
          SQL 복사
        </button>
      </footer>
    </ModalWrap>
  );
}
