/* Файлы заявки: проверка, ссылка для чата лидов и текст сообщения.
   Общее для Worker и server/lead.mjs. В хранилище ничего не пишет. */

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 6;
export const MAX_JSON_BYTES = 10 * 1024;
export const MAX_BODY_BYTES = MAX_FILES * MAX_FILE_BYTES + 1024 * 1024;
export const FILE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const ALLOWED = new Set(['pdf', 'ai', 'cdr', 'eps', 'svg', 'png', 'jpg', 'jpeg']);
/* pdf и фото можно открыть по ссылке. svg и исходники макета только скачиваются:
   svg в браузере выполняется как страница. */
const INLINE = new Set(['pdf', 'png', 'jpg', 'jpeg']);
const TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function isFileId(id) {
  return UUID.test(id || '');
}

/* Имя из браузера: без пути, управляющих символов и кавычек, чтобы его можно было
   и вставить в URL, и отдать в Content-Disposition. */
export function safeName(name) {
  const base = String(name || 'file').split(/[/\\]/).pop().replace(/[\u0000-\u001f]/g, '').trim();
  const clean = base.replace(/[^0-9A-Za-z.\-_ \u0400-\u04FF]/g, '_').replace(/^\.+/, '').slice(0, 80).trim();
  return clean || 'file';
}

export function extOf(name) {
  const base = safeName(name).toLowerCase();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1) : '';
}

export function fileLink(origin, id, name) {
  const root = String(origin || '').replace(/\/$/, '');
  return `${root}/api/file/${id}/${encodeURIComponent(safeName(name))}`;
}

export function fileHeaders(name) {
  const safe = safeName(name);
  const ext = extOf(safe);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const disp = INLINE.has(ext) ? 'inline' : 'attachment';
  return {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Content-Disposition': `${disp}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, no-store',
    'CDN-Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
  };
}

/* Картинку и pdf, которые открываются в браузере, сверяем с сигнатурой.
   Иначе .jpg с чужим содержимым уедет клиенту как изображение. */
export function magicOk(name, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const ext = extOf(name);
  if (ext === 'jpg' || ext === 'jpeg') {
    return u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;
  }
  if (ext === 'png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return sig.every((b, i) => u8[i] === b);
  }
  if (ext === 'pdf') {
    const n = Math.min(u8.length, 1024);
    for (let i = 0; i <= n - 4; i++) {
      if (u8[i] === 0x25 && u8[i + 1] === 0x50 && u8[i + 2] === 0x44 && u8[i + 3] === 0x46) return true;
    }
    return false;
  }
  return ALLOWED.has(ext);
}

/* Нет числа, мусор или слишком большое значение — тело не читаем. */
export function bodyTooBig(contentLength, max) {
  if (contentLength == null || contentLength === '') return true;
  const raw = String(contentLength).trim();
  if (!/^\d+$/.test(raw)) return true;
  return Number(raw) > max;
}

const CLOCK_SKEW_MS = 5 * 60 * 1000;

export function fileFresh(created, now = Date.now()) {
  const t = Number(created);
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= -CLOCK_SKEW_MS && age <= FILE_TTL_MS;
}

export function checkUploads(files) {
  const list = [];
  let total = 0;
  for (const file of files || []) {
    const size = Number(file?.size);
    if (!size || size < 0) continue;
    total += size;
    list.push(file);
  }
  if (!list.length) return { list };
  if (list.length > MAX_FILES || total > MAX_FILES * MAX_FILE_BYTES || list.some(f => Number(f.size) > MAX_FILE_BYTES)) {
    return { error: 413 };
  }
  if (list.some(f => !ALLOWED.has(extOf(f.name)))) return { error: 400 };
  return { list };
}

function isUpload(file) {
  return !!file && typeof file.arrayBuffer === 'function' && typeof file.size === 'number';
}

/* JSON как раньше, либо multipart: поле lead (JSON заявки) и поля file. */
export async function readIncoming(request, limits) {
  const maxJson = limits.maxJson;
  const maxBody = limits.maxBody;
  const ct = request.headers.get('content-type') || '';
  if (ct.includes('multipart/form-data')) {
    if (bodyTooBig(request.headers.get('content-length'), maxBody)) return { error: 413 };
    let form;
    try { form = await request.formData(); }
    catch { return { error: 400 }; }
    const leadRaw = form.get('lead');
    if (typeof leadRaw !== 'string') return { error: 400 };
    if (new TextEncoder().encode(leadRaw).length > maxJson) return { error: 413 };
    let raw;
    try { raw = JSON.parse(leadRaw); }
    catch { return { error: 400 }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 400 };
    const checked = checkUploads(form.getAll('file').filter(isUpload));
    if (checked.error) return { error: checked.error };
    for (const file of checked.list) {
      let head;
      try { head = new Uint8Array(await file.slice(0, 1024).arrayBuffer()); }
      catch { return { error: 400 }; }
      if (!magicOk(file.name, head)) return { error: 400 };
    }
    return { raw, uploads: checked.list };
  }
  if (!ct.includes('application/json')) return { error: 415 };
  if (bodyTooBig(request.headers.get('content-length'), maxJson)) return { error: 413 };
  let text;
  try { text = await request.text(); }
  catch { return { error: 400 }; }
  if (new TextEncoder().encode(text).length > maxJson) return { error: 413 };
  let raw;
  try { raw = JSON.parse(text); }
  catch { return { error: 400 }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 400 };
  return { raw, uploads: [] };
}

function fileLines(v) {
  if (!v) return null;
  const items = String(v).split('\n').map(s => s.trim()).filter(Boolean);
  if (!items.length) return null;
  return ['Файлы:', ...items.map(esc)].join('\n');
}

export function formatLead(lead, now = new Date()) {
  const row = (label, v) => (v ? `${label}: ${esc(v)}` : null);
  const time = now.toLocaleString('ru-RU', { timeZone: 'Europe/Minsk', dateStyle: 'short', timeStyle: 'short' });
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
    fileLines(lead.files),
    row('Комментарий', lead.note),
    lead.page ? `🔗 ${esc(lead.page)}` : null,
    `🕐 ${time}`,
  ].filter(Boolean).join('\n');
}
