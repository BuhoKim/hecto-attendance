export function validateSharedSchedule(payload) {
  if (!payload || typeof payload.fileName !== 'string' || !/\.(xlsx|xlsm)$/i.test(payload.fileName) || payload.fileName.length > 200) throw new Error('올바른 엑셀 파일명이 필요합니다.');
  if (!Array.isArray(payload.entries) || !payload.entries.length || payload.entries.length > 500) throw new Error('스케줄표 직원 정보를 확인해 주세요.');
  const ids = new Set();
  const entries = payload.entries.map(item => {
    if (!item || !['id', 'name', 'sheet', 'project'].every(key => typeof item[key] === 'string' && item[key].length <= 200) || !item.id || !item.name || ids.has(item.id)) throw new Error('스케줄표 직원 정보가 올바르지 않습니다.');
    ids.add(item.id);
    if (!Array.isArray(item.days) || !item.days.length || item.days.length > 400) throw new Error('스케줄표 날짜 정보를 확인해 주세요.');
    let previous = '';
    const days = item.days.map(day => {
      const validDate = typeof day?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day.date) && Number.isFinite(Date.parse(day.date)) && new Date(day.date).toISOString().slice(0, 10) === day.date;
      if (!validDate || day.date <= previous || typeof day.status !== 'string' || day.status.length > 100 || !(day.hours === null || (typeof day.hours === 'number' && Number.isFinite(day.hours) && day.hours >= 0 && day.hours <= 24))) throw new Error('스케줄표 날짜 또는 시간이 올바르지 않습니다.');
      previous = day.date;
      return { date: day.date, status: day.status, hours: day.hours };
    });
    return { id: item.id, name: item.name, sheet: item.sheet, project: item.project, days };
  });
  return { fileName: payload.fileName, entries };
}

