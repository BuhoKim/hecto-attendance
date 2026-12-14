function detectMissingEmployeeColumns(error) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  const isMissingSchema =
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('schema cache');
  if (!isMissingSchema) return [];

  const missing = [];
  if (msg.includes('rank')) missing.push('rank');
  if (msg.includes('position') || msg.includes('hr_position_code')) {
    missing.push('position', 'hr_position_code');
  }
  if (missing.length === 0 && (code === '42703' || code === 'PGRST204')) {
    return ['rank', 'position', 'hr_position_code'];
  }
  return missing;
}

export function isMissingPositionColumnError(error) {
  return detectMissingEmployeeColumns(error).length > 0;
}

/** Query sa_employees including position and rank when migrated, falling back cleanly if not. */
export async function selectEmployeesWithOptionalPosition(supabase, baseColumns, configureQuery) {
  const runSelect = (columns) => {
    const query = supabase.from('sa_employees').select(columns);
    return configureQuery ? configureQuery(query) : query;
  };
  let includePosition = true;
  let includeRank = true;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const extras = [includePosition ? 'position' : '', includeRank ? 'rank' : ''].filter(Boolean);
    const columns = extras.length ? `${baseColumns}, ${extras.join(', ')}` : baseColumns;
    const res = await runSelect(columns);
    if (!res.error) return res;

    const missing = detectMissingEmployeeColumns(res.error);
    if (missing.length === 0 || extras.length === 0) return res;

    let changed = false;
    if (includeRank && missing.includes('rank')) {
      includeRank = false;
      changed = true;
    }
    if (includePosition && missing.includes('position')) {
      includePosition = false;
      changed = true;
    }
    if (!changed) {
      includePosition = false;
      includeRank = false;
    }
  }
  return runSelect(baseColumns);
}

function stripColumns(records, dropSet) {
  return records.map((record) => {
    const next = { ...record };
    for (const col of dropSet) delete next[col];
    return next;
  });
}

/** Upsert sa_employees with position/rank columns when migrated, falling back if not migrated yet. */
export async function upsertEmployeesWithPositionFallback(supabase, records) {
  const dropped = new Set();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const payload = dropped.size > 0 ? stripColumns(records, dropped) : records;
    const { error } = await supabase
      .from('sa_employees')
      .upsert(payload, { onConflict: 'emp_no' });

    if (!error) {
      return {
        positionColumnsSaved: !dropped.has('position') && !dropped.has('hr_position_code'),
        rankColumnSaved: !dropped.has('rank'),
      };
    }

    const missing = detectMissingEmployeeColumns(error).filter((col) => !dropped.has(col));
    if (missing.length === 0) {
      throw new Error(`직원 upsert 실패: ${error.message}`);
    }
    missing.forEach((col) => dropped.add(col));
  }
  throw new Error('직원 upsert 실패: 선택 컬럼 폴백 한도를 초과했습니다.');
}

/** Sync resolved positions and ranks onto matching sa_profiles rows without altering admin flags. */
export async function syncProfilePositions(supabase, records) {
  const targetByEmpNo = new Map();
  for (const record of records || []) {
    const empNo = String(record?.emp_no || '').trim();
    if (!empNo) continue;
    const position = String(record?.position || '').trim();
    const rank = String(record?.rank || '').trim();
    if (position || rank) {
      targetByEmpNo.set(empNo, { position, rank });
    }
  }
  if (targetByEmpNo.size === 0) return 0;

  const { data: profiles, error: fetchErr } = await supabase
    .from('sa_profiles')
    .select('emp_no, position, rank');
  if (fetchErr) {
    throw new Error(`프로필 직책·직급 조회 실패: ${fetchErr.message}`);
  }

  const updateGroups = new Map();
  for (const profile of profiles || []) {
    const empNo = String(profile?.emp_no || '').trim();
    const target = targetByEmpNo.get(empNo);
    if (!target) continue;

    const patch = {};
    if (target.position && String(profile?.position || '').trim() !== target.position) {
      patch.position = target.position;
    }
    if (target.rank && String(profile?.rank || '').trim() !== target.rank) {
      patch.rank = target.rank;
    }
    if (Object.keys(patch).length === 0) continue;

    const groupKey = `${patch.position || ''}\u0000${patch.rank || ''}`;
    if (!updateGroups.has(groupKey)) {
      updateGroups.set(groupKey, { patch, empNos: [] });
    }
    updateGroups.get(groupKey).empNos.push(empNo);
  }

  let updatedCount = 0;
  const now = new Date().toISOString();
  for (const { patch, empNos } of updateGroups.values()) {
    for (let i = 0; i < empNos.length; i += 100) {
      const chunk = empNos.slice(i, i + 100);
      const { error: updateErr } = await supabase
        .from('sa_profiles')
        .update({ ...patch, updated_at: now })
        .in('emp_no', chunk);
      if (updateErr) {
        throw new Error(`프로필 직책·직급 동기화 실패: ${updateErr.message}`);
      }
      updatedCount += chunk.length;
    }
  }
  return updatedCount;
}
