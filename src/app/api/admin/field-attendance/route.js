process.env.TZ = 'Asia/Seoul';

import { NextResponse } from 'next/server';
import { verifySession } from '@/lib/auth';
import { getAdminClient } from '@/lib/supabaseClient';
import { canOpenFieldAttendance, canRunDirectorAction, directorPayload, directorRoster } from '@/lib/fieldDirectorAccess';
import { publicErrorMessage } from '@/lib/apiError.mjs';
import {
  loadFieldAttendancePayload,
  executeFieldAttendanceAction,
} from '@/lib/fieldAttendanceServer';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const session = await verifySession(request);
    if (!session) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    if (!canOpenFieldAttendance(session)) {
      return NextResponse.json({ error: '외부사업 근태 조회 권한이 없습니다.' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month') || '';
    const forceRefresh = searchParams.get('refresh') === '1';
    const scope = searchParams.get('scope') || 'month';
    const monthsParam = searchParams.get('months') || '';
    const requestedMonths = monthsParam
      ? monthsParam.split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    const [payload, roster] = await Promise.all([
      loadFieldAttendancePayload(month, { forceRefresh, scope, requestedMonths }),
      session.isAdmin ? null : directorRoster(getAdminClient()),
    ]);

    return NextResponse.json(
      {
        success: true,
        sessionUser: {
          empNo: session.empNo || '',
          name: session.name || '관리자',
          rank: session.rank || '',
          position: session.position || '',
          dept: session.dept || session.team || '',
          isAdmin: !!session.isAdmin,
          isFieldDirector: session.isFieldDirector === true,
          isLeader: !!session.isLeader,
        },
        ...(roster ? directorPayload(payload, roster) : payload),
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    console.error('[Admin Field Attendance GET]', err);
    return NextResponse.json(
      { error: publicErrorMessage(err, '외부사업 근태 데이터를 불러오지 못했습니다.') },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  try {
    const session = await verifySession(request);
    if (!session) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    if (!canOpenFieldAttendance(session)) {
      return NextResponse.json({ error: '외부사업 근태 관리 권한이 없습니다.' }, { status: 403 });
    }

    const body = await request.json();
    if (!session.isAdmin) {
      const db = getAdminClient();
      if (!await canRunDirectorAction(db, body, await directorRoster(db))) {
        return NextResponse.json({ error: '외부사업 담당 범위를 벗어난 요청입니다.' }, { status: 403 });
      }
    }
    const result = await executeFieldAttendanceAction(session, body);
    return NextResponse.json(result);
  } catch (err) {
    console.error('[Admin Field Attendance POST]', err);
    return NextResponse.json(
      { error: publicErrorMessage(err, '처리 중 오류가 발생했습니다.') },
      { status: 500 }
    );
  }
}
