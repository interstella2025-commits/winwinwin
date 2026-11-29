import { NextResponse } from 'next/server';
import { isRequestAdmin } from '../../../../lib/admin/auth';
import { loadNoticeBoard, saveNoticeConfig } from '../../../../lib/admin/class-notice';
import { findNoticeSession, NOTICE_TYPES, type NoticeDraft, type NoticeType } from '../../../../lib/admin/notice-sessions';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

export async function GET(request: Request) {
  if (!isRequestAdmin(request)) return json({ error: '未登入。' }, 401);
  const session = new URL(request.url).searchParams.get('session') || undefined;
  const board = await loadNoticeBoard(session);
  return json(board, board.error ? 503 : 200);
}

function draftOf(value: unknown): NoticeDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.subject !== 'string' || typeof record.body !== 'string') return null;
  return { subject: record.subject, body: record.body };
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
  const joinTarget = typeof body.joinTarget === 'string' ? body.joinTarget : '';
  const autoSend = body.autoSend === true;
  const source = body.notices;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return json({ error: '請提供兩種通知的主旨與內文。' }, 400);
  const notices = {} as Record<NoticeType, NoticeDraft>;
  for (const type of NOTICE_TYPES) {
    const draft = draftOf((source as Record<string, unknown>)[type]);
    if (!draft) return json({ error: '請提供兩種通知的主旨與內文。' }, 400);
    notices[type] = draft;
  }
  try {
    const saved = await saveNoticeConfig({ session, joinTarget, autoSend, notices });
    if (!saved.ok) return json({ error: saved.error }, 400);
    const board = await loadNoticeBoard(session.key);
    return json({ ok: true, board });
  } catch {
    return json({ error: '暫時無法儲存通知設定。' }, 503);
  }
}
