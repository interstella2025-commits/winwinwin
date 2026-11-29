import { NextResponse } from 'next/server';
import { isRequestAdmin } from '../../../../lib/admin/auth';
import {
  ensureNoticeTable,
  isNovember30Online,
  listSessionRecipients,
  recordNoticeSend,
  sendClassNotice,
  type NoticeMode,
} from '../../../../lib/admin/class-notice';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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

  const sessionCode = typeof body.sessionCode === 'string' ? body.sessionCode.trim() : '';
  const mode = body.mode === 'send' || body.mode === 'test' ? body.mode as NoticeMode : '';
  const dryRun = body.dryRun !== false;
  const testEmail = typeof body.testEmail === 'string' ? body.testEmail.trim() : '';
  const testName = typeof body.testName === 'string' && body.testName.trim() ? body.testName.trim() : '測試';

  if (!sessionCode) return json({ error: '請提供 sessionCode。' }, 400);
  if (!mode) return json({ error: 'mode 需為 test 或 send。' }, 400);
  if (!isNovember30Online(sessionCode)) return json({ error: '目前只支援 11/30 線上課通知。' }, 400);
  if (mode === 'test' && !testEmail) return json({ error: '測試寄送請提供 testEmail。' }, 400);

  try {
    await ensureNoticeTable();
    const recipients = mode === 'test'
      ? [{ name: testName, email: testEmail }]
      : await listSessionRecipients(sessionCode);
    const pending = recipients.filter(row => !row.skipped);
    const skipped = recipients.filter(row => row.skipped);

    if (dryRun) {
      return json({
        ok: true,
        dryRun: true,
        mode,
        sessionCode,
        recipientCount: pending.length,
        skippedCount: skipped.length,
        recipients: pending,
        skipped,
      });
    }

    const sent: { name: string; email: string; resendId: string | null }[] = [];
    const errors: { name: string; email: string; error: string }[] = [];
    for (const person of pending) {
      try {
        const resendId = await sendClassNotice(person, mode);
        await recordNoticeSend({ email: person.email, name: person.name, mode, resendId });
        sent.push({ name: person.name, email: person.email, resendId });
      } catch {
        errors.push({ name: person.name, email: person.email, error: '寄送失敗' });
      }
    }

    return json({
      ok: errors.length === 0,
      dryRun: false,
      mode,
      sessionCode,
      recipientCount: pending.length,
      sentCount: sent.length,
      skippedCount: skipped.length,
      sent,
      skipped,
      errors,
    });
  } catch {
    return json({ error: '暫時無法處理上課通知。' }, 503);
  }
}
