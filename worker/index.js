/* Cloudflare Worker: заявки с сайта в Telegram и вход в админку (/api/cms-auth, см. cms-auth.js).
   Статику раздаёт сам Cloudflare (assets), Worker запускается только для /api/* (см. wrangler.jsonc).
   Секреты заявок (wrangler secret put): TELEGRAM_BOT_TOKEN, TELEGRAM_LEADS_CHAT_ID, TURNSTILE_SECRET (необязательно).
   Переменная ALLOWED_ORIGINS (через запятую) задаётся в wrangler.jsonc.
   Лимит заявок с IP настраивается правилом Rate Limiting в Cloudflare, не здесь. */

import { handleCmsAuth } from './cms-auth.js';

const MAX_BODY = 10 * 1024;

const FIELDS = {
  phone: 32, channel: 16, name: 80, question: 1000,
  product: 120, text: 300, size: 80, mount: 40,
  type: 120, when: 60, note: 1000, files: 600,
  source: 40, page: 300,
};
const CHANNELS = ['Telegram', 'Viber', 'Звонок'];

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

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

function format(lead) {
  const row = (label, v) => (v ? `${label}: ${esc(v)}` : null);
  const time = new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Minsk', dateStyle: 'short', timeStyle: 'short' });
  return [
    `🆕 <b>Новая заявка</b> · ${esc(lead.source || 'сайт')}`,
    row('📞 Телефон', lead.phone),
    row('💬 Канал', lead.channel),
    row('👤 Имя', lead.name),
    row('❓ Вопрос', lead.question),
    row('Изделие', lead.product),
    row('Текст', lead.text),
    row('Размер', lead.size),
    row('Тип', lead.type),
    row('Срок', lead.when),
    row('Монтаж', lead.mount),
    row('Файлы', lead.files),
    row('Комментарий', lead.note),
    lead.page ? `🔗 ${esc(lead.page)}` : null,
    `🕐 ${time}`,
  ].filter(Boolean).join('\n');
}

async function sendTelegram(lead, env) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chat = env.TELEGRAM_LEADS_CHAT_ID;
  if (!token || !chat) { console.error('lead: TELEGRAM_BOT_TOKEN или TELEGRAM_LEADS_CHAT_ID не заданы'); return false; }
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: format(lead), parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      console.error('lead: Telegram', r.status, d.description); // без токена
    }
    return r.ok;
  } catch (e) { console.error('lead: Telegram недоступен', e.name); return false; }
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== '/api/lead') return json(404, { ok: false });
  if (request.method !== 'POST') return json(405, { ok: false });
  if (!originOk(request, env)) return json(403, { ok: false });
  if (!(request.headers.get('content-type') || '').includes('application/json')) return json(415, { ok: false });

  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY) return json(413, { ok: false });
  let raw; try { raw = JSON.parse(text); } catch { return json(400, { ok: false }); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return json(400, { ok: false });

  // honeypot: бот заполнил скрытое поле — делаем вид, что всё хорошо
  if (raw.website) return json(200, { ok: true });

  const ip = request.headers.get('cf-connecting-ip') || '';
  if (!(await turnstileOk(raw['cf-turnstile-response'], ip, env))) return json(403, { ok: false });

  const lead = normalize(raw);
  const phone = validPhone(lead.phone);
  if (!phone || raw.consent !== true) return json(400, { ok: false });
  lead.phone = phone;
  if (lead.channel && !CHANNELS.includes(lead.channel)) delete lead.channel;

  return (await sendTelegram(lead, env)) ? json(200, { ok: true }) : json(502, { ok: false });
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path === '/api/cms-auth') return handleCmsAuth(request, env);
    try { return await handle(request, env); }
    catch (e) { console.error('lead: ошибка', e.name); return json(500, { ok: false }); }
  },
};
