/**
 * Reconcile historical HR leave changes and cancellations for the last 3 months.
 * Run on the Server PC with access to the source MySQL and company Supabase DB.
 * Defaults to read-only preview; pass --apply to update Supabase and calendars.
 */
const { loadSyncEnv } = require('./loadEnv');
loadSyncEnv();

const mysql = require('mysql2/promise');
const { createSyncSupabaseClient } = require('./supabaseClient');
const { reconcileHrLeaves, getLeaveReconciliationWindow } = require('../src/lib/leaveReconciliation.cjs');
const { syncDepartmentCalendars, isNaverWorksConfigured } = require('./naverWorks');

const COMPANY_CODE = process.env.MY_COMPANY_CODE || '1600';
const MYSQL_CONFIG = {
  host: process.env.MYSQL_HOST,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  port: Number.parseInt(process.env.MYSQL_PORT, 10) || 3306,
  connectTimeout: 15_000,
};

function compactDate(year, month, day) {
  return `${year}${String(month + 1).padStart(2, '0')}${String(day).padStart(2, '0')}`;
}

function getLastThreeMonthsWindow(now = new Date()) {
  const kstNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const year = kstNow.getUTCFullYear();
  const month = kstNow.getUTCMonth();
  const day = kstNow.getUTCDate();
  const fromMonth = month - 3;
  const fromYear = year + Math.floor(fromMonth / 12);
  const normalizedMonth = ((fromMonth % 12) + 12) % 12;
  const lastDayOfFromMonth = new Date(Date.UTC(fromYear, normalizedMonth + 1, 0)).getUTCDate();

  return {
    from: compactDate(fromYear, normalizedMonth, Math.min(day, lastDayOfFromMonth)),
    // Keep the existing future sync horizon so a changed past request whose
    // replacement is upcoming is reconciled in the same pass.
    to: getLeaveReconciliationWindow(now).to,
  };
}

function parseArgs(args) {
  const apply = args.includes('--apply');
  const unknown = args.filter((arg) => arg !== '--apply' && arg !== '--help');
  if (unknown.length) throw new Error(`알 수 없는 인수: ${unknown.join(' ')}`);
  if (args.includes('--help')) {
    console.log('사용법: node sync/reconcile-hr-leaves-last-3-months.js [--apply]');
    console.log('--apply를 생략하면 조회 전용 미리보기만 실행합니다.');
    return null;
  }
  return { apply };
}

function compactToIso(value) {
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

function printChanges(result) {
  const rows = [
    ...result.changedRows
      .map((row) => ({ action: '추가/갱신', emp_no: row.emp_no, start_date: compactToIso(row.start_date),
        end_date: compactToIso(row.end_date), leave_code: row.leave_code })),
    ...result.revokedRows.map((row) => ({ action: '취소 처리', emp_no: row.emp_no,
      start_date: compactToIso(row.start_date), end_date: compactToIso(row.end_date), leave_code: row.leave_code })),
  ];
  if (rows.length) console.table(rows);
  else console.log('변경 예정 기록이 없습니다.');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options) return;

  const window = getLastThreeMonthsWindow();
  const supabase = createSyncSupabaseClient();
  let conn;
  try {
    conn = await mysql.createConnection(MYSQL_CONFIG);
    const result = await reconcileHrLeaves({ conn, supabase, companyCode: COMPANY_CODE,
      dateWindow: window, dryRun: !options.apply });

    console.log(`[연차 과거 대조] ${compactToIso(window.from)} ~ ${compactToIso(window.to)}`);
    console.log(`원본 승인 ${result.total}건 | 추가·갱신 ${result.changed}건 | 취소 처리 ${result.revoked}건 | 변경 없음 ${result.unchanged}건`);
    console.log(options.apply ? '반영 모드: DB 변경을 수행했습니다.' : '조회 전용: DB와 캘린더를 변경하지 않았습니다.');
    printChanges(result);

    if (options.apply) {
      if (isNaverWorksConfigured()) {
        const calendarResult = await syncDepartmentCalendars(supabase);
        if (!calendarResult.success) throw new Error(`캘린더 동기화 실패 ${calendarResult.failed}건`);
      } else {
        console.warn('네이버웍스 설정이 없어 캘린더 반영을 건너뛰었습니다.');
      }
    } else {
      console.log('미리보기를 확인한 뒤 반영하려면 같은 명령에 --apply를 추가하세요.');
    }
  } finally {
    if (conn) await conn.end();
  }
}

main().catch((error) => {
  console.error(`[연차 과거 대조 실패] ${error.message}`);
  process.exitCode = 1;
});
