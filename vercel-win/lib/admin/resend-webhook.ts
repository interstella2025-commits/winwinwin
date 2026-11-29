import { Webhook } from 'svix';

export type ResendWebhookEvent = {
  type?: string;
  created_at?: string;
  data?: {
    email_id?: string;
    to?: string[] | string;
  };
};

export function resendWebhookConfigured() {
  return Boolean(process.env.RESEND_WEBHOOK_SECRET);
}

export function verifyResendWebhook(payload: string, headers: { id: string; timestamp: string; signature: string }) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return { ok: false as const, status: 503 as const };
  if (!headers.id || !headers.timestamp || !headers.signature) return { ok: false as const, status: 400 as const };
  try {
    const event = new Webhook(secret).verify(payload, {
      'svix-id': headers.id,
      'svix-timestamp': headers.timestamp,
      'svix-signature': headers.signature,
    }) as ResendWebhookEvent;
    return { ok: true as const, event };
  } catch {
    return { ok: false as const, status: 400 as const };
  }
}
