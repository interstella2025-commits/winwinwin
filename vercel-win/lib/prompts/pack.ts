import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACK_FILE = join(process.cwd(), 'content/prompts/index.html');
const ROBOTS = '<meta name="robots" content="noindex, nofollow">';

export function packFilePath() {
  return PACK_FILE;
}

export function loadPackHtml() {
  return readFileSync(PACK_FILE, 'utf8');
}

/** Serve Claude's pack unchanged, only injecting a robots meta at response time. */
export function packPageHtml() {
  const html = loadPackHtml();
  if (/<meta\s+[^>]*name\s*=\s*["']robots["']/i.test(html)) return html;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `  ${ROBOTS}\n</head>`);
  return `${ROBOTS}\n${html}`;
}
