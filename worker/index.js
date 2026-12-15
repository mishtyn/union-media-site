/* Cloudflare Worker: заявки с сайта в Telegram и вход в админку (/api/cms-auth, см. cms-auth.js).
   Статику раздаёт сам Cloudflare (assets), Worker запускается только для /api/* (см. wrangler.jsonc).
   Секреты заявок (wrangler secret put): TELEGRAM_BOT_TOKEN, TELEGRAM_LEADS_CHAT_ID, TURNSTILE_SECRET (необязательно).
   Файлы макета кладутся в Workers KV (binding LEADS в wrangler.jsonc), в чат уходит полная ссылка /api/file/<id>/<имя>.
   Переменная ALLOWED_ORIGINS (через запятую) задаётся в wrangler.jsonc.
   Лимит заявок с IP настраивается правилом Rate Limiting в Cloudflare, не здесь. */

import { handleCmsAuth } from './cms-auth.js';
import {
  MAX_JSON_BYTES, MAX_BODY_BYTES, formatLead, readIncoming, safeName, fileLink, fileHeaders, isFileId, fileFresh,
} from './lead-files.js';

const FIELDS = {
  phone: 32, channel: 16, name: 80, question: 1000,
  product: 120, text: 300, size: 80, mount: 40,
  type: 120, when: 60, note: 1000,
  source: 40, page: 300,
};
const CHANNELS = ['Telegram', 'Viber', 'Звонок'];

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function originOk(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || '').split(',')
    .map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
  const src = request.headers.get('origin') || request.headers.get('referer');
  if (!src) return false;
  let o; try { o = new URL(src).origin; } catch { return false; }
  return o === new URL(request.url).origin || allowed.includes(o);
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

async function turnstileOk(token, ip, env) {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token || typeof token !== 'string') return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    return (await r.json()).success === true;
  } catch { return false; }
}

async function sendTelegram(lead, env) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chat = env.TELEGRAM_LEADS_CHAT_ID;
  if (!token || !chat) { console.error('lead: TELEGRAM_BOT_TOKEN или TELEGRAM_LEADS_CHAT_ID не заданы'); return false; }
  // TELEGRAM_API подменяет хост Telegram только в тестах. В проде переменной нет.
  const api = (env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, '');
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

async function putLeadFile(file, env) {
  const id = crypto.randomUUID();
  const name = safeName(file.name);
  await env.LEADS.put(id, await file.arrayBuffer(), {
    expirationTtl: 30 * 24 * 60 * 60,
    // metadata в KV — JSON, но имя процент-кодируем: так же, как в ссылке
    metadata: { name: encodeURIComponent(name), created: String(Date.now()) },
  });
  return { id, name };
}

async function dropLeadFiles(saved, env) {
  if (!env.LEADS) return;
  await Promise.all(saved.map(s => env.LEADS.delete(s.id).catch(() => {})));
}

async function serveLeadFile(request, env) {
  if (request.method !== 'GET') return json(405, { ok: false });
  if (!env.LEADS) return json(404, { ok: false });
  const id = new URL(request.url).pathname.split('/').filter(Boolean)[2];
  if (!isFileId(id)) return json(404, { ok: false });
  const got = await env.LEADS.getWithMetadata(id, { type: 'arrayBuffer' });
  if (!got?.value) return json(404, { ok: false });
  if (!fileFresh(got.metadata?.created)) {
    await env.LEADS.delete(id).catch(() => {});
    return json(404, { ok: false });
  }
  let stored = got.metadata?.name || 'file';
  try { stored = decodeURIComponent(stored); } catch { /* имя уже как есть */ }
  const name = safeName(stored);
  return new Response(got.value, { status: 200, headers: fileHeaders(name) });
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/lead') return json(404, { ok: false });
  if (request.method !== 'POST') return json(405, { ok: false });
  if (!originOk(request, env)) return json(403, { ok: false });

  const parsed = await readIncoming(request, { maxJson: MAX_JSON_BYTES, maxBody: MAX_BODY_BYTES });
  if (parsed.error) return json(parsed.error, { ok: false });
  const { raw, uploads } = parsed;

  // honeypot: бот заполнил скрытое поле — делаем вид, что всё хорошо
  if (raw.website) return json(200, { ok: true });

  const ip = request.headers.get('cf-connecting-ip') || '';
  if (!(await turnstileOk(raw['cf-turnstile-response'], ip, env))) return json(403, { ok: false });

  const lead = normalize(raw);
  const phone = validPhone(lead.phone);
  if (!phone || raw.consent !== true) return json(400, { ok: false });
  lead.phone = phone;
  if (lead.channel && !CHANNELS.includes(lead.channel)) delete lead.channel;

  const saved = [];
  try {
    if (uploads.length) {
      if (!env.LEADS) { console.error('lead: нет привязки KV LEADS'); return json(502, { ok: false }); }
      for (const file of uploads) saved.push(await putLeadFile(file, env));
      lead.files = saved.map(s => fileLink(url.origin, s.id, s.name)).join('\n');
    }
    if (await sendTelegram(lead, env)) return json(200, { ok: true });
    await dropLeadFiles(saved, env);
    return json(502, { ok: false });
  } catch (e) {
    console.error('lead: файл', e.name);
    await dropLeadFiles(saved, env);
    return json(502, { ok: false });
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path === '/api/cms-auth') return handleCmsAuth(request, env);
    if (path.startsWith('/api/file/')) {
      try { return await serveLeadFile(request, env); }
      catch (e) { console.error('lead: файл', e.name); return json(500, { ok: false }); }
    }
    try { return await handle(request, env); }
    catch (e) { console.error('lead: ошибка', e.name); return json(500, { ok: false }); }
  },
};
