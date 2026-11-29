import { Webhook } from 'svix';
import { PUBLIC_ORIGIN } from '../payuni/core';
import { db } from '../payuni/db';
import type { DeliveryHookStatus } from './notice-sessions';

export const RESEND_WEBHOOK_ENDPOINT = `${PUBLIC_ORIGIN}/api/resend/webhook`;
export const WEBHOOK_PERMISSION_MESSAGE = '目前的寄信金鑰沒有建立回報網址的權限，按『重新整理狀態』仍可查詢';

const PREFERRED_EVENTS = ['email.sent', 'email.delivered', 'email.delivery_delayed', 'email.bounced', 'email.complained', 'email.opened'];
const REQUIRED_EVENTS = ['email.sent', 'email.delivered', 'email.delivery_delayed', 'email.bounced', 'email.complained'];

const ENSURE = `CREATE TABLE IF NOT EXISTS resend_webhook_settings (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  webhook_id TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;

export type ResendWebhookEvent = {
  type?: string;
  created_at?: string;
  data?: {
    email_id?: string;
    to?: string[] | string;
  };
};

type RemoteWebhook = {
  id: string;
  endpoint: string;
  createdAt: string | null;
};

type StoredWebhook = {
  webhookId: string;
  secret: string;
  createdAt: string;
};

let tableReady: Promise<void> | undefined;

function ensureWebhookTable() {
  if (!tableReady) {
    tableReady = db().query(ENSURE).then(() => undefined, error => { tableReady = undefined; throw error; });
  }
  return tableReady;
}

function blankStatus(permissionDenied = false): DeliveryHookStatus {
  return {
    state: 'off',
    webhookId: null,
    createdAt: null,
    endpoint: RESEND_WEBHOOK_ENDPOINT,
    permissionDenied,
  };
}

function isWebhookId(id: string) {
  return /^[0-9a-f-]{8,80}$/i.test(id);
}

async function resend(path: string, init: RequestInit = {}) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false as const, permission: false, missingKey: true as const, status: 503 };
  const response = await fetch(`https://api.resend.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  return { ok: response.ok, permission: response.status === 401 || response.status === 403, missingKey: false as const, status: response.status, text };
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function remoteWebhooks(body: unknown): RemoteWebhook[] {
  const record = body && typeof body === 'object' ? body as { data?: unknown } : null;
  const list = Array.isArray(body) ? body : Array.isArray(record?.data) ? record.data : [];
  const found: RemoteWebhook[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as { id?: unknown; endpoint?: unknown; created_at?: unknown };
    if (typeof row.id !== 'string' || typeof row.endpoint !== 'string') continue;
    found.push({
      id: row.id,
      endpoint: row.endpoint,
      createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    });
  }
  return found;
}

async function listRemote(): Promise<{ permission: boolean; missingKey: boolean; items: RemoteWebhook[] }> {
  const response = await resend('/webhooks');
  if (response.missingKey) return { permission: false, missingKey: true, items: [] };
  if (!response.ok) return { permission: response.permission, missingKey: false, items: [] };
  return { permission: false, missingKey: false, items: remoteWebhooks(parseJson(response.text)) };
}

async function latestStored(): Promise<StoredWebhook | null> {
  await ensureWebhookTable();
  const rows = await db().query(
    `SELECT webhook_id, signing_secret, created_at FROM resend_webhook_settings
     WHERE endpoint = $1 ORDER BY created_at DESC LIMIT 1`,
    [RESEND_WEBHOOK_ENDPOINT],
  ) as { webhook_id: string; signing_secret: string; created_at: string }[];
  const row = rows[0];
  if (!row?.signing_secret || !row.webhook_id) return null;
  return { webhookId: row.webhook_id, secret: row.signing_secret, createdAt: row.created_at };
}

function describe(remote: RemoteWebhook | null, stored: StoredWebhook | null, permissionDenied = false): DeliveryHookStatus {
  const envSecret = Boolean(process.env.RESEND_WEBHOOK_SECRET?.trim());
  const matched = Boolean(remote && stored && stored.webhookId === remote.id);
  const state = envSecret || matched ? 'on' : remote ? 'missing-secret' : 'off';
  return {
    state,
    webhookId: remote?.id || (matched ? stored?.webhookId || null : null),
    createdAt: remote?.createdAt || (matched ? stored?.createdAt || null : null),
    endpoint: RESEND_WEBHOOK_ENDPOINT,
    permissionDenied,
  };
}

export async function deliveryHookStatus(): Promise<DeliveryHookStatus> {
  try {
    const [remote, stored] = await Promise.all([listRemote(), latestStored().catch(() => null)]);
    if (remote.permission) {
      if (process.env.RESEND_WEBHOOK_SECRET?.trim() || stored) {
        return {
          state: 'on',
          webhookId: stored?.webhookId || null,
          createdAt: stored?.createdAt || null,
          endpoint: RESEND_WEBHOOK_ENDPOINT,
          permissionDenied: false,
        };
      }
      return blankStatus(true);
    }
    const ours = remote.items.find(item => item.endpoint === RESEND_WEBHOOK_ENDPOINT) || null;
    return describe(ours, stored, false);
  } catch {
    return blankStatus();
  }
}

async function storeSecret(webhookId: string, secret: string) {
  await ensureWebhookTable();
  await db().query(
    `INSERT INTO resend_webhook_settings (id, endpoint, webhook_id, signing_secret, created_at)
     VALUES ($1,$2,$3,$4,$5)`,
    [crypto.randomUUID(), RESEND_WEBHOOK_ENDPOINT, webhookId, secret, new Date().toISOString()],
  );
}

async function createRemote(events: string[]) {
  const response = await resend('/webhooks', { method: 'POST', body: JSON.stringify({ endpoint: RESEND_WEBHOOK_ENDPOINT, events }) });
  if (response.missingKey) return { missingKey: true as const, permission: false, retry: false };
  if (response.permission) return { missingKey: false as const, permission: true, retry: false };
  const body = parseJson(response.text) as { id?: unknown; signing_secret?: unknown } | null;
  const id = typeof body?.id === 'string' ? body.id : '';
  const secret = typeof body?.signing_secret === 'string' ? body.signing_secret : '';
  if (response.ok && id && secret) return { missingKey: false as const, permission: false, retry: false, id, secret };
  const unsupported = !response.ok && (response.status === 400 || response.status === 422) && events.includes('email.opened');
  return { missingKey: false as const, permission: false, retry: unsupported };
}

export async function registerResendWebhook(confirm = false) {
  if (process.env.NODE_ENV !== 'production' && process.env.ADMIN_DASHBOARD_FIXTURE === '1') {
    return { ok: false as const, error: '本機預覽不會向 Resend 登記。', status: 409 as const };
  }
  if (!process.env.RESEND_API_KEY) return { ok: false as const, error: '尚未設定寄信。', status: 503 as const };
  const remote = await listRemote();
  if (remote.missingKey) return { ok: false as const, error: '尚未設定寄信。', status: 503 as const };
  if (remote.permission) return { ok: false as const, error: WEBHOOK_PERMISSION_MESSAGE, status: 403 as const };
  const ours = remote.items.find(item => item.endpoint === RESEND_WEBHOOK_ENDPOINT) || null;
  const stored = await latestStored();
  if (process.env.RESEND_WEBHOOK_SECRET?.trim() || (ours && stored?.webhookId === ours.id)) {
    return { ok: true as const, needsConfirm: false as const, deliveryHook: describe(ours, stored) };
  }
  if (ours && !confirm) {
    return { ok: true as const, needsConfirm: true as const, deliveryHook: describe(ours, null) };
  }
  if (ours) {
    if (ours.endpoint !== RESEND_WEBHOOK_ENDPOINT || !isWebhookId(ours.id)) {
      return { ok: false as const, error: '找不到可刪除的回報網址。', status: 409 as const };
    }
    const removed = await resend(`/webhooks/${ours.id}`, { method: 'DELETE' });
    if (removed.permission) return { ok: false as const, error: WEBHOOK_PERMISSION_MESSAGE, status: 403 as const };
    if (!removed.ok && removed.status !== 404) return { ok: false as const, error: '暫時無法重建回報網址。', status: 502 as const };
  }
  let created = await createRemote(PREFERRED_EVENTS);
  if (created.retry) created = await createRemote(REQUIRED_EVENTS);
  if (created.permission) return { ok: false as const, error: WEBHOOK_PERMISSION_MESSAGE, status: 403 as const };
  if (created.missingKey) return { ok: false as const, error: '尚未設定寄信。', status: 503 as const };
  if (!('id' in created) || !created.id || !created.secret) return { ok: false as const, error: '暫時無法建立回報網址。', status: 502 as const };
  await storeSecret(created.id, created.secret);
  return {
    ok: true as const,
    needsConfirm: false as const,
    deliveryHook: {
      state: 'on' as const,
      webhookId: created.id,
      createdAt: new Date().toISOString(),
      endpoint: RESEND_WEBHOOK_ENDPOINT,
      permissionDenied: false,
    },
  };
}

export async function verifyResendWebhook(payload: string, headers: { id: string; timestamp: string; signature: string }) {
  const envSecret = process.env.RESEND_WEBHOOK_SECRET?.trim() || '';
  let secret = envSecret;
  if (!secret) {
    try {
      secret = (await latestStored())?.secret || '';
    } catch {
      return { ok: false as const, status: 503 as const };
    }
  }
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
