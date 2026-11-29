// Class-notice checks use in-memory SQLite. No network and no real secrets.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
const { Webhook } = require('svix');

const root = path.resolve(__dirname, '..');
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(fs.readFileSync(path.join(root, 'db/migrations/0001_init.sql'), 'utf8'));
sqlite.exec(fs.readFileSync(path.join(root, 'db/migrations/0003_online_signups.sql'), 'utf8'));
sqlite.exec(fs.readFileSync(path.join(root, 'db/migrations/0005_class_notices.sql'), 'utf8'));
sqlite.exec(fs.readFileSync(path.join(root, 'db/migrations/0006_resend_webhook.sql'), 'utf8'));
sqlite.exec(`CREATE TABLE IF NOT EXISTS class_notice_sends (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  mode TEXT NOT NULL,
  resend_id TEXT,
  created_at TEXT NOT NULL
)`);
const conv = text => text.replace(/\$(\d+)/g, '?$1');
const run = (text, params = []) => {
  const statement = sqlite.prepare(conv(text));
  return /^\s*(SELECT|INSERT[\s\S]*RETURNING|UPDATE[\s\S]*RETURNING)/i.test(text) ? statement.all(...params) : (statement.run(...params), []);
};
const memdb = { query: async (text, params) => run(text, params) };
delete process.env.DATABASE_URL;
delete process.env.ADMIN_DASHBOARD_FIXTURE;
delete process.env.VERCEL_ENV;
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = 'unit-test-admin-password';
process.env.ADMIN_SESSION_SECRET = 'unit-test-admin-session-secret';
process.env.RESEND_API_KEY = 're_unit_test_not_real';
process.env.CRON_SECRET = 'unit-test-cron-secret';
const webhookSecret = `whsec_${Buffer.from('unit-test-webhook-secret').toString('base64')}`;
process.env.RESEND_WEBHOOK_SECRET = webhookSecret;

const cache = {};
function load(file) {
  file = path.resolve(root, file);
  if (cache[file]) return cache[file].exports;
  const module = { exports: {} };
  cache[file] = module;
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', code)(name => name === '@neondatabase/serverless'
    ? { neon: () => { throw new Error('no real DB in tests'); } }
    : name.startsWith('.') ? load(path.resolve(path.dirname(file), name.endsWith('.ts') ? name : `${name}.ts`))
    : require(name), module, module.exports);
  return module.exports;
}
load('lib/payuni/db.ts').setDatabase(memdb);
const sessions = load('lib/admin/notice-sessions.ts');
const notices = load('lib/admin/class-notice.ts');
const auth = load('lib/admin/auth.ts');
const sendRoute = load('app/api/admin/send-class-notice/route.ts');
const cronRoute = load('app/api/cron/class-notices/route.ts');
const webhookRoute = load('app/api/resend/webhook/route.ts');

const NOV30 = '線上課|2026-11-30（一）|12:00–13:30';
const DAY16 = '實體課（台北場），2026 年 12 月 16 日（三）13:00–16:00（台灣時間）';
let calls = [];
global.fetch = async (url, options = {}) => {
  const target = String(url);
  if (!target.startsWith('https://api.resend.com/')) throw new Error(`unexpected URL ${target}`);
  calls.push({ url: target, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, key: options.headers?.['Idempotency-Key'] });
  if ((options.method || 'GET') === 'GET') {
    return new Response(JSON.stringify({ id: target.split('/').pop(), last_event: 'delivered' }), { status: 200 });
  }
  return new Response(JSON.stringify({ id: `email_${calls.length}aaaaaaaa` }), { status: 200 });
};

let passes = 0;
async function test(name, fn) {
  await fn();
  passes += 1;
  console.log('PASS', name);
}
function reset() {
  for (const table of ['resend_webhook_settings', 'email_events', 'class_notice_dispatches', 'class_notice_configs', 'class_notice_sends', 'online_signups', 'payment_orders', 'applications']) {
    sqlite.exec(`DELETE FROM ${table}`);
  }
  calls = [];
}
function addApplication(patch) {
  const row = {
    id: crypto.randomUUID(),
    name: '林安安',
    email: 'lin@example.com',
    phone: '0912000000',
    session: NOV30,
    createdAt: '2026-11-20T00:00:00.000Z',
    ...patch,
  };
  sqlite.prepare('INSERT INTO applications (id,name,email,phone,profession,stage,topic,session_code,line_name,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.name, row.email, row.phone, '講師', '起步', '表達', row.session, '', row.createdAt);
  return row;
}
function addOrder(applicationId, patch = {}) {
  const row = { status: 'paid', amount: 399, source: 'https://2027course.win-lin.com/', emailStatus: 'sent', emailId: 'email_order_aaaaaaaa', ...patch };
  sqlite.prepare(`INSERT INTO payment_orders (id,application_id,order_no,merchant,amount,token,request_id,status,created_at,consent_at,source,email_status,email_id,email_lease)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)`)
    .run(crypto.randomUUID(), applicationId, crypto.randomUUID(), 'merchant', row.amount, crypto.randomUUID(), crypto.randomUUID(), row.status, '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', row.source, row.emailStatus, row.emailId);
}
function adminPost(url, body) {
  return new Request(url, {
    method: 'POST',
    headers: { cookie: `${auth.ADMIN_COOKIE}=${auth.createAdminSessionToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

(async () => {
  await test('migration only adds notice tables', () => {
    const sql = fs.readFileSync(path.join(root, 'db/migrations/0005_class_notices.sql'), 'utf8');
    assert.equal(/\b(ALTER|DROP|DELETE|UPDATE|TRUNCATE)\b/i.test(sql), false);
    for (const name of ['applications', 'payment_orders', 'online_signups', 'class_notice_sends']) assert.equal(sql.includes(name), false);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS class_notice_configs/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS class_notice_dispatches/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS email_events/);
    assert.match(sql, /session_key, notice_type, email/);
  });

  await test('every current and legacy session can be selected, and old codes map onto the current class', () => {
    const { COURSE_SESSIONS } = load('lib/course-sessions.ts');
    for (const session of COURSE_SESSIONS) {
      const found = sessions.findNoticeSession(session.code);
      assert.equal(found && found.key, session.code);
      assert.equal(found.format, session.format);
    }
    const nov30 = sessions.findNoticeSession('2026-11-30');
    assert.equal(nov30.key, NOV30);
    assert.equal(nov30.aliases.includes('2026-11-30'), true);
    const day16 = sessions.findNoticeSession('實體課（台北場）12/16（三）13:00–15:00');
    assert.equal(day16.key, DAY16);
    assert.equal(day16.timeText, '13:00–16:00');
    const noon = sessions.findNoticeSession('線上課|2026-12-06（日）|12:00–13:30');
    assert.equal(noon.key, '線上課|2026-12-06（日）|20:00–21:30');
    const past = sessions.findNoticeSession('2026-11-15');
    assert.equal(past.legacyOnly, true);
    assert.equal(past.format, 'online');
    assert.equal(sessions.listNoticeSessions().some(item => item.isoDate === '2026-12-02' && item.format === 'inperson'), true);
  });

  await test('default 11/30 letter keeps the class-notice wording and fills the date', () => {
    const session = sessions.findNoticeSession(NOV30);
    const notice = sessions.defaultNotice(session, 'class');
    assert.equal(notice.subject, '【上課通知】E2E講師班-讓專業變成企業【線上課】｜11/30（一）12:00–13:30');
    assert.match(notice.body, /\{\{name\}\}，你好：/);
    assert.match(notice.body, /明天（11\/30 星期一）的線上課堂就要開始了！/);
    assert.match(notice.body, /上課時間：2026 年 11 月 30 日（一）12:00–13:30（台灣時間）/);
    assert.match(notice.body, /\{\{join\}\}/);
    assert.equal(notice.body.includes('us06web.zoom.us'), false);
    const room = sessions.defaultNotice(sessions.findNoticeSession(DAY16), 'class');
    assert.match(room.subject, /【實體課】/);
    assert.match(room.body, /實體課堂就要開始了/);
    assert.match(room.body, /上課地點：/);
    assert.equal(room.body.includes('Zoom 連結'), false);
    const reminder = sessions.defaultNotice(session, 'reminder');
    assert.match(reminder.body, /今天（11\/30 星期一）的線上課堂再過 1 小時就要開始了！/);
    const rendered = sessions.applyNoticeTemplate(notice.body, '林安安', 'https://example.com/win-class');
    assert.match(rendered, /林安安，你好：/);
    assert.match(rendered, /https:\/\/example.com\/win-class/);
    assert.equal(rendered.includes('{{name}}'), false);
  });

  await test('eve window is the previous Taipei evening and the reminder is the hour before start', () => {
    const session = sessions.findNoticeSession(NOV30);
    const eveOpen = Date.parse('2026-11-29T12:00:00.000Z');
    const midnight = Date.parse('2026-11-29T16:00:00.000Z');
    const start = Date.parse('2026-11-30T04:00:00.000Z');
    assert.equal(sessions.taipeiToUtc('2026-11-29', 20, 0), eveOpen);
    assert.equal(sessions.sessionStart(session), start);
    assert.equal(sessions.noticeIsDue(session, 'class', eveOpen), true);
    assert.equal(sessions.noticeIsDue(session, 'class', eveOpen - 1), false);
    assert.equal(sessions.noticeIsDue(session, 'class', midnight - 1), true);
    assert.equal(sessions.noticeIsDue(session, 'class', midnight), false);
    assert.equal(sessions.noticeIsDue(session, 'reminder', start - 60 * 60 * 1000), true);
    assert.equal(sessions.noticeIsDue(session, 'reminder', start - 60 * 60 * 1000 - 1), false);
    assert.equal(sessions.noticeIsDue(session, 'reminder', start - 1), true);
    assert.equal(sessions.noticeIsDue(session, 'reminder', start), false);
  });

  await test('roster drops test data, dedupes email, and treats old 11/30 sends as the class notice', async () => {
    reset();
    process.env.ADMIN_EXCLUDED_TEST_NAMES = '王示範';
    addApplication({ email: 'lin@example.com', name: '林安安', createdAt: '2026-11-20T00:00:00.000Z' });
    addApplication({ email: 'Lin@example.com', name: '林較新', createdAt: '2026-11-21T00:00:00.000Z', session: '2026-11-30' });
    addApplication({ email: 'elsa@example.com', name: '正常姓名' });
    addApplication({ email: 'test-name@example.com', name: '這是測試' });
    addApplication({ email: 'named@example.com', name: '王示範' });
    addApplication({ email: 'kept@example.com', name: '王示範二' });
    const paid = addApplication({ email: 'paid@example.com', name: '陳實體', session: DAY16 });
    addOrder(paid.id);
    const unpaid = addApplication({ email: 'unpaid@example.com', name: '未付款', session: DAY16 });
    addOrder(unpaid.id, { status: 'pending', emailStatus: 'pending', emailId: null });
    const sourced = addApplication({ email: 'source@example.com', name: '來源標記' });
    addOrder(sourced.id, { source: '活動【測試】', amount: 399, status: 'paid' });
    sqlite.prepare(`INSERT INTO class_notice_sends (id,session_key,email,name,mode,resend_id,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run('old-1', '2026-11-30', 'lin@example.com', '林較新', 'send', 'email_old_aaaaaaaa', '2026-11-29T12:00:00.000Z');
    const nov = await notices.listNoticeRecipients(sessions.findNoticeSession(NOV30));
    const emails = nov.map(row => row.email);
    assert.deepEqual(emails.filter(email => email === 'lin@example.com').length, 1);
    assert.equal(emails.includes('elsa@example.com'), false);
    assert.equal(emails.includes('test-name@example.com'), false);
    assert.equal(emails.includes('named@example.com'), false);
    assert.equal(emails.includes('kept@example.com'), true);
    assert.equal(emails.includes('source@example.com'), false);
    const lin = nov.find(row => row.email === 'lin@example.com');
    assert.equal(lin.name, '林較新');
    assert.equal(lin.pending.class, false);
    assert.equal(lin.notices.class, 'sent');
    assert.equal(lin.pending.reminder, true);
    const room = await notices.listNoticeRecipients(sessions.findNoticeSession(DAY16));
    assert.deepEqual(room.map(row => row.email), ['paid@example.com']);
    assert.equal(room[0].confirmation, 'sent');
    delete process.env.ADMIN_EXCLUDED_TEST_NAMES;
  });

  await test('delivery rank prefers bounce over delivered, and a complaint stays distinct', () => {
    assert.equal(sessions.combineStatus(true, ['delivered', 'bounced']), 'bounced');
    assert.equal(sessions.combineStatus(true, ['delivered', 'complained']), 'complained');
    assert.equal(sessions.combineStatus(false, []), 'unsent');
    assert.equal(sessions.combineStatus(true, ['opened']), 'delivered');
    assert.equal(sessions.STATUS_LABEL.bounced, '退信');
    assert.equal(sessions.STATUS_LABEL.complained, '被標垃圾');
  });

  await test('send requires confirm, skips people already sent, and allows the other notice type', async () => {
    reset();
    await notices.ensureNoticeTables();
    addApplication({ email: 'one@example.com', name: '甲' });
    addApplication({ email: 'two@example.com', name: '乙' });
    sqlite.prepare(`INSERT INTO class_notice_sends (id,session_key,email,name,mode,resend_id,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run('old-2', '2026-11-30', 'one@example.com', '甲', 'send', 'email_old2_aaaaaaa', '2026-11-29T12:00:00.000Z');
    const session = sessions.findNoticeSession(NOV30);
    const draft = sessions.defaultNotice(session, 'class');
    const dry = await sendRoute.POST(adminPost('http://localhost/api/admin/send-class-notice', {
      sessionCode: NOV30, noticeType: 'class', mode: 'send', confirm: false, subject: draft.subject, body: draft.body, joinTarget: 'https://example.com/win-class',
    }));
    assert.equal(dry.status, 200);
    const counted = await dry.json();
    assert.equal(counted.dryRun, true);
    assert.equal(counted.recipientCount, 1);
    assert.equal(calls.length, 0);
    const denied = await sendRoute.POST(new Request('http://localhost/api/admin/send-class-notice', { method: 'POST', body: '{}' }));
    assert.equal(denied.status, 401);
    const sent = await sendRoute.POST(adminPost('http://localhost/api/admin/send-class-notice', {
      sessionCode: '2026-11-30', noticeType: 'class', mode: 'send', confirm: true, subject: draft.subject, body: draft.body, joinTarget: 'https://example.com/win-class', autoSend: false,
    }));
    const sentBody = await sent.json();
    assert.equal(sent.status, 200);
    assert.equal(sentBody.sentCount, 1);
    assert.equal(sentBody.skippedCount, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.to[0], 'two@example.com');
    assert.match(calls[0].body.text, /乙，你好：/);
    assert.match(calls[0].body.text, /https:\/\/example.com\/win-class/);
    assert.equal(calls[0].body.text.includes('{{name}}'), false);
    const again = await notices.sendNotice({ session, type: 'class', mode: 'send', subject: draft.subject, body: draft.body, joinTarget: 'https://example.com/win-class' });
    assert.equal(again.sentCount, 0);
    assert.equal(calls.length, 1);
    const reminder = sessions.defaultNotice(session, 'reminder');
    const second = await notices.sendNotice({ session, type: 'reminder', mode: 'send', subject: reminder.subject, body: reminder.body, joinTarget: 'https://example.com/win-class' });
    assert.equal(second.sentCount, 2);
    assert.equal(calls.length, 3);
    const rows = sqlite.prepare(`SELECT notice_type, email FROM class_notice_dispatches WHERE mode = 'send' ORDER BY email, notice_type`).all();
    assert.equal(rows.length, 3);
  });

  await test('preview cannot mail the roster and a missing cron secret does not send', async () => {
    calls = [];
    process.env.VERCEL_ENV = 'preview';
    const blocked = await sendRoute.POST(adminPost('http://localhost/api/admin/send-class-notice', {
      sessionCode: NOV30, noticeType: 'reminder', mode: 'send', confirm: true, subject: '主旨', body: '內文', joinTarget: 'https://example.com/win-class',
    }));
    assert.equal(blocked.status, 403);
    assert.equal(calls.length, 0);
    const cron = await cronRoute.GET(new Request('http://localhost/api/cron/class-notices', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
    const cronBody = await cron.json();
    assert.equal(cron.status, 200);
    assert.equal(cronBody.sent, 0);
    assert.equal(cronBody.reason, 'preview');
    delete process.env.VERCEL_ENV;
    const missing = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const refused = await cronRoute.GET(new Request('http://localhost/api/cron/class-notices'));
    assert.equal(refused.status, 503);
    process.env.CRON_SECRET = missing;
    const wrong = await cronRoute.GET(new Request('http://localhost/api/cron/class-notices', { headers: { authorization: 'Bearer nope' } }));
    assert.equal(wrong.status, 401);
    assert.equal(calls.length, 0);
  });

  await test('cron sends only a complete, enabled session inside the window and does not repeat', async () => {
    reset();
    await notices.ensureNoticeTables();
    addApplication({ email: 'cron@example.com', name: '排程' });
    const session = sessions.findNoticeSession(NOV30);
    const draft = sessions.defaultNotice(session, 'class');
    const now = Date.parse('2026-11-29T12:05:00.000Z');
    const idle = await notices.runDueNotices(now);
    assert.equal(idle.sent, 0);
    assert.equal(calls.length, 0);
    await notices.saveNoticeConfig({
      session,
      joinTarget: '',
      autoSend: true,
      notices: { class: draft, reminder: sessions.defaultNotice(session, 'reminder') },
    });
    const incomplete = await notices.runDueNotices(now);
    assert.equal(incomplete.sent, 0);
    await notices.saveNoticeConfig({
      session,
      joinTarget: 'https://example.com/win-class',
      autoSend: false,
      notices: { class: draft, reminder: sessions.defaultNotice(session, 'reminder') },
    });
    const disabled = await notices.runDueNotices(now);
    assert.equal(disabled.sent, 0);
    await notices.saveNoticeConfig({
      session,
      joinTarget: 'https://example.com/win-class',
      autoSend: true,
      notices: { class: draft, reminder: sessions.defaultNotice(session, 'reminder') },
    });
    const due = await notices.runDueNotices(now);
    assert.equal(due.sent, 1);
    assert.equal(calls.length, 1);
    assert.match(calls[0].body.subject, /上課通知/);
    const repeat = await notices.runDueNotices(now);
    assert.equal(repeat.sent, 0);
    assert.equal(calls.length, 1);
    const tooEarly = await notices.runDueNotices(Date.parse('2026-11-30T02:00:00.000Z'));
    assert.equal(tooEarly.sent, 0);
    const reminder = await notices.runDueNotices(Date.parse('2026-11-30T03:10:00.000Z'));
    assert.equal(reminder.sent, 1);
    assert.match(calls[1].body.subject, /開課提醒/);
    const old = sqlite.prepare(`SELECT COUNT(*) AS count FROM class_notice_sends`).get();
    assert.equal(Number(old.count), 0);
  });

  await test('webhook verifies svix signatures and stores append-only events', async () => {
    reset();
    const payload = JSON.stringify({
      type: 'email.bounced',
      created_at: '2026-11-29T12:00:00.000Z',
      data: { email_id: '4dd369bc-aa82-4ff3-97de-514ae3000ee0', to: ['person@example.com'] },
    });
    const timestamp = new Date();
    const signature = new Webhook(webhookSecret).sign('msg_notice_1', timestamp, payload);
    const headers = {
      'content-type': 'application/json',
      'svix-id': 'msg_notice_1',
      'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'svix-signature': signature,
    };
    const ok = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', { method: 'POST', headers, body: payload }));
    assert.equal(ok.status, 200);
    const again = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', { method: 'POST', headers, body: payload }));
    assert.equal(again.status, 200);
    const rows = sqlite.prepare('SELECT resend_id, event_type, recipient, source FROM email_events').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event_type, 'bounced');
    assert.equal(rows[0].recipient, 'person@example.com');
    assert.equal(rows[0].source, 'webhook');
    const bad = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', {
      method: 'POST',
      headers: { ...headers, 'svix-signature': 'v1,bm90LWEtcmVhbC1zaWduYXR1cmU=' },
      body: payload,
    }));
    assert.equal(bad.status, 400);
    const secret = process.env.RESEND_WEBHOOK_SECRET;
    delete process.env.RESEND_WEBHOOK_SECRET;
    const disabled = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', { method: 'POST', headers, body: payload }));
    assert.equal(disabled.status, 503);
    process.env.RESEND_WEBHOOK_SECRET = secret;
  });

  await test('refresh reads known ids and does not write them back to signup tables', async () => {
    reset();
    const person = addApplication({ email: 'refresh@example.com', name: '查詢' });
    sqlite.prepare(`INSERT INTO online_signups (id,request_id,application_id,email_status,email_id,email_lease,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run('signup-1', 'request-1', person.id, 'sent', 'email_refresh_aaaa', 0, '2026-11-20T00:00:00.000Z');
    const before = sqlite.prepare('SELECT email_id, email_status FROM online_signups').get();
    const session = sessions.findNoticeSession(NOV30);
    calls = [];
    const refreshed = await notices.refreshNoticeStatuses(session);
    assert.equal(refreshed.ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/emails\/email_refresh_aaaa$/);
    const after = sqlite.prepare('SELECT email_id, email_status FROM online_signups').get();
    assert.deepEqual(after, before);
    const roster = await notices.listNoticeRecipients(session);
    assert.equal(roster[0].confirmation, 'delivered');
    const orders = sqlite.prepare('SELECT COUNT(*) AS count FROM payment_orders').get();
    assert.equal(Number(orders.count), 0);
  });

  await test('migration only adds the webhook settings table', () => {
    const sql = fs.readFileSync(path.join(root, 'db/migrations/0006_resend_webhook.sql'), 'utf8');
    assert.equal(/\b(ALTER|DROP|DELETE|UPDATE|TRUNCATE)\b/i.test(sql), false);
    for (const name of ['applications', 'payment_orders', 'online_signups', 'class_notice_sends', 'class_notice_configs']) assert.equal(sql.includes(name), false);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS resend_webhook_settings/);
  });

  await test('admin webhook registration stores the secret, stays idempotent, and never returns it', async () => {
    reset();
    const previousSecret = process.env.RESEND_WEBHOOK_SECRET;
    delete process.env.RESEND_WEBHOOK_SECRET;
    const hookApi = load('app/api/admin/resend-webhook/route.ts');
    const hookLib = load('lib/admin/resend-webhook.ts');
    const endpoint = hookLib.RESEND_WEBHOOK_ENDPOINT;
    const storedSecret = `whsec_${Buffer.from('stored-hook-secret').toString('base64')}`;
    let hooks = [];
    const http = [];
    global.fetch = async (url, options = {}) => {
      const target = String(url);
      const method = options.method || 'GET';
      const body = options.body ? JSON.parse(options.body) : null;
      http.push({ target, method, body });
      if (target === 'https://api.resend.com/webhooks' && method === 'GET') {
        return new Response(JSON.stringify({ data: hooks.map(({ id, endpoint: hookEndpoint, created_at }) => ({ id, endpoint: hookEndpoint, created_at, signing_secret: 'must-not-leak' })) }), { status: 200 });
      }
      if (target === 'https://api.resend.com/webhooks' && method === 'POST') {
        if (body.events.includes('email.opened')) return new Response(JSON.stringify({ message: 'unsupported email.opened' }), { status: 422 });
        const created = { id: '4dd369bc-aa82-4ff3-97de-514ae3000ee0', endpoint, created_at: '2026-11-29T12:00:00.000Z', signing_secret: storedSecret };
        hooks.push(created);
        return new Response(JSON.stringify(created), { status: 200 });
      }
      if (method === 'DELETE' && target.startsWith('https://api.resend.com/webhooks/')) {
        const id = target.split('/').pop();
        hooks = hooks.filter(item => item.id !== id);
        return new Response('', { status: 200 });
      }
      throw new Error(`unexpected ${method} ${target}`);
    };
    const created = await hookApi.POST(adminPost('http://localhost/api/admin/resend-webhook', { confirm: false }));
    const createdText = await created.text();
    assert.equal(created.status, 200);
    assert.equal(createdText.includes(storedSecret), false);
    assert.equal(createdText.includes('signing_secret'), false);
    assert.equal(createdText.includes('must-not-leak'), false);
    const createdBody = JSON.parse(createdText);
    assert.equal(createdBody.deliveryHook.state, 'on');
    assert.equal(createdBody.deliveryHook.webhookId, '4dd369bc-aa82-4ff3-97de-514ae3000ee0');
    assert.equal(http.filter(item => item.method === 'POST').length, 2);
    assert.equal(http.filter(item => item.method === 'POST').at(-1).body.events.includes('email.opened'), false);
    assert.equal(http.at(-1).body.events.includes('email.bounced'), true);
    const saved = sqlite.prepare('SELECT signing_secret, webhook_id FROM resend_webhook_settings').get();
    assert.equal(saved.signing_secret, storedSecret);
    const postsBefore = http.filter(item => item.method === 'POST').length;
    const repeat = await hookApi.POST(adminPost('http://localhost/api/admin/resend-webhook', { confirm: false }));
    assert.equal((await repeat.json()).deliveryHook.state, 'on');
    assert.equal(http.filter(item => item.method === 'POST').length, postsBefore);
    sqlite.exec('DELETE FROM resend_webhook_settings');
    hooks.push({ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', endpoint: 'https://example.com/other', created_at: '2026-11-01T00:00:00.000Z' });
    const pending = await hookApi.POST(adminPost('http://localhost/api/admin/resend-webhook', { confirm: false }));
    const pendingBody = await pending.json();
    assert.equal(pendingBody.needsConfirm, true);
    assert.equal(pendingBody.deliveryHook.state, 'missing-secret');
    assert.equal(http.filter(item => item.method === 'DELETE').length, 0);
    const rebuilt = await hookApi.POST(adminPost('http://localhost/api/admin/resend-webhook', { confirm: true }));
    const rebuiltText = await rebuilt.text();
    assert.equal(rebuilt.status, 200);
    assert.equal(rebuiltText.includes(storedSecret), false);
    assert.deepEqual(http.filter(item => item.method === 'DELETE').map(item => item.target), ['https://api.resend.com/webhooks/4dd369bc-aa82-4ff3-97de-514ae3000ee0']);
    assert.equal(hooks.some(item => item.id === 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), true);
    delete process.env.RESEND_WEBHOOK_SECRET;
    const payload = JSON.stringify({ type: 'email.delivered', created_at: '2026-11-29T12:00:00.000Z', data: { email_id: '4dd369bc-aa82-4ff3-97de-514ae3000ee1', to: ['person@example.com'] } });
    const timestamp = new Date();
    const signature = new Webhook(storedSecret).sign('msg_db_secret', timestamp, payload);
    const accepted = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', {
      method: 'POST',
      headers: {
        'svix-id': 'msg_db_secret',
        'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
        'svix-signature': signature,
      },
      body: payload,
    }));
    assert.equal(accepted.status, 200);
    process.env.RESEND_WEBHOOK_SECRET = webhookSecret;
    const envWins = await webhookRoute.POST(new Request('http://localhost/api/resend/webhook', {
      method: 'POST',
      headers: {
        'svix-id': 'msg_db_secret_2',
        'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
        'svix-signature': signature,
      },
      body: payload,
    }));
    assert.equal(envWins.status, 400);
  });

  await test('a sending-only Resend key is explained in Chinese and does not crash', async () => {
    const hookApi = load('app/api/admin/resend-webhook/route.ts');
    const hookLib = load('lib/admin/resend-webhook.ts');
    global.fetch = async () => new Response(JSON.stringify({ message: 'restricted_api_key', signing_secret: 'whsec_should_not_surface' }), { status: 403 });
    const denied = await hookApi.POST(adminPost('http://localhost/api/admin/resend-webhook', {}));
    const text = await denied.text();
    assert.equal(denied.status, 403);
    assert.equal(JSON.parse(text).error, hookLib.WEBHOOK_PERMISSION_MESSAGE);
    assert.equal(text.includes('whsec_should_not_surface'), false);
    const anonymous = await hookApi.POST(new Request('http://localhost/api/admin/resend-webhook', { method: 'POST', body: '{}' }));
    assert.equal(anonymous.status, 401);
  });

  console.log(`class notice ${passes} passed`);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
