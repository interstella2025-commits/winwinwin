import { COURSE_SESSIONS, LEGACY_SESSION_LABELS, sessionLabel } from '../course-sessions';
import { classifyApplication } from './offers';
import { isExcludedRegistration } from './test-registrations';

export type NoticeFormat = 'online' | 'inperson';
export type NoticeType = 'class' | 'reminder';
export type NoticeStatus = 'unsent' | 'sent' | 'delivered' | 'bounced' | 'complained';

export const NOTICE_TYPES: NoticeType[] = ['class', 'reminder'];

export const NOTICE_TYPE_META: Record<NoticeType, { label: string; hint: string }> = {
  class: { label: '上課通知', hint: '開課前一天 20:00（台北時間）' },
  reminder: { label: '開課前提醒', hint: '開課前 1 小時' },
};

export const STATUS_LABEL: Record<NoticeStatus, string> = {
  unsent: '未寄',
  sent: '已寄',
  delivered: '已送達',
  bounced: '退信',
  complained: '被標垃圾',
};

const LINE_URL = 'https://line.me/R/ti/p/@dmd9019a';
const FOOTER_TEXT = '此封信件為系統自動發送，請勿直接回覆。如有任何問題，歡迎透過 LINE 官方帳號與我們聯繫。';

export type NoticeSession = {
  key: string;
  format: NoticeFormat;
  label: string;
  aliases: string[];
  isoDate: string;
  weekday: string;
  dateText: string;
  timeText: string;
  startMinutes: number;
  legacyOnly: boolean;
};

export type NoticeDraft = { subject: string; body: string };

export type NoticeSessionSummary = {
  key: string;
  option: string;
  label: string;
  format: NoticeFormat;
  legacyCount: number;
};

export type NoticeRecipientView = {
  name: string;
  email: string;
  invalid: boolean;
  confirmation: NoticeStatus;
  notices: Record<NoticeType, NoticeStatus>;
  pending: Record<NoticeType, boolean>;
};

export type DeliveryHookState = 'off' | 'on' | 'missing-secret';

export type DeliveryHookStatus = {
  state: DeliveryHookState;
  webhookId: string | null;
  createdAt: string | null;
  endpoint: string;
  permissionDenied: boolean;
};

export type NoticeBoard = {
  fixture: boolean;
  webhookEnabled: boolean;
  deliveryHook: DeliveryHookStatus;
  mailConfigured: boolean;
  rosterSendEnabled: boolean;
  error?: string;
  sessions: NoticeSessionSummary[];
  session: {
    key: string;
    label: string;
    format: NoticeFormat;
    when: string;
    legacyCount: number;
    autoSend: boolean;
    joinTarget: string;
    notices: Record<NoticeType, NoticeDraft>;
    defaults: Record<NoticeType, NoticeDraft>;
  } | null;
  recipients: NoticeRecipientView[];
};

function pad(value: number) {
  return String(value).padStart(2, '0');
}

function isoFromParts(year: number, month: number, day: number) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function previousIsoDate(isoDate: string) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Taipei wall-clock time as UTC epoch milliseconds. Taiwan is UTC+8 all year. */
export function taipeiToUtc(isoDate: string, hour: number, minute: number) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return Date.UTC(year, month - 1, day, hour, minute) - 8 * 60 * 60 * 1000;
}

function parseClock(text: string) {
  const match = text.match(/(\d{1,2}):(\d{2})\s*[–~～\-]\s*(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const startHour = Number(match[1]);
  const startMinute = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinute = Number(match[4]);
  if (startHour > 23 || startMinute > 59 || endHour > 23 || endMinute > 59) return null;
  return {
    startMinutes: startHour * 60 + startMinute,
    timeText: `${pad(startHour)}:${match[2]}–${pad(endHour)}:${match[4]}`,
  };
}

function weekdayFrom(text: string) {
  return text.match(/（([一二三四五六日])）/)?.[1] || '';
}

function formatOf(code: string, label: string): NoticeFormat {
  if (code.startsWith('實體') || label.includes('實體')) return 'inperson';
  return 'online';
}

function legacyIso(code: string, label: string) {
  const inline = code.match(/20\d{2}-\d{2}-\d{2}/)?.[0] || label.match(/20\d{2}-\d{2}-\d{2}/)?.[0];
  if (inline) return inline;
  const written = label.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (written) return isoFromParts(Number(written[1]), Number(written[2]), Number(written[3]));
  const slash = `${code} ${label}`.match(/(\d{1,2})\/(\d{1,2})/);
  if (slash) return isoFromParts(2026, Number(slash[1]), Number(slash[2]));
  return '';
}

type DraftSession = NoticeSession & { aliasSet: Set<string> };

function buildSessions(): NoticeSession[] {
  const groups = new Map<string, DraftSession>();
  for (const session of COURSE_SESSIONS) {
    const isoDate = 'iso' in session && session.iso ? session.iso : session.code.match(/20\d{2}-\d{2}-\d{2}/)?.[0] || '';
    const clock = parseClock(session.time) || parseClock(session.code);
    if (!isoDate || !clock) continue;
    const weekday = weekdayFrom(session.date) || weekdayFrom(session.code);
    groups.set(`${session.format}|${isoDate}`, {
      key: session.code,
      format: session.format,
      label: sessionLabel(session.code) || session.code,
      aliases: [],
      aliasSet: new Set([session.code]),
      isoDate,
      weekday,
      dateText: session.date,
      timeText: clock.timeText,
      startMinutes: clock.startMinutes,
      legacyOnly: false,
    });
  }
  for (const [code, label] of Object.entries(LEGACY_SESSION_LABELS)) {
    const isoDate = legacyIso(code, label);
    const clock = parseClock(label) || parseClock(code);
    if (!isoDate || !clock) continue;
    const format = formatOf(code, label);
    const group = groups.get(`${format}|${isoDate}`);
    if (group) {
      group.aliasSet.add(code);
      if (label !== code) group.aliasSet.add(label);
      continue;
    }
    const [, month, day] = isoDate.split('-').map(Number);
    const weekday = weekdayFrom(label) || weekdayFrom(code);
    groups.set(`${format}|${isoDate}`, {
      key: code,
      format,
      label,
      aliases: [],
      aliasSet: new Set(label === code ? [code] : [code, label]),
      isoDate,
      weekday,
      dateText: `${month} 月 ${day} 日${weekday ? `（${weekday}）` : ''}`,
      timeText: clock.timeText,
      startMinutes: clock.startMinutes,
      legacyOnly: true,
    });
  }
  return [...groups.values()]
    .map(session => ({
      key: session.key,
      format: session.format,
      label: session.label,
      aliases: [...session.aliasSet].sort(),
      isoDate: session.isoDate,
      weekday: session.weekday,
      dateText: session.dateText,
      timeText: session.timeText,
      startMinutes: session.startMinutes,
      legacyOnly: session.legacyOnly,
    }))
    .sort((left, right) => left.isoDate.localeCompare(right.isoDate) || left.startMinutes - right.startMinutes || left.format.localeCompare(right.format));
}

let cachedSessions: NoticeSession[] | null = null;

export function listNoticeSessions() {
  if (!cachedSessions) cachedSessions = buildSessions();
  return cachedSessions;
}

export function findNoticeSession(code: string | null | undefined) {
  const needle = (code || '').trim();
  if (!needle) return null;
  return listNoticeSessions().find(session => session.key === needle || session.aliases.includes(needle)) || null;
}

export function summarizeSession(session: NoticeSession): NoticeSessionSummary {
  const kind = session.format === 'online' ? '線上' : '實體';
  return {
    key: session.key,
    option: `${kind} · ${session.dateText} ${session.timeText}${session.legacyOnly ? '（舊制）' : ''}`,
    label: session.label,
    format: session.format,
    legacyCount: Math.max(0, session.aliases.length - 1),
  };
}

export function preferredSession(now = Date.now()) {
  const sessions = listNoticeSessions();
  return sessions.find(session => sessionStart(session) > now) || sessions[sessions.length - 1] || null;
}

export function sessionStart(session: NoticeSession) {
  return taipeiToUtc(session.isoDate, Math.floor(session.startMinutes / 60), session.startMinutes % 60);
}

/** Eve notice: previous local day 20:00 until midnight. Reminder: the hour before start. */
export function noticeIsDue(session: NoticeSession, type: NoticeType, now: number) {
  const start = sessionStart(session);
  if (type === 'reminder') return now >= start - 60 * 60 * 1000 && now < start;
  const open = taipeiToUtc(previousIsoDate(session.isoDate), 20, 0);
  const close = taipeiToUtc(session.isoDate, 0, 0);
  return now >= open && now < close;
}

function courseTitle(format: NoticeFormat) {
  return format === 'inperson' ? 'E2E講師班-讓專業變成企業【實體課】' : 'E2E講師班-讓專業變成企業【線上課】';
}

function shortStamp(session: NoticeSession) {
  const [, month, day] = session.isoDate.split('-');
  const weekday = session.weekday ? `（${session.weekday}）` : '';
  return `${Number(month)}/${Number(day)}${weekday}${session.timeText}`;
}

function whenLine(session: NoticeSession) {
  const [year, month, day] = session.isoDate.split('-').map(Number);
  const weekday = session.weekday ? `（${session.weekday}）` : '';
  return `${year} 年 ${month} 月 ${day} 日${weekday}${session.timeText}`;
}

function dayPhrase(session: NoticeSession) {
  const [, month, day] = session.isoDate.split('-');
  const weekday = session.weekday ? `星期${session.weekday}` : '';
  return `${Number(month)}/${Number(day)}${weekday ? ` ${weekday}` : ''}`;
}

export function defaultNotice(session: NoticeSession, type: NoticeType): NoticeDraft {
  const online = session.format === 'online';
  const kind = online ? '線上' : '實體';
  const tag = type === 'class' ? '上課通知' : '開課提醒';
  const lead = type === 'class'
    ? `明天（${dayPhrase(session)}）的${kind}課堂就要開始了！`
    : `今天（${dayPhrase(session)}）的${kind}課堂再過 1 小時就要開始了！`;
  const detail = type === 'reminder'
    ? (online ? '下方是課程連結和注意事項，我們課堂上見！' : '下方是上課地點和注意事項，我們課堂上見！')
    : (online ? '下方是課程連結和注意事項，有任何問題可以到官方帳號私訊，我們課堂上見！' : '下方是上課地點和注意事項，有任何問題可以到官方帳號私訊，我們課堂上見！');
  const place = online ? 'Zoom 連結' : '上課地點';
  const arrive = online
    ? '請提早約 10 分鐘進場，測試聲音與畫面。建議用電腦上課；進房時，顯示名稱請用報名時填的姓名，方便我們核對。'
    : '請提早約 10 分鐘到場。進場時請用報名時填的姓名，方便我們核對。';
  const trouble = online
    ? '若進不去，或當天臨時有事，請來信，或透過 LINE 官方帳號與我們聯繫：'
    : '若當天臨時有事，請來信，或透過 LINE 官方帳號與我們聯繫：';
  return {
    subject: `【${tag}】${courseTitle(session.format)}｜${shortStamp(session)}`,
    body: `{{name}}，你好：

這邊是 WIN 課程團隊，
${lead}${detail}

上課時間：${whenLine(session)}（台灣時間）
課程：${courseTitle(session.format)}

${place}：
{{join}}

${arrive}

${trouble}
${LINE_URL}

WIN 課程團隊

${FOOTER_TEXT}：${LINE_URL}`,
  };
}

export function applyNoticeTemplate(template: string, name: string, join: string) {
  const safeName = name.trim() || '同學';
  const safeJoin = join.trim() || '（尚未填寫）';
  return template.replaceAll('{{name}}', safeName).replaceAll('{{join}}', safeJoin);
}

const EVENT_STATUS: Record<string, NoticeStatus> = {
  bounced: 'bounced',
  failed: 'bounced',
  complained: 'complained',
  delivered: 'delivered',
  opened: 'delivered',
  clicked: 'delivered',
  sent: 'sent',
  delivery_delayed: 'sent',
};

const STATUS_RANK: Record<NoticeStatus, number> = {
  unsent: 0,
  sent: 1,
  delivered: 2,
  complained: 3,
  bounced: 4,
};

export function mapResendEvent(eventType: string): NoticeStatus | null {
  return EVENT_STATUS[eventType.replace(/^email\./, '')] || null;
}

export function combineStatus(hasRecord: boolean, events: string[]): NoticeStatus {
  let best: NoticeStatus = hasRecord ? 'sent' : 'unsent';
  for (const event of events) {
    const mapped = mapResendEvent(event);
    if (mapped && STATUS_RANK[mapped] > STATUS_RANK[best]) best = mapped;
  }
  return best;
}

export function normalizeNoticeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isValidNoticeEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeNoticeEmail(email));
}

export function isTestNoticeEmail(email: string) {
  const value = normalizeNoticeEmail(email);
  return value.includes('elsa') || /測試|测试/.test(value);
}

export function isNoticeRecipient(input: {
  name: string;
  email: string;
  sessionCode: string | null;
  orders: { status: string; amount: number; source: string }[];
}, env: NodeJS.ProcessEnv = process.env) {
  if (isExcludedRegistration(input.name, input.orders.map(order => order.source), env)) return false;
  if (isTestNoticeEmail(input.email)) return false;
  if (input.orders.some(order => order.source === 'win-test-1' || order.source.includes('【测试】'))) return false;
  const outcome = classifyApplication(input.sessionCode, input.orders.map(order => ({
    orderNo: 'notice',
    amount: Number(order.amount),
    status: order.status,
    source: order.source,
    paidAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  })));
  return outcome.freeOnline || outcome.onlinePaid || outcome.inpersonPaid;
}

export function noticesUseFixture() {
  return process.env.NODE_ENV !== 'production' && process.env.ADMIN_DASHBOARD_FIXTURE === '1';
}

/** Preview deployments can see the same database. They must not mail the roster. */
export function rosterSendBlockedReason() {
  if (process.env.VERCEL_ENV === 'preview') return '預覽環境不會寄給學員。請到正式站操作。';
  return null;
}
