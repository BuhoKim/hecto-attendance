'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Calendar, CheckCircle2, Clock, Megaphone, SlidersHorizontal } from 'lucide-react';
import {
  WEEKDAY_LABELS,
  accrualItemsForLead,
  addDays,
  buildAccrualHourOptions,
  calcDayForMember,
  calcDayGridScrollLeft,
  calcProjectedOtForTimes,
  curRound,
  diffDays,
  dow,
  ds,
  expiringForLead,
  fh,
  formatAdjSlotLabel,
  getDayKind,
  getHolidayNameFromMaps,
  highBalanceForLead,
  isActiveOn,
  nextRound,
  normalizeTeamKey,
  resolveMoveModalDefaults,
  roundMonthsLabel,
  roundPeriodBadge,
  roundStatsForMember,
  roundStatus,
  segAt,
  sortedRounds,
} from '@/lib/fieldAttendanceEngine';

/** Render a compact role/type badge when the member has a non-regular label (e.g. 팀장, 프리랜서). */
function renderEmpTypeBadge(empType) {
  if (!empType || empType === '정규직') return null;
  return (
    <span className={`fa-badge ${empType === '프리랜서' ? 'purple' : 'gray'}`} style={{ fontSize: 10, padding: '1px 5px' }}>
      {empType}
    </span>
  );
}

/** Shorten verbose HR leave names (e.g. "2시간휴가H[15-17]") so calendar chips stay compact. */
function shortLeaveLabel(lv, compact = false) {
  let label = String(lv?.label || '휴가')
    .replace(/\s*H?\[[^\]]*\]/g, '')
    .trim();
  if (/2시간|반반차/.test(label) || (Number(lv?.hours) > 0 && Number(lv?.hours) <= 2)) {
    return '2h휴가';
  }
  label = label.replace('[오후]', '↓').replace('오전', 'AM').replace('오후', 'PM').replace(/\s+/g, '');
  if (compact && label.length > 5) {
    return `${label.slice(0, 4)}…`;
  }
  return label;
}

function CompactDayChips({ day }) {
  const chips = [];
  const used = day.approvedAdj - day.cancelPendingAdj;
  if (day.missingOut && !day.appeal) chips.push(['red', '누락']);
  else if (day.appeal?.status === 'pending') chips.push(['wait', '소명']);
  else if (day.shortfall > 0) chips.push(['red', '부족']);
  if (day.cancelPendingAdj > 0) chips.push(['wait', '취소중']);
  if (day.pendingAdj > 0) chips.push(['wait', '대기']);
  if (day.pendingOt > 0) chips.push(['wait', `대기+${Number(fh(day.pendingOt))}h`]);
  if (day.ot > 0) chips.push(['amber', `+${Number(fh(day.ot))}h`]);
  if (used > 0) chips.push(['blue', `-${Number(fh(used))}h`]);
  day.leaves.forEach((leave) => {
    const label = shortLeaveLabel(leave, true).replace('AM반차', '오전').replace('PM반차', '오후');
    chips.push(['cyan', label.length > 3 ? '휴가' : label]);
  });
  if (day.sch?.badge) chips.push(['purple', '변경']);
  return (
    <div className="fa-day-chips">
      {chips.slice(0, chips.length > 2 ? 1 : 2).map(([tone, text], i) => (
        <span key={i} className={`fa-badge ${tone}`}>{text}</span>
      ))}
      {chips.length > 2 && <span className="fa-badge gray">외 {chips.length - 1}건</span>}
    </div>
  );
}

function MobileFold({ mobile, title, children }) {
  if (!mobile) return children;
  if (!title) return null;
  return (
    <details className="fa-fold">
      <summary>{title}</summary>
      <div className="fa-fold-body">{children}</div>
    </details>
  );
}

function teamNotices(notices, teamId) {
  return (notices || []).filter((n) => !teamId || teamId === 'all' || n.teamId === 'all'
    || normalizeTeamKey(n.teamId) === normalizeTeamKey(teamId));
}

function alertTitle(expiring, high, notices = [], canPost = false, extra = [], pendingAccruals = 0) {
  return [
    ...extra,
    pendingAccruals > 0 && `전날 승인 ${pendingAccruals}건`,
    expiring.length > 0 && `마감 임박 ${expiring.length}명`,
    high.length > 0 && `잔여 초과 ${high.length}명`,
    notices.length ? `공지 ${notices.length}건` : canPost && '공지 등록',
  ].filter(Boolean).join(' · ');
}

function LeadOverviewCards({
  db,
  today,
  expList = [],
  hiList = [],
  pendingAccruals = [],
  showAccrual = true,
  mode = 'my',
  onOpenDay,
  onOpenRoundModal,
  onOpenBulkRound,
  onBulkDecideAccrual,
  onSwitchTab,
}) {
  const [expandAccrual, setExpandAccrual] = useState(false);
  const [expandExp, setExpandExp] = useState(false);
  const [expandHi, setExpandHi] = useState(false);

  const hasCards = showAccrual || expList.length > 0 || hiList.length > 0;
  if (!hasCards) return null;

  const hiHours = Number(db.settings?.hiHours ?? 20);
  const unres = expList.filter((x) => !x.nxt);
  const yesterday = addDays(today, -1);
  const yesterdayCount = pendingAccruals.filter((x) => x.d === yesterday).length;
  const totalPendingH = pendingAccruals.reduce((s, x) => s + Number(x.pendingOt || 0), 0);

  const visibleAccruals = expandAccrual ? pendingAccruals : pendingAccruals.slice(0, 3);
  const visibleExp = expandExp ? expList : expList.slice(0, 3);
  const visibleHi = expandHi ? hiList : hiList.slice(0, 3);

  return (
    <div className="fa-lead-summary-grid">
      {showAccrual && (
        <div className={`fa-summary-card ${pendingAccruals.length > 0 ? 'is-blue' : ''}`}>
          <div className="fa-summary-head">
            <div className="fa-summary-title">
              <CheckCircle2 size={15} color={pendingAccruals.length > 0 ? 'var(--blue)' : 'var(--text-3)'} />
              <span>전날 조정 승인</span>
              {pendingAccruals.length > 0 ? (
                <span className="fa-badge blue">
                  {pendingAccruals.length}건 · +{fh(totalPendingH)}h
                </span>
              ) : (
                <span className="fa-badge gray">대기 0건</span>
              )}
              {yesterdayCount > 0 && pendingAccruals.length !== yesterdayCount && (
                <span className="fa-badge wait" style={{ fontSize: 10 }}>전날 {yesterdayCount}</span>
              )}
            </div>
            <div className="fa-summary-actions">
              {pendingAccruals.length > 0 && onBulkDecideAccrual && (
                <button
                  type="button"
                  className="fa-btn primary sm"
                  onClick={() => onBulkDecideAccrual(pendingAccruals, 'approved')}
                >
                  일괄 승인
                </button>
              )}
              {mode !== 'ot' && (
                <button type="button" className="fa-btn sm" onClick={() => onSwitchTab('ot')}>
                  상세
                </button>
              )}
            </div>
          </div>
          {pendingAccruals.length > 0 ? (
            <div className="fa-summary-chips">
              {visibleAccruals.map((item) => (
                <button
                  key={`${item.m.id}_${item.d}`}
                  type="button"
                  className="fa-exp-chip"
                  onClick={() => onOpenDay?.(item.m.id, item.d)}
                  title={`${item.m.name} ${item.d} 퇴근 ${item.effOut || '-'} · 클릭해 상세 승인`}
                >
                  <b>{item.m.name}</b>
                  <span className="fa-small fa-mute">{item.d.slice(5)}</span>
                  <span className="fa-badge blue" style={{ fontSize: 10, padding: '1px 5px' }}>
                    +{fh(item.pendingOt)}h
                  </span>
                </button>
              ))}
              {pendingAccruals.length > 3 && (
                <button type="button" className="fa-exp-chip" onClick={() => setExpandAccrual((v) => !v)}>
                  {expandAccrual ? '접기' : `+${pendingAccruals.length - 3}건`}
                </button>
              )}
            </div>
          ) : (
            <div className="fa-small fa-mute">전날 퇴근 기준 승인 대기 건이 없습니다.</div>
          )}
        </div>
      )}

      {expList.length > 0 && (
        <div className="fa-summary-card is-amber">
          <div className="fa-summary-head">
            <div className="fa-summary-title">
              <AlertTriangle size={15} color="var(--amber)" />
              <span>차수 마감 임박</span>
              <span className="fa-badge amber">{expList.length}명</span>
              <span className={`fa-badge ${unres.length > 0 ? 'red' : 'green'}`} style={{ fontSize: 10 }}>
                {unres.length > 0 ? `미예약 ${unres.length}` : '모두 예약'}
              </span>
            </div>
            <div className="fa-summary-actions">
              {unres.length > 0 && (
                <button
                  type="button"
                  className="fa-btn primary sm"
                  onClick={() => onOpenBulkRound(unres.map((x) => x.m.id))}
                >
                  일괄 예약
                </button>
              )}
              {mode !== 'ot' && (
                <button type="button" className="fa-btn sm" onClick={() => onSwitchTab('ot')}>
                  상세
                </button>
              )}
            </div>
          </div>
          <div className="fa-summary-chips">
            {visibleExp.map((x) => {
              const rb = roundPeriodBadge(x.r, today, db.settings?.warnDays ?? 20);
              return (
                <button
                  key={x.m.id}
                  type="button"
                  className="fa-exp-chip"
                  onClick={() => onOpenRoundModal(x.m.id)}
                  title={`클릭해서 ${x.m.name} 차수 관리·예약`}
                >
                  <b>{x.m.name}</b>
                  <span className="fa-badge red" style={{ fontSize: 10, padding: '1px 5px' }}>
                    {rb.label}
                  </span>
                  <span className="fa-num">{fh(x.st.bal)}h</span>
                </button>
              );
            })}
            {expList.length > 3 && (
              <button type="button" className="fa-exp-chip" onClick={() => setExpandExp((v) => !v)}>
                {expandExp ? '접기' : `+${expList.length - 3}명`}
              </button>
            )}
          </div>
        </div>
      )}

      {hiList.length > 0 && (
        <div className="fa-summary-card is-amber">
          <div className="fa-summary-head">
            <div className="fa-summary-title">
              <Clock size={15} color="var(--amber)" />
              <span>조정 {fh(hiHours)}h 초과</span>
              <span className="fa-badge amber">{hiList.length}명</span>
            </div>
            <div className="fa-summary-actions">
              {mode !== 'ot' && (
                <button type="button" className="fa-btn sm" onClick={() => onSwitchTab('ot')}>
                  상세
                </button>
              )}
            </div>
          </div>
          <div className="fa-summary-chips">
            {visibleHi.map((x) => (
              <button
                key={x.m.id}
                type="button"
                className="fa-exp-chip"
                onClick={() => onOpenRoundModal(x.m.id)}
                title={`클릭해서 ${x.m.name} 차수·수동보정 확인`}
              >
                <b>{x.m.name}</b>
                <span className="fa-badge amber" style={{ fontSize: 10, padding: '1px 6px' }}>
                  {fh(x.st.bal)}h
                </span>
              </button>
            ))}
            {hiList.length > 3 && (
              <button type="button" className="fa-exp-chip" onClick={() => setExpandHi((v) => !v)}>
                {expandHi ? '접기' : `+${hiList.length - 3}명`}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function LeadExpiryBanner({
  db,
  expList,
  mode = 'ot',
  isMob,
  onOpenRoundModal,
  onOpenBulkRound,
  onSwitchTab,
}) {
  const [mobOpen, setMobOpen] = useState(false);
  if (!expList.length) return null;
  const unres = expList.filter((x) => !x.nxt);

  if (isMob && !mobOpen) {
    return (
      <div className="fa-mob-bar amber">
        <div className="fa-mob-main">
          <AlertTriangle size={15} />
          <span className="fa-mob-txt">
            <b>팀원 마감 임박 {expList.length}명</b> · {unres.length ? `미예약 ${unres.length}명` : '모두 예약됨'}
          </span>
        </div>
        {unres.length > 0 && (
          <button type="button" className="fa-mob-btn" onClick={() => onOpenBulkRound(unres.map((x) => x.m.id))}>
            일괄예약
          </button>
        )}
        <button type="button" className="fa-mob-btn" onClick={() => setMobOpen(true)}>
          펼치기 ▾
        </button>
      </div>
    );
  }

  return (
    <div className="fa-amber-banner">
      <div className="fa-banner-left" style={{ alignItems: 'flex-start' }}>
        <AlertTriangle size={18} />
        <div style={{ flex: 1 }}>
          <div>
            <b>팀원 차수 마감 임박 {expList.length}명</b>{' '}
            <span className="fa-small">
              ({db.settings?.warnDays ?? 20}일 이내 종료 · 최대 6개월 한도 내 다음 차수 예약 필요)
            </span>
            {unres.length > 0 ? (
              <span className="fa-badge red" style={{ marginLeft: 6 }}>
                다음 차수 미예약 {unres.length}명
              </span>
            ) : (
              <span className="fa-badge green" style={{ marginLeft: 6 }}>
                모두 다음 차수 예약됨
              </span>
            )}
          </div>
          <div className="fa-exp-chip-row">
            {expList.map((x) => {
              const rb = roundPeriodBadge(x.r, today, db.settings?.warnDays ?? 20);
              return (
                <button
                  key={x.m.id}
                  type="button"
                  className="fa-exp-chip"
                  onClick={() => onOpenRoundModal(x.m.id)}
                  title={`클릭해서 ${x.m.name} 차수 관리·예약`}
                >
                  <b>{x.m.name}</b>
                  <span className="fa-badge red" style={{ fontSize: 10, padding: '1px 5px' }}>
                    {rb.label}
                  </span>
                  <span className="fa-num" style={{ color: x.st.bal >= (db.settings?.hiHours || 20) ? 'var(--amber)' : undefined }}>
                    {fh(x.st.bal)}h
                  </span>
                  {x.nxt ? (
                    <span className="fa-badge purple" style={{ fontSize: 10, padding: '1px 6px' }}>
                      {x.nxt.no}차 예약 ({x.nxt.start.slice(5)}~)
                    </span>
                  ) : (
                    <span className="fa-badge wait" style={{ fontSize: 10, padding: '1px 6px' }}>
                      미예약
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="fa-banner-actions">
        {unres.length > 0 && (
          <button type="button" className="fa-btn primary sm" onClick={() => onOpenBulkRound(unres.map((x) => x.m.id))}>
            다음 차수 일괄 예약 ({unres.length}명)
          </button>
        )}
        {mode !== 'ot' && (
          <button type="button" className="fa-btn sm" onClick={() => onSwitchTab('ot')}>
            초과시간 탭
          </button>
        )}
        {isMob && (
          <button type="button" className="fa-btn sm" onClick={() => setMobOpen(false)}>
            접기 ▴
          </button>
        )}
      </div>
    </div>
  );
}

export function LeadHighBalanceBanner({
  db,
  hiList,
  mode = 'ot',
  isMob,
  onOpenRoundModal,
  onSwitchTab,
}) {
  const [mobOpen, setMobOpen] = useState(false);
  if (!hiList.length) return null;
  const hiHours = Number(db.settings?.hiHours ?? 20);

  if (isMob && !mobOpen) {
    return (
      <div className="fa-mob-bar amber">
        <div className="fa-mob-main">
          <Clock size={15} />
          <span className="fa-mob-txt">
            <b>조정 {fh(hiHours)}h 초과 {hiList.length}명</b> · 최고 {hiList[0].m.name} {fh(hiList[0].st.bal)}h
          </span>
        </div>
        <button type="button" className="fa-mob-btn" onClick={() => setMobOpen(true)}>
          펼치기 ▾
        </button>
      </div>
    );
  }

  return (
    <div className="fa-amber-banner">
      <div className="fa-banner-left" style={{ alignItems: 'flex-start' }}>
        <Clock size={18} />
        <div style={{ flex: 1 }}>
          <div>
            <b>팀원 조정 {fh(hiHours)}시간 초과 {hiList.length}명</b>{' '}
            <span className="fa-small">(기준 {fh(hiHours)}h 초과 보유 · 근무조정 사용 일정 조율 권장)</span>
          </div>
          <div className="fa-exp-chip-row">
            {hiList.map((x) => {
              const rb = roundPeriodBadge(x.r, today, db.settings?.warnDays ?? 20);
              return (
                <button
                  key={x.m.id}
                  type="button"
                  className="fa-exp-chip"
                  onClick={() => onOpenRoundModal(x.m.id)}
                  title={`클릭해서 ${x.m.name} 차수·수동보정 확인`}
                >
                  <b>{x.m.name}</b>
                  <span className="fa-badge amber" style={{ fontSize: 10, padding: '1px 6px' }}>
                    {fh(x.st.bal)}h
                  </span>
                  <span className="fa-small fa-mute">{rb.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="fa-banner-actions">
        {mode !== 'ot' && (
          <button type="button" className="fa-btn sm" onClick={() => onSwitchTab('ot')}>
            초과시간 탭
          </button>
        )}
        {isMob && (
          <button type="button" className="fa-btn sm" onClick={() => setMobOpen(false)}>
            접기 ▴
          </button>
        )}
      </div>
    </div>
  );
}

export function NoticeBoard({
  notices,
  targetTeamId,
  isLead,
  isMob,
  noticeAll,
  mobNoticeOpen,
  onToggleNoticeAll,
  onToggleMobNotice,
  onOpenNoticeForm,
  onViewNotice,
}) {
  const tName = targetTeamId && targetTeamId !== 'all' ? targetTeamId : '전체 팀';
  const list = teamNotices(notices, targetTeamId)
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.createdAt).localeCompare(String(a.createdAt)));

  if (!list.length) {
    if (!isLead) return null;
    if (isMob && !mobNoticeOpen) {
      return (
        <div className="fa-mob-bar blue">
          <div className="fa-mob-main">
            <Megaphone size={15} color="var(--blue)" />
            <span className="fa-badge blue" style={{ fontSize: 10, padding: '1px 6px', flexShrink: 0 }}>
              공지 0
            </span>
            <span className="fa-mob-txt fa-mute">등록된 공지 없음</span>
          </div>
          <button type="button" className="fa-mob-btn" onClick={() => onOpenNoticeForm(null, targetTeamId)}>
            + 공지 등록
          </button>
        </div>
      );
    }
    return (
      <div className="fa-notice-empty-bar">
        <div className="fa-notice-title" style={{ fontSize: 13 }}>
          <Megaphone size={15} color="var(--blue)" />
          <span>팀장 공지</span>
          <span className="fa-badge gray">{tName} · 0건</span>
        </div>
        <button type="button" className="fa-btn primary sm" onClick={() => onOpenNoticeForm(null, targetTeamId)}>
          + 공지 등록
        </button>
      </div>
    );
  }
  const visible = noticeAll ? list : list.slice(0, 2);

  if (isMob && !mobNoticeOpen) {
    const top = list[0];
    return (
      <div className="fa-mob-bar blue">
        <div
          className="fa-mob-main"
          style={top ? { cursor: 'pointer' } : undefined}
          onClick={() => top && onViewNotice(top)}
        >
          <Megaphone size={15} color="var(--blue)" />
          <span className="fa-badge blue" style={{ fontSize: 10, padding: '1px 6px', flexShrink: 0 }}>
            공지 {list.length}
          </span>
          <span className="fa-mob-txt">
            {top ? (
              <>
                {top.pinned && <b>[중요] </b>}
                {top.title}
              </>
            ) : (
              <span className="fa-mute">등록된 공지 없음</span>
            )}
          </span>
        </div>
        {isLead && (
          <button type="button" className="fa-mob-btn" onClick={() => onOpenNoticeForm(null, targetTeamId)}>
            +
          </button>
        )}
        {list.length > 0 && (
          <button type="button" className="fa-mob-btn" onClick={onToggleMobNotice}>
            목록 ▾
          </button>
        )}
      </div>
    );
  }

  return (
    <section className="fa-notice-board">
      <div className="fa-notice-head">
        <div className="fa-notice-title">
          <Megaphone size={16} color="var(--blue)" />
          <span>팀장 공지</span>
          <span className="fa-badge blue">
            {tName} · {list.length}건
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {list.length > 2 && (
            <button type="button" className="fa-btn sm" onClick={onToggleNoticeAll}>
              {noticeAll ? '접기' : `전체 공지 보기 (${list.length})`}
            </button>
          )}
          {isLead && (
            <button type="button" className="fa-btn primary sm" onClick={() => onOpenNoticeForm(null, targetTeamId)}>
              + 공지 등록
            </button>
          )}
          {isMob && (
            <button type="button" className="fa-btn sm" onClick={onToggleMobNotice}>
              접기 ▴
            </button>
          )}
        </div>
      </div>

      {visible.length > 0 ? (
        <div className="fa-notice-list">
          {visible.map((n) => (
            <button key={n.id} type="button" className={`fa-notice-item ${n.pinned ? 'pinned' : ''}`} onClick={() => onViewNotice(n)}>
              <div className="fa-notice-main">
                <div className="fa-notice-top">
                  {n.pinned && (
                    <span className="fa-badge amber" style={{ fontSize: 10, padding: '1px 6px' }}>
                      중요
                    </span>
                  )}
                  <span className={`fa-badge ${n.teamId === 'all' ? 'purple' : 'gray'}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                    {n.teamId === 'all' ? '전체 공지' : n.teamId}
                  </span>
                  <span>{n.title}</span>
                </div>
                <div className="fa-notice-body">{n.content}</div>
              </div>
              <div className="fa-notice-meta">
                {n.authorName} {n.authorRole} · {n.createdAt}
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="fa-small fa-mute">등록된 공지가 없습니다. 우측 + 공지 등록 버튼으로 팀원에게 안내 사항을 올릴 수 있습니다.</div>
      )}
    </section>
  );
}

function MyProjectStatusStrip({ db, actor, today, targetTeamId, isLead, noticeCount, onOpenNoticeForm }) {
  const projects = db.projects || [];
  const mySeg = segAt(actor, today);
  const myProj = projects.find((p) => p.id === mySeg?.projectId) || null;
  const nextAssign = (actor?.assign || [])
    .filter((a) => a.from && a.from > today)
    .sort((a, b) => a.from.localeCompare(b.from))[0] || null;
  const nextProj = nextAssign?.projectId
    ? projects.find((p) => p.id === nextAssign.projectId) || null
    : null;

  return (
    <section className="fa-top-strip">
      <div className="fa-top-strip-left">
        <span className="fa-card-title" style={{ fontSize: 13.5 }}>내 프로젝트 현황</span>
        <span className="fa-badge gray">내 소속: {mySeg?.teamId || actor.dept || '-'}</span>
        {myProj ? (
          <span className="fa-badge blue">
            내 프로젝트:{' '}
            <span className="fa-pj" style={{ '--c': myProj.color, marginLeft: 4 }}>
              {myProj.name}
            </span>
          </span>
        ) : (
          <span className="fa-badge wait">내 프로젝트: 미배정</span>
        )}
        {myProj && mySeg?.from && (
          <span className="fa-small fa-mute">
            배정 기간: {mySeg.from} ~ {mySeg.to || '진행 중'}
          </span>
        )}
        {nextAssign && (
          <span className="fa-badge purple" style={{ fontSize: 11 }}>
            예정 ({nextAssign.from}~): {nextProj ? `${nextAssign.teamId} · ${nextProj.name}` : nextAssign.teamId}
          </span>
        )}
      </div>
      {isLead && noticeCount === 0 && (
        <div className="fa-top-strip-right">
          <span className="fa-badge gray" style={{ fontSize: 11 }}>팀장 공지 0건</span>
          <button type="button" className="fa-btn primary sm" onClick={() => onOpenNoticeForm(null, targetTeamId)}>
            + 공지 등록
          </button>
        </div>
      )}
    </section>
  );
}

export function MyAttendanceView({
  db,
  actor,
  ym,
  today,
  activeTeamId,
  isMob,
  noticeAll,
  mobNoticeOpen,
  onToggleNoticeAll,
  onToggleMobNotice,
  onShiftMonth,
  onOpenDay,
  onOpenPeriod,
  onOpenRoundModal,
  onOpenBulkRound,
  onOpenCancelAdj,
  onWithdrawAdj,
  onOpenNoticeForm,
  onViewNotice,
  onBulkDecideAccrual,
  onSwitchTab,
}) {
  const [myHiOpen, setMyHiOpen] = useState(false);
  const [myExpOpen, setMyExpOpen] = useState(false);
  const [y, m] = ym;
  const f = ds(y, m, 1);
  const l = ds(y, m, new Date(y, m, 0).getDate());
  const myTeamId = segAt(actor, today)?.teamId || activeTeamId;
  const r = curRound(db.rounds, actor.id, today);
  const nxt = nextRound(db.rounds, actor.id, today);
  const rs = r ? roundStatsForMember(db, actor, r, today) : { ot: 0, used: 0, pending: 0, bal: 0, missing: 0 };
  const left = r ? Math.max(0, diffDays(today, r.end)) : 0;
  const pct = r ? Math.min(100, Math.max(0, Math.round(100 * (1 - left / Math.max(1, diffDays(r.start, r.end)))))) : 0;
  const isLead = actor.role === 'lead' || actor.role === 'admin';
  const leadExp = isLead ? expiringForLead(db, actor, today) : [];
  const leadHi = isLead ? highBalanceForLead(db, actor, today) : [];
  const leadAccruals = isLead ? accrualItemsForLead(db, actor, today) : [];
  const myTeamNotices = teamNotices(db.notices, myTeamId);

  let mOt = 0;
  let mPendingOt = 0;
  let mUsed = 0;
  let mLeave = 0;
  let mMissing = 0;
  let firstMissingDate = '';
  for (let d = f; d <= l; d = addDays(d, 1)) {
    const c = calcDayForMember(db, actor, d, today);
    mOt += c.ot;
    mPendingOt += c.pendingOt || 0;
    mUsed += c.approvedAdj;
    mLeave += c.leaveH;
    if (c.missingOut && !c.appeal) {
      mMissing += 1;
      if (!firstMissingDate) firstMissingDate = d;
    }
  }

  const firstDow = dow(f);
  const leadOffset = firstDow === 0 ? 6 : firstDow - 1;
  let cur = addDays(f, -leadOffset);
  const weeks = [];
  while (cur <= l) {
    const w = [];
    for (let i = 0; i < 7; i += 1) {
      w.push(cur);
      cur = addDays(cur, 1);
    }
    weeks.push(w);
  }

  const myReqs = [
    ...(db.adjRequests || [])
      .filter((x) => x.empId === actor.id)
      .map((x) => ({
        raw: x,
        id: x.id,
        reqType: 'adj',
        kind: '조정 사용',
        date: x.date,
        detail: `-${fh(x.hours)}h (${formatAdjSlotLabel(x)})`,
        reason: x.status === 'cancel_pending' ? `[취소사유] ${x.cancelReason || ''} (기존: ${x.reason})` : x.reason,
        status: x.status,
      })),
    ...(db.appeals || [])
      .filter((x) => x.empId === actor.id)
      .map((x) => ({
        raw: x,
        id: x.id,
        reqType: 'app',
        kind: x.origOutTime ? '퇴근 보정' : '누락 소명',
        date: x.date,
        detail: x.origOutTime ? `${x.origOutTime} → ${x.outTime} (${x.evidence})` : `${x.inTime || '-'}~${x.outTime || '-'} (${x.evidence})`,
        reason: x.reason,
        status: x.status,
      })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const hiHours = Number(db.settings?.hiHours ?? 20);
  const warnDays = db.settings?.warnDays ?? 20;
  const rb = r ? roundPeriodBadge(r, today, warnDays) : null;
  const ddayText = rb ? rb.label : '-';
  const balAccent = rs.bal < 0 ? 'var(--red)' : rs.bal > hiHours ? 'var(--amber)' : 'var(--blue)';
  const myExpiry = r && r.end >= today && left <= warnDays && rs.bal !== 0;
  const myHi = Boolean(r && rs.bal > hiHours);

  return (
    <>
      <MyProjectStatusStrip
        db={db}
        actor={actor}
        today={today}
        targetTeamId={myTeamId}
        isLead={isLead}
        noticeCount={myTeamNotices.length}
        onOpenNoticeForm={onOpenNoticeForm}
      />

      <MobileFold mobile={isMob} title={alertTitle(leadExp, leadHi, myTeamNotices, false, [
        mMissing > 0 && `퇴근 누락 ${mMissing}건`, myExpiry && `내 마감 ${ddayText}`, myHi && `내 잔여 ${fh(hiHours)}h 초과`,
      ], leadAccruals.length)}>
        {myHi && (
          isMob && !myHiOpen ? (
            <div className="fa-mob-bar amber">
              <div className="fa-mob-main">
                <Clock size={15} />
                <span className="fa-mob-txt">
                  <b>내 조정 {fh(rs.bal)}h</b> ({fh(hiHours)}h 초과 · 사용 권장)
                </span>
              </div>
              <button type="button" className="fa-mob-btn" onClick={() => setMyHiOpen(true)}>
                상세 ▾
              </button>
            </div>
          ) : (
            <div className="fa-amber-banner">
              <div className="fa-banner-left">
                <Clock size={18} />
                <span>
                  <b>내 조정 시간 {fh(hiHours)}시간 초과 ({fh(rs.bal)}시간)</b> · 현재 잔여 조정 시간이 {fh(hiHours)}시간을 넘었습니다. 팀장님과 조율해 근무조정 사용 일정을 잡아주세요.
                </span>
              </div>
              {isMob && (
                <button type="button" className="fa-mob-btn" onClick={() => setMyHiOpen(false)}>
                  접기 ▴
                </button>
              )}
            </div>
          )
        )}

        {myExpiry && (
          isMob && !myExpOpen ? (
            <div className="fa-mob-bar amber">
              <div className="fa-mob-main">
                <AlertTriangle size={15} />
                <span className="fa-mob-txt">
                  <b>내 차수 마감 {ddayText}</b> · 잔여 {fh(rs.bal)}h ({nxt ? `${nxt.no}차 예약됨` : '미예약'})
                </span>
              </div>
              <button type="button" className="fa-mob-btn" onClick={() => setMyExpOpen(true)}>
                상세 ▾
              </button>
            </div>
          ) : (
            <div className="fa-amber-banner">
              <div className="fa-banner-left">
                <AlertTriangle size={18} />
                <span>
                  <b>내 차수 마감 임박 ({ddayText})</b> · {r.no}차({r.start}~{r.end}) 잔여 <b>{fh(rs.bal)}시간</b>은 최대 6개월 한도 규정상 소멸되므로 기간 내 사용하세요.{' '}
                  {nxt ? `다음 ${nxt.no}차(${nxt.start}~${nxt.end})가 예약되어 있습니다(잔여 미이월).` : '다음 차수는 아직 예약되지 않았습니다.'}
                </span>
              </div>
              {isMob && (
                <button type="button" className="fa-mob-btn" onClick={() => setMyExpOpen(false)}>
                  접기 ▴
                </button>
              )}
            </div>
          )
        )}

        {isLead && (
          <LeadOverviewCards
            db={db}
            today={today}
            expList={leadExp}
            hiList={leadHi}
            pendingAccruals={leadAccruals}
            showAccrual
            mode="my"
            onOpenDay={onOpenDay}
            onOpenRoundModal={onOpenRoundModal}
            onOpenBulkRound={onOpenBulkRound}
            onBulkDecideAccrual={onBulkDecideAccrual}
            onSwitchTab={onSwitchTab}
          />
        )}

        {mMissing > 0 && (
          isMob ? (
            <div className="fa-mob-bar red">
              <div className="fa-mob-main">
                <AlertTriangle size={15} />
                <span className="fa-mob-txt">
                  <b>캡스 퇴근 누락 {mMissing}건</b> · 소명 제출 필요
                </span>
              </div>
              <button type="button" className="fa-mob-btn" onClick={() => onOpenDay(actor.id, firstMissingDate)}>
                소명하기 ›
              </button>
            </div>
          ) : (
            <div className="fa-error-banner">
              <AlertTriangle size={18} />
              <span>
                <b>캡스 퇴근 누락 {mMissing}건</b> · 달력에서 해당 날짜를 클릭해 소명(사유·증빙)을 제출해 주세요.
              </span>
            </div>
          )
        )}

        {myTeamNotices.length > 0 && (
          <NoticeBoard
            notices={db.notices}
            targetTeamId={myTeamId}
            isLead={isLead}
            isMob={isMob}
            noticeAll={noticeAll}
            mobNoticeOpen={mobNoticeOpen}
            onToggleNoticeAll={onToggleNoticeAll}
            onToggleMobNotice={onToggleMobNotice}
            onOpenNoticeForm={onOpenNoticeForm}
            onViewNotice={onViewNotice}
          />
        )}
      </MobileFold>

      <section className="fa-kpi-grid">
        <div className={`fa-kpi-card ${rs.bal > hiHours ? 'warn-hi' : ''}`} style={{ '--kpi-accent': balAccent }}>
          <div className="fa-kpi-head">
            <span className="fa-kpi-label">{isMob ? '잔여' : '조정 가능 잔여'} ({r ? `${r.no}차` : '-'})</span>
            <div className={`fa-kpi-icon ${rs.bal < 0 ? 'red' : rs.bal > hiHours ? 'amber' : 'blue'}`}>
              <Clock size={16} />
            </div>
          </div>
          <div className="fa-kpi-value" style={{ color: balAccent }}>
            {fh(rs.bal)}
            <small>시간</small>
          </div>
          {r && (
            <>
              <div className="fa-progress-track">
                <div className="fa-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <MobileFold mobile={isMob} title={`${ddayText} · ${nxt ? '예약됨' : '미예약'}`}>
                <div className="fa-kpi-sub">
                  발생 +{fh(rs.ot)}h{rs.manual ? ` · 수동 ${rs.manual > 0 ? '+' : ''}${fh(rs.manual)}h` : ''} · 사용 -{fh(rs.used)}h{rs.pending ? ` · 대기 -${fh(rs.pending)}h` : ''} · <b>{ddayText}</b>
                </div>
                <div className="fa-kpi-sub">
                  {nxt ? (
                    <>
                      <span className="fa-badge purple" style={{ fontSize: 10, padding: '1px 6px' }}>
                        예약 {nxt.no}차
                      </span>{' '}
                      {nxt.start} ~ {nxt.end}
                    </>
                  ) : (
                    <span className="fa-mute">다음 차수 미예약</span>
                  )}
                </div>
              </MobileFold>
            </>
          )}
        </div>

        <div className="fa-kpi-card" style={{ '--kpi-accent': 'var(--amber)' }}>
          <div className="fa-kpi-head">
            <span className="fa-kpi-label">{isMob ? '이번 달 발생' : '이번 달 조정 발생 (승인 반영)'}</span>
            <div className="fa-kpi-icon amber">
              <Clock size={16} />
            </div>
          </div>
          <div className="fa-kpi-value" style={{ color: 'var(--amber)' }}>
            +{fh(mOt)}
            <small>시간</small>
          </div>
          <div className="fa-kpi-sub">
            {mPendingOt > 0 ? (
              <span style={{ color: 'var(--amber)', fontWeight: 700 }}>
                팀장 승인 대기 +{fh(mPendingOt)}h
              </span>
            ) : isMob ? (
              '팀장 승인 후 적립'
            ) : (
              '적용 퇴근 +30분 이상 · 팀장 승인 후 반영'
            )}
          </div>
        </div>

        <div className="fa-kpi-card" style={{ '--kpi-accent': 'var(--green)' }}>
          <div className="fa-kpi-head">
            <span className="fa-kpi-label">{isMob ? '이번 달 사용 · 휴가' : '이번 달 사용 · 그룹웨어 휴가'}</span>
            <div className="fa-kpi-icon green">
              <Calendar size={16} />
            </div>
          </div>
          <div className="fa-kpi-value" style={{ color: 'var(--green)' }}>
            -{fh(mUsed)}
            <small>h</small>{' '}
            <span style={{ fontSize: 16, color: 'var(--cyan)', fontWeight: 700 }}>
              / {(mLeave / 8).toFixed(2).replace(/\.?0+$/, '')}일
            </span>
          </div>
          <div className="fa-kpi-sub">{isMob ? '휴가 자동 연동' : '조정 수기신청 · 휴가는 그룹웨어 자동 연동'}</div>
        </div>

        <div className="fa-kpi-card" style={{ '--kpi-accent': mMissing ? 'var(--red)' : 'var(--purple)' }}>
          <div className="fa-kpi-head">
            <span className="fa-kpi-label">{isMob ? '퇴근 기록 누락' : '캡스 누락 · 소명 필요'}</span>
            <div className={`fa-kpi-icon ${mMissing ? 'red' : 'purple'}`}>
              <CheckCircle2 size={16} />
            </div>
          </div>
          <div className="fa-kpi-value" style={{ color: mMissing ? 'var(--red)' : 'var(--text-1)' }}>
            {mMissing}
            <small>건</small>
          </div>
          <div className="fa-kpi-sub">{isMob ? (mMissing ? '날짜 선택 후 소명' : '누락 없음') : (mMissing ? '날짜 클릭 후 소명 증빙 등록' : '누락된 출입 기록 없음')}</div>
        </div>
      </section>

      <section className="fa-card">
        <div className="fa-card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div className="fa-month-nav">
              <button type="button" className="fa-btn sm" aria-label="이전 달" onClick={() => onShiftMonth(-1)}>
                ◀
              </button>
              <h2 style={{ fontSize: 17, fontWeight: 800, minWidth: 110, textAlign: 'center' }}>
                {y}년 {m}월
              </h2>
              <button type="button" className="fa-btn sm" aria-label="다음 달" onClick={() => onShiftMonth(1)}>
                ▶
              </button>
            </div>
            <MobileFold mobile={isMob} title="달력 범례">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                <span className="fa-badge cyan">휴가</span>
                <span className="fa-badge amber">+추가근무</span>
                <span className="fa-badge blue">-조정사용</span>
                <span className="fa-badge purple">근무시간 변경</span>
                <span className="fa-badge wait">승인대기</span>
                <span className="fa-badge red">누락·부족</span>
              </div>
            </MobileFold>
          </div>
          {isLead && (
            <button type="button" className="fa-btn primary" onClick={onOpenPeriod}>
              근무시간 기간 변경 (한 달 등)
            </button>
          )}
        </div>

        <div className="fa-cal-shell">
          <div className="fa-cal-head">
            <div>월</div>
            <div>화</div>
            <div>수</div>
            <div>목</div>
            <div>금</div>
            <div style={{ color: 'var(--blue)' }}>토</div>
            <div style={{ color: 'var(--red)' }}>일</div>
            {!isMob && <div>주 합계</div>}
          </div>
          {weeks.map((w, wi) => {
            let wRec = 0;
            let wReal = 0;
            const weekCells = w.map((d) => {
              const c = calcDayForMember(db, actor, d, today);
              wRec += c.rec;
              wReal += c.real;
              const out = d.slice(0, 7) !== f.slice(0, 7);
              const wd = dow(d);
              const hn = getHolidayNameFromMaps(d, db.baseHolidays, db.customHolidays);
              const numColor = wd === 0 || hn ? 'var(--red)' : wd === 6 ? 'var(--blue)' : 'var(--text-1)';
              const topNote = c.memo || c.adjs[0]?.reason || c.appeal?.reason || '';
              const tip = c.noteLines.join('\n');

              return (
                <button
                  key={d}
                  type="button"
                  disabled={!c.active}
                  aria-label={`${d} ${hn || ''} ${tip}`.trim()}
                  data-tip={tip || undefined}
                  onClick={() => c.active && onOpenDay(actor.id, d)}
                  className={`fa-day-cell ${wd === 6 ? 'is-sat' : wd === 0 ? 'is-sun' : ''} ${hn ? 'is-holiday' : ''} ${
                    out ? 'is-out' : ''
                  } ${d === today ? 'is-today' : ''} ${c.active ? '' : 'is-inactive'}`}
                >
                  {tip && <span className="fa-memo-tri" aria-hidden="true" />}
                  <div className="fa-day-top">
                    <span className="fa-day-num" style={{ color: numColor }}>
                      {Number(d.slice(8))}
                    </span>
                    {hn && <span className="fa-day-hol">{hn}</span>}
                  </div>
                  {isMob ? <CompactDayChips day={c} /> : (
                    <div className="fa-day-chips">
                      {c.sch?.badge && (
                        <span className="fa-badge purple">{c.sch.badge}</span>
                      )}
                      {c.leaves.map((lv, idx) => (
                        <span key={idx} className="fa-badge cyan">
                          {shortLeaveLabel(lv)}
                        </span>
                      ))}
                      {c.ot > 0 && <span className="fa-badge amber">+{fh(c.ot)}h</span>}
                      {c.pendingOt > 0 && <span className="fa-badge wait">대기+{fh(c.pendingOt)}h</span>}
                      {c.accrualStatus === 'rejected' && c.rawOt > 0 && (
                        <span className="fa-badge gray" style={{ textDecoration: 'line-through' }}>
                          +{fh(c.rawOt)}h
                        </span>
                      )}
                      {c.approvedAdj - c.cancelPendingAdj > 0 && (
                        <span className="fa-badge blue">-{fh(c.approvedAdj - c.cancelPendingAdj)}h</span>
                      )}
                      {c.cancelPendingAdj > 0 && (
                        <span className="fa-badge wait">{`취소대기 -${fh(c.cancelPendingAdj)}h`}</span>
                      )}
                      {c.pendingAdj > 0 && <span className="fa-badge wait">대기 -{fh(c.pendingAdj)}h</span>}
                      {c.missingOut && !c.appeal ? (
                        <span className="fa-badge red">퇴근누락</span>
                      ) : c.appeal?.status === 'pending' ? (
                        <span className="fa-badge wait">소명대기</span>
                      ) : c.shortfall > 0 ? (
                        <span className="fa-badge red">부족 {fh(c.shortfall)}h</span>
                      ) : null}
                    </div>
                  )}
                  {topNote && <div className="fa-day-note">{topNote}</div>}
                </button>
              );
            });

            return (
              <div key={wi} className="fa-cal-week">
                {weekCells}
                <div className={`fa-week-sum ${wReal > 52 ? 'over' : ''}`}>
                  <b>{fh(wRec)}h</b>
                  <small>{isMob ? '주 인정 시간' : '인정 시간'}</small>
                  {wReal > 52 && (
                    <span className="fa-badge red" style={{ fontSize: 9.5 }}>
                      52h 초과
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="fa-two-col">
        <div className="fa-card">
          <div className="fa-card-header">
            <div>
              <div className="fa-card-title">내 조정 사용 · 소명 요청 내역</div>
              <div className="fa-card-subtitle">날짜를 눌러 0.5h 단위 조정 사용 및 승인된 조정 취소(정상근무 복귀)를 신청합니다.</div>
            </div>
          </div>
          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>구분</th>
                  <th>날짜</th>
                  <th>내용</th>
                  <th>사유</th>
                  <th>상태 · 관리</th>
                </tr>
              </thead>
              <tbody>
                {myReqs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="fa-mute">
                      요청 내역이 없습니다.
                    </td>
                  </tr>
                ) : (
                  myReqs.map((x) => {
                    const stMap = {
                      approved: ['blue', '승인완료'],
                      pending: ['amber', '승인대기'],
                      cancel_pending: ['wait', '취소대기'],
                      cancelled: ['gray', '취소완료'],
                      rejected: ['red', '반려'],
                    };
                    const [cls, lbl] = stMap[x.status] || ['gray', x.status];
                    return (
                      <tr key={`${x.reqType}_${x.id}`}>
                        <td className="m-head" data-label="구분">
                          <b>{x.kind}</b>
                        </td>
                        <td className="fa-nw" data-label="날짜">
                          {x.date}
                        </td>
                        <td className="fa-nw" data-label="내용">
                          {x.detail}
                        </td>
                        <td data-label="사유">{x.reason}</td>
                        <td className="fa-nw m-actions" data-label="상태">
                          <span className={`fa-badge ${cls}`}>{lbl}</span>
                          {x.reqType === 'adj' && x.status === 'approved' && !x.raw.fromOverride && (
                            <button
                              type="button"
                              className="fa-btn sm"
                              style={{ minHeight: 24, padding: '2px 7px', fontSize: 11, marginLeft: 4 }}
                              onClick={() => onOpenCancelAdj(x.id)}
                            >
                              취소 신청
                            </button>
                          )}
                          {x.reqType === 'adj' && x.status === 'pending' && (
                            <button
                              type="button"
                              className="fa-btn sm"
                              style={{ minHeight: 24, padding: '2px 7px', fontSize: 11, marginLeft: 4 }}
                              onClick={() => onWithdrawAdj(x.raw)}
                            >
                              철회
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="fa-card">
          <div className="fa-card-header">
            <div>
              <div className="fa-card-title">초과근무 차수 이력 (최대 6개월 한도)</div>
              <div className="fa-card-subtitle">기본 3~4개월 단위로 정산·예약 운영하며 지난 차수 잔여는 이월되지 않습니다.</div>
            </div>
          </div>
          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>차수</th>
                  <th>상태</th>
                  <th>정산 기간</th>
                  <th className="n">발생</th>
                  <th className="n">수동보정</th>
                  <th className="n">사용</th>
                  <th className="n">잔여</th>
                </tr>
              </thead>
              <tbody>
                {sortedRounds(db.rounds, actor.id)
                  .slice()
                  .reverse()
                  .map((x) => {
                    const st = roundStatsForMember(db, actor, x, today);
                    const rb = roundPeriodBadge(x, today);
                    return (
                      <tr key={`${x.no}_${x.start}`}>
                        <td className="m-head" data-label="차수">
                          <b>{x.no}차</b> <small className="fa-mute">{roundMonthsLabel(x)}</small>
                        </td>
                        <td data-label="상태">
                          <span className={`fa-badge ${rb.status === 'active' ? 'green' : rb.badgeClass}`}>
                            {rb.status === 'active' ? `진행중 ${rb.label}` : rb.label}
                          </span>
                        </td>
                        <td className="fa-nw" data-label="정산 기간">
                          {x.start} ~ {x.end}
                        </td>
                        <td className="n" data-label="발생">
                          +{fh(st.ot)}
                          {st.pendingOt > 0 && (
                            <div className="fa-small" style={{ color: 'var(--amber)' }}>
                              대기 +{fh(st.pendingOt)}
                            </div>
                          )}
                        </td>
                        <td className="n" data-label="수동보정">
                          {st.manual ? (
                            <span style={{ color: st.manual > 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                              {st.manual > 0 ? '+' : ''}
                              {fh(st.manual)}
                            </span>
                          ) : (
                            <span className="fa-mute">0.0</span>
                          )}
                        </td>
                        <td className="n" data-label="사용">
                          -{fh(st.used)}
                        </td>
                        <td className="n" data-label="잔여">
                          <span className={`fa-badge ${st.bal > hiHours ? 'amber' : st.bal < 0 ? 'red' : 'blue'}`}>{fh(st.bal)}h</span>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}

export function TeamAttendanceView({
  db,
  actor,
  ym,
  today,
  activeTeamId,
  teamMode,
  memoOpen,
  memoTab,
  isMob,
  noticeAll,
  mobNoticeOpen,
  onChangeTeam,
  onShiftMonth,
  onChangeTeamMode,
  onToggleMemoOpen,
  onChangeMemoTab,
  onToggleNoticeAll,
  onToggleMobNotice,
  onOpenDay,
  onOpenTeamDay,
  onOpenRoundModal,
  onOpenBulkRound,
  onOpenNoticeForm,
  onViewNotice,
  onBulkDecideAccrual,
  onSwitchTab,
}) {
  const [projFilter, setProjFilter] = useState('all');
  const dayScrollRef = useRef(null);
  const todayHeaderRef = useRef(null);
  const [y, m] = ym;
  const f = ds(y, m, 1);
  const l = ds(y, m, new Date(y, m, 0).getDate());
  const days = [];
  for (let d = f; d <= l; d = addDays(d, 1)) days.push(d);
  const hasTodayInMonth = f <= today && today <= l;

  const isLead = actor.role === 'lead' || actor.role === 'admin';
  const rows = (db.members || []).filter((x) => {
    if (x.role === 'admin') return false;
    if (x.joinDate && x.joinDate > l) return false;
    if (x.leaveDate && x.leaveDate < f) return false;
    if (
      !days.some(
        (d) =>
          isActiveOn(x, d) &&
          normalizeTeamKey(segAt(x, d)?.teamId) === normalizeTeamKey(activeTeamId)
      )
    ) {
      return false;
    }
    if (projFilter !== 'all') {
      const seg = segAt(x, l) || segAt(x, f);
      const pid = seg?.projectId || '';
      if (projFilter === '__none__' ? Boolean(pid) : pid !== projFilter) return false;
    }
    return true;
  });

  const projOf = (pid) => (db.projects || []).find((p) => p.id === pid);
  const warnDays = db.settings?.warnDays ?? 20;
  const hiHours = db.settings?.hiHours ?? 20;
  const hasRows = rows.length > 0;

  useEffect(() => {
    if (teamMode === 'week') return undefined;
    const scrollEl = dayScrollRef.current;
    if (!scrollEl) return undefined;

    const frameId = window.requestAnimationFrame(() => {
      const todayEl = todayHeaderRef.current;
      if (!hasTodayInMonth || !todayEl) {
        scrollEl.scrollLeft = 0;
        return;
      }
      const scrollRect = scrollEl.getBoundingClientRect();
      const todayRect = todayEl.getBoundingClientRect();
      const stickyNm = scrollEl.querySelector('thead th.nm');
      const stickyWidth = stickyNm ? stickyNm.getBoundingClientRect().width : 0;
      const cellLeft = todayRect.left - scrollRect.left + scrollEl.scrollLeft;

      scrollEl.scrollLeft = calcDayGridScrollLeft({
        scrollWidth: scrollEl.scrollWidth,
        clientWidth: scrollEl.clientWidth,
        stickyWidth,
        cellLeft,
        cellWidth: todayRect.width,
      });
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [teamMode, f, l, today, activeTeamId, projFilter, isMob, hasTodayInMonth, hasRows]);

  const renderRoundCell = (emp, rs) => {
    const r = curRound(db.rounds, emp.id, today);
    const nxt = nextRound(db.rounds, emp.id, today);
    const rb = r ? roundPeriodBadge(r, today, warnDays) : null;
    const badge = <span className={`fa-badge ${rs.bal > hiHours ? 'amber' : rs.bal < 0 ? 'red' : 'blue'}`}>{fh(rs.bal)}h</span>;
    const meta =
      rb && rb.status === 'active' && rb.left <= warnDays ? (
        <div style={{ marginTop: 2, fontSize: 10, lineHeight: 1.2 }}>
          <span style={{ color: 'var(--red)', fontWeight: 700 }}>{rb.label}</span> ·{' '}
          {nxt ? <span style={{ color: 'var(--purple)', fontWeight: 700 }}>{nxt.no}차예약</span> : <span style={{ color: 'var(--amber)', fontWeight: 700 }}>미예약</span>}
        </div>
      ) : nxt ? (
        <div style={{ marginTop: 2, fontSize: 10, color: 'var(--purple)' }}>{nxt.no}차예약</div>
      ) : null;

    if (isLead) {
      return (
        <td
          className="sum ed"
          title="클릭해서 차수 관리·다음 차수 예약"
          onClick={() => onOpenRoundModal(emp.id)}
        >
          {badge}
          {meta}
        </td>
      );
    }
    return (
      <td className="sum">
        {badge}
        {meta}
      </td>
    );
  };

  // Memo Drawer aggregation
  const TD = (db.teamDays || {})[activeTeamId] || {};
  const memoList = [
    ...Object.entries(TD)
      .filter(([dt, td]) => dt >= f && dt <= l && (td.sch || td.note))
      .map(([dt, td]) => ({
        cat: 'tday',
        type: 'tday',
        date: dt,
        title: '팀 일정',
        badge: td.note && !td.sch ? '특이사항' : '팀 일정',
        badgeCls: 'amber',
        text: [td.sch, td.note].filter(Boolean).join('\n'),
      })),
    ...(db.adjRequests || [])
      .filter(
        (a) =>
          a.status !== 'rejected' &&
          a.status !== 'cancelled' &&
          a.date >= f &&
          a.date <= l &&
          (db.members || []).some((x) => x.id === a.empId && normalizeTeamKey(segAt(x, a.date)?.teamId) === normalizeTeamKey(activeTeamId))
      )
      .map((a) => ({
        cat: 'adj',
        type: 'day',
        empId: a.empId,
        date: a.date,
        badge: a.status === 'cancel_pending' ? '취소대기' : `-${fh(a.hours)}h`,
        badgeCls: a.status === 'approved' ? 'blue' : 'wait',
        text: a.status === 'cancel_pending' ? a.cancelReason || a.reason : a.reason,
      })),
    ...(db.appeals || [])
      .filter(
        (a) =>
          a.status !== 'rejected' &&
          a.date >= f &&
          a.date <= l &&
          (db.members || []).some((x) => x.id === a.empId && normalizeTeamKey(segAt(x, a.date)?.teamId) === normalizeTeamKey(activeTeamId))
      )
      .map((a) => ({
        cat: 'appeal',
        type: 'day',
        empId: a.empId,
        date: a.date,
        badge: '소명',
        badgeCls: a.status === 'approved' ? 'green' : 'wait',
        text: a.reason,
      })),
    ...Object.entries(db.memos || {}).flatMap(([empId, mp]) =>
      Object.entries(mp)
        .filter(
          ([dt, txt]) =>
            txt &&
            dt >= f &&
            dt <= l &&
            (db.members || []).some((x) => x.id === empId && normalizeTeamKey(segAt(x, dt)?.teamId) === normalizeTeamKey(activeTeamId))
        )
        .map(([dt, txt]) => ({
          cat: 'memo',
          type: 'day',
          empId,
          date: dt,
          badge: '메모',
          badgeCls: 'amber',
          text: txt,
        }))
    ),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const memoTabs = [
    ['all', '전체', memoList.length],
    ['tday', '일정', memoList.filter((x) => x.cat === 'tday').length],
    ['adj', '조정', memoList.filter((x) => x.cat === 'adj').length],
    ['appeal', '소명', memoList.filter((x) => x.cat === 'appeal').length],
    ['memo', '메모', memoList.filter((x) => x.cat === 'memo').length],
  ];
  const filteredMemos = memoTab === 'all' ? memoList : memoList.filter((x) => x.cat === memoTab);
  const teamExp = isLead ? expiringForLead(db, actor, today, activeTeamId) : [];
  const teamHi = isLead ? highBalanceForLead(db, actor, today, activeTeamId) : [];
  const teamAccruals = isLead ? accrualItemsForLead(db, actor, today, { teamFilter: activeTeamId }) : [];

  // Weeks for week mode
  const fd = dow(f);
  let wCursor = addDays(f, -(fd === 0 ? 6 : fd - 1));
  const wks = [];
  while (wCursor <= l) {
    wks.push(wCursor);
    wCursor = addDays(wCursor, 7);
  }

  return (
    <>
      <MobileFold mobile={isMob} title={alertTitle(teamExp, teamHi, teamNotices(db.notices, activeTeamId), isLead, [], teamAccruals.length)}>
        {isLead && (
          <LeadOverviewCards
            db={db}
            today={today}
            expList={teamExp}
            hiList={teamHi}
            pendingAccruals={teamAccruals}
            showAccrual
            mode="team"
            onOpenDay={onOpenDay}
            onOpenRoundModal={onOpenRoundModal}
            onOpenBulkRound={onOpenBulkRound}
            onBulkDecideAccrual={onBulkDecideAccrual}
            onSwitchTab={onSwitchTab}
          />
        )}

        <NoticeBoard
          notices={db.notices}
          targetTeamId={activeTeamId}
          isLead={isLead}
          isMob={isMob}
          noticeAll={noticeAll}
          mobNoticeOpen={mobNoticeOpen}
          onToggleNoticeAll={onToggleNoticeAll}
          onToggleMobNotice={onToggleMobNotice}
          onOpenNoticeForm={onOpenNoticeForm}
          onViewNotice={onViewNotice}
        />
      </MobileFold>

      <div className="fa-card">
        <div className="fa-card-header fa-team-header">
          <div className="fa-team-controls">
            <div className="fa-team-filters">
              <select className="fa-select" value={activeTeamId} onChange={(e) => onChangeTeam(e.target.value)}>
                {db.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select
                className="fa-select"
                aria-label="프로젝트 필터"
                value={projFilter}
                onChange={(e) => setProjFilter(e.target.value)}
              >
                <option value="all">전체 프로젝트</option>
                {(db.projects || []).filter((p) => p.active).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="__none__">프로젝트 미배정</option>
              </select>
            </div>
            <div className="fa-team-nav-row">
              <div className="fa-month-nav">
                <button type="button" className="fa-btn sm" aria-label="이전 달" onClick={() => onShiftMonth(-1)}>
                  ◀
                </button>
                <b className="fa-month-label">
                  {y}년 {m}월
                </b>
                <button type="button" className="fa-btn sm" aria-label="다음 달" onClick={() => onShiftMonth(1)}>
                  ▶
                </button>
              </div>
              <div className="fa-filter-tabs fa-team-mode-tabs" style={{ padding: 3 }}>
                <button
                  type="button"
                  className={`fa-filter-tab ${teamMode === 'day' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => onChangeTeamMode('day')}
                >
                  일별
                </button>
                <button
                  type="button"
                  className={`fa-filter-tab ${teamMode === 'week' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => onChangeTeamMode('week')}
                >
                  주차별 (52h)
                </button>
              </div>
            </div>
          </div>
          <div className="fa-team-meta">
            <span className="fa-small fa-subt fa-team-hint">{isMob ? '날짜를 눌러 상세 보기' : '발생(+) · 사용(-) · 휴가 위주 · 주황 모서리 마우스오버 시 사유·메모 표시'}</span>
            {isLead && (
              <button type="button" className="fa-btn primary sm" onClick={() => onOpenTeamDay(today)}>
                + 팀 일정 등록
              </button>
            )}
            <button type="button" className={`fa-btn sm ${memoOpen ? 'primary' : ''}`} onClick={onToggleMemoOpen}>
              사유·메모 모아보기 ({memoList.length})
            </button>
          </div>
        </div>

        <div className={`fa-team-layout ${memoOpen ? 'with-memo' : ''}`}>
          <div>
            {teamMode === 'week' ? (
              <div className="fa-grid-scroll">
                <table className="fa-team-grid is-week">
                  <thead>
                    <tr>
                      <th className="nm">이름 · 프로젝트</th>
                      {wks.map((x) => (
                        <th key={x}>
                          {x.slice(5)} ~ {addDays(x, 6).slice(5)}
                        </th>
                      ))}
                      <th className="sum">월 인정</th>
                      <th className="sum">잔여</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={wks.length + 3} className="fa-mute" style={{ padding: 28 }}>
                          해당 월 소속 인원이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      rows.map((emp) => {
                        const seg = segAt(emp, l) || segAt(emp, f);
                        const pj = seg ? projOf(seg.projectId) : null;
                        let mRec = 0;
                        const tds = wks.map((ws) => {
                          let r = 0;
                          let o = 0;
                          let a = 0;
                          let real = 0;
                          for (let i = 0; i < 7; i += 1) {
                            const c = calcDayForMember(db, emp, addDays(ws, i), today);
                            r += c.rec;
                            o += c.ot;
                            a += c.approvedAdj;
                            real += c.real;
                          }
                          mRec += r;
                          return (
                            <td key={ws} className={real > 52 ? 'over-wk' : ''}>
                              <span className="wk-hours">{fh(r)}h</span>
                              {(o > 0 || a > 0 || real > 52) && (
                                <div className="wk-badges">
                                  {o > 0 && <span className="fa-badge amber">+{fh(o)}</span>}
                                  {a > 0 && <span className="fa-badge blue">-{fh(a)}</span>}
                                  {real > 52 && <span className="fa-badge red">52h초과</span>}
                                </div>
                              )}
                            </td>
                          );
                        });
                        const r = curRound(db.rounds, emp.id, today);
                        const rs = r ? roundStatsForMember(db, emp, r, today) : { bal: 0 };
                        return (
                          <tr key={emp.id}>
                            <th className="nm">
                              <b>{emp.name}</b>{' '}
                              {renderEmpTypeBadge(emp.empType)}
                              {emp.leaveDate && (
                                <span className="fa-badge red" style={{ fontSize: 10, padding: '1px 5px', marginLeft: 3 }}>
                                  퇴사보존
                                </span>
                              )}
                              {pj && (
                                <>
                                  <br />
                                  <span className="fa-pj" style={{ '--c': pj.color }}>
                                    {pj.name}
                                  </span>
                                </>
                              )}
                            </th>
                            {tds}
                            <td className="sum">{fh(mRec)}h</td>
                            {renderRoundCell(emp, rs)}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="fa-grid-scroll" ref={dayScrollRef}>
                <table className="fa-team-grid">
                  <thead>
                    <tr>
                      <th className="nm">이름 · 프로젝트</th>
                      {days.map((d) => (
                        <th
                          key={d}
                          ref={d === today ? todayHeaderRef : undefined}
                          data-date={d}
                          className={getDayKind(d, db.baseHolidays, db.customHolidays)}
                        >
                          {Number(d.slice(8))}
                          <br />
                          <small className="fa-mute">{WEEKDAY_LABELS[dow(d)]}</small>
                        </th>
                      ))}
                      <th className="sum">발생</th>
                      <th className="sum">사용</th>
                      <th className="sum">잔여(차수)</th>
                    </tr>
                    <tr className="lane">
                      <th className="nm">
                        팀 일정 {isLead && <small className="fa-mute">(클릭 등록)</small>}
                      </th>
                      {days.map((d) => {
                        const td = TD[d];
                        const tip = td ? [td.sch ? `[팀 일정] ${td.sch}` : '', td.note ? `[특이사항] ${td.note}` : ''].filter(Boolean).join('\n') : '';
                        const canClick = isLead || Boolean(td);
                        return (
                          <td
                            key={d}
                            className={`${getDayKind(d, db.baseHolidays, db.customHolidays)} ${canClick ? 'ed' : ''}`}
                            data-tip={tip || undefined}
                            onClick={() => canClick && onOpenTeamDay(d)}
                          >
                            <div className="fa-lane-cell">
                              {td?.sch && <span className="fa-lane-txt">{td.sch}</span>}
                              {td?.note && (
                                <i className="fa-lane-ni" aria-hidden="true">
                                  !
                                </i>
                              )}
                            </div>
                          </td>
                        );
                      })}
                      <td colSpan={3} className="fa-lane-lgd">
                        <span className="fa-badge cyan">휴가</span> <span className="fa-badge amber">+발생</span>{' '}
                        <span className="fa-badge blue">-사용</span>
                      </td>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={days.length + 4} className="fa-mute" style={{ padding: 24 }}>
                          해당 월 소속 인원이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      rows.map((emp) => {
                        const seg = segAt(emp, l) || segAt(emp, f);
                        const pj = seg ? projOf(seg.projectId) : null;
                        const r = curRound(db.rounds, emp.id, today);
                        const rs = r ? roundStatsForMember(db, emp, r, today) : { bal: 0 };
                        let mOt = 0;
                        let mUsed = 0;
                        const cells = days.map((d) => {
                          const s = segAt(emp, d);
                          const kind = getDayKind(d, db.baseHolidays, db.customHolidays);
                          if (!isActiveOn(emp, d)) return <td key={d} className={`${kind} na`} />;
                          if (!s || normalizeTeamKey(s.teamId) !== normalizeTeamKey(activeTeamId)) {
                            return (
                              <td key={d} className={`${kind} away`}>
                                {String(s?.teamId || '').replace('사업관리', '').trim()}
                              </td>
                            );
                          }
                          const c = calcDayForMember(db, emp, d, today);
                          mOt += c.ot;
                          mUsed += c.approvedAdj;
                          const ed = isLead || actor.id === emp.id;
                          const tip = c.noteLines.join('\n');
                          return (
                            <td
                              key={d}
                              className={`tg-td ${kind} ${d === today ? 'td' : ''} ${ed ? 'ed' : ''}`}
                              data-tip={tip || undefined}
                              onClick={() => ed && onOpenDay(emp.id, d)}
                            >
                              <div className="fa-tg-cell">
                                {tip && <span className="fa-memo-tri" aria-hidden="true" />}
                                {c.leaves.map((lv, idx) => (
                                  <span key={idx} className="fa-badge cyan">
                                    {shortLeaveLabel(lv, true)}
                                  </span>
                                ))}
                                {c.ot > 0 && <span className="fa-badge amber">+{fh(c.ot)}</span>}
                                {c.pendingOt > 0 && <span className="fa-badge wait">+{fh(c.pendingOt)}대기</span>}
                                {c.approvedAdj - c.cancelPendingAdj > 0 && (
                                  <span className="fa-badge blue">-{fh(c.approvedAdj - c.cancelPendingAdj)}</span>
                                )}
                                {c.cancelPendingAdj > 0 && <span className="fa-badge wait">취소대기</span>}
                                {c.pendingAdj > 0 && <span className="fa-badge wait">대기</span>}
                                {c.missingOut && !c.appeal ? (
                                  <span className="fa-badge red">누락</span>
                                ) : c.appeal?.status === 'pending' ? (
                                  <span className="fa-badge wait">소명</span>
                                ) : null}
                              </div>
                            </td>
                          );
                        });

                        return (
                          <tr key={emp.id}>
                            <th className="nm">
                              <b>{emp.name}</b>{' '}
                              {renderEmpTypeBadge(emp.empType)}
                              {emp.leaveDate && (
                                <span className="fa-badge red" style={{ fontSize: 10, padding: '1px 5px', marginLeft: 3 }}>
                                  퇴사보존
                                </span>
                              )}
                              {pj && (
                                <>
                                  <br />
                                  <span className="fa-pj" style={{ '--c': pj.color }}>
                                    {pj.name}
                                  </span>
                                </>
                              )}
                            </th>
                            {cells}
                            <td className="sum">+{fh(mOt)}</td>
                            <td className="sum">-{fh(mUsed)}</td>
                            {renderRoundCell(emp, rs)}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {memoOpen && (
            <aside className="fa-memo-drawer">
              <b style={{ fontSize: 13.5, flexShrink: 0 }}>{m}월 사유 · 메모 모아보기</b>
              <div className="fa-memo-tabs" role="tablist">
                {memoTabs.map(([k, lbl, cnt]) => (
                  <button
                    key={k}
                    type="button"
                    className={`fa-memo-tab ${memoTab === k ? 'active' : ''}`}
                    onClick={() => onChangeMemoTab(k)}
                  >
                    {lbl} <span>{cnt}</span>
                  </button>
                ))}
              </div>
              <div className="fa-memo-list">
                {filteredMemos.length === 0 ? (
                  <span className="fa-small fa-mute" style={{ padding: '12px 4px' }}>
                    해당 구분의 내역이 없습니다.
                  </span>
                ) : (
                  filteredMemos.map((a, idx) => {
                    const dLabel = `${a.date} (${WEEKDAY_LABELS[dow(a.date)]})`;
                    if (a.type === 'tday') {
                      return (
                        <button key={`td_${idx}`} type="button" className="fa-memo-item" onClick={() => onOpenTeamDay(a.date)}>
                          <div className="fa-memo-item-head">
                            <b>{a.title}</b>
                            <span className={`fa-badge ${a.badgeCls}`}>{a.badge}</span>
                          </div>
                          <div className="fa-memo-item-date">{dLabel}</div>
                          <div className="fa-memo-item-text" style={{ whiteSpace: 'pre-line' }}>
                            {a.text}
                          </div>
                        </button>
                      );
                    }
                    const emp = (db.members || []).find((x) => x.id === a.empId);
                    return (
                      <button
                        key={`dm_${idx}`}
                        type="button"
                        className="fa-memo-item"
                        onClick={() => onOpenDay(a.empId, a.date)}
                      >
                        <div className="fa-memo-item-head">
                          <b>{emp?.name}</b>
                          <span className={`fa-badge ${a.badgeCls}`}>{a.badge}</span>
                        </div>
                        <div className="fa-memo-item-date">{dLabel}</div>
                        <div className="fa-memo-item-text">{a.text}</div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </>
  );
}

export function OvertimeView({
  db,
  actor,
  today,
  otTeam,
  isMob,
  onChangeOtTeam,
  onBulkApproveAdj,
  onApproveAdj,
  onRejectAdj,
  onApproveCancelAdj,
  onKeepCancelAdj,
  onDecideAppeal,
  onDecideAccrual,
  onBulkDecideAccrual,
  onSaveSettings,
  onOpenRoundModal,
  onOpenBulkRound,
  onOpenNewYearReset,
}) {
  const isLead = actor.role === 'lead' || actor.role === 'admin';
  const savedDefMonths = Number(db.settings?.defaultRoundMonths || 3);
  const savedWarnDays = Number(db.settings?.warnDays ?? 20);
  const savedHiHours = Number(db.settings?.hiHours ?? 20);
  const savedAccrualStart = db.settings?.accrualApprovalStartDate || '2026-12-21';
  const [defMonths, setDefMonths] = useState(savedDefMonths);
  const [warnDays, setWarnDays] = useState(savedWarnDays);
  const [hiHours, setHiHours] = useState(savedHiHours);
  const [accrualStartDate, setAccrualStartDate] = useState(savedAccrualStart);
  const settingsDirty =
    Number(defMonths) !== savedDefMonths ||
    Number(warnDays) !== savedWarnDays ||
    Number(hiHours) !== savedHiHours ||
    accrualStartDate !== savedAccrualStart;
  const resetSettingsDraft = () => {
    setDefMonths(savedDefMonths);
    setWarnDays(savedWarnDays);
    setHiHours(savedHiHours);
    setAccrualStartDate(savedAccrualStart);
  };
  const handleSaveSettings = () => {
    const nextWarn = Math.min(60, Math.max(1, Number(warnDays) || savedWarnDays));
    const nextHi = Math.min(100, Math.max(1, Number(hiHours) || savedHiHours));
    setWarnDays(nextWarn);
    setHiHours(nextHi);
    onSaveSettings({
      defaultRoundMonths: Number(defMonths) || 3,
      warnDays: nextWarn,
      hiHours: nextHi,
      accrualApprovalStartDate: accrualStartDate || savedAccrualStart,
    });
  };
  const yesterday = addDays(today, -1);
  const [accrualDate, setAccrualDate] = useState(yesterday);
  const [accrualDrafts, setAccrualDrafts] = useState({});
  const clearAccrualDraft = (key) =>
    setAccrualDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  const pendingAccruals = isLead ? accrualItemsForLead(db, actor, today, { teamFilter: otTeam }) : [];
  const [accrualView, setAccrualView] = useState('pending');
  const dayAccrualRows = isLead ? accrualItemsForLead(db, actor, today, { teamFilter: otTeam, date: accrualDate }) : [];
  const dayPendingAccruals = dayAccrualRows.filter((r) => r.accrualStatus === 'pending' && r.pendingOt > 0);
  const activeAccrualRows = accrualView === 'pending' ? pendingAccruals : dayAccrualRows;
  const activePendingTargets = accrualView === 'pending' ? pendingAccruals : dayPendingAccruals;
  const accrualCutoff = db.settings?.accrualApprovalStartDate || '2026-12-21';
  const isBeforeAccrualStart = accrualView === 'date' && accrualDate < accrualCutoff;

  let list = (db.members || []).filter((m) => m.role !== 'admin' && isActiveOn(m, today));
  if (!isLead) list = list.filter((m) => m.id === actor.id);
  else if (otTeam !== 'all') list = list.filter((m) => normalizeTeamKey(segAt(m, today)?.teamId) === normalizeTeamKey(otTeam));

  const expList = isLead
    ? expiringForLead(db, actor, today, otTeam)
    : list
        .map((m) => {
          const r = curRound(db.rounds, m.id, today);
          return r && r.end >= today
            ? { m, r, nxt: nextRound(db.rounds, m.id, today), st: roundStatsForMember(db, m, r, today), left: diffDays(today, r.end) }
            : null;
        })
        .filter((x) => x && x.left <= (db.settings?.warnDays ?? 20) && x.st.bal !== 0);

  const settingHi = Number(db.settings?.hiHours ?? 20);
  const hiList = isLead
    ? highBalanceForLead(db, actor, today, otTeam)
    : list
        .map((m) => {
          const r = curRound(db.rounds, m.id, today);
          if (!r) return null;
          const st = roundStatsForMember(db, m, r, today);
          return st.bal > settingHi ? { m, r, st, left: Math.max(0, diffDays(today, r.end)) } : null;
        })
        .filter(Boolean);

  const actorTeam = normalizeTeamKey(segAt(actor, today)?.teamId || actor.dept || '');
  const pAdj = (db.adjRequests || []).filter(
    (a) =>
      (a.status === 'pending' || a.status === 'cancel_pending') &&
      (actor.role === 'admin' ||
        normalizeTeamKey(segAt((db.members || []).find((x) => x.id === a.empId), today)?.teamId) === actorTeam)
  );
  const pApp = (db.appeals || []).filter(
    (a) =>
      a.status === 'pending' &&
      (actor.role === 'admin' ||
        normalizeTeamKey(segAt((db.members || []).find((x) => x.id === a.empId), today)?.teamId) === actorTeam)
  );

  const projOf = (pid) => (db.projects || []).find((p) => p.id === pid);

  return (
    <>
      <MobileFold mobile={isMob} title={isLead ? alertTitle(expList, hiList) : [
        expList.length > 0 && '내 차수 마감 임박', hiList.length > 0 && `내 잔여 ${fh(settingHi)}h 초과`,
      ].filter(Boolean).join(' · ')}>
        {isLead ? (
          <LeadOverviewCards
            db={db}
            today={today}
            expList={expList}
            hiList={hiList}
            showAccrual={false}
            mode="ot"
            onOpenRoundModal={onOpenRoundModal}
            onOpenBulkRound={onOpenBulkRound}
          />
        ) : (
          <>
            {expList.length > 0 && (
              <div className="fa-amber-banner">
                <div className="fa-banner-left">
                  <AlertTriangle size={18} />
                  <span>
                    <b>{db.settings?.warnDays ?? 20}일 안에 정산 종료</b> ·{' '}
                    {expList
                      .map((x) => `${x.m.name} ${fh(x.st.bal)}시간 (${x.r.end} 종료${x.nxt ? ` · ${x.nxt.no}차 예약됨` : ''})`)
                      .join(' / ')}
                  </span>
                </div>
              </div>
            )}
            {hiList.length > 0 && (
              <div className="fa-amber-banner">
                <div className="fa-banner-left">
                  <Clock size={18} />
                  <span>
                    <b>내 조정 시간 {fh(settingHi)}시간 초과 ({fh(hiList[0].st.bal)}시간)</b> · 팀장과 조율해 근무조정 사용 일정을 잡아주세요.
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </MobileFold>

      {isLead && (
        <div className="fa-card">
          <div className="fa-card-header">
            <div>
              <div className="fa-card-title">
                발생 조정시간 승인함 ({pendingAccruals.length}건 대기)
              </div>
              <div className="fa-card-subtitle">
                전날 및 미승인 일자의 팀원 퇴근시간과 예상 발생 조정시간(+0.5h 단위)을 확인하고, 예상 시간 이하로 조정·승인하거나 반려할 수 있습니다. ({accrualCutoff}부터 적용)
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="fa-filter-tabs" style={{ padding: 3 }}>
                <button
                  type="button"
                  className={`fa-filter-tab ${accrualView === 'pending' ? 'active' : ''}`}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setAccrualView('pending')}
                >
                  미승인 대기 ({pendingAccruals.length})
                </button>
                <button
                  type="button"
                  className={`fa-filter-tab ${accrualView === 'date' ? 'active' : ''}`}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setAccrualView('date')}
                >
                  일자별 퇴근 확인
                </button>
              </div>
              {accrualView === 'date' && (
                <>
                  <input
                    type="date"
                    className="fa-input"
                    style={{ width: 142 }}
                    max={today}
                    value={accrualDate}
                    onChange={(e) => e.target.value && setAccrualDate(e.target.value)}
                  />
                  <button type="button" className="fa-btn sm" onClick={() => setAccrualDate(yesterday)}>
                    전날 ({yesterday.slice(5)})
                  </button>
                </>
              )}
              {activePendingTargets.length > 0 && (
                <button
                  type="button"
                  className="fa-btn primary sm"
                  onClick={() => onBulkDecideAccrual?.(activePendingTargets, 'approved')}
                >
                  예상 발생 일괄 승인 ({activePendingTargets.length}건)
                </button>
              )}
            </div>
          </div>

          {isBeforeAccrualStart && (
            <div className="fa-info-banner" style={{ marginBottom: 10 }}>
              <span>
                선택하신 {accrualDate}는 승인제 적용 시작일({accrualCutoff}) 이전이라 기존 자동 적립분이 그대로 유지됩니다.
              </span>
            </div>
          )}

          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>이름 · 팀</th>
                  <th>날짜</th>
                  <th>적용 일정</th>
                  <th>출근 ~ 퇴근</th>
                  <th className="n">예상 발생</th>
                  <th>상태</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {activeAccrualRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="fa-mute">
                      {accrualView === 'pending'
                        ? '승인 대기 중인 발생 조정 내역이 없습니다.'
                        : `${accrualDate} 기준 조회된 팀원이 없습니다.`}
                    </td>
                  </tr>
                ) : (
                  activeAccrualRows.map((it) => {
                    const rowKey = `${it.m.id}_${it.d}`;
                    const hourOpts = buildAccrualHourOptions(it.rawOt);
                    const defaultHours = it.accrualStatus === 'approved' ? Math.min(it.rawOt, it.ot) : it.rawOt;
                    const savedNote = it.accrualReview?.note || '';
                    const draft = accrualDrafts[rowKey] || {};
                    const draftHours = draft.hours ?? defaultHours;
                    const draftNote = draft.note ?? savedNote;
                    const isApprovedModified =
                      it.accrualStatus === 'approved' &&
                      (draftHours !== it.ot || draftNote.trim() !== savedNote.trim());
                    const stBadge =
                      it.accrualStatus === 'approved'
                        ? [
                            'green',
                            it.ot < it.rawOt
                              ? `승인 (+${fh(it.ot)}h / 예상 +${fh(it.rawOt)}h)`
                              : `승인완료 (+${fh(it.ot)}h)`,
                          ]
                        : it.accrualStatus === 'rejected'
                          ? ['red', '반려됨']
                          : it.accrualStatus === 'pending'
                            ? ['wait', '승인대기']
                            : it.accrualStatus === 'auto'
                              ? ['amber', `기존 자동적립 (+${fh(it.ot)}h)`]
                              : ['gray', '발생 없음'];
                    const canDecide = it.rawOt > 0 || Boolean(it.accrualReview);
                    return (
                      <tr key={rowKey}>
                        <td className="m-head" data-label="이름 · 팀">
                          <b>{it.m.name}</b> <small className="fa-mute">{it.seg?.teamId || it.m.dept}</small>
                        </td>
                        <td className="fa-nw" data-label="날짜">
                          {it.d} ({WEEKDAY_LABELS[dow(it.d)]})
                        </td>
                        <td className="fa-nw" data-label="적용 일정">
                          {it.sch ? `${it.sch.inTime}~${it.sch.outTime}` : <span className="fa-mute">휴무</span>}
                        </td>
                        <td className="fa-nw fa-num" data-label="출근 ~ 퇴근">
                          {it.effIn || it.effOut ? (
                            <>
                              {it.effIn || '-'} ~ <b>{it.effOut || (it.missingOut ? '미태그' : '-')}</b>
                            </>
                          ) : (
                            <span className="fa-mute">출입 기록 없음</span>
                          )}
                        </td>
                        <td className="n fa-num" data-label="예상 발생">
                          {it.rawOt > 0 ? (
                            <span className="fa-badge amber">+{fh(it.rawOt)}h</span>
                          ) : (
                            <span className="fa-mute">0.0h</span>
                          )}
                        </td>
                        <td data-label="상태">
                          <span className={`fa-badge ${stBadge[0]}`}>{stBadge[1]}</span>
                          {savedNote && (
                            <div className="fa-small fa-mute" style={{ marginTop: 2 }}>
                              {savedNote}
                            </div>
                          )}
                        </td>
                        <td className="m-actions" data-label="처리">
                          {canDecide && it.accrualStatus !== 'auto' && (
                            <div className="fa-accrual-actions">
                              {hourOpts.length > 0 && (
                                <select
                                  className="fa-select fa-accrual-hour-select"
                                  aria-label={`${it.m.name} ${it.d} 승인 시간`}
                                  value={draftHours}
                                  onChange={(e) =>
                                    setAccrualDrafts((prev) => ({
                                      ...prev,
                                      [rowKey]: { ...prev[rowKey], hours: Number(e.target.value) },
                                    }))
                                  }
                                >
                                  {hourOpts.map((h) => (
                                    <option key={h} value={h}>
                                      +{fh(h)}h{h === it.rawOt ? ' (전체)' : ''}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <input
                                type="text"
                                className="fa-input fa-accrual-note-input"
                                placeholder="사유 (선택)"
                                value={draftNote}
                                onChange={(e) =>
                                  setAccrualDrafts((prev) => ({
                                    ...prev,
                                    [rowKey]: { ...prev[rowKey], note: e.target.value },
                                  }))
                                }
                              />
                              {it.accrualStatus !== 'approved' && it.rawOt > 0 && (
                                <button
                                  type="button"
                                  className="fa-approve-btn"
                                  onClick={() => {
                                    clearAccrualDraft(rowKey);
                                    onDecideAccrual?.(it, 'approved', draftNote, draftHours);
                                  }}
                                >
                                  승인
                                </button>
                              )}
                              {isApprovedModified && (
                                <button
                                  type="button"
                                  className="fa-approve-btn"
                                  onClick={() => {
                                    clearAccrualDraft(rowKey);
                                    onDecideAccrual?.(it, 'approved', draftNote, draftHours);
                                  }}
                                >
                                  변경 저장
                                </button>
                              )}
                              {it.accrualStatus !== 'rejected' && (
                                <button
                                  type="button"
                                  className="fa-reject-btn"
                                  onClick={() => {
                                    clearAccrualDraft(rowKey);
                                    onDecideAccrual?.(it, 'rejected', draftNote, 0);
                                  }}
                                >
                                  반려
                                </button>
                              )}
                              {(it.accrualStatus === 'approved' || it.accrualStatus === 'rejected') && (
                                <button
                                  type="button"
                                  className="fa-btn sm"
                                  style={{ minHeight: 28, padding: '2px 8px', fontSize: 11.5 }}
                                  onClick={() => {
                                    clearAccrualDraft(rowKey);
                                    onDecideAccrual?.(it, 'pending');
                                  }}
                                >
                                  초기화
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {isLead && (
        <div className="fa-two-col">
          <div className="fa-card">
            <div className="fa-card-header">
              <div>
                <div className="fa-card-title">근무조정 사용 · 취소 요청 ({pAdj.length}건)</div>
                <div className="fa-card-subtitle">사용 신청과 승인된 조정 취소(정상근무 복귀)를 1클릭 일괄 승인합니다.</div>
              </div>
              {pAdj.length > 0 && (
                <button type="button" className="fa-btn primary sm" onClick={() => onBulkApproveAdj(pAdj)}>
                  전체 1클릭 일괄 승인
                </button>
              )}
            </div>
            <div className="fa-table-wrap m-card-wrap">
              <table className="fa-table m-cards">
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>날짜</th>
                    <th>요청 구분 · 시간</th>
                    <th>사유</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pAdj.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="fa-mute">
                        대기 중인 조정·취소 요청이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    pAdj.map((a) => {
                      const m = (db.members || []).find((x) => x.id === a.empId);
                      if (a.status === 'cancel_pending') {
                        return (
                          <tr key={a.id}>
                            <td className="m-head" data-label="이름">
                              <b>{m?.name || a.empId}</b>
                            </td>
                            <td className="fa-nw" data-label="날짜">
                              {a.date}
                            </td>
                            <td className="fa-nw" data-label="요청">
                              <span className="fa-badge amber">취소 +{fh(a.hours)}h 복원</span>
                            </td>
                            <td data-label="사유">
                              <b>취소:</b> {a.cancelReason || '정상근무 복귀'}
                              <br />
                              <small className="fa-mute">기존: {a.reason}</small>
                            </td>
                            <td className="fa-nw m-actions" data-label="처리">
                              <button type="button" className="fa-approve-btn" onClick={() => onApproveCancelAdj(a)}>
                                취소 승인
                              </button>{' '}
                              <button type="button" className="fa-reject-btn" onClick={() => onKeepCancelAdj(a)}>
                                유지
                              </button>
                            </td>
                          </tr>
                        );
                      }
                      return (
                        <tr key={a.id}>
                          <td className="m-head" data-label="이름">
                            <b>{m?.name || a.empId}</b>
                          </td>
                          <td className="fa-nw" data-label="날짜">
                            {a.date}
                          </td>
                          <td className="fa-nw" data-label="요청">
                            <span className="fa-badge blue">
                              사용 -{fh(a.hours)}h · {formatAdjSlotLabel(a)}
                            </span>
                          </td>
                          <td data-label="사유">{a.reason}</td>
                          <td className="fa-nw m-actions" data-label="처리">
                            <button type="button" className="fa-approve-btn" onClick={() => onApproveAdj(a)}>
                              승인
                            </button>{' '}
                            <button type="button" className="fa-reject-btn" onClick={() => onRejectAdj(a)}>
                              반려
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="fa-card">
            <div className="fa-card-header">
              <div>
                <div className="fa-card-title">퇴근 보정 · 누락 소명함 ({pApp.length}건)</div>
                <div className="fa-card-subtitle">퇴근시간 수정 요청과 미태그 소명을 기존 기록·조정 변화와 함께 심사합니다.</div>
              </div>
            </div>
            <div className="fa-table-wrap m-card-wrap">
              <table className="fa-table m-cards">
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>날짜</th>
                    <th>보정 시각 · 조정 변화</th>
                    <th>사유</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pApp.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="fa-mute">
                        대기 중인 퇴근 보정·소명이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    pApp.map((a) => {
                      const m = (db.members || []).find((x) => x.id === a.empId);
                      const curDay = m ? calcDayForMember(db, m, a.date, today) : null;
                      const origOut = a.origOutTime || curDay?.caps?.outTime || '';
                      const curOt = curDay?.ot ?? 0;
                      const nextOt = m ? calcProjectedOtForTimes(db, m, a.date, a.inTime || curDay?.effIn || '10:00', a.outTime) : curOt;
                      const otDiff = Math.round((nextOt - curOt) * 10) / 10;
                      return (
                        <tr key={a.id}>
                          <td className="m-head" data-label="이름">
                            <b>{m?.name || a.empId}</b>
                          </td>
                          <td className="fa-nw" data-label="날짜">
                            {a.date}
                          </td>
                          <td className="fa-nw" data-label="보정 시각">
                            {origOut ? (
                              <span>
                                {origOut} → <b>{a.outTime}</b>
                              </span>
                            ) : (
                              <span>
                                {a.inTime}~<b>{a.outTime}</b> <small className="fa-mute">(미태그)</small>
                              </span>
                            )}
                            <br />
                            <small className="fa-mute">
                              조정 {fh(curOt)}h → {fh(nextOt)}h
                              {otDiff !== 0 ? ` (${otDiff > 0 ? '+' : ''}${fh(otDiff)}h)` : ''} · {a.evidence}
                            </small>
                          </td>
                          <td data-label="사유">{a.reason}</td>
                          <td className="fa-nw m-actions" data-label="처리">
                            <button type="button" className="fa-approve-btn" onClick={() => onDecideAppeal(a, 'approved')}>
                              승인
                            </button>{' '}
                            <button type="button" className="fa-reject-btn" onClick={() => onDecideAppeal(a, 'rejected')}>
                              반려
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <div className="fa-card">
        <div className="fa-card-header">
          <div>
            <div className="fa-card-title">초과시간 차수 현황 (기본 3~4개월 · 최대 6개월 한도)</div>
            <div className="fa-card-subtitle">
              캡스 자동 적립 + 수동보정 − 근무조정 사용 = 잔여. {fh(settingHi)}h 초과는 상단 알림·노란색 강조되며, 지난 차수 잔여는 이월되지 않습니다.
            </div>
          </div>
          {isLead && (
            <div className="fa-ot-tools">
              <select className="fa-select fa-ot-team-select" aria-label="팀 필터" value={otTeam} onChange={(e) => onChangeOtTeam(e.target.value)}>
                <option value="all">전체 팀</option>
                {db.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button type="button" className="fa-btn sm" onClick={() => onOpenNewYearReset?.()}>
                {isMob ? '27년 1/1 일괄 예약' : '27년 1/1 1차 일괄 예약'}
              </button>
              <button type="button" className="fa-btn primary sm" onClick={() => onOpenBulkRound(null)}>
                일괄 다음 차수 예약
              </button>
            </div>
          )}
        </div>

        {isLead && (
          <MobileFold mobile={isMob} title={settingsDirty ? '운영 기준 설정 (변경됨 · 저장 필요)' : '운영 기준 설정 (차수·알림·승인일)'}>
            <div className="fa-ot-settings-bar">
              <div className="fa-ot-settings-head">
                <div className="fa-ot-settings-title">
                  <SlidersHorizontal size={14} />
                  <span>공통 운영 기준</span>
                  <span className="fa-small fa-mute">전체 팀 공통 적용</span>
                  {settingsDirty && <span className="fa-badge amber">변경됨</span>}
                </div>
                <div className="fa-ot-settings-actions">
                  {settingsDirty && (
                    <button type="button" className="fa-btn sm" onClick={resetSettingsDraft}>
                      되돌리기
                    </button>
                  )}
                  <button
                    type="button"
                    className={`fa-btn sm ${settingsDirty ? 'primary' : ''}`}
                    onClick={handleSaveSettings}
                  >
                    기준 저장
                  </button>
                </div>
              </div>
              <div className="fa-ot-settings-grid">
                <div className="fa-setting-item">
                  <div className="fa-setting-label">차수 예약 기본 기간</div>
                  <div className="fa-setting-control">
                    <select
                      className="fa-select"
                      value={defMonths}
                      onChange={(e) => setDefMonths(Number(e.target.value))}
                    >
                      <option value={3}>3개월 (기본)</option>
                      <option value={4}>4개월 (권장)</option>
                    </select>
                  </div>
                  <div className="fa-setting-desc">새 차수를 예약할 때 기본으로 선택</div>
                </div>

                <div className="fa-setting-item">
                  <div className="fa-setting-label">차수 마감 경고</div>
                  <div className="fa-setting-control">
                    <span>종료</span>
                    <input
                      type="number"
                      className="fa-input fa-setting-num"
                      min={1}
                      max={60}
                      value={warnDays}
                      onChange={(e) => setWarnDays(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                    <span>일 전부터</span>
                  </div>
                  <div className="fa-setting-desc">빨간 D-day 배지 · 마감 임박 알림 기준</div>
                </div>

                <div className="fa-setting-item">
                  <div className="fa-setting-label">잔여 시간 초과 알림</div>
                  <div className="fa-setting-control">
                    <input
                      type="number"
                      className="fa-input fa-setting-num"
                      min={1}
                      max={100}
                      step={0.5}
                      value={hiHours}
                      onChange={(e) => setHiHours(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                    <span>시간 초과 시</span>
                  </div>
                  <div className="fa-setting-desc">잔여 노란색 강조 · 상단 사용 권장 안내</div>
                </div>

                <div className="fa-setting-item">
                  <div className="fa-setting-label">발생 시간 승인제 시작일</div>
                  <div className="fa-setting-control">
                    <input
                      type="date"
                      className="fa-input fa-setting-date"
                      value={accrualStartDate}
                      onChange={(e) => e.target.value && setAccrualStartDate(e.target.value)}
                    />
                  </div>
                  <div className="fa-setting-desc">이 날짜부터 팀장 승인 후 적립 반영</div>
                </div>
              </div>
            </div>
          </MobileFold>
        )}

        <div className="fa-table-wrap m-card-wrap">
          <table className="fa-table m-cards">
            <thead>
              <tr>
                <th>이름</th>
                <th>팀 · 프로젝트</th>
                <th>현재 차수</th>
                <th>정산 기간</th>
                <th>다음 차수 (예약)</th>
                <th className="n">적립(캡스)</th>
                <th className="n">수동보정</th>
                <th className="n">사용(조정)</th>
                <th className="n">잔여</th>
                {isLead && <th />}
              </tr>
            </thead>
            <tbody>
              {list.length === 0 ? (
                <tr>
                  <td colSpan={isLead ? 10 : 9} className="fa-mute">
                    대상 인원이 없습니다.
                  </td>
                </tr>
              ) : (
                list.map((m) => {
                  const r = curRound(db.rounds, m.id, today);
                  if (!r) return null;
                  const nxt = nextRound(db.rounds, m.id, today);
                  const st = roundStatsForMember(db, m, r, today);
                  const rb = roundPeriodBadge(r, today, db.settings?.warnDays ?? 20);
                  const seg = segAt(m, today);
                  const pj = seg ? projOf(seg.projectId) : null;
                  const pill = st.bal > settingHi ? 'amber' : st.bal < 0 ? 'red' : 'blue';
                  return (
                    <tr key={m.id}>
                      <td className="m-head" data-label="이름">
                        <b>{m.name}</b> {renderEmpTypeBadge(m.empType)}
                      </td>
                      <td data-label="팀 · 프로젝트">
                        {seg?.teamId || m.dept}
                        {pj && (
                          <>
                            {' · '}
                            <span className="fa-pj" style={{ '--c': pj.color }}>
                              {pj.name}
                            </span>
                          </>
                        )}
                      </td>
                      <td data-label="현재 차수">
                        <b>{r.no}차</b> <small className="fa-mute">{roundMonthsLabel(r)}</small>
                      </td>
                      <td className="fa-nw" data-label="정산 기간">
                        {r.start} ~ {r.end}{' '}
                        <span className={`fa-badge ${rb.badgeClass}`} style={{ marginLeft: 4 }}>
                          {rb.label}
                        </span>
                      </td>
                      <td className="fa-nw" data-label="다음 차수">
                        {nxt ? (
                          <>
                            <span className="fa-badge purple">{nxt.no}차 예약됨</span>{' '}
                            <small className="fa-mute">
                              {nxt.start} ~ {nxt.end}
                            </small>
                          </>
                        ) : isLead ? (
                          <>
                            <span className="fa-badge wait">미예약</span>{' '}
                            <button
                              type="button"
                              className="fa-btn sm"
                              style={{ minHeight: 26, padding: '2px 8px', fontSize: 11.5 }}
                              onClick={() => onOpenRoundModal(m.id)}
                            >
                              + {r.no + 1}차 예약
                            </button>
                          </>
                        ) : (
                          <span className="fa-small fa-mute">미예약</span>
                        )}
                      </td>
                      <td className="n fa-num" data-label="적립(승인)">
                        +{fh(st.ot)}
                        {st.pendingOt > 0 && (
                          <div className="fa-small" style={{ color: 'var(--amber)' }}>
                            대기 +{fh(st.pendingOt)}
                          </div>
                        )}
                      </td>
                      <td className="n fa-num" data-label="수동보정">
                        {st.manual ? (
                          <span style={{ color: st.manual > 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                            {st.manual > 0 ? '+' : ''}
                            {fh(st.manual)}
                          </span>
                        ) : (
                          <span className="fa-mute">0.0</span>
                        )}
                      </td>
                      <td className="n fa-num" data-label="사용(조정)">
                        -{fh(st.used)}
                      </td>
                      <td className="n" data-label="잔여">
                        <span className={`fa-badge ${pill}`}>{fh(st.bal)}h</span>
                      </td>
                      {isLead && (
                        <td className="fa-nw m-actions" data-label="관리">
                          <button type="button" className="fa-btn sm" onClick={() => onOpenRoundModal(m.id)}>
                            차수 · 수동보정
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

export function AdminManageView({
  db,
  today,
  activeTeamId,
  adminTab,
  selIds,
  onChangeAdminTab,
  onTogglePick,
  onClearPick,
  onOpenMoveModal,
  onOpenPeriodModal,
  onDeletePeriodSchedule,
  onOpenNoticeForm,
  onTogglePinNotice,
  onDeleteNotice,
  onAddProject,
  onToggleProject,
  onDeleteProject,
  onAddHoliday,
  onDeleteHoliday,
}) {
  const [bkTeam, setBkTeam] = useState(activeTeamId);
  const [bkTeamTouched, setBkTeamTouched] = useState(false);
  const [boardGroupBy, setBoardGroupBy] = useState('team');
  const [peopleProjFilter, setPeopleProjFilter] = useState('all');
  const [newPjName, setNewPjName] = useState('');
  const [newPjColor, setNewPjColor] = useState('#5FA971');
  const [newHolDate, setNewHolDate] = useState(today);
  const [newHolName, setNewHolName] = useState('');

  const subTabs = [
    ['board', '팀 편성 (구간 이동)'],
    ['people', '인원 · 퇴사자 보존'],
    ['schedule', '기간 근무시간 (2순위)'],
    ['notice', '팀 공지'],
    ['projhol', '프로젝트 · 공휴일'],
    ['log', '변경 이력'],
  ];

  const actMembers = (db.members || []).filter((m) => m.role !== 'admin');
  const selectedMovers = selIds.map((id) => actMembers.find((m) => m.id === id)).filter(Boolean);
  const effectiveBkTeam = bkTeamTouched
    ? bkTeam
    : selectedMovers.length > 0
      ? resolveMoveModalDefaults({
          movers: selectedMovers,
          projects: db.projects,
          teams: db.teams,
          today,
        }).teamId
      : bkTeam;
  const projOf = (pid) => (db.projects || []).find((p) => p.id === pid);

  const cols = db.teams
    .map((t) => ({
      id: t.id,
      name: t.name,
      ms: actMembers.filter((m) => isActiveOn(m, today) && normalizeTeamKey(segAt(m, today)?.teamId) === normalizeTeamKey(t.id)),
    }))
    .concat([{ id: '', name: '근무 종료(퇴사 보존)', ms: actMembers.filter((m) => !isActiveOn(m, today)) }]);

  const allHol = Object.keys({ ...(db.baseHolidays || {}), ...(db.customHolidays || {}) })
    .sort()
    .filter((d) => d.startsWith(today.slice(0, 4)));

  return (
    <div className="fa-card">
      <div className="fa-card-header">
        <div className="fa-filter-tabs fa-adm-subtabs" style={{ background: 'var(--bg-card-2)' }}>
          {subTabs.map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`fa-filter-tab ${adminTab === k ? 'active' : ''}`}
              onClick={() => onChangeAdminTab(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <span className="fa-small fa-subt">팀·프로젝트 변경은 구간 이력으로 저장되며 퇴사자는 삭제 대신 종료일로 보존됩니다.</span>
      </div>

      {adminTab === 'board' && (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '10px 12px',
              background: 'var(--bg-card-2)',
              border: '1px solid var(--border)',
              borderRadius: 14,
            }}
          >
            <b>{selIds.length}명 선택</b>
            <select
              className="fa-select"
              style={{ minHeight: 32 }}
              value={effectiveBkTeam}
              onChange={(e) => {
                setBkTeam(e.target.value);
                setBkTeamTouched(true);
              }}
            >
              {db.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="fa-btn primary sm"
              disabled={selIds.length === 0}
              onClick={() => onOpenMoveModal(selIds, bkTeamTouched ? bkTeam : '')}
            >
              선택 인원 이동
            </button>
            <button
              type="button"
              className="fa-btn sm"
              disabled={selIds.length === 0}
              onClick={() => {
                setBkTeamTouched(false);
                onClearPick();
              }}
            >
              선택 해제
            </button>
            <div className="fa-filter-tabs" style={{ padding: 3 }}>
              <button
                type="button"
                className={`fa-filter-tab ${boardGroupBy === 'team' ? 'active' : ''}`}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setBoardGroupBy('team')}
              >
                팀별 보기
              </button>
              <button
                type="button"
                className={`fa-filter-tab ${boardGroupBy === 'project' ? 'active' : ''}`}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => setBoardGroupBy('project')}
              >
                프로젝트별 보기
              </button>
            </div>
            <span className="fa-sp" />
            <span className="fa-small fa-mute">과거 기록은 이전 팀에 남고 적용일부터 새 팀으로 집계됩니다.</span>
          </div>

          {boardGroupBy === 'team' ? (
            <div className="fa-board-grid">
              {cols.map((c) => {
                const groups = {};
                c.ms.forEach((m) => {
                  const s = segAt(m, today) || m.assign[m.assign.length - 1];
                  const pid = s?.projectId || '';
                  (groups[pid] = groups[pid] || []).push(m);
                });
                const groupKeys = Object.keys(groups);
                return (
                  <div key={c.id || '__retired'} className="fa-board-col">
                    <div className="fa-board-col-head">
                      <span>{c.name}</span>
                      <span className="fa-badge gray">{c.ms.length}명</span>
                    </div>
                    {groupKeys.length === 0 ? (
                      <span className="fa-small fa-mute">인원 없음</span>
                    ) : (
                      groupKeys.map((pid) => {
                        const pj = projOf(pid);
                        return (
                          <div key={pid || '__unassigned'}>
                            <div className="fa-pg-title">
                              {pj ? pj.name : '프로젝트 미배정'} ({groups[pid].length})
                            </div>
                            {groups[pid].map((m) => (
                              <div key={m.id} className={`fa-member-card ${selIds.includes(m.id) ? 'sel' : ''}`}>
                                {c.id && (
                                  <input type="checkbox" checked={selIds.includes(m.id)} onChange={(e) => onTogglePick(m.id, e.target.checked)} />
                                )}
                                <div style={{ flex: 1 }}>
                                  <b>{m.name}</b> {renderEmpTypeBadge(m.empType)}
                                  {m.leaveDate && <div className="fa-small fa-mute">종료 {m.leaveDate}</div>}
                                </div>
                                {c.id && (
                                  <button
                                    type="button"
                                    className="fa-btn sm"
                                    onClick={() => onOpenMoveModal([m.id], segAt(m, today)?.teamId || c.id)}
                                  >
                                    이동
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        );
                      })
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="fa-board-grid">
              {(db.projects || [])
                .filter((p) => p.active)
                .map((p) => ({
                  id: p.id,
                  name: p.name,
                  color: p.color,
                  ms: actMembers.filter((m) => isActiveOn(m, today) && segAt(m, today)?.projectId === p.id),
                }))
                .concat([
                  {
                    id: '__unassigned',
                    name: '프로젝트 미배정',
                    color: null,
                    ms: actMembers.filter((m) => isActiveOn(m, today) && !segAt(m, today)?.projectId),
                  },
                ])
                .map((col) => (
                  <div key={col.id} className="fa-board-col">
                    <div className="fa-board-col-head">
                      <span>
                        {col.color ? (
                          <span className="fa-pj" style={{ '--c': col.color }}>
                            {col.name}
                          </span>
                        ) : (
                          col.name
                        )}
                      </span>
                      <span className="fa-badge gray">{col.ms.length}명</span>
                    </div>
                    {col.ms.length === 0 ? (
                      <span className="fa-small fa-mute">인원 없음</span>
                    ) : (
                      col.ms.map((m) => {
                        const seg = segAt(m, today);
                        return (
                          <div key={m.id} className={`fa-member-card ${selIds.includes(m.id) ? 'sel' : ''}`}>
                            <input type="checkbox" checked={selIds.includes(m.id)} onChange={(e) => onTogglePick(m.id, e.target.checked)} />
                            <div style={{ flex: 1 }}>
                              <b>{m.name}</b> {renderEmpTypeBadge(m.empType)}
                              <div className="fa-small fa-mute">{seg?.teamId || m.dept}</div>
                            </div>
                            <button type="button" className="fa-btn sm" onClick={() => onOpenMoveModal([m.id], seg?.teamId || m.dept || '')}>
                              이동
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                ))}
            </div>
          )}
        </>
      )}

      {adminTab === 'people' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span className="fa-small fa-subt">
              실제 인사DB 연동 대상 {actMembers.length}명 · 신규 입사·퇴사 상태는 직원 관리(`sa_employees`)와 자동 동기화됩니다.
            </span>
            <select
              className="fa-select"
              aria-label="프로젝트별 인원 필터"
              value={peopleProjFilter}
              onChange={(e) => setPeopleProjFilter(e.target.value)}
            >
              <option value="all">전체 프로젝트</option>
              {(db.projects || []).filter((p) => p.active).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="__none__">프로젝트 미배정</option>
            </select>
          </div>
          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>이름</th>
                  <th>사번</th>
                  <th>현재 팀 · 프로젝트</th>
                  <th>기본 근무시간</th>
                  <th>재직상태</th>
                </tr>
              </thead>
              <tbody>
                {actMembers
                  .filter((m) => {
                    if (peopleProjFilter === 'all') return true;
                    const s = segAt(m, today) || m.assign[m.assign.length - 1];
                    const pid = s?.projectId || '';
                    return peopleProjFilter === '__none__' ? !pid : pid === peopleProjFilter;
                  })
                  .map((m) => {
                  const s = segAt(m, today) || m.assign[m.assign.length - 1];
                  const pj = s ? projOf(s.projectId) : null;
                  return (
                    <tr key={m.id}>
                      <td className="m-head" data-label="이름">
                        <b>{m.name}</b> {renderEmpTypeBadge(m.empType)}
                      </td>
                      <td className="fa-num fa-mute" data-label="사번">
                        {m.id}
                      </td>
                      <td data-label="팀 · 프로젝트">
                        {s?.teamId || m.dept} ·{' '}
                        {pj ? (
                          <span className="fa-pj" style={{ '--c': pj.color }}>
                            {pj.name}
                          </span>
                        ) : (
                          '미배정'
                        )}
                      </td>
                      <td className="fa-nw" data-label="기본 근무시간">
                        {m.baseScheduleStart}~{m.baseScheduleEnd}
                      </td>
                      <td className="fa-nw" data-label="재직상태">
                        {m.leaveDate ? <span className="fa-badge red">{m.leaveDate} 보존</span> : <span className="fa-badge green">재직중</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {adminTab === 'schedule' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span className="fa-small fa-subt">
              적용 우선순위: <span className="fa-badge blue">1순위 일별 예외</span> → <span className="fa-badge purple">2순위 기간 일정</span> →{' '}
              <span className="fa-badge gray">3순위 기본 10:00~19:00</span>
            </span>
            <button type="button" className="fa-btn primary sm" onClick={onOpenPeriodModal}>
              + 기간 일정 등록
            </button>
          </div>
          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>적용 대상</th>
                  <th>기간</th>
                  <th>근무시간</th>
                  <th>사유</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(db.periodSchedules || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="fa-mute">
                      등록된 기간 일정이 없습니다.
                    </td>
                  </tr>
                ) : (
                  (db.periodSchedules || []).map((p) => {
                    const tName =
                      p.targetType === 'member'
                        ? (db.members || []).find((m) => m.id === p.targetId)?.name || p.targetId
                        : p.targetType === 'team'
                          ? p.targetId
                          : projOf(p.targetId)?.name || p.targetId;
                    return (
                      <tr key={p.id}>
                        <td className="m-head" data-label="적용 대상">
                          <b>{tName}</b> <small className="fa-mute">({p.targetType === 'member' ? '개인' : p.targetType === 'team' ? '팀' : '프로젝트'})</small>
                        </td>
                        <td className="fa-nw" data-label="기간">
                          {p.start} ~ {p.end || '계속'}
                        </td>
                        <td className="fa-nw" data-label="근무시간">
                          <span className="fa-badge purple">
                            {p.inTime}~{p.outTime}
                          </span>
                        </td>
                        <td data-label="사유">{p.reason}</td>
                        <td className="m-actions" data-label="관리">
                          <button type="button" className="fa-btn sm" onClick={() => onDeletePeriodSchedule(p.id)}>
                            삭제
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {adminTab === 'notice' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <span className="fa-small fa-subt">팀장·관리자가 등록한 공지는 대상 팀원의 내 근태 · 팀 근태 상단에 바로 노출됩니다.</span>
            <button type="button" className="fa-btn primary sm" onClick={() => onOpenNoticeForm(null, activeTeamId)}>
              + 공지 등록
            </button>
          </div>
          <div className="fa-table-wrap m-card-wrap">
            <table className="fa-table m-cards">
              <thead>
                <tr>
                  <th>구분</th>
                  <th>대상 팀</th>
                  <th>제목 · 내용</th>
                  <th>작성자</th>
                  <th>등록일</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(db.notices || []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="fa-mute">
                      등록된 공지가 없습니다.
                    </td>
                  </tr>
                ) : (
                  (db.notices || []).map((n) => (
                    <tr key={n.id}>
                      <td className="fa-nw" data-label="구분">
                        {n.pinned ? <span className="fa-badge amber">중요 고정</span> : <span className="fa-badge gray">일반</span>}
                      </td>
                      <td className="fa-nw" data-label="대상 팀">
                        <span className={`fa-badge ${n.teamId === 'all' ? 'purple' : 'blue'}`}>{n.teamId === 'all' ? '전체 팀' : n.teamId}</span>
                      </td>
                      <td className="m-head" data-label="제목 · 내용">
                        <b>{n.title}</b>
                        <div className="fa-small fa-mute" style={{ marginTop: 2 }}>
                          {n.content}
                        </div>
                      </td>
                      <td className="fa-nw" data-label="작성자">
                        {n.authorName} <small className="fa-mute">{n.authorRole}</small>
                      </td>
                      <td className="fa-nw fa-mute" data-label="등록일">
                        {n.createdAt}
                      </td>
                      <td className="fa-nw m-actions" data-label="관리">
                        <button type="button" className="fa-btn sm" onClick={() => onTogglePinNotice(n)}>
                          {n.pinned ? '고정 해제' : '고정'}
                        </button>{' '}
                        <button type="button" className="fa-btn sm" onClick={() => onOpenNoticeForm(n, n.teamId)}>
                          수정
                        </button>{' '}
                        <button type="button" className="fa-btn sm danger" onClick={() => onDeleteNotice(n)}>
                          삭제
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {adminTab === 'projhol' && (
        <div className="fa-two-col">
          <div className="fa-modal-box" style={{ marginTop: 0 }}>
            <h4>
              <span>프로젝트 관리</span>
              <span className="fa-small fa-mute">보관 시 과거 기록 유지</span>
            </h4>
            <div className="fa-field-row" style={{ marginBottom: 10 }}>
              <input
                className="fa-input"
                style={{ flex: 1 }}
                placeholder="새 프로젝트명 (예: 신규QA)"
                value={newPjName}
                onChange={(e) => setNewPjName(e.target.value)}
              />
              <input
                type="color"
                value={newPjColor}
                onChange={(e) => setNewPjColor(e.target.value)}
                style={{ width: 42, height: 34, border: '1px solid var(--border)', borderRadius: 8, background: 'transparent' }}
              />
              <button
                type="button"
                className="fa-btn primary sm"
                onClick={() => {
                  if (!newPjName.trim()) return;
                  onAddProject(newPjName.trim(), newPjColor);
                  setNewPjName('');
                }}
              >
                추가
              </button>
            </div>
            <div className="fa-table-wrap m-card-wrap">
              <table className="fa-table m-cards">
                <thead>
                  <tr>
                    <th>프로젝트</th>
                    <th>현재 인원 · 배정 명단</th>
                    <th>상태</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(db.projects || []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="fa-mute">
                        등록된 프로젝트가 없습니다.
                      </td>
                    </tr>
                  ) : (
                    (db.projects || []).map((p) => {
                      const assigned = (db.members || []).filter(
                        (m) => m.role !== 'admin' && isActiveOn(m, today) && segAt(m, today)?.projectId === p.id
                      );
                      return (
                        <tr key={p.id}>
                          <td className="m-head" data-label="프로젝트">
                            <span className="fa-pj" style={{ '--c': p.color }}>
                              {p.name}
                            </span>
                          </td>
                          <td data-label="배정 인원">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                              <b className="fa-num">{assigned.length}명</b>
                              {assigned.map((m) => (
                                <span key={m.id} className="fa-badge gray" style={{ fontSize: 11 }}>
                                  {m.name} ({String(segAt(m, today)?.teamId || m.dept).replace('사업관리 ', '')})
                                </span>
                              ))}
                            </div>
                          </td>
                          <td data-label="상태">
                            <span className={`fa-badge ${p.active ? 'green' : 'gray'}`}>{p.active ? '사용중' : '보관'}</span>
                          </td>
                          <td className="m-actions fa-nw" data-label="관리">
                            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                              <button type="button" className="fa-btn sm" onClick={() => onToggleProject(p)}>
                                {p.active ? '보관' : '복구'}
                              </button>
                              <button
                                type="button"
                                className="fa-btn sm danger"
                                onClick={() => onDeleteProject?.(p, assigned.length)}
                              >
                                삭제
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="fa-modal-box" style={{ marginTop: 0 }}>
            <h4>
              <span>공휴일 · 회사 휴무일 ({today.slice(0, 4)}년)</span>
              <span className="fa-small fa-mute">평일 휴무 시 8h 인정</span>
            </h4>
            <div className="fa-field-row" style={{ marginBottom: 10 }}>
              <input type="date" className="fa-input" style={{ width: 142 }} value={newHolDate} onChange={(e) => setNewHolDate(e.target.value)} />
              <input
                className="fa-input"
                style={{ flex: 1 }}
                placeholder="휴무명 (예: 창립기념일)"
                value={newHolName}
                onChange={(e) => setNewHolName(e.target.value)}
              />
              <button
                type="button"
                className="fa-btn primary sm"
                onClick={() => {
                  if (!newHolDate || !newHolName.trim()) return;
                  onAddHoliday(newHolDate, newHolName.trim());
                  setNewHolName('');
                }}
              >
                추가
              </button>
            </div>
            <div className="fa-table-wrap m-card-wrap" style={{ maxHeight: 340, overflow: 'auto' }}>
              <table className="fa-table m-cards">
                <thead>
                  <tr>
                    <th>날짜</th>
                    <th>이름</th>
                    <th>구분</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {allHol.map((d) => {
                    const isCustom = Boolean(db.customHolidays?.[d]);
                    return (
                      <tr key={d}>
                        <td className="fa-nw m-head" data-label="날짜">
                          {d} ({WEEKDAY_LABELS[dow(d)]})
                        </td>
                        <td data-label="이름">{getHolidayNameFromMaps(d, db.baseHolidays, db.customHolidays)}</td>
                        <td data-label="구분">
                          <span className={`fa-badge ${isCustom ? 'purple' : 'gray'}`}>{isCustom ? '회사 추가' : '법정 공휴일'}</span>
                        </td>
                        <td className="m-actions" data-label="관리">
                          {isCustom && (
                            <button type="button" className="fa-btn sm" onClick={() => onDeleteHoliday(d)}>
                              삭제
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {adminTab === 'log' && (
        <div className="fa-table-wrap m-card-wrap">
          <table className="fa-table m-cards">
            <thead>
              <tr>
                <th>시각</th>
                <th>처리자</th>
                <th>변경 내용</th>
              </tr>
            </thead>
            <tbody>
              {(db.logs || []).length === 0 ? (
                <tr>
                  <td colSpan={3} className="fa-mute">
                    아직 기록된 변경 이력이 없습니다.
                  </td>
                </tr>
              ) : (
                (db.logs || []).map((l, idx) => (
                  <tr key={idx}>
                    <td className="fa-nw fa-mute" data-label="시각">
                      {l.at}
                    </td>
                    <td className="fa-nw" data-label="처리자">
                      <b>{l.by}</b>
                    </td>
                    <td data-label="내용">{l.msg}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
