import { NextResponse } from 'next/server';
import { isRequestAdmin } from '../../../../../lib/admin/auth';
import { loadNoticeBoard, refreshNoticeStatuses } from '../../../../../lib/admin/class-notice';
import { findNoticeSession } from '../../../../../lib/admin/notice-sessions';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

export async function POST(request: Request) {
  if (!isRequestAdmin(request)) return json({ error: '未登入。' }, 401);
  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
  } catch {
    return json({ error: '請提供 JSON。' }, 400);
  }
  const session = findNoticeSession(typeof body.sessionCode === 'string' ? body.sessionCode : '');
  if (!session) return json({ error: '請選擇場次。' }, 400);
  try {
    const refreshed = await refreshNoticeStatuses(session);
    if (!refreshed.ok) return json({ error: refreshed.error }, refreshed.status);
    const board = await loadNoticeBoard(session.key);
    return json({ ok: true, board });
  } catch {
    return json({ error: '暫時無法查詢寄信狀態。' }, 503);
  }
}
