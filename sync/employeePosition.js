/**
 * hr_employee 직책코드(I_JIKCHAK_CODE) → sa_employees / sa_profiles 매핑 헬퍼
 * 02 대표이사 / 05 실장 / 11 팀장 / 12 팀장대행 / 13 팀원
 */

const JIKCHAK_CODE_TO_POSITION = {
  '02': '대표이사',
  '05': '실장',
  '11': '팀장',
  '12': '팀장대행',
  '13': '팀원',
};

function normalizePositionCode(value) {
  const code = String(value ?? '').trim();
  return JIKCHAK_CODE_TO_POSITION[code] ? code : null;
}

function positionCodeToName(code) {
  return JIKCHAK_CODE_TO_POSITION[String(code ?? '').trim()] || null;
}

function employeePositionFromMysqlRow(row) {
  const positionCode = normalizePositionCode(row?.I_JIKCHAK_CODE ?? row?.i_jikchak_code);
  return {
    positionCode,
    position: positionCode ? JIKCHAK_CODE_TO_POSITION[positionCode] : null,
  };
}

function isMissingPositionColumnError(error) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    ((msg.includes('position') || msg.includes('hr_position_code')) &&
      (msg.includes('column') || msg.includes('schema cache')))
  );
}

async function upsertEmployeesWithPositionFallback(supabase, records) {
  const { error } = await supabase
    .from('sa_employees')
    .upsert(records, { onConflict: 'emp_no' });

  if (!error) return { positionColumnsSaved: true };
  if (!isMissingPositionColumnError(error)) {
    throw new Error(`직원 upsert 실패: ${error.message}`);
  }

  const stripped = records.map(({ position, hr_position_code, ...rest }) => rest);
  const { error: retryErr } = await supabase
    .from('sa_employees')
    .upsert(stripped, { onConflict: 'emp_no' });

  if (retryErr) {
    throw new Error(`직원 upsert 실패: ${retryErr.message}`);
  }
  return { positionColumnsSaved: false };
}

async function syncProfilePositions(supabase, records) {
  const positionByEmpNo = new Map();
  for (const record of records || []) {
    const empNo = String(record?.emp_no || '').trim();
    const position = String(record?.position || '').trim();
    if (empNo && position) {
      positionByEmpNo.set(empNo, position);
    }
  }
  if (positionByEmpNo.size === 0) return 0;

  const { data: profiles, error: fetchErr } = await supabase
    .from('sa_profiles')
    .select('emp_no, position');

  if (fetchErr) {
    throw new Error(`프로필 직책 조회 실패: ${fetchErr.message}`);
  }

  const updatesByPosition = new Map();
  for (const profile of profiles || []) {
    const empNo = String(profile?.emp_no || '').trim();
    const targetPosition = positionByEmpNo.get(empNo);
    if (!targetPosition) continue;
    if (String(profile?.position || '').trim() === targetPosition) continue;
    if (!updatesByPosition.has(targetPosition)) {
      updatesByPosition.set(targetPosition, []);
    }
    updatesByPosition.get(targetPosition).push(empNo);
  }

  let updatedCount = 0;
  const now = new Date().toISOString();
  for (const [position, empNos] of updatesByPosition.entries()) {
    for (let i = 0; i < empNos.length; i += 100) {
      const chunk = empNos.slice(i, i + 100);
      const { error: updateErr } = await supabase
        .from('sa_profiles')
        .update({ position, updated_at: now })
        .in('emp_no', chunk);
      if (updateErr) {
        throw new Error(`프로필 직책 동기화 실패: ${updateErr.message}`);
      }
      updatedCount += chunk.length;
    }
  }
  return updatedCount;
}

module.exports = {
  JIKCHAK_CODE_TO_POSITION,
  normalizePositionCode,
  positionCodeToName,
  employeePositionFromMysqlRow,
  upsertEmployeesWithPositionFallback,
  syncProfilePositions,
};
