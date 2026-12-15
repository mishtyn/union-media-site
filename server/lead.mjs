/* Приём заявок с сайта и отправка в Telegram-чат лидов (Node, за Caddy).
   Секреты только в env: TELEGRAM_BOT_TOKEN, TELEGRAM_LEADS_CHAT_ID, ALLOWED_ORIGINS (через запятую),
   TURNSTILE_SECRET (необязательно), PORT (по умолчанию 8082).
   PUBLIC_ORIGIN — хост в ссылке на файл. Если пусто, берётся Host, и только когда это
   localhost или хост из ALLOWED_ORIGINS. Клиентский X-Forwarded-Host сам по себе ссылку не задаёт.
   Файлы макета пишутся в LEAD_FILES_DIR (по умолчанию data/lead-files), в чат уходит полная ссылка.
   Ссылка живёт 30 дней, просроченный файл удаляется. */

import http from 'node:http';
import path from 'node:path';
import { mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import {
  MAX_JSON_BYTES, MAX_BODY_BYTES, formatLead, readIncoming, safeName, fileLink, fileHeaders, isFileId, fileFresh,
} from '../worker/lead-files.js';

const FIELDS = {
  phone: 32, channel: 16, name: 80, question: 1000,
  product: 120, text: 300, size: 80, mount: 40,
  type: 120, when: 60, note: 1000,
  source: 40, page: 300,
};
const CHANNELS = ['Telegram', 'Viber', 'Звонок'];

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function allowedOrigins() {
  return (process.env.ALLOWED_ORIGINS || '').split(',')
    .map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
}

function originOk(req) {
  const src = req.headers.origin || req.headers.referer;
  if (!src) return false;
  let o; try { o = new URL(src).origin; } catch { return false; }
  return allowedOrigins().includes(o);
}

function configuredOrigin() {
  const raw = (process.env.PUBLIC_ORIGIN || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
    if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return '';
    return u.origin;
  } catch { return ''; }
}

function hostName(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h || /[\s/@\\]/.test(h)) return '';
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 1 ? h.slice(1, end) : '';
  }
  return h.split(':')[0];
}

function portSuffix(host) {
  const h = String(host || '').trim();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    const rest = end >= 0 ? h.slice(end + 1) : '';
    return /^:\d+$/.test(rest) ? rest : '';
  }
  const i = h.lastIndexOf(':');
  if (i < 0) return '';
  const p = h.slice(i);
  return /^:\d+$/.test(p) ? p : '';
}

function allowedHost(name) {
  for (const origin of allowedOrigins()) {
    try { if (new URL(origin).hostname.toLowerCase() === name) return true; } catch { /* пропускаем */ }
  }
  return false;
}

/* Ссылку в чат собираем только на свой хост. Loopback годится лишь из реального Host
   (локальный прогон). Чужой X-Forwarded-Host — только если его имя есть в ALLOWED_ORIGINS. */
function linkOrigin(host, allowLoopback) {
  const name = hostName(host);
  if (!name) return '';
  const loopback = name === '127.0.0.1' || name === 'localhost' || name === '::1';
  if (loopback) {
    if (!allowLoopback) return '';
    const shown = name === '::1' ? '[::1]' : name;
    return `http://${shown}${portSuffix(host)}`;
  }
  if (!allowedHost(name)) return '';
  return `https://${name}`;
}

function publicOrigin(req) {
  const configured = configuredOrigin();
  if (configured) return configured;
  const forwarded = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  return linkOrigin(forwarded, false) || linkOrigin(req.headers.host, true);
}

function filesRoot() {
  const root = path.resolve(process.env.LEAD_FILES_DIR || path.join(process.cwd(), 'data', 'lead-files'));
  const site = path.resolve(process.cwd(), '_site');
  const rel = path.relative(site, root);
  const insideSite = rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
  if (insideSite) throw new Error('LEAD_FILES_DIR');
  return root;
}

function fileDir(id) {
  if (!isFileId(id)) return null;
  const root = filesRoot();
  const dir = path.resolve(root, id);
  if (dir !== path.join(root, id)) return null;
  return dir;
}

/* Лимит: не больше 5 заявок с IP за 10 минут */
const hits = new Map();
const WINDOW = 10 * 60 * 1000, LIMIT = 5;
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < WINDOW);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < WINDOW)) hits.delete(k);
  return arr.length > LIMIT;
}

/* Берём только известные поля, приводим к строкам, режем по длине. */
function normalize(raw) {
  const lead = {};
  for (const [k, max] of Object.entries(FIELDS)) {
    let v = raw[k];
    if (Array.isArray(v)) v = v.join(', ');
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    v = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
    if (v) lead[k] = v;
  }
  return lead;
}

function validPhone(p) {
  const d = (p || '').replace(/\D/g, '');
  const nat = d.startsWith('375') ? d.slice(3) : d;
  return nat.length === 9 ? '+375' + nat : null;
}

async function turnstileOk(token, ip) {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return true;
  if (!token || typeof token !== 'string') return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    return (await r.json()).success === true;
  } catch { return false; }
}

async function sendTelegram(lead) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_LEADS_CHAT_ID;
  if (!token || !chat) { console.error('lead: TELEGRAM_BOT_TOKEN или TELEGRAM_LEADS_CHAT_ID не заданы'); return false; }
  // TELEGRAM_API подменяет хост Telegram только в тестах. В проде переменной нет.
  const api = (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, '');
  try {
    const r = await fetch(`${api}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        text: formatLead(lead),
        parse_mode: 'HTML',
        // ссылка на файл должна остаться в тексте целиком, без превью с коротким заголовком
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      console.error('lead: Telegram', r.status, d.description); // без токена
    }
    return r.ok;
  } catch (e) { console.error('lead: Telegram недоступен', e.name); return false; }
}

async function putLeadFile(file) {
  const id = crypto.randomUUID();
  const name = safeName(file.name);
  const dir = fileDir(id);
  await mkdir(filesRoot(), { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  await writeFile(path.join(dir, 'bin'), Buffer.from(await file.arrayBuffer()), { mode: 0o600 });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ name, created: Date.now() }), { mode: 0o600 });
  return { id, name };
}

async function sweepExpired() {
  let names;
  try { names = await readdir(filesRoot()); }
  catch { return; }
  const now = Date.now();
  await Promise.all(names.map(async name => {
    const dir = fileDir(name);
    if (!dir) return;
    try {
      const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
      if (!fileFresh(meta?.created, now)) await rm(dir, { recursive: true, force: true });
    } catch { /* каталог без нашей meta не трогаем */ }
  }));
}

async function readLeadFile(id) {
  const dir = fileDir(id);
  if (!dir) return null;
  try {
    const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
    if (!meta || typeof meta.name !== 'string' || !fileFresh(meta.created)) {
      await rm(dir, { recursive: true, force: true });
      return null;
    }
    const body = await readFile(path.join(dir, 'bin'));
    return { name: safeName(meta.name), body };
  } catch { return null; }
}

async function dropLeadFiles(saved) {
  await Promise.all(saved.map(async s => {
    const dir = fileDir(s.id);
    if (dir) await rm(dir, { recursive: true, force: true });
  }));
}

async function serveLeadFile(req) {
  if (req.method !== 'GET') return json(405, { ok: false });
  const id = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean)[2];
  const file = await readLeadFile(id);
  if (!file) return json(404, { ok: false });
  const headers = fileHeaders(file.name);
  headers['Content-Length'] = String(file.body.length);
  return new Response(file.body, { status: 200, headers });
}

const readBody = (req, limit) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', c => {
    size += c.length;
    if (size > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

async function handle(req) {
  const url = new URL(req.url, 'http://x');
  const pathName = url.pathname.replace(/\/+$/, '') || '/';
  if (pathName.startsWith('/api/file/')) return serveLeadFile(req);
  if (pathName !== '/api/lead') return json(404, { ok: false });
  if (req.method !== 'POST') return json(405, { ok: false });
  if (!originOk(req)) return json(403, { ok: false });

  const ct = req.headers['content-type'] || '';
  if (!ct.includes('application/json') && !ct.includes('multipart/form-data')) return json(415, { ok: false });

  // Caddy ставит реальный IP клиента в X-Forwarded-For (приходим только с 127.0.0.1)
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (rateLimited(ip)) return json(429, { ok: false });

  const limit = ct.includes('multipart/form-data') ? MAX_BODY_BYTES : MAX_JSON_BYTES;
  let buf;
  try { buf = await readBody(req, limit); }
  catch (e) { return json(e.code === 413 ? 413 : 400, { ok: false }); }

  const parsed = await readIncoming(new Request('http://x/api/lead', {
    method: 'POST',
    headers: { 'content-type': ct, 'content-length': String(buf.length) },
    body: buf,
  }), { maxJson: MAX_JSON_BYTES, maxBody: MAX_BODY_BYTES });
  if (parsed.error) return json(parsed.error, { ok: false });
  const { raw, uploads } = parsed;

  // honeypot: бот заполнил скрытое поле — делаем вид, что всё хорошо
  if (raw.website) return json(200, { ok: true });

  if (!(await turnstileOk(raw['cf-turnstile-response'], ip))) return json(403, { ok: false });

  const lead = normalize(raw);
  const phone = validPhone(lead.phone);
  if (!phone || raw.consent !== true) return json(400, { ok: false });
  lead.phone = phone;
  if (lead.channel && !CHANNELS.includes(lead.channel)) delete lead.channel;

  const saved = [];
  try {
    if (uploads.length) {
      const origin = publicOrigin(req);
      if (!origin) { console.error('lead: нет безопасного хоста для ссылки'); return json(500, { ok: false }); }
      await sweepExpired();
      for (const file of uploads) saved.push(await putLeadFile(file));
      lead.files = saved.map(s => fileLink(origin, s.id, s.name)).join('\n');
    }
    if (await sendTelegram(lead)) return json(200, { ok: true });
    await dropLeadFiles(saved);
    return json(502, { ok: false });
  } catch (e) {
    console.error('lead: файл', e.name);
    await dropLeadFiles(saved);
    return json(502, { ok: false });
  }
}

const server = http.createServer(async (req, res) => {
  let r;
  try { r = await handle(req); }
  catch (e) { console.error('lead: ошибка', e.name); r = json(500, { ok: false }); }
  const headers = Object.fromEntries(r.headers);
  res.writeHead(r.status, headers);
  res.end(Buffer.from(await r.arrayBuffer()));
});
const listenPort = process.env.PORT ? Number(process.env.PORT) : 8082;
server.headersTimeout = 20_000;
server.requestTimeout = 60_000;
server.listen(listenPort, '127.0.0.1', () => {
  console.log('lead: слушаю', server.address().port);
  sweepExpired().catch(e => console.error('lead: очистка', e.name));
});
