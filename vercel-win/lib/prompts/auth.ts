import crypto from 'crypto';

export const PROMPTS_COOKIE = 'win_prompts_session';
export const SESSION_SECONDS = 60 * 60 * 24 * 30;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX = 8;

type SessionBody = { v: 1; exp: number };

function accessCode() {
  return (process.env.PROMPTS_ACCESS_CODE || '').trim();
}

function sessionSecret() {
  const explicit = (process.env.PROMPTS_SESSION_SECRET || '').trim();
  if (explicit) return explicit;
  const code = accessCode();
  if (!code) return '';
  return crypto.createHmac('sha256', code).update('win-prompts-session-v1').digest('hex');
}

export function promptsConfigured() {
  return Boolean(accessCode() && sessionSecret());
}

export function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

export function verifyAccessCode(code: string) {
  const expected = accessCode();
  if (!code || !expected) return false;
  return safeEqual(code, expected);
}

function sign(value: string) {
  const encoded = Buffer.from(value, 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', sessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function unsign(token: string) {
  const secret = sessionSecret();
  if (!secret) return null;
  const separator = token.lastIndexOf('.');
  if (separator < 1) return null;
  const encoded = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    return Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

export function createPromptsSessionToken() {
  const body: SessionBody = { v: 1, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS };
  return sign(JSON.stringify(body));
}

export function verifyPromptsSessionToken(token: string | undefined | null) {
  if (!token || !sessionSecret()) return false;
  try {
    const value = unsign(token);
    if (!value) return false;
    const session = JSON.parse(value) as Partial<SessionBody>;
    return session.v === 1 && typeof session.exp === 'number' && Number.isInteger(session.exp) && session.exp > Date.now() / 1000;
  } catch {
    return false;
  }
}

export function promptsCookieOptions(maxAge = SESSION_SECONDS) {
  const secure = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax' as const,
    path: '/prompts',
    maxAge,
  };
}

export function readPromptsCookie(header: string | null) {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    if (trimmed.slice(0, eq) !== PROMPTS_COOKIE) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function isPromptsUnlocked(request: Request) {
  return verifyPromptsSessionToken(readPromptsCookie(request.headers.get('cookie')));
}

const attempts = new Map<string, { count: number; resetAt: number }>();

function clientKey(request: Request) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '';
  const fallback = request.headers.get('x-real-ip')?.trim() || 'unknown';
  return crypto.createHash('sha256').update(forwarded || fallback).digest('hex').slice(0, 24);
}

export function consumeUnlockAttempt(request: Request) {
  const now = Date.now();
  const key = clientKey(request);
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true, remaining: RATE_MAX - 1 };
  }
  if (current.count >= RATE_MAX) {
    return { allowed: false, remaining: 0, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  current.count += 1;
  return { allowed: true, remaining: RATE_MAX - current.count };
}

/** Exposed only for unit tests. */
export function _resetUnlockAttempts() {
  attempts.clear();
}
