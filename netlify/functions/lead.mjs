/* Приём заявок с сайта и отправка в Telegram-чат лидов
   Секреты только в env Netlify: TELEGRAM_BOT_TOKEN, TELEGRAM_LEADS_CHAT_ID,
   TURNSTILE_SECRET (необязательно), ALLOWED_ORIGINS (через запятую, необязательно). */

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
  const env = k => Netlify.env.get(k);
  const list = [env('URL'), env('DEPLOY_PRIME_URL'), ...(env('ALLOWED_ORIGINS') || '').split(',')];
  return list.map(s => (s || '').trim().replace(/\/$/, '')).filter(Boolean);
}

function originOk(req) {
  const src = req.headers.get('origin') || req.headers.get('referer');
  if (!src) return false;
  let o; try { o = new URL(src).origin; } catch { return false; }
  if (Netlify.context?.deploy?.context === 'dev' && /^https?:\/\/localhost(:\d+)?$/.test(o)) return true;
  return allowedOrigins().includes(o);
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
  const secret = Netlify.env.get('TURNSTILE_SECRET');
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
  const token = Netlify.env.get('TELEGRAM_BOT_TOKEN');
  const chat = Netlify.env.get('TELEGRAM_LEADS_CHAT_ID');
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

export default async (req, context) => {
  if (req.method !== 'POST') return json(405, { ok: false });
  if (!originOk(req)) return json(403, { ok: false });
  if (!(req.headers.get('content-type') || '').includes('application/json')) return json(415, { ok: false });

  const text = await req.text();
  if (text.length > MAX_BODY) return json(413, { ok: false });
  let raw; try { raw = JSON.parse(text); } catch { return json(400, { ok: false }); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return json(400, { ok: false });

  // honeypot: бот заполнил скрытое поле — делаем вид, что всё хорошо
  if (raw.website) return json(200, { ok: true });

  if (!(await turnstileOk(raw['cf-turnstile-response'], context?.ip))) return json(403, { ok: false });

  const lead = normalize(raw);
  const phone = validPhone(lead.phone);
  if (!phone || raw.consent !== true) return json(400, { ok: false });
  lead.phone = phone;
  if (lead.channel && !CHANNELS.includes(lead.channel)) delete lead.channel;

  return (await sendTelegram(lead)) ? json(200, { ok: true }) : json(502, { ok: false });
};

export const config = { path: '/api/lead', method: 'POST' };
