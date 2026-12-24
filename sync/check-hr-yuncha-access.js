/**
 * Read-only diagnostic utility to check whether hr_yuncha_use (and other source tables)
 * can be queried directly without joining hr_employee.
 *
 * Usage:
 *   node sync/check-hr-yuncha-access.js
 *   node sync/check-hr-yuncha-access.js --limit=50
 *   node sync/check-hr-yuncha-access.js --emp=20250115
 *   node sync/check-hr-yuncha-access.js --json
 */

const { loadSyncEnv } = require('./loadEnv');
const { createMysqlConnection } = require('./mysqlClient');

loadSyncEnv();

const DEFAULT_COMPANY_CODE = process.env.MY_COMPANY_CODE || '1600';

const MYSQL_CONFIG = {
  host: process.env.MYSQL_HOST,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  port: parseInt(process.env.MYSQL_PORT, 10) || 3306,
  connectTimeout: 15_000,
  dateStrings: true,
};

function parseArgs(argv) {
  const out = {
    limit: 20,
    company: DEFAULT_COMPANY_CODE,
    empNo: '',
    json: false,
  };
  for (const arg of argv.slice(2)) {
    if (arg === '--json') {
      out.json = true;
    } else if (arg.startsWith('--limit=')) {
      const n = parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) out.limit = Math.min(500, n);
    } else if (arg.startsWith('--company=')) {
      const v = String(arg.slice('--company='.length) || '').trim();
      if (v) out.company = v;
    } else if (arg.startsWith('--emp=')) {
      const v = String(arg.slice('--emp='.length) || '').trim();
      if (v) out.empNo = v;
    }
  }
  return out;
}

function formatMysqlError(err) {
  const code = err?.code ? `${err.code}: ` : '';
  return `${code}${err?.message || String(err)}`;
}

async function probeTable(conn, tableName, sql, params = []) {
  try {
    const [rows] = await conn.execute(sql, params);
    return { table: tableName, ok: true, sampleCount: rows.length };
  } catch (err) {
    return { table: tableName, ok: false, error: formatMysqlError(err) };
  }
}

async function main() {
  const { limit, company, empNo, json } = parseArgs(process.argv);
  let conn = null;

  try {
    conn = await createMysqlConnection(MYSQL_CONFIG);

    const probes = [
      await probeTable(conn, 'hr_yuncha_use', 'SELECT 1 FROM hr_yuncha_use LIMIT 1'),
      await probeTable(conn, 'hr_employee', 'SELECT 1 FROM hr_employee LIMIT 1'),
      await probeTable(conn, 'hr_department', 'SELECT 1 FROM hr_department LIMIT 1'),
      await probeTable(conn, 't_secom_alarm', 'SELECT 1 FROM t_secom_alarm LIMIT 1'),
      await probeTable(conn, 'tenter', 'SELECT 1 FROM tenter LIMIT 1'),
    ];

    let columns = [];
    let columnsError = null;
    try {
      const [colRows] = await conn.execute('SHOW COLUMNS FROM hr_yuncha_use');
      columns = colRows.map((c) => ({
        field: c.Field,
        type: c.Type,
        nullable: c.Null,
        key: c.Key,
      }));
    } catch (err) {
      columnsError = formatMysqlError(err);
    }

    let totalCount = null;
    let rows = [];
    let queryError = null;
    try {
      const whereParts = ['I_COMPANY = ?'];
      const params = [company];
      if (empNo) {
        whereParts.push('I_EMPLOY_NO = ?');
        params.push(empNo);
      }
      const whereSql = whereParts.join(' AND ');

      const [countRows] = await conn.execute(
        `SELECT COUNT(*) AS total FROM hr_yuncha_use WHERE ${whereSql}`,
        params
      );
      totalCount = Number(countRows?.[0]?.total ?? 0);

      // Note: limit is validated as a finite integer 1..500 above.
      const [dataRows] = await conn.execute(
        `SELECT * FROM hr_yuncha_use WHERE ${whereSql} ORDER BY D_START_DATE DESC, I_EMPLOY_NO ASC LIMIT ${Number(limit)}`,
        params
      );
      rows = dataRows;
    } catch (err) {
      queryError = formatMysqlError(err);
    }

    const summary = {
      checkedAt: new Date().toISOString(),
      company,
      empNo: empNo || null,
      probes,
      hrYunchaUse: {
        accessible: queryError === null,
        totalCount,
        fetchedCount: rows.length,
        columnsError,
        columns,
        queryError,
        rows,
      },
    };

    if (json) {
      console.log(JSON.stringify(summary, null, 2));
      if (queryError) process.exitCode = 1;
      return;
    }

    console.log('=== 1. MySQL 테이블별 단독 접근 점검 ===');
    console.table(
      probes.map((p) => ({
        table: p.table,
        status: p.ok ? 'OK' : 'FAIL',
        detail: p.ok ? '조회 가능' : p.error,
      }))
    );

    if (columns.length > 0) {
      console.log('\n=== 2. hr_yuncha_use 컬럼 구조 ===');
      console.table(columns);
    } else if (columnsError) {
      console.log(`\n[참고] SHOW COLUMNS 실패: ${columnsError}`);
    }

    if (queryError) {
      console.error(`\n[오류] hr_yuncha_use 데이터 조회 실패: ${queryError}`);
      process.exitCode = 1;
      return;
    }

    console.log(
      `\n=== 3. hr_yuncha_use 최근 데이터 (${rows.length}건 / 전체 ${totalCount}건, I_COMPANY=${company}${empNo ? `, I_EMPLOY_NO=${empNo}` : ''}) ===`
    );
    if (rows.length === 0) {
      console.log('조회된 행이 없습니다.');
    } else {
      console.table(rows);
    }
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[MySQL 연결/실행 실패]', formatMysqlError(err));
  process.exit(1);
});
