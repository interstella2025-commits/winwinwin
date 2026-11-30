import { NextResponse } from 'next/server';
import {
  PROMPTS_COOKIE,
  consumeUnlockAttempt,
  createPromptsSessionToken,
  promptsConfigured,
  promptsCookieOptions,
  verifyAccessCode,
} from '../../../../lib/prompts/auth';
import { gatePageHtml } from '../../../../lib/prompts/gate-html';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
};

function json(data: unknown, status: number, extra?: HeadersInit) {
  return NextResponse.json(data, { status, headers: { ...noStore, ...extra } });
}

async function readCode(request: Request) {
  const contentType = request.headers.get('content-type') || '';
  try {
    if (contentType.includes('application/json')) {
      const body = await request.json() as { code?: unknown };
      return typeof body.code === 'string' ? body.code.trim() : '';
    }
    const form = await request.formData();
    const value = form.get('code');
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

function wantsHtml(request: Request) {
  const accept = request.headers.get('accept') || '';
  const contentType = request.headers.get('content-type') || '';
  return contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')
    || (accept.includes('text/html') && !accept.includes('application/json'));
}

export async function POST(request: Request) {
  const html = wantsHtml(request);
  if (!promptsConfigured()) {
    const error = '尚未開放，請稍後再試。';
    if (html) return new NextResponse(gatePageHtml(error), { status: 503, headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8' } });
    return json({ error }, 503);
  }

  const limit = consumeUnlockAttempt(request);
  if (!limit.allowed) {
    const error = '嘗試次數過多，請稍後再試。';
    const retry = { 'Retry-After': String(limit.retryAfter || 60) };
    if (html) {
      return new NextResponse(gatePageHtml(error), {
        status: 429,
        headers: { ...noStore, ...retry, 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return json({ error }, 429, retry);
  }

  const code = await readCode(request);
  if (!code) {
    const error = '請輸入通行碼。';
    if (html) return new NextResponse(gatePageHtml(error), { status: 400, headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8' } });
    return json({ error }, 400);
  }
  if (!verifyAccessCode(code)) {
    const error = '通行碼不正確。';
    if (html) return new NextResponse(gatePageHtml(error), { status: 401, headers: { ...noStore, 'Content-Type': 'text/html; charset=utf-8' } });
    return json({ error }, 401);
  }

  if (html) {
    const response = NextResponse.redirect(new URL('/prompts', request.url), 303);
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.cookies.set(PROMPTS_COOKIE, createPromptsSessionToken(), promptsCookieOptions());
    return response;
  }

  const response = json({ ok: true }, 200);
  response.cookies.set(PROMPTS_COOKIE, createPromptsSessionToken(), promptsCookieOptions());
  return response;
}
