import { createHash } from 'crypto';
import { escape } from '../payuni/core';
import { db, EMAIL_FROM } from '../payuni/server';
import { deliveryHookStatus } from './resend-webhook';
import {
  NOTICE_TYPES,
  applyNoticeTemplate,
  combineStatus,
  defaultNotice,
  findNoticeSession,
  isNoticeRecipient,
  isValidNoticeEmail,
  listNoticeSessions,
  normalizeNoticeEmail,
  noticeIsDue,
  noticesUseFixture,
  preferredSession,
  rosterSendBlockedReason,
  summarizeSession,
  type DeliveryHookStatus,
  type NoticeBoard,
  type NoticeDraft,
  type NoticeRecipientView,
  type NoticeSession,
  type NoticeType,
} from './notice-sessions';

const KEPT_EVENTS = new Set(['sent', 'delivered', 'bounced', 'complained', 'opened', 'clicked', 'delivery_delayed', 'failed']);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS class_notice_sends (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  mode TEXT NOT NULL,
  resend_id TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS class_notice_sends_session_email_send ON class_notice_sends (session_key, email) WHERE mode = 'send'`,
  `CREATE TABLE IF NOT EXISTS class_notice_configs (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  notice_type TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  join_target TEXT NOT NULL DEFAULT '',
  auto_send INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS class_notice_configs_lookup ON class_notice_configs (session_key, notice_type, created_at)',
  `CREATE TABLE IF NOT EXISTS class_notice_dispatches (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  notice_type TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  mode TEXT NOT NULL,
  resend_id TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS class_notice_dispatches_once ON class_notice_dispatches (session_key, notice_type, email) WHERE mode = 'send'`,
  `CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY,
  resend_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  recipient TEXT,
  occurred_at TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS email_events_resend_idx ON email_events (resend_id, occurred_at)',
  `CREATE TABLE IF NOT EXISTS online_signups (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  application_id TEXT NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'pending',
  email_id TEXT,
  email_lease BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`,
];

let tableReady: Promise<void> | undefined;
let configClock = 0;

function configTimestamp() {
  const now = Date.now();
  configClock = Math.max(configClock + 1, now);
  return new Date(configClock).toISOString();
}

export function ensureNoticeTables() {
  if (!tableReady) {
    tableReady = (async () => {
      for (const statement of SCHEMA) await db().query(statement);
    })().catch(error => { tableReady = undefined; throw error; });
  }
  return tableReady;
}

function dollars(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => `$${start + index}`).join(', ');
}

function clip(value: string, max: number) {
  return value.replace(/\u0000/g, '').slice(0, max);
}

export function noticeHtml(text: string) {
  const linked = escape(text).replace(/https?:\/\/[^\s<]+/g, url => `<a href="${url}" style="color:#17243a;font-weight:inherit;text-decoration:underline">${url}</a>`);
  return `<div lang="zh-Hant" style="font-family:Arial,sans-serif;line-height:1.8;max-width:600px;margin:auto;padding:28px;color:#17243a">${linked.replaceAll('\n', '<br>\n')}</div>`;
}

function renderMail(subject: string, body: string, name: string, join: string) {
  const text = applyNoticeTemplate(body, name, join);
  return { subject: applyNoticeTemplate(subject, name, join), text, html: noticeHtml(text) };
}

type ConfigRow = {
  session_key: string;
  notice_type: string;
  subject: string;
  body: string;
  join_target: string;
  auto_send: number | string;
  created_at: string;
};

type AppRow = {
  id: string;
  name: string;
  email: string;
  created_at: string;
  session_code: string | null;
  order_status: string | null;
  order_amount: number | string | null;
  order_source: string | null;
  order_email_status: string | null;
  order_email_id: string | null;
  signup_email_status: string | null;
  signup_email_id: string | null;
};

type AppAcc = {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  sessionCode: string | null;
  orders: { status: string; amount: number; source: string; emailStatus: string | null; emailId: string | null }[];
  signupEmailStatus: string | null;
  signupEmailId: string | null;
};

function sessionView(session: NoticeSession, rows: ConfigRow[]): NonNullable<NoticeBoard['session']> {
  const defaults = {
    class: defaultNotice(session, 'class'),
    reminder: defaultNotice(session, 'reminder'),
  };
  const latest = new Map<string, ConfigRow>();
  let autoSend = false;
  let autoAt = '';
  let joinTarget = '';
  let joinAt = '';
  for (const row of rows) {
    const current = latest.get(row.notice_type);
    if (!current || row.created_at >= current.created_at) latest.set(row.notice_type, row);
    if (row.created_at >= autoAt) {
      autoAt = row.created_at;
      autoSend = Number(row.auto_send) === 1;
    }
    if (row.join_target && row.created_at >= joinAt) {
      joinAt = row.created_at;
      joinTarget = row.join_target;
    }
  }
  const notices = {} as Record<NoticeType, NoticeDraft>;
  for (const type of NOTICE_TYPES) {
    const saved = latest.get(type);
    notices[type] = saved ? { subject: saved.subject, body: saved.body } : defaults[type];
    if (!joinTarget && saved?.join_target) joinTarget = saved.join_target;
  }
  const summary = summarizeSession(session);
  return {
    key: session.key,
    label: session.label,
    format: session.format,
    when: `${session.dateText} ${session.timeText}`,
    legacyCount: summary.legacyCount,
    autoSend,
    joinTarget,
    notices,
    defaults,
  };
}

const EMPTY_HOOK: DeliveryHookStatus = {
  state: 'off',
  webhookId: null,
  createdAt: null,
  endpoint: 'https://2027course.win-lin.com/api/resend/webhook',
  permissionDenied: false,
};

function flags() {
  return {
    webhookEnabled: false,
    deliveryHook: EMPTY_HOOK,
    mailConfigured: Boolean(process.env.RESEND_API_KEY),
    rosterSendEnabled: !rosterSendBlockedReason(),
  };
}

function fixtureBoard(sessionCode?: string): NoticeBoard {
  const sessions = listNoticeSessions();
  const session = findNoticeSession(sessionCode || '') || findNoticeSession('2026-11-30') || preferredSession() || sessions[0];
  const view = session ? sessionView(session, []) : null;
  if (view) {
    view.joinTarget = view.format === 'online' ? 'https://example.com/win-class' : '台北市信義區（預覽地點）';
    view.autoSend = false;
  }
  const recipients: NoticeRecipientView[] = [
    { name: '林安安', email: 'lin@example.com', invalid: false, confirmation: 'delivered', notices: { class: 'sent', reminder: 'unsent' }, pending: { class: false, reminder: true } },
    { name: '周可心', email: 'zhou@example.com', invalid: false, confirmation: 'bounced', notices: { class: 'bounced', reminder: 'unsent' }, pending: { class: false, reminder: true } },
    { name: '吳書宇', email: 'wu@example.com', invalid: false, confirmation: 'sent', notices: { class: 'unsent', reminder: 'unsent' }, pending: { class: true, reminder: true } },
    { name: '蔡以恩', email: 'tsai@example.com', invalid: false, confirmation: 'complained', notices: { class: 'delivered', reminder: 'sent' }, pending: { class: false, reminder: false } },
    { name: '許未寄', email: 'hsu@example.com', invalid: false, confirmation: 'unsent', notices: { class: 'unsent', reminder: 'unsent' }, pending: { class: true, reminder: true } },
  ];
  return {
    fixture: true,
    ...flags(),
    mailConfigured: true,
    rosterSendEnabled: true,
    sessions: sessions.map(summarizeSession),
    session: view,
    recipients,
  };
}

function blankBoard(sessionCode: string | undefined, error: string): NoticeBoard {
  const session = findNoticeSession(sessionCode || '') || preferredSession();
  return {
    fixture: false,
    ...flags(),
    error,
    sessions: listNoticeSessions().map(summarizeSession),
    session: session ? sessionView(session, []) : null,
    recipients: [],
  };
}

async function eventsFor(ids: string[]) {
  const map = new Map<string, string[]>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return map;
  const rows = await db().query(
    `SELECT resend_id, event_type FROM email_events WHERE resend_id IN (${dollars(1, unique.length)})`,
    unique,
  ) as { resend_id: string; event_type: string }[];
  for (const row of rows) {
    const list = map.get(row.resend_id) || [];
    list.push(row.event_type);
    map.set(row.resend_id, list);
  }
  return map;
}

export async function listNoticeRecipients(session: NoticeSession): Promise<NoticeRecipientView[]> {
  await ensureNoticeTables();
  const aliases = session.aliases.length ? session.aliases : [session.key];
  const rows = await db().query(
    `SELECT a.id, a.name, a.email, a.created_at, a.session_code,
            o.status AS order_status, o.amount AS order_amount, o.source AS order_source,
            o.email_status AS order_email_status, o.email_id AS order_email_id,
            s.email_status AS signup_email_status, s.email_id AS signup_email_id
     FROM applications a
     LEFT JOIN payment_orders o ON o.application_id = a.id
     LEFT JOIN online_signups s ON s.application_id = a.id
     WHERE a.session_code IN (${dollars(1, aliases.length)})
     ORDER BY a.created_at ASC`,
    aliases,
  ) as AppRow[];
  const byId = new Map<string, AppAcc>();
  for (const row of rows) {
    let app = byId.get(row.id);
    if (!app) {
      app = {
        id: row.id,
        name: row.name || '',
        email: normalizeNoticeEmail(row.email || ''),
        createdAt: row.created_at,
        sessionCode: row.session_code,
        orders: [],
        signupEmailStatus: row.signup_email_status,
        signupEmailId: row.signup_email_id,
      };
      byId.set(row.id, app);
    }
    if (row.order_status || row.order_source || row.order_email_id) {
      app.orders.push({
        status: row.order_status || '',
        amount: Number(row.order_amount || 0),
        source: row.order_source || '',
        emailStatus: row.order_email_status,
        emailId: row.order_email_id,
      });
    }
    if (!app.signupEmailId && row.signup_email_id) app.signupEmailId = row.signup_email_id;
    if (!app.signupEmailStatus && row.signup_email_status) app.signupEmailStatus = row.signup_email_status;
  }
  const byEmail = new Map<string, AppAcc>();
  for (const app of byId.values()) {
    if (!app.email) continue;
    if (!isNoticeRecipient({ name: app.name, email: app.email, sessionCode: app.sessionCode, orders: app.orders })) continue;
    const previous = byEmail.get(app.email);
    if (!previous || app.createdAt >= previous.createdAt) byEmail.set(app.email, app);
  }

  const classSent = new Map<string, string | null>();
  const reminderSent = new Map<string, string | null>();
  const keepSent = (bucket: Map<string, string | null>, email: string, resendId: string | null) => {
    if (!bucket.has(email) || (!bucket.get(email) && resendId)) bucket.set(email, resendId);
  };
  const dispatches = await db().query(
    `SELECT lower(email) AS email, notice_type, resend_id FROM class_notice_dispatches WHERE session_key = $1 AND mode = 'send'`,
    [session.key],
  ) as { email: string; notice_type: string; resend_id: string | null }[];
  for (const row of dispatches) {
    if (row.notice_type === 'class') keepSent(classSent, row.email, row.resend_id);
    if (row.notice_type === 'reminder') keepSent(reminderSent, row.email, row.resend_id);
  }
  const legacy = await db().query(
    `SELECT lower(email) AS email, resend_id FROM class_notice_sends WHERE mode = 'send' AND session_key IN (${dollars(1, aliases.length)})`,
    aliases,
  ) as { email: string; resend_id: string | null }[];
  for (const row of legacy) keepSent(classSent, row.email, row.resend_id);

  const confirmationIds = new Map<string, string[]>();
  const confirmationRecord = new Map<string, boolean>();
  for (const [email, app] of byEmail) {
    const ids = new Set<string>();
    let hasRecord = app.signupEmailStatus === 'sent' || Boolean(app.signupEmailId);
    if (app.signupEmailId) ids.add(app.signupEmailId);
    for (const order of app.orders) {
      if (order.emailStatus === 'sent' || order.emailId) hasRecord = true;
      if (order.emailId) ids.add(order.emailId);
    }
    confirmationIds.set(email, [...ids]);
    confirmationRecord.set(email, hasRecord);
  }
  const eventIds = [
    ...[...confirmationIds.values()].flat(),
    ...[...classSent.values(), ...reminderSent.values()].filter((id): id is string => Boolean(id)),
  ];
  const events = await eventsFor(eventIds);

  return [...byEmail.values()].map(app => {
    const classId = classSent.get(app.email) || null;
    const reminderId = reminderSent.get(app.email) || null;
    const invalid = !isValidNoticeEmail(app.email);
    return {
      name: app.name,
      email: app.email,
      invalid,
      confirmation: combineStatus(confirmationRecord.get(app.email) || false, (confirmationIds.get(app.email) || []).flatMap(id => events.get(id) || [])),
      notices: {
        class: combineStatus(classSent.has(app.email), classId ? events.get(classId) || [] : []),
        reminder: combineStatus(reminderSent.has(app.email), reminderId ? events.get(reminderId) || [] : []),
      },
      pending: {
        class: !invalid && !classSent.has(app.email),
        reminder: !invalid && !reminderSent.has(app.email),
      },
    };
  }).sort((left, right) => left.email.localeCompare(right.email));
}

export async function loadNoticeBoard(sessionCode?: string): Promise<NoticeBoard> {
  if (noticesUseFixture()) return fixtureBoard(sessionCode);
  const sessions = listNoticeSessions();
  const session = findNoticeSession(sessionCode || '') || preferredSession();
  if (!session) return blankBoard(sessionCode, '目前沒有可通知的場次。');
  try {
    await ensureNoticeTables();
    const configs = await db().query(
      'SELECT session_key, notice_type, subject, body, join_target, auto_send, created_at FROM class_notice_configs WHERE session_key = $1 ORDER BY created_at ASC',
      [session.key],
    ) as ConfigRow[];
    const recipients = await listNoticeRecipients(session);
    const deliveryHook = await deliveryHookStatus();
    return {
      fixture: false,
      ...flags(),
      webhookEnabled: deliveryHook.state === 'on',
      deliveryHook,
      sessions: sessions.map(summarizeSession),
      session: sessionView(session, configs),
      recipients,
    };
  } catch {
    return blankBoard(session.key, '暫時無法讀取上課通知。');
  }
}

export function validateDraft(input: { subject: string; body: string }) {
  const subject = clip(input.subject || '', 180).trim();
  const body = clip(input.body || '', 20000);
  if (!subject) return { error: '請填寫主旨。' as const };
  if (!body.trim()) return { error: '請填寫內文。' as const };
  return { subject, body };
}

export async function saveNoticeConfig(input: {
  session: NoticeSession;
  joinTarget: string;
  autoSend: boolean;
  notices: Record<NoticeType, NoticeDraft>;
}) {
  if (noticesUseFixture()) return { ok: true as const, fixture: true as const };
  const joinTarget = clip(input.joinTarget || '', 500).trim();
  const notices = {} as Record<NoticeType, { subject: string; body: string }>;
  for (const type of NOTICE_TYPES) {
    const parsed = validateDraft(input.notices[type] || { subject: '', body: '' });
    if ('error' in parsed) return { ok: false as const, error: parsed.error };
    notices[type] = parsed;
  }
  await ensureNoticeTables();
  const now = configTimestamp();
  for (const type of NOTICE_TYPES) {
    await db().query(
      `INSERT INTO class_notice_configs (id, session_key, notice_type, subject, body, join_target, auto_send, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [crypto.randomUUID(), input.session.key, type, notices[type].subject, notices[type].body, joinTarget, input.autoSend ? 1 : 0, now],
    );
  }
  return { ok: true as const };
}

export async function appendNoticeDraft(input: {
  session: NoticeSession;
  type: NoticeType;
  subject: string;
  body: string;
  joinTarget: string;
  autoSend?: boolean;
}) {
  if (noticesUseFixture()) return;
  const draft = validateDraft(input);
  if ('error' in draft) return;
  await ensureNoticeTables();
  let autoSend = input.autoSend;
  if (typeof autoSend !== 'boolean') {
    const latest = await db().query(
      'SELECT auto_send FROM class_notice_configs WHERE session_key = $1 ORDER BY created_at DESC LIMIT 1',
      [input.session.key],
    ) as { auto_send: number | string }[];
    autoSend = Number(latest[0]?.auto_send) === 1;
  }
  await db().query(
    `INSERT INTO class_notice_configs (id, session_key, notice_type, subject, body, join_target, auto_send, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [crypto.randomUUID(), input.session.key, input.type, draft.subject, draft.body, clip(input.joinTarget || '', 500).trim(), autoSend ? 1 : 0, configTimestamp()],
  );
}

function idempotencyKey(sessionKey: string, type: NoticeType, email: string, mode: 'test' | 'send') {
  const digest = createHash('sha256').update(`${sessionKey}\n${type}\n${email}`).digest('hex').slice(0, 40);
  if (mode === 'test') return `win-class-notice/test/${digest}/${crypto.randomUUID()}`;
  return `win-class-notice/${digest}`;
}

async function postEmail(input: { to: string; subject: string; text: string; html: string; key: string }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error('Email unavailable');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': input.key,
    },
    body: JSON.stringify({ from: EMAIL_FROM, to: [input.to], subject: input.subject, text: input.text, html: input.html }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Email rejected');
  const result = await response.json() as { id?: string };
  return result.id || null;
}

async function alreadySent(session: NoticeSession, type: NoticeType) {
  const aliases = session.aliases.length ? session.aliases : [session.key];
  const sent = new Map<string, string | null>();
  const dispatches = await db().query(
    `SELECT lower(email) AS email, resend_id FROM class_notice_dispatches WHERE session_key = $1 AND notice_type = $2 AND mode = 'send'`,
    [session.key, type],
  ) as { email: string; resend_id: string | null }[];
  for (const row of dispatches) sent.set(row.email, row.resend_id);
  if (type === 'class') {
    const legacy = await db().query(
      `SELECT lower(email) AS email, resend_id FROM class_notice_sends WHERE mode = 'send' AND session_key IN (${dollars(1, aliases.length)})`,
      aliases,
    ) as { email: string; resend_id: string | null }[];
    for (const row of legacy) if (!sent.has(row.email)) sent.set(row.email, row.resend_id);
  }
  return sent;
}

async function recordDispatch(input: { sessionKey: string; type: NoticeType; email: string; name: string; mode: 'test' | 'send'; resendId: string | null }) {
  const params = [crypto.randomUUID(), input.sessionKey, input.type, normalizeNoticeEmail(input.email), input.name, input.mode, input.resendId, new Date().toISOString()];
  try {
    await db().query(
      `INSERT INTO class_notice_dispatches (id, session_key, notice_type, email, name, mode, resend_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      params,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (input.mode === 'send' && /unique|duplicate|constraint/i.test(message)) return;
    throw error;
  }
}

export async function sendNotice(input: {
  session: NoticeSession;
  type: NoticeType;
  mode: 'test' | 'send';
  subject: string;
  body: string;
  joinTarget: string;
  testEmail?: string;
  testName?: string;
}) {
  if (noticesUseFixture()) return { ok: false as const, error: '本機預覽不會寄信。', status: 409 as const };
  if (input.mode === 'send') {
    const blocked = rosterSendBlockedReason();
    if (blocked) return { ok: false as const, error: blocked, status: 403 as const };
  }
  if (!process.env.RESEND_API_KEY) return { ok: false as const, error: '尚未設定寄信。', status: 503 as const };
  const draft = validateDraft({ subject: input.subject, body: input.body });
  if ('error' in draft) return { ok: false as const, error: draft.error, status: 400 as const };
  const joinTarget = clip(input.joinTarget || '', 500).trim();
  if (input.mode === 'send' && !joinTarget) return { ok: false as const, error: '請先填寫連結或地點。', status: 400 as const };
  await ensureNoticeTables();

  const roster = input.mode === 'send' ? await listNoticeRecipients(input.session) : [];
  const people = input.mode === 'test'
    ? [{ name: clip(input.testName || '測試', 40).trim() || '測試', email: normalizeNoticeEmail(input.testEmail || '') }]
    : roster.filter(row => row.pending[input.type]).map(row => ({ name: row.name, email: row.email }));
  if (input.mode === 'test' && !isValidNoticeEmail(people[0]?.email || '')) return { ok: false as const, error: '請填寫有效的測試信箱。', status: 400 as const };

  const prior = input.mode === 'send' ? await alreadySent(input.session, input.type) : new Map<string, string | null>();
  let sentCount = 0;
  let skippedCount = roster.filter(row => !row.invalid && !row.pending[input.type]).length;
  const errors: { email: string; error: string }[] = [];
  for (const person of people) {
    if (input.mode === 'send' && prior.has(person.email)) {
      skippedCount += 1;
      continue;
    }
    try {
      const mail = renderMail(draft.subject, draft.body, person.name, joinTarget);
      const resendId = await postEmail({
        to: person.email,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        key: idempotencyKey(input.session.key, input.type, person.email, input.mode),
      });
      await recordDispatch({ sessionKey: input.session.key, type: input.type, email: person.email, name: person.name, mode: input.mode, resendId });
      sentCount += 1;
    } catch {
      errors.push({ email: person.email, error: '寄送失敗' });
    }
  }
  return { ok: errors.length === 0, sentCount, skippedCount, errorCount: errors.length, errors, status: 200 as const };
}

export async function countPending(session: NoticeSession, type: NoticeType) {
  const recipients = await listNoticeRecipients(session);
  return {
    recipientCount: recipients.filter(row => row.pending[type]).length,
    skippedCount: recipients.filter(row => !row.invalid && !row.pending[type]).length,
    invalidCount: recipients.filter(row => row.invalid).length,
  };
}

function acceptableId(id: string) {
  return /^[A-Za-z0-9_-]{8,128}$/.test(id);
}

async function rememberEvent(input: { id: string; resendId: string; eventType: string; recipient: string | null; occurredAt: string; source: string }) {
  await db().query(
    `INSERT INTO email_events (id, resend_id, event_type, recipient, occurred_at, source, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO NOTHING`,
    [input.id, input.resendId, input.eventType, input.recipient, input.occurredAt, input.source, new Date().toISOString()],
  );
}

export async function storeWebhookEvent(input: { id: string; resendId: string; eventType: string; recipient: string | null; occurredAt: string }) {
  const eventType = input.eventType.replace(/^email\./, '');
  if (!KEPT_EVENTS.has(eventType) || !acceptableId(input.resendId)) return;
  await ensureNoticeTables();
  await rememberEvent({ ...input, eventType, source: 'webhook' });
}

async function resendIdsForSession(session: NoticeSession) {
  const recipients = await listNoticeRecipients(session);
  const ids = new Set<string>();
  const aliases = session.aliases.length ? session.aliases : [session.key];
  const rows = await db().query(
    `SELECT a.email, o.email_id AS order_email_id, s.email_id AS signup_email_id
     FROM applications a
     LEFT JOIN payment_orders o ON o.application_id = a.id
     LEFT JOIN online_signups s ON s.application_id = a.id
     WHERE a.session_code IN (${dollars(1, aliases.length)})`,
    aliases,
  ) as { email: string; order_email_id: string | null; signup_email_id: string | null }[];
  const allowed = new Set(recipients.map(person => person.email));
  for (const row of rows) {
    const email = normalizeNoticeEmail(row.email || '');
    if (!allowed.has(email)) continue;
    if (row.order_email_id && acceptableId(row.order_email_id)) ids.add(row.order_email_id);
    if (row.signup_email_id && acceptableId(row.signup_email_id)) ids.add(row.signup_email_id);
  }
  const dispatches = await db().query(
    `SELECT resend_id FROM class_notice_dispatches WHERE session_key = $1 AND mode = 'send' AND resend_id IS NOT NULL`,
    [session.key],
  ) as { resend_id: string | null }[];
  const legacy = await db().query(
    `SELECT resend_id FROM class_notice_sends WHERE mode = 'send' AND resend_id IS NOT NULL AND session_key IN (${dollars(1, aliases.length)})`,
    aliases,
  ) as { resend_id: string | null }[];
  for (const row of [...dispatches, ...legacy]) {
    if (row.resend_id && acceptableId(row.resend_id)) ids.add(row.resend_id);
  }
  return [...ids];
}

async function pool<T>(items: T[], size: number, task: (item: T) => Promise<void>) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await task(current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, () => worker()));
}

export async function refreshNoticeStatuses(session: NoticeSession) {
  if (noticesUseFixture()) return { ok: false as const, error: '本機預覽不會查詢寄信狀態。', status: 409 as const };
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { ok: false as const, error: '尚未設定寄信，無法查詢狀態。', status: 503 as const };
  await ensureNoticeTables();
  const ids = await resendIdsForSession(session);
  await pool(ids, 6, async id => {
    try {
      const response = await fetch(`https://api.resend.com/emails/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return;
      const data = await response.json() as { last_event?: string };
      const eventType = (data.last_event || '').replace(/^email\./, '');
      if (!KEPT_EVENTS.has(eventType)) return;
      await rememberEvent({
        id: `refresh/${id}/${eventType}`,
        resendId: id,
        eventType,
        recipient: null,
        occurredAt: new Date().toISOString(),
        source: 'refresh',
      });
    } catch {
      // One lookup failing should not hide the statuses we already have.
    }
  });
  return { ok: true as const, status: 200 as const };
}

type DueConfig = { subject: string; body: string; join_target: string; auto_send: number | string; created_at: string; notice_type: string };

export async function runDueNotices(now = Date.now()) {
  if (process.env.VERCEL_ENV === 'preview') return { ok: true as const, sent: 0, skipped: 0, reason: 'preview' as const };
  await ensureNoticeTables();
  const rows = await db().query(
    'SELECT session_key, notice_type, subject, body, join_target, auto_send, created_at FROM class_notice_configs ORDER BY created_at ASC',
  ) as (DueConfig & { session_key: string })[];
  const auto = new Map<string, { enabled: boolean; at: string }>();
  const latest = new Map<string, DueConfig>();
  for (const row of rows) {
    const flag = auto.get(row.session_key);
    if (!flag || row.created_at >= flag.at) auto.set(row.session_key, { enabled: Number(row.auto_send) === 1, at: row.created_at });
    const key = `${row.session_key}\n${row.notice_type}`;
    const current = latest.get(key);
    if (!current || row.created_at >= current.created_at) latest.set(key, row);
  }
  const due: { session: NoticeSession; type: NoticeType; config: DueConfig }[] = [];
  for (const session of listNoticeSessions()) {
    if (!auto.get(session.key)?.enabled) continue;
    for (const type of NOTICE_TYPES) {
      if (!noticeIsDue(session, type, now)) continue;
      const config = latest.get(`${session.key}\n${type}`);
      if (!config || !config.join_target.trim() || !config.subject.trim() || !config.body.trim()) continue;
      due.push({ session, type, config });
    }
  }
  if (!due.length) return { ok: true as const, sent: 0, skipped: 0 };
  if (!process.env.RESEND_API_KEY) return { ok: false as const, error: '尚未設定寄信。', status: 503 as const };
  let sent = 0;
  let skipped = 0;
  for (const item of due) {
    const result = await sendNotice({
      session: item.session,
      type: item.type,
      mode: 'send',
      subject: item.config.subject,
      body: item.config.body,
      joinTarget: item.config.join_target,
    });
    if ('sentCount' in result && typeof result.sentCount === 'number') {
      sent += result.sentCount;
      skipped += result.skippedCount || 0;
    }
  }
  return { ok: true as const, sent, skipped };
}
