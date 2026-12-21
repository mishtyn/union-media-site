/* Вход в админку Sveltia через Google.
   Cloudflare Access закрывает /admin и этот путь, подписывает JWT и кладёт его в Cf-Access-Jwt-Assertion.
   Здесь проверяем подпись, iss, aud, срок и email из CMS_EDITORS, затем отдаём страницу,
   которая тем же postMessage, что Sveltia CMS Authenticator, передаёт GITHUB_CMS_TOKEN окну админки.
   Секреты (wrangler secret put): GITHUB_CMS_TOKEN, CF_ACCESS_TEAM, CF_ACCESS_AUD, CMS_EDITORS.
   Токен в логи не пишется. */

const CERTS_TTL_MS = 10 * 60 * 1000;
const SKEW_SEC = 60;

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'",
};

const DENY_HTML = '<!doctype html><meta charset="utf-8"><title>Вход</title><p>Вход недоступен.</p>';

let keysCache = { team: '', until: 0, keys: [] };

const html = (status, body) => new Response(body, { status, headers: HEADERS });
const deny = () => html(403, DENY_HTML);
const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

function b64url(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* Имя команды: «unionmedia» или случайно вставленный https://unionmedia.cloudflareaccess.com */
function teamName(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.cloudflareaccess\.com$/, '');
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s) ? s : '';
}

function audOk(aud, expected) {
  if (typeof aud === 'string') return aud === expected;
  return Array.isArray(aud) && aud.includes(expected);
}

function editors(env) {
  return String(env.CMS_EDITORS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

/* Только переход окна (не fetch/iframe). Sec-Fetch-Site не проверяем: после входа через Cloudflare Access
   запрос приходит как cross-site (редирект с cloudflareaccess.com). Токен уходит лишь через postMessage
   окну-открывателю с origin сайта, чужой страницы он не достигнет. */
function popupNavigation(request) {
  return request.headers.get('sec-fetch-dest') === 'document'
    && request.headers.get('sec-fetch-mode') === 'navigate';
}

async function signingKeys(team) {
  const now = Date.now();
  if (keysCache.team === team && keysCache.until > now) return keysCache.keys;
  const r = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) return null;
  const body = await r.json();
  const keys = Array.isArray(body.keys) ? body.keys : [];
  keysCache = { team, until: now + CERTS_TTL_MS, keys };
  return keys;
}

async function emailFromJwt(token, env) {
  const team = teamName(env.CF_ACCESS_TEAM);
  const expectedAud = String(env.CF_ACCESS_AUD || '').trim();
  if (!team || !expectedAud) return null;

  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
  } catch { return null; }
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  if (!payload || payload.iss !== `https://${team}.cloudflareaccess.com`) return null;
  if (!audOk(payload.aud, expectedAud)) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + SKEW_SEC < now) return null;
  if (typeof payload.nbf === 'number' && payload.nbf - SKEW_SEC > now) return null;

  let keys = await signingKeys(team);
  if (!keys) return null;
  let jwk = keys.find(k => k && k.kid === header.kid && k.kty === 'RSA' && k.n && k.e);
  if (!jwk) {
    keysCache.until = 0;
    keys = await signingKeys(team);
    jwk = keys?.find(k => k && k.kid === header.kid && k.kty === 'RSA' && k.n && k.e);
  }
  if (!jwk) return null;

  let key;
  try {
    key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
  } catch { return null; }

  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return null;

  const email = String(payload.email || '').trim().toLowerCase();
  return email.includes('@') ? email : null;
}

/* Страница повторяет handshake Sveltia: сначала authorizing:github, в ответ на то же сообщение — токен. */
function successPage(request, githubToken) {
  const origin = JSON.stringify(new URL(request.url).origin);
  const content = JSON.stringify({ provider: 'github', token: githubToken }).replace(/</g, '\\u003c');
  return html(200, `<!doctype html><meta charset="utf-8"><title>Вход</title><script>
const content = ${content};
const allowed = ${origin};
window.addEventListener('message', ({ data, origin }) => {
  if (data === 'authorizing:github' && origin === allowed && window.opener) {
    window.opener.postMessage('authorization:github:success:' + JSON.stringify(content), origin);
  }
});
if (window.opener) window.opener.postMessage('authorizing:github', '*');
</script>`);
}

export async function handleCmsAuth(request, env) {
  try {
    if (request.method !== 'GET') {
      return new Response(null, { status: 405, headers: { 'Cache-Control': 'no-store', Allow: 'GET' } });
    }
    if (!popupNavigation(request)) return notFound();
    if (new URL(request.url).searchParams.get('provider') !== 'github') return deny();

    const githubToken = String(env.GITHUB_CMS_TOKEN || '').trim();
    const allowed = editors(env);
    if (!githubToken || !allowed.length) {
      console.error('cms-auth: не заданы GITHUB_CMS_TOKEN или CMS_EDITORS');
      return deny();
    }

    const email = await emailFromJwt(request.headers.get('cf-access-jwt-assertion'), env);
    if (!email || !allowed.includes(email)) return deny();
    return successPage(request, githubToken);
  } catch (e) {
    console.error('cms-auth: ошибка', e.name);
    return deny();
  }
}
