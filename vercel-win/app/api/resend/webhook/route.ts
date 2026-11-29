import { NextResponse } from 'next/server';
import { storeWebhookEvent } from '../../../../lib/admin/class-notice';
import { verifyResendWebhook } from '../../../../lib/admin/resend-webhook';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}

export async function POST(request: Request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > 1_000_000) return json({ error: '內容過大。' }, 413);
  const payload = await request.text();
  if (payload.length > 1_000_000) return json({ error: '內容過大。' }, 413);
  const verified = await verifyResendWebhook(payload, {
    id: request.headers.get('svix-id') || '',
    timestamp: request.headers.get('svix-timestamp') || '',
    signature: request.headers.get('svix-signature') || '',
  });
  if (!verified.ok) {
    return json({ error: verified.status === 503 ? 'Webhook 未啟用。' : '簽章無效。' }, verified.status);
  }
  const event = verified.event;
  const type = typeof event.type === 'string' ? event.type : '';
  const emailId = typeof event.data?.email_id === 'string' ? event.data.email_id : '';
  if (!type.startsWith('email.') || !emailId) return json({ ok: true, ignored: true });
  const to = event.data?.to;
  const recipient = Array.isArray(to) ? to.find(item => typeof item === 'string') || null : typeof to === 'string' ? to : null;
  const occurredAt = typeof event.created_at === 'string' && !Number.isNaN(Date.parse(event.created_at))
    ? event.created_at
    : new Date().toISOString();
  try {
    const messageId = request.headers.get('svix-id') || '';
    await storeWebhookEvent({
      id: messageId || `webhook/${emailId}/${type}/${occurredAt}`,
      resendId: emailId,
      eventType: type,
      recipient,
      occurredAt,
    });
  } catch {
    return json({ error: '暫時無法記錄事件。' }, 503);
  }
  return json({ ok: true });
}
