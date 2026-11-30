// Prompt-pack gate checks. No network, no real access code, no production env.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const PACK = path.join(root, 'content/prompts/index.html');
const PACK_SHA256 = 'fad9a9e3af1abe92e90b624499ad1b530a88eb9d76a314d549ce58ef8bcdc2d9';

delete process.env.PROMPTS_ACCESS_CODE;
delete process.env.PROMPTS_SESSION_SECRET;
process.env.PROMPTS_ACCESS_CODE = 'unit-test-prompts-access-code';
process.env.PROMPTS_SESSION_SECRET = 'unit-test-prompts-session-secret';
process.env.NODE_ENV = 'test';
delete process.env.VERCEL;

const cache = {};
function load(file) {
  file = path.resolve(root, file);
  if (cache[file]) return cache[file].exports;
  const module = { exports: {} };
  cache[file] = module;
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', code)(name => (
    name.startsWith('.') ? load(path.resolve(path.dirname(file), name.endsWith('.ts') ? name : `${name}.ts`)) : require(name)
  ), module, module.exports);
  return module.exports;
}

const auth = load('lib/prompts/auth.ts');
const pack = load('lib/prompts/pack.ts');
const gate = load('lib/prompts/gate-html.ts');
const promptsRoute = load('app/prompts/route.ts');
const unlockRoute = load('app/api/prompts/unlock/route.ts');

let passes = 0;
async function test(name, fn) {
  await fn();
  passes += 1;
  console.log('PASS', name);
}

function cookieHeaderFrom(response) {
  const any = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (any && any.length) return any;
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

(async () => {
  await test('pack file is outside public/ and byte-identical to the source hash', () => {
    assert.equal(fs.existsSync(PACK), true);
    assert.equal(PACK.includes(`${path.sep}public${path.sep}`), false);
    const buf = fs.readFileSync(PACK);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    assert.equal(hash, PACK_SHA256);
    const html = buf.toString('utf8');
    assert.match(html, /一核心三提案的 AI 指令包/);
    assert.equal(/<meta\s+[^>]*name\s*=\s*["']robots["']/i.test(html), false);
  });

  await test('packPageHtml only injects robots meta', () => {
    const raw = pack.loadPackHtml();
    const served = pack.packPageHtml();
    const injected = '  <meta name="robots" content="noindex, nofollow">\n';
    assert.equal(served.includes(injected.trim()), true);
    assert.equal(served.replace(injected, ''), raw);
  });

  await test('gate page is Traditional Chinese and does not include the pack body', () => {
    const html = gate.gatePageHtml();
    assert.match(html, /lang="zh-Hant"/);
    assert.match(html, /通行碼/);
    assert.match(html, /進入指令包/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /class="prompt"/);
    assert.doesNotMatch(html, /prompt-pack-v1:/);
    assert.doesNotMatch(html, /還原成原始指令/);
    assert.doesNotMatch(html, /複製指令/);
  });

  await test('access code comparison is constant-time and rejects wrong values', () => {
    assert.equal(auth.verifyAccessCode('unit-test-prompts-access-code'), true);
    assert.equal(auth.verifyAccessCode('unit-test-prompts-access-codx'), false);
    assert.equal(auth.verifyAccessCode(''), false);
    assert.equal(auth.verifyAccessCode('unit-test-prompts-access-code-extra'), false);
  });

  await test('signed session cookie round-trips and rejects tampering', () => {
    const token = auth.createPromptsSessionToken();
    assert.equal(auth.verifyPromptsSessionToken(token), true);
    assert.equal(auth.verifyPromptsSessionToken(token + 'x'), false);
    assert.equal(auth.verifyPromptsSessionToken(''), false);
    const [body, sig] = token.split('.');
    assert.equal(auth.verifyPromptsSessionToken(`${body}.${sig.slice(0, -2)}aa`), false);
    const cookie = `${auth.PROMPTS_COOKIE}=${encodeURIComponent(token)}`;
    assert.equal(auth.verifyPromptsSessionToken(auth.readPromptsCookie(cookie)), true);
  });

  await test('GET /prompts without a cookie returns only the gate', async () => {
    const response = promptsRoute.GET(new Request('https://2027course.win-lin.com/prompts'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(response.headers.get('cache-control'), /no-store/);
    const html = await response.text();
    assert.match(html, /請輸入通行碼/);
    assert.doesNotMatch(html, /class="prompt"/);
    assert.doesNotMatch(html, /還原成原始指令/);
    assert.doesNotMatch(html, /prompt-pack-v1:/);
  });

  await test('GET /prompts with a valid cookie returns the pack and robots meta', async () => {
    const token = auth.createPromptsSessionToken();
    const request = new Request('https://2027course.win-lin.com/prompts', {
      headers: { cookie: `${auth.PROMPTS_COOKIE}=${encodeURIComponent(token)}` },
    });
    const response = promptsRoute.GET(request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    const html = await response.text();
    assert.match(html, /一核心三提案的 AI 指令包/);
    assert.match(html, /class="prompt"/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /請輸入通行碼/);
  });

  await test('POST /api/prompts/unlock rejects a wrong code and sets the cookie for a right code', async () => {
    auth._resetUnlockAttempts();
    const wrong = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ code: 'nope' }),
    }));
    assert.equal(wrong.status, 401);
    const wrongBody = await wrong.json();
    assert.equal(wrongBody.error, '通行碼不正確。');
    assert.equal(cookieHeaderFrom(wrong).length, 0);

    const right = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
      body: JSON.stringify({ code: 'unit-test-prompts-access-code' }),
    }));
    assert.equal(right.status, 200);
    assert.equal((await right.json()).ok, true);
    const setCookie = cookieHeaderFrom(right).join('\n');
    assert.match(setCookie, /win_prompts_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Path=\/prompts/i);
    assert.match(setCookie, /SameSite=Lax/i);
  });

  await test('unlock rate-limits repeated attempts from the same client', async () => {
    auth._resetUnlockAttempts();
    let last;
    for (let i = 0; i < 8; i += 1) {
      last = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
        body: JSON.stringify({ code: 'wrong' }),
      }));
      assert.equal(last.status, 401);
    }
    const blocked = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
      body: JSON.stringify({ code: 'unit-test-prompts-access-code' }),
    }));
    assert.equal(blocked.status, 429);
    const body = await blocked.json();
    assert.equal(body.error, '嘗試次數過多，請稍後再試。');
    assert.ok(blocked.headers.get('retry-after'));
  });

  await test('form unlock redirects to /prompts and sets the cookie', async () => {
    auth._resetUnlockAttempts();
    const response = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'text/html',
        'x-forwarded-for': '192.0.2.20',
      },
      body: 'code=unit-test-prompts-access-code',
    }));
    assert.equal(response.status, 303);
    assert.equal(new URL(response.headers.get('location'), 'https://2027course.win-lin.com').pathname, '/prompts');
    assert.match(cookieHeaderFrom(response).join('\n'), /win_prompts_session=/);
  });

  await test('unlock is refused when the env is not configured', async () => {
    const previousCode = process.env.PROMPTS_ACCESS_CODE;
    const previousSecret = process.env.PROMPTS_SESSION_SECRET;
    delete process.env.PROMPTS_ACCESS_CODE;
    delete process.env.PROMPTS_SESSION_SECRET;
    try {
      assert.equal(auth.promptsConfigured(), false);
      const response = await unlockRoute.POST(new Request('https://2027course.win-lin.com/api/prompts/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.30' },
        body: JSON.stringify({ code: 'anything' }),
      }));
      assert.equal(response.status, 503);
    } finally {
      process.env.PROMPTS_ACCESS_CODE = previousCode;
      process.env.PROMPTS_SESSION_SECRET = previousSecret;
    }
  });

  console.log(`OK ${passes} prompt-pack checks`);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
