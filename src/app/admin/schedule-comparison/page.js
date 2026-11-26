'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import EmployeeAdminShell from '../employees/EmployeeAdminShell';
import { compareDay, readScheduleWorkbook } from '@/lib/scheduleComparison.mjs';
import './schedule-comparison.css';

const todayKst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const COLORS = { short: 'FFFBE5E5', late: 'FFFFF3CE', extra: 'FFE4F2E7' };

export default function ScheduleComparisonPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [employees, setEmployees] = useState([]);
  const [entries, setEntries] = useState([]);
  const [entryId, setEntryId] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [logs, setLogs] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [pending, setPending] = useState(null);
  const entry = entries.find(item => item.id === entryId);
  const employee = employees.find(item => item.emp_no === employeeId);
  const nameMismatch = Boolean(entry && employee && entry.name.trim() !== employee.name.trim());
  const rows = useMemo(() => entry && logs ? entry.days.filter(day => day.date >= from && day.date <= to).map(day => compareDay(day, logs)) : [], [entry, logs, from, to]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const me = await fetch('/api/auth/me', { cache: 'no-store' }).then(r => r.json());
        if (!me?.success || !me.user) { router.replace('/login'); return; }
        if (!me.user.isAdmin) { router.replace('/'); return; }
        const res = await fetch('/api/attendance-records', { cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '직원 목록을 불러오지 못했습니다.');
        const sharedRes = await fetch('/api/admin/shared-schedule', { cache: 'no-store' });
        const shared = await sharedRes.json();
        if (!sharedRes.ok) throw new Error(shared.error || '공유 스케줄표를 불러오지 못했습니다.');
        if (active) { setEmployees(data.employees || []); setEntries(shared.data?.entries || []); setFileName(shared.data?.file_name || ''); setUpdatedAt(shared.data?.updated_at || ''); setAuthorized(true); }
      } catch (err) { if (active) setError(err.message || '직원 목록을 불러오지 못했습니다.'); }
    })();
    return () => { active = false; };
  }, [router]);

  const readFile = async event => {
    const file = event.target.files?.[0];
    setPending(null); setError('');
    if (!file) return;
    if (!/\.(xlsx|xlsm)$/i.test(file.name) || file.size > 10 * 1024 * 1024) { setError('10MB 이하의 .xlsx 또는 .xlsm 파일을 선택해 주세요.'); return; }
    try {
      const workbookLibrary = await import('xlsx');
      const XLSX = workbookLibrary.default || workbookLibrary;
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
      const found = readScheduleWorkbook(book);
      if (!found.length) throw new Error('일별 시트와 날짜·이름을 찾지 못했습니다. 사업관리 스케줄표 형식을 확인해 주세요.');
      setPending({ fileName: file.name, entries: found });
    } catch (err) { setError(err.message || '파일을 읽지 못했습니다.'); }
    finally { event.target.value = ''; }
  };

  const saveFile = async () => {
    if (!pending) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/shared-schedule', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '저장하지 못했습니다.');
      setEntries(result.data.entries); setFileName(result.data.file_name); setUpdatedAt(result.data.updated_at); setPending(null);
      setEntryId(''); setEmployeeId(''); setIdentityConfirmed(false); setLogs(null);
    } catch (err) { setError(err.message || '저장하지 못했습니다. 기존 자료는 유지됩니다.'); }
    finally { setBusy(false); }
  };

  const selectEntry = id => {
    setEntryId(id); setEmployeeId(''); setIdentityConfirmed(false); setLogs(null); setError('');
    const selected = entries.find(item => item.id === id);
    if (selected?.days.length) {
      setFrom(selected.days[0].date);
      setTo(selected.days.at(-1).date < todayKst() ? selected.days.at(-1).date : todayKst());
    }
  };

  const search = async () => {
    if (!entry || !employee || !from || !to || from > to) { setError('파일, 직원과 조회 기간을 확인해 주세요.'); return; }
    if (nameMismatch && !identityConfirmed) { setError('이름이 다릅니다. 같은 사람인지 확인해 주세요.'); return; }
    if (from < entry.days[0].date || to > entry.days.at(-1).date || to > todayKst()) { setError('스케줄표의 날짜와 오늘 이내에서 조회해 주세요.'); return; }
    const months = [...new Set(entry.days.filter(d => d.date >= from && d.date <= to).map(d => d.date.slice(0, 7)))];
    if (months.length > 12) { setError('조회 기간은 12개월 이내로 선택해 주세요.'); return; }
    setBusy(true); setError(''); setLogs(null);
    try {
      let result = [];
      for (let i = 0; i < months.length; i += 3) {
        const pages = await Promise.all(months.slice(i, i + 3).map(async month => {
          const response = await fetch(`/api/attendance?month=${month}&empNo=${encodeURIComponent(employeeId)}`, { cache: 'no-store' });
          const json = await response.json();
          if (!response.ok || !json.success || json.error || json.isDemo) throw new Error(json.error || `${month} 근태 조회에 실패했습니다.`);
          return json.allLogs || [];
        }));
        result = result.concat(...pages);
      }
      setLogs([...new Map(result.map(log => [String(log.id ?? log.logTime), log])).values()]);
    } catch (err) { setError(err.message || '근태를 불러오지 못했습니다.'); } finally { setBusy(false); }
  };

  const download = async () => {
    const workbookLibrary = await import('xlsx-js-style');
    const XLSX = workbookLibrary.default || workbookLibrary;
    const headers = ['날짜', '엑셀 표시', '스케줄표 시간', '출입 기준 추정 근무시간', '첫 출입', '마지막 출입', '기준 출근', '기준 퇴근', '확인'];
    const values = [headers, ...rows.map(r => [r.date, r.status, r.hours ?? '', r.worked ?? '', r.firstTime, r.lastTime, '10:00', '19:00', r.short ? '조정시간 부족 확인' : r.late ? '10시 이후 출입 확인' : r.missing ? '출입기록 부족 확인' : r.tone === 'extra' ? '추가근무' : ''])];
    const sheet = XLSX.utils.aoa_to_sheet(values);
    sheet['!cols'] = [{ wch: 14 }, { wch: 18 }, { wch: 16 }, { wch: 25 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 26 }];
    rows.forEach((row, index) => {
      for (let col = 0; col < headers.length; col++) {
        const address = XLSX.utils.encode_cell({ r: index + 1, c: col });
        if (!sheet[address]) sheet[address] = { t: 's', v: '' };
        sheet[address].s = { ...(row.tone ? { fill: { fgColor: { rgb: COLORS[row.tone] } } } : {}), ...(col === 4 && row.late ? { font: { bold: true } } : {}) };
      }
    });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '근태 대조');
    XLSX.writeFile(book, `근태대조_${employee.name}_${from}_${to}.xlsx`);
  };

  if (!authorized) return <div role="status" style={{ padding: 24 }}>{error || '권한을 확인하고 있습니다.'}</div>;
  return <EmployeeAdminShell title="사업관리 근태 대조" subtitle="부서 스케줄표와 출입기록을 날짜별로 비교합니다." activeHref="/admin/schedule-comparison">
    <section className="card sc-controls">
      <div className="sc-fields">
        <label>새 스케줄표 선택<input type="file" accept=".xlsx,.xlsm" disabled={busy} onChange={readFile} /></label>
        <label>스케줄표 직원<select value={entryId} disabled={busy} onChange={event => selectEntry(event.target.value)}><option value="">직원을 선택하세요</option>{entries.map(item => <option key={item.id} value={item.id}>{item.sheet} · {item.project} · {item.name}</option>)}</select></label>
        <label>시스템 직원<select value={employeeId} disabled={busy} onChange={event => { setEmployeeId(event.target.value); setIdentityConfirmed(false); setLogs(null); }}><option value="">직원을 선택하세요</option>{employees.map(item => <option key={item.emp_no} value={item.emp_no}>{item.name} · {item.dept} · {item.emp_no}</option>)}</select></label>
        <label>시작일<input type="date" value={from} disabled={busy} onChange={event => { setFrom(event.target.value); setLogs(null); }} /></label>
        <label>종료일<input type="date" value={to} disabled={busy} onChange={event => { setTo(event.target.value); setLogs(null); }} /></label>
      </div>
      {entry && employee && <p className="sc-confirm">대조 대상: 스케줄표 <strong>{entry.name} ({entry.sheet})</strong> ↔ 시스템 <strong>{employee.name} ({employee.dept}, {employee.emp_no})</strong>. 같은 사람인지 확인해 주세요.</p>}
      {nameMismatch && <label className="sc-identity"><input type="checkbox" checked={identityConfirmed} disabled={busy} onChange={event => setIdentityConfirmed(event.target.checked)} /> 이름이 다르지만 같은 직원임을 확인했습니다.</label>}
      <p>{fileName ? `공유 중: ${fileName} · 등록 ${new Date(updatedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}` : '등록된 스케줄표가 없습니다. 파일을 선택해 공유해 주세요.'}</p>
      {pending && <div className="sc-confirm"><p>{pending.fileName} · {pending.entries.length}명. 공유하면 기존 자료가 새 자료로 교체됩니다.</p><button type="button" className="btn secondary" disabled={busy} onClick={saveFile}>스케줄표 공유하기</button> <button type="button" className="btn secondary" disabled={busy} onClick={() => setPending(null)}>취소</button></div>}
      <div className="sc-actions"><button type="button" className="btn primary" disabled={busy || !entry || !employee || (nameMismatch && !identityConfirmed)} onClick={search}>{busy ? '처리 중…' : '대조하기'}</button>{rows.length > 0 && <button type="button" className="btn secondary" onClick={download}>엑셀 다운로드</button>}</div>
      {error && <p role="alert" className="sc-error">{error}</p>}
    </section>
    <section className="sc-guide" aria-label="대조 기준">
      <p><strong>빨강</strong> 조정일의 출입 기준 시간이 스케줄표보다 적음 · <strong>노랑</strong> 조정이 아닌 날 첫 출입이 10시 이후 · <strong>초록</strong> 추가근무</p>
      <p>노랑과 초록이 겹치면 노랑을 표시합니다. 추가근무 행의 스케줄표 시간은 하루 총 근무시간이 아닌 추가 시간입니다. 출입은 실제 근무나 지각 확정이 아니며 휴가·외출·승인 내역을 확인해야 합니다. 첫·마지막 출입 사이에서 12:00~13:00에 겹친 시간만 제외하며, 추가 휴게와 외출은 제외하지 못합니다. 새벽 출입은 기존 시스템의 귀속 기준을 따릅니다.</p>
    </section>
    <section className="card sc-results" aria-live="polite">
      <div className="sc-result-head"><h2>대조 결과</h2><span>{logs ? `${rows.length}일 · 시간 확인 ${rows.filter(r => r.short || r.late).length}건 · 조정일 기록 부족 ${rows.filter(r => r.missing).length}건` : '파일과 직원을 선택해 주세요'}</span></div>
      <div className="sc-table-wrap"><table className="admin-table sc-table"><thead><tr>{['날짜', '엑셀 표시', '스케줄표 시간', '출입 기준 추정시간', '첫 출입', '마지막 출입', '확인'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.date} className={row.tone ? `sc-${row.tone}` : ''}><td>{row.date}</td><td>{row.status || '—'}</td><td>{row.hours ?? '—'}</td><td>{row.worked == null ? '—' : row.worked.toFixed(2)}</td><td><span className={row.late ? 'sc-bold' : ''}>{row.firstTime || '—'}</span></td><td>{row.lastTime || '—'}</td><td>{row.short ? '조정시간 부족 확인' : row.late ? '10시 이후 출입 확인' : row.missing ? '출입기록 부족 확인' : row.tone === 'extra' ? '추가근무' : '—'}</td></tr>)}</tbody></table></div>
      {logs && !rows.length && <p className="sc-empty">선택한 기간에 스케줄표 날짜가 없습니다.</p>}
    </section>
  </EmployeeAdminShell>;
}


