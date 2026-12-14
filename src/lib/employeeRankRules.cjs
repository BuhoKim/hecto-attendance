/**
 * 네이버웍스 Directory API(/v1.0/users)에서 구성원 직급(levelName)을 추출하고
 * sa_employees 레코드(emp_no / email / 고유 이름)와 매칭하는 공통 유틸리티.
 */

function normalizeText(value) {
  return String(value ?? '').trim();
}

function normalizeEmail(value) {
  return normalizeText(value).toLowerCase();
}

function normalizeEmpNo(value) {
  return normalizeText(value);
}

function stripLeadingZeros(value) {
  const s = normalizeEmpNo(value);
  return /^\d+$/.test(s) ? String(Number(s)) : s;
}

function extractNaverUserFullName(user) {
  const lastName = normalizeText(user?.userName?.lastName);
  const firstName = normalizeText(user?.userName?.firstName);
  const combined = `${lastName}${firstName}`.trim();
  if (combined) return combined;
  return normalizeText(user?.userName?.fullName || user?.name);
}

function extractEmpNoCandidates(user, primaryOrg) {
  const rawCandidates = [
    user?.employeeNumber,
    primaryOrg?.userExternalKey,
    user?.userExternalKey,
  ];
  const results = new Set();
  for (const raw of rawCandidates) {
    const text = normalizeEmpNo(raw);
    if (!text) continue;
    results.add(text);
    const prefix = text.split('_')[0].trim();
    if (prefix) results.add(prefix);
  }
  return Array.from(results);
}

function extractEmailCandidates(user, primaryOrg) {
  const orgs = Array.isArray(user?.organizations) ? user.organizations : [];
  const raw = [user?.email, primaryOrg?.email, ...orgs.map((o) => o?.email)];
  const results = new Set();
  for (const value of raw) {
    const email = normalizeEmail(value);
    if (email && email.includes('@')) results.add(email);
  }
  return Array.from(results);
}

function extractRankFromNaverUser(user) {
  if (!user || user.isDeleted) return null;
  const orgs = Array.isArray(user.organizations) ? user.organizations : [];
  const primaryOrg =
    orgs.find((o) => o?.primary === true) ||
    orgs.find((o) => o?.domainId === user.domainId) ||
    orgs[0] ||
    null;

  const rank =
    normalizeText(primaryOrg?.levelName) ||
    normalizeText(orgs.find((o) => normalizeText(o?.levelName))?.levelName) ||
    normalizeText(user?.levelName) ||
    '';

  if (!rank) return null;
  return {
    rank,
    empNos: extractEmpNoCandidates(user, primaryOrg),
    emails: extractEmailCandidates(user, primaryOrg),
    name: extractNaverUserFullName(user),
  };
}

function buildNaverRankLookup(users = []) {
  const byEmpNo = new Map();
  const byEmpNoNoZero = new Map();
  const ambiguousNoZero = new Set();
  const byEmail = new Map();
  const nameCounts = new Map();
  const nameRank = new Map();

  for (const user of users || []) {
    if (!user || user.isDeleted) continue;
    const name = extractNaverUserFullName(user);
    if (name) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);

    const parsed = extractRankFromNaverUser(user);
    if (!parsed) continue;

    for (const empNo of parsed.empNos) {
      if (!byEmpNo.has(empNo)) byEmpNo.set(empNo, parsed.rank);
      const stripped = stripLeadingZeros(empNo);
      if (stripped) {
        if (!byEmpNoNoZero.has(stripped)) {
          byEmpNoNoZero.set(stripped, parsed.rank);
        } else if (byEmpNoNoZero.get(stripped) !== parsed.rank) {
          ambiguousNoZero.add(stripped);
        }
      }
    }
    for (const email of parsed.emails) {
      if (!byEmail.has(email)) byEmail.set(email, parsed.rank);
    }
    if (parsed.name) {
      nameRank.set(parsed.name, parsed.rank);
    }
  }

  for (const key of ambiguousNoZero) byEmpNoNoZero.delete(key);

  const byUniqueName = new Map();
  for (const [name, count] of nameCounts.entries()) {
    if (count === 1 && nameRank.has(name)) {
      byUniqueName.set(name, nameRank.get(name));
    }
  }

  return { byEmpNo, byEmpNoNoZero, byEmail, byUniqueName };
}

function buildEmployeeNameCounts(employees = []) {
  const counts = new Map();
  for (const emp of employees || []) {
    const name = normalizeText(emp?.name);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return counts;
}

function resolveRankForEmployee(employee, lookup, employeeNameCounts = null) {
  if (!employee || !lookup) return null;
  const empNo = normalizeEmpNo(employee.emp_no);
  if (empNo) {
    if (lookup.byEmpNo.has(empNo)) return lookup.byEmpNo.get(empNo);
    const stripped = stripLeadingZeros(empNo);
    if (stripped && lookup.byEmpNoNoZero.has(stripped)) {
      return lookup.byEmpNoNoZero.get(stripped);
    }
  }

  const email = normalizeEmail(employee.email);
  if (email && lookup.byEmail.has(email)) {
    return lookup.byEmail.get(email);
  }

  const name = normalizeText(employee.name);
  if (name && lookup.byUniqueName.has(name)) {
    const empNameCount = employeeNameCounts ? (employeeNameCounts.get(name) || 0) : 1;
    if (empNameCount === 1) {
      return lookup.byUniqueName.get(name);
    }
  }
  return null;
}

async function fetchNaverWorksDirectoryUsers(token, fetchFn = fetch) {
  if (!token) return [];
  const users = [];
  let cursor = '';
  const seen = new Set();
  do {
    if (seen.has(cursor)) {
      throw new Error('네이버웍스 구성원 조회 커서가 반복됩니다.');
    }
    seen.add(cursor);
    const params = new URLSearchParams({ count: '100', ...(cursor ? { cursor } : {}) });
    const response = await fetchFn(`https://www.worksapis.com/v1.0/users?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      throw new Error(`네이버웍스 구성원 조회 실패 (${response.status})`);
    }
    const data = await response.json();
    if (!Array.isArray(data?.users)) {
      throw new Error('네이버웍스 구성원 응답 형식이 올바르지 않습니다.');
    }
    users.push(...data.users);
    cursor = data.responseMetaData?.nextCursor || '';
  } while (cursor);
  return users;
}

async function fetchNaverWorksRankLookup(getTokenFn, fetchFn = fetch) {
  if (typeof getTokenFn !== 'function') return null;
  const token = await getTokenFn();
  if (!token) return null;
  const users = await fetchNaverWorksDirectoryUsers(token, fetchFn);
  return buildNaverRankLookup(users);
}

function enrichRecordsWithNaverRanks(records = [], lookup) {
  if (!lookup) return { records, matchedCount: 0 };
  const empNameCounts = buildEmployeeNameCounts(records);
  let matchedCount = 0;
  const enriched = records.map((record) => {
    const rank = resolveRankForEmployee(record, lookup, empNameCounts);
    if (rank) matchedCount += 1;
    return rank ? { ...record, rank } : record;
  });
  return { records: enriched, matchedCount };
}

module.exports = {
  extractRankFromNaverUser,
  buildNaverRankLookup,
  resolveRankForEmployee,
  fetchNaverWorksDirectoryUsers,
  fetchNaverWorksRankLookup,
  enrichRecordsWithNaverRanks,
};
