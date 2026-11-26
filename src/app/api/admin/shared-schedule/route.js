import { NextResponse } from 'next/server';
import { verifySession } from '@/lib/auth';
import { getAdminClient } from '@/lib/supabaseClient';
import { validateSharedSchedule } from '@/lib/sharedSchedule.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const session = await verifySession(request);
  if (!session?.isAdmin) return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  try {
    const { data, error } = await getAdminClient().from('sa_shared_schedule').select('file_name,entries,updated_at').eq('id', 1).maybeSingle();
    if (error) throw error;
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: '공유 스케줄표를 불러오지 못했습니다.' }, { status: 500 });
  }
}

export async function PUT(request) {
  const session = await verifySession(request);
  if (!session?.isAdmin) return NextResponse.json({ error: '관리자 권한이 필요합니다.' }, { status: 403 });
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== request.headers.get('host')) return NextResponse.json({ error: '요청 출처를 확인해 주세요.' }, { status: 403 });
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 3 * 1024 * 1024) return NextResponse.json({ error: '스케줄표 데이터가 너무 큽니다.' }, { status: 413 });
    const { fileName, entries } = validateSharedSchedule(JSON.parse(text));
    const { data, error } = await getAdminClient().from('sa_shared_schedule').upsert({ id: 1, file_name: fileName, entries, updated_at: new Date().toISOString() }).select('file_name,entries,updated_at').single();
    if (error) throw error;
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof SyntaxError || error.message?.includes('스케줄표') || error.message?.includes('엑셀')) return NextResponse.json({ error: '파일 내용을 확인해 주세요. 기존 자료는 유지됩니다.' }, { status: 400 });
    return NextResponse.json({ error: '공유 자료 저장에 실패했습니다. 기존 자료는 유지됩니다.' }, { status: 500 });
  }
}

