/* Приём заявок с сайта и отправка в Telegram-чат лидов (Node, за Caddy).
   Секреты только в env: TELEGRAM_BOT_TOKEN, TELEGRAM_LEADS_CHAT_ID, ALLOWED_ORIGINS (через запятую),
   TURNSTILE_SECRET (необязательно), PORT (по умолчанию 8082). */

import http from 'node:http';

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

async function sendTelegram(lead) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_LEADS_CHAT_ID;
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

const readBody = req => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', c => {
    size += c.length;
    if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

async function handle(req) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/lead') return json(404, { ok: false });
  if (req.method !== 'POST') return json(405, { ok: false });
  if (!originOk(req)) return json(403, { ok: false });
  if (!(req.headers['content-type'] || '').includes('application/json')) return json(415, { ok: false });

  // Caddy ставит реальный IP клиента в X-Forwarded-For (приходим только с 127.0.0.1)
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (rateLimited(ip)) return json(429, { ok: false });

  let text;
  try { text = await readBody(req); } catch (e) { return json(e.code === 413 ? 413 : 400, { ok: false }); }
  let raw; try { raw = JSON.parse(text); } catch { return json(400, { ok: false }); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return json(400, { ok: false });

  // honeypot: бот заполнил скрытое поле — делаем вид, что всё хорошо
  if (raw.website) return json(200, { ok: true });

  if (!(await turnstileOk(raw['cf-turnstile-response'], ip))) return json(403, { ok: false });

  const lead = normalize(raw);
  const phone = validPhone(lead.phone);
  if (!phone || raw.consent !== true) return json(400, { ok: false });
  lead.phone = phone;
  if (lead.channel && !CHANNELS.includes(lead.channel)) delete lead.channel;

  return (await sendTelegram(lead)) ? json(200, { ok: true }) : json(502, { ok: false });
}

http.createServer(async (req, res) => {
  let r;
  try { r = await handle(req); } catch (e) { console.error('lead: ошибка', e.name); r = json(500, { ok: false }); }
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
}).listen(Number(process.env.PORT) || 8082, '127.0.0.1', () => console.log('lead: слушаю', process.env.PORT || 8082));
