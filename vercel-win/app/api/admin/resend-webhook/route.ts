import { NextResponse } from 'next/server';
import { isRequestAdmin } from '../../../../lib/admin/auth';
import { registerResendWebhook } from '../../../../lib/admin/resend-webhook';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

export async function POST(request: Request) {
  if (!isRequestAdmin(request)) return json({ error: '未登入。' }, 401);
  let confirm = false;
  try {
    const body = await request.json() as { confirm?: unknown };
    confirm = body?.confirm === true;
  } catch {
    confirm = false;
  }
  try {
    const result = await registerResendWebhook(confirm);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ ok: true, needsConfirm: result.needsConfirm === true, deliveryHook: result.deliveryHook });
  } catch {
    return json({ error: '暫時無法建立回報網址。' }, 503);
  }
}
