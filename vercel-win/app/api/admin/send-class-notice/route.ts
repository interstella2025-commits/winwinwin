import { NextResponse } from 'next/server';
import { isRequestAdmin } from '../../../../lib/admin/auth';
import { appendNoticeDraft, countPending, sendNotice, validateDraft } from '../../../../lib/admin/class-notice';
import { findNoticeSession, rosterSendBlockedReason, type NoticeType } from '../../../../lib/admin/notice-sessions';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

function noticeType(value: unknown): NoticeType | null {
  return value === 'class' || value === 'reminder' ? value : null;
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
  const type = noticeType(body.noticeType);
  const mode = body.mode === 'test' || body.mode === 'send' ? body.mode : null;
  const subject = typeof body.subject === 'string' ? body.subject : '';
  const text = typeof body.body === 'string' ? body.body : '';
  const joinTarget = typeof body.joinTarget === 'string' ? body.joinTarget : '';
  if (!session) return json({ error: '請選擇場次。' }, 400);
  if (!type) return json({ error: '請選擇通知類型。' }, 400);
  if (!mode) return json({ error: 'mode 需為 test 或 send。' }, 400);
  const draft = validateDraft({ subject, body: text });
  if ('error' in draft) return json({ error: draft.error }, 400);

  try {
    if (mode === 'send' && body.confirm !== true) {
      const counts = await countPending(session, type);
      return json({ ok: true, dryRun: true, noticeType: type, ...counts });
    }
    if (mode === 'send') {
      const blocked = rosterSendBlockedReason();
      if (blocked) return json({ error: blocked }, 403);
      if (!process.env.RESEND_API_KEY) return json({ error: '尚未設定寄信。' }, 503);
      if (!joinTarget.trim()) return json({ error: '請先填寫連結或地點。' }, 400);
      await appendNoticeDraft({
        session,
        type,
        subject,
        body: text,
        joinTarget,
        autoSend: typeof body.autoSend === 'boolean' ? body.autoSend : undefined,
      });
    }
    const result = await sendNotice({
      session,
      type,
      mode,
      subject,
      body: text,
      joinTarget,
      testEmail: typeof body.testEmail === 'string' ? body.testEmail : '',
      testName: typeof body.testName === 'string' ? body.testName : '',
    });
    if (!('sentCount' in result)) return json({ error: result.error }, result.status);
    return json({
      ok: result.ok,
      dryRun: false,
      noticeType: type,
      sentCount: result.sentCount,
      skippedCount: result.skippedCount,
      errorCount: result.errorCount,
      errors: result.errors,
    });
  } catch {
    return json({ error: '暫時無法寄出通知。' }, 503);
  }
}
