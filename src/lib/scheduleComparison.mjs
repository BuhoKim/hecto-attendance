// The source workbook has real dates in row 5 and pairs of rows per person.
const cell = (sheet, r, c) => {
  let col = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) col = String.fromCharCode(65 + (n - 1) % 26) + col;
  return sheet[col + (r + 1)]?.v;
};
const excelDate = (value) => {
  if (typeof value !== 'number' || value < 36526 || value > 73050) return '';
  const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
  return date.toISOString().slice(0, 10);
};

export function readScheduleWorkbook(book) {
  if (book.Workbook?.WBProps?.date1904) throw new Error('1904 날짜 체계의 파일은 지원하지 않습니다. 날짜를 확인한 후 다시 저장해 주세요.');
  const entries = [];
  for (const name of book.SheetNames || []) {
    if (!name.endsWith('_일별') || book.Workbook?.Sheets?.find(s => s.name === name)?.Hidden) continue;
    const sheet = book.Sheets[name];
    const dates = [];
    for (let c = 3; c < 400; c++) {
      const date = excelDate(cell(sheet, 4, c));
      if (date) dates.push({ c, date });
    }
    if (!dates.length || new Set(dates.map(x => x.date)).size !== dates.length) continue;
    for (let r = 6; r < 500; r += 2) {
      const person = String(cell(sheet, r, 2) ?? '').trim();
      if (!person) continue;
      entries.push({
        id: name + ':' + (r + 1), sheet: name, name: person,
        project: String(cell(sheet, r, 1) ?? '').trim(),
        days: dates.map(({ c, date }) => ({
          date, status: String(cell(sheet, r, c) ?? '').trim(),
          hours: typeof cell(sheet, r + 1, c) === 'number' ? cell(sheet, r + 1, c) : null,
        })),
      });
    }
  }
  return entries;
}

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export function compareDay(day, inputLogs) {
  const logs = inputLogs.filter(log => log.workDate === day.date && !log.isIgnored)
    .sort((a, b) => (Number.isFinite(Number(a.manualPriority)) ? Number(a.manualPriority) : 1) - (Number.isFinite(Number(b.manualPriority)) ? Number(b.manualPriority) : 1)
      || (a.workOrder ?? 0) - (b.workOrder ?? 0) || a.logTime.localeCompare(b.logTime));
  const unique = [...new Map(logs.map(log => [String(log.id ?? log.logTime), log])).values()];
  const first = unique.find(log => log.logTime?.slice(0, 10) === day.date);
  const last = unique.at(-1);
  let firstTime = first?.logTime?.slice(11, 16) || '';
  let lastTime = last?.logTime?.slice(11, 16) || '';
  const overnight = !!last && last.logTime.slice(0, 10) > day.date;
  if (overnight) lastTime = '+' + lastTime;
  let worked = null;
  if (first && last && first.id !== last.id && /^\d{2}:\d{2}$/.test(firstTime) && /^\+?\d{2}:\d{2}$/.test(lastTime)) {
    const start = minutes(firstTime);
    const end = minutes(lastTime.replace('+', '')) + (overnight ? 1440 : 0);
    const lunch = Math.max(0, Math.min(end, 780) - Math.max(start, 720));
    if (end > start) worked = Math.round((end - start - lunch) / 60 * 100) / 100;
  }
  const short = day.status === '조정' && typeof day.hours === 'number' && worked !== null && worked < day.hours;
  const missing = day.status === '조정' && typeof day.hours === 'number' && day.hours > 0 && worked === null;
  const late = day.status !== '조정' && firstTime > '10:00';
  const tone = short ? 'short' : late ? 'late' : day.status === '추가근무' ? 'extra' : '';
  return { ...day, firstTime, lastTime, worked, short, missing, late, tone };
}

