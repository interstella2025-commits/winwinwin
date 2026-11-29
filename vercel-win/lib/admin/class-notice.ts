import { COURSE_SESSIONS } from '../course-sessions';
import { escape } from '../payuni/core';
import { db, EMAIL_FROM, first } from '../payuni/server';

export const NOTICE_SUBJECT = '【上課通知】E2E講師班-讓專業變成企業【線上課】｜11/30（一）12:00–13:30';
export const NOTICE_SESSION_DATE = '2026-11-30';

const LINE_URL = 'https://line.me/R/ti/p/@dmd9019a';
const FOOTER_TEXT = '此封信件為系統自動發送，請勿直接回覆。如有任何問題，歡迎透過 LINE 官方帳號與我們聯繫。';

const NOTICE_TEXT = `{{name}}，你好：

這邊是 WIN 課程團隊，
明天（11/30 星期一）的線上課堂就要開始了！下方是課程連結和注意事項，有任何問題可以到官方帳號私訊，我們課堂上見！

上課時間：2026 年 11 月 30 日（一）12:00–13:30（台灣時間）
課程：E2E講師班-讓專業變成企業【線上課】

Zoom 連結：
https://us06web.zoom.us/j/82330529846?pwd=XBTkPcIKaPaQYwUFvYb6pSzalC2QZv.1

會議 ID：823 3052 9846

請提早約 10 分鐘進場，測試聲音與畫面。建議用電腦上課；進房時，顯示名稱請用報名時填的姓名，方便我們核對。

若進不去，或當天臨時有事，請來信，或透過 LINE 官方帳號與我們聯繫：
${LINE_URL}

WIN 課程團隊

${FOOTER_TEXT}：${LINE_URL}`;

const NOTICE_HTML = `<div lang="zh-Hant" style="font-family:Arial,sans-serif;line-height:1.8;max-width:600px;margin:auto;padding:28px;color:#17243a">
<p>{{name}}，你好：</p>
<p>這邊是 WIN 課程團隊，<br>
明天（11/30 星期一）的線上課堂就要開始了！下方是課程連結和注意事項，有任何問題可以到官方帳號私訊，我們課堂上見！</p>
<p>
上課時間：2026 年 11 月 30 日（一）12:00–13:30（台灣時間）<br>
課程：E2E講師班-讓專業變成企業【線上課】
</p>
<p>
Zoom 連結：<br>
<a href="https://us06web.zoom.us/j/82330529846?pwd=XBTkPcIKaPaQYwUFvYb6pSzalC2QZv.1">https://us06web.zoom.us/j/82330529846?pwd=XBTkPcIKaPaQYwUFvYb6pSzalC2QZv.1</a>
</p>
<p>會議 ID：823 3052 9846</p>
<p>請提早約 10 分鐘進場，測試聲音與畫面。建議用電腦上課；進房時，顯示名稱請用報名時填的姓名，方便我們核對。</p>
<p>若進不去，或當天臨時有事，請來信，或透過 <a href="${LINE_URL}" style="color:#17243a;font-weight:inherit;text-decoration:underline">LINE 官方帳號</a> 與我們聯繫。</p>
<p>WIN 課程團隊</p>
<p style="margin-top:24px;padding-top:16px;border-top:1px solid #e3e7ee;font-size:14px;color:#5b6577">${FOOTER_TEXT.replace('LINE 官方帳號', `<a href="${LINE_URL}" style="color:#17243a;font-weight:inherit;text-decoration:underline">LINE 官方帳號</a>`)}</p>
</div>`;

export type NoticeMode = 'test' | 'send';

export type NoticeRecipient = {
  name: string;
  email: string;
  skipped?: 'already_sent' | 'invalid_email';
};

type AppRow = {
  name: string;
  email: string;
  created_at: string;
  session_code: string | null;
  order_status: string | null;
  order_amount: number | string | null;
  order_source: string | null;
};

let tableReady: Promise<void> | undefined;

export function ensureNoticeTable() {
  if (!tableReady) {
    tableReady = db().query(`CREATE TABLE IF NOT EXISTS class_notice_sends (
  id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  mode TEXT NOT NULL,
  resend_id TEXT,
  created_at TEXT NOT NULL
)`).then(() => db().query(
      'CREATE UNIQUE INDEX IF NOT EXISTS class_notice_sends_session_email_send ON class_notice_sends (session_key, email) WHERE mode = \'send\'',
    )).then(() => undefined, error => { tableReady = undefined; throw error; });
  }
  return tableReady;
}

export function sessionAliases(code: string): string[] {
  const aliases = new Set([code]);
  const date = code.match(/20\d{2}-\d{2}-\d{2}/)?.[0];
  if (date) {
    aliases.add(date);
    for (const session of COURSE_SESSIONS) {
      if (session.code.includes(date)) aliases.add(session.code);
    }
  }
  return [...aliases];
}

export function isNovember30Online(code: string) {
  return sessionAliases(code).some(item => item.includes(NOTICE_SESSION_DATE) && !item.startsWith('實體'));
}

export function isTestRecipient(name: string, email: string, source?: string | null) {
  const nameText = name || '';
  const emailText = (email || '').toLowerCase();
  if (/測試|测试/.test(nameText)) return true;
  if (nameText.toLowerCase().includes('elsa')) return true;
  if (nameText.includes('廖子淇')) return true;
  if ((source || '').includes('【測試】') || (source || '').includes('【测试】')) return true;
  if (emailText.includes('elsa') || /測試|测试/.test(emailText)) return true;
  return false;
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isEligibleSignup(row: AppRow) {
  if (isTestRecipient(row.name, row.email, row.order_source)) return false;
  if ((row.order_source || '') === 'win-test-1') return false;
  if (!row.order_status) return true;
  return row.order_status === 'paid' && Number(row.order_amount) === 399;
}

export async function listSessionRecipients(sessionCode: string): Promise<NoticeRecipient[]> {
  const aliases = sessionAliases(sessionCode);
  const rows = await db().query(
    `SELECT a.name, a.email, a.created_at, a.session_code,
            o.status AS order_status, o.amount AS order_amount, o.source AS order_source
     FROM applications a
     LEFT JOIN payment_orders o ON o.application_id = a.id
     WHERE a.session_code = ANY($1)
     ORDER BY a.created_at ASC`,
    [aliases],
  ) as AppRow[];

  const latest = new Map<string, AppRow>();
  for (const row of rows) {
    const email = normalizeEmail(row.email || '');
    if (!email || !isEligibleSignup(row)) continue;
    latest.set(email, row);
  }

  const sent = await db().query(
    `SELECT lower(email) AS email FROM class_notice_sends WHERE session_key=$1 AND mode='send'`,
    [NOTICE_SESSION_DATE],
  ) as { email: string }[];
  const sentSet = new Set(sent.map(row => row.email));

  return [...latest.entries()].map(([email, row]) => {
    if (!isValidEmail(email)) return { name: row.name, email, skipped: 'invalid_email' as const };
    if (sentSet.has(email)) return { name: row.name, email, skipped: 'already_sent' as const };
    return { name: row.name, email };
  }).sort((a, b) => a.email.localeCompare(b.email));
}

function render(template: string, name: string, html: boolean) {
  const value = html ? escape(name || '同學') : (name || '同學');
  return template.replaceAll('{{name}}', value);
}

export async function sendClassNotice(to: { name: string; email: string }, mode: NoticeMode) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Email unavailable');
  const name = to.name || '同學';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': mode === 'send'
        ? `win-class-notice/${NOTICE_SESSION_DATE}/${normalizeEmail(to.email)}`
        : `win-class-notice/test/${NOTICE_SESSION_DATE}/${normalizeEmail(to.email)}/${Date.now()}`,
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [to.email],
      subject: NOTICE_SUBJECT,
      text: render(NOTICE_TEXT, name, false),
      html: render(NOTICE_HTML, name, true),
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Email rejected');
  const result = await response.json() as { id?: string };
  return result.id || null;
}

export async function recordNoticeSend(input: {
  email: string;
  name: string;
  mode: NoticeMode;
  resendId: string | null;
}) {
  const params = [crypto.randomUUID(), NOTICE_SESSION_DATE, normalizeEmail(input.email), input.name, input.mode, input.resendId, new Date().toISOString()];
  if (input.mode === 'send') {
    await db().query(
      `INSERT INTO class_notice_sends (id, session_key, email, name, mode, resend_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (session_key, email) WHERE mode = 'send' DO NOTHING`,
      params,
    );
    return;
  }
  await db().query(
    `INSERT INTO class_notice_sends (id, session_key, email, name, mode, resend_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    params,
  );
}
