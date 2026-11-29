import { NextResponse } from 'next/server';
import { safeEqual } from '../../../../lib/admin/auth';
import { runDueNotices } from '../../../../lib/admin/class-notice';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return 'missing' as const;
  const header = request.headers.get('authorization') || '';
  return safeEqual(header, `Bearer ${secret}`) ? 'ok' as const : 'denied' as const;
}

export async function GET(request: Request) {
  const access = authorized(request);
  if (access === 'missing') return json({ error: '尚未設定 CRON_SECRET。' }, 503);
  if (access === 'denied') return json({ error: '未授權。' }, 401);
  try {
    const result = await runDueNotices();
    if (!result.ok) return json({ error: result.error }, result.status || 503);
    return json({ ok: true, sent: result.sent, skipped: result.skipped, reason: 'reason' in result ? result.reason : undefined });
  } catch {
    return json({ error: '暫時無法處理自動通知。' }, 503);
  }
}
