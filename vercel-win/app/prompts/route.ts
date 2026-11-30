import { NextResponse } from 'next/server';
import { isPromptsUnlocked } from '../../lib/prompts/auth';
import { gatePageHtml } from '../../lib/prompts/gate-html';
import { packPageHtml } from '../../lib/prompts/pack';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};

export function GET(request: Request) {
  if (isPromptsUnlocked(request)) {
    return new NextResponse(packPageHtml(), { status: 200, headers });
  }
  return new NextResponse(gatePageHtml(), { status: 200, headers });
}
