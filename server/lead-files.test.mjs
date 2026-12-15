import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileLink, fileHeaders, formatLead, safeName, checkUploads, magicOk, fileFresh, bodyTooBig, readIncoming } from '../worker/lead-files.js';
import worker from '../worker/index.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://127.0.0.1:9';
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const JPG = new Uint8Array([0xff, 0xd8, 0xff]);
const pdfBlob = text => new Blob([PDF, text], { type: 'application/pdf' });
const jpgBlob = text => new Blob([JPG, text], { type: 'image/jpeg' });

/* В Node у Request с FormData нет Content-Length, пока его не проставить.
   Браузер и Cloudflare его присылают, сервер без него тело не читает. */
async function withLength(url, init) {
  const probe = new Request(url, init);
  const buf = Buffer.from(await probe.arrayBuffer());
  const headers = new Headers(probe.headers);
  headers.set('content-length', String(buf.length));
  return new Request(url, { method: 'POST', body: buf, headers });
}

test('в чат уходит полная ссылка на файл, а не короткое имя', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const link = fileLink('https://union-media.by', id, 'Макет.pdf');
  const text = formatLead({ source: 'raschet', phone: '+375291111111', files: link });
  assert.equal(link, `https://union-media.by/api/file/${id}/%D0%9C%D0%B0%D0%BA%D0%B5%D1%82.pdf`);
  assert.ok(text.includes(link));
  assert.equal(text.includes('<a '), false);
  assert.equal(text.includes('Файлы: Макет.pdf'), false);
});

test('имя файла не ломает ссылку и заголовок', () => {
  assert.equal(safeName('../секрет\r\n.pdf'), 'секрет.pdf');
  const headers = fileHeaders('a\r\nX.pdf');
  assert.equal(headers['Content-Disposition'].includes('\n'), false);
  assert.equal(headers['Content-Disposition'].includes('\r'), false);
  assert.equal(fileHeaders('layout.svg')['Content-Type'], 'application/octet-stream');
  assert.match(fileHeaders('layout.svg')['Content-Disposition'], /^attachment;/);
  assert.equal(fileHeaders('layout.pdf')['Content-Type'], 'application/pdf');
  assert.equal(fileHeaders('layout.pdf')['Cross-Origin-Resource-Policy'], 'same-origin');
  assert.equal(fileHeaders('layout.pdf')['X-Frame-Options'], 'DENY');
  assert.equal(checkUploads([{ name: 'x.exe', size: 10 }]).error, 400);
  assert.equal(checkUploads([{ name: 'x.pdf', size: 6 * 1024 * 1024 }]).error, 413);
  assert.equal(checkUploads(Array.from({ length: 7 }, () => ({ name: 'a.pdf', size: 10 }))).error, 413);
  assert.equal(magicOk('a.pdf', Buffer.from('%PDF-1.4\n')), true);
  assert.equal(magicOk('a.pdf', Buffer.from('<html>')), false);
  assert.equal(magicOk('a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0])), true);
  assert.equal(magicOk('a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(magicOk('a.svg', Buffer.from('<svg></svg>')), true);
  assert.equal(fileFresh(Date.now()), true);
  assert.equal(fileFresh(1), false);
  assert.equal(fileFresh(Date.now() + 60 * 60 * 1000), false);
  assert.equal(bodyTooBig(null, 100), true);
  assert.equal(bodyTooBig('10abc', 100), true);
  assert.equal(bodyTooBig('101', 100), true);
  assert.equal(bodyTooBig('100', 100), false);
});

test('без Content-Length тело не читается', async () => {
  let read = false;
  const res = await readIncoming({
    headers: new Headers({ 'content-type': 'multipart/form-data; boundary=x' }),
    formData: async () => { read = true; return new FormData(); },
  }, { maxJson: 100, maxBody: 100 });
  assert.equal(res.error, 413);
  assert.equal(read, false);
});

test('worker сохраняет файл и шлёт полную ссылку', async () => {
  const seen = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const store = new Map();
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_LEADS_CHAT_ID: '1',
    TELEGRAM_API: `http://127.0.0.1:${mock.address().port}`,
    LEADS: {
      async put(id, body, opts) {
        store.set(id, { body: Buffer.from(body), metadata: opts.metadata });
      },
      async getWithMetadata(id) {
        const row = store.get(id);
        return row ? { value: row.body, metadata: row.metadata } : { value: null, metadata: null };
      },
      async delete(id) { store.delete(id); },
    },
  };
  try {
    const fd = new FormData();
    fd.append('lead', JSON.stringify({
      phone: '+375291111111', consent: true, source: 'raschet', files: 'short.pdf',
    }));
    fd.append('file', pdfBlob('layout-bytes'), 'Макет.pdf');
    const res = await worker.fetch(await withLength('https://union-media.by/api/lead', {
      method: 'POST',
      body: fd,
      headers: { Origin: 'https://union-media.by' },
    }), env);
    assert.equal(res.status, 200, await res.clone().text());
    const text = seen[0].text;
    assert.match(text, /https:\/\/union-media\.by\/api\/file\/[0-9a-f-]{36}\/%D0%9C%D0%B0%D0%BA%D0%B5%D1%82\.pdf/);
    assert.equal(text.includes('short.pdf'), false);
    assert.equal(text.includes('<a '), false);
    const link = text.match(/https:\/\/union-media\.by\/api\/file\/\S+/)[0];
    const file = await worker.fetch(new Request(link), env);
    assert.equal(file.status, 200);
    assert.equal(Buffer.from(await file.arrayBuffer()).subarray(PDF.length).toString(), 'layout-bytes');
    assert.match(file.headers.get('content-disposition'), /%D0%9C%D0%B0%D0%BA%D0%B5%D1%82\.pdf/);
    assert.equal(file.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match([...store.values()][0].metadata.name, /^%[0-9A-F]/i);

    const oldId = '22222222-2222-4222-8222-222222222222';
    store.set(oldId, { body: Buffer.from('%PDF-old'), metadata: { name: 'old.pdf', created: '1' } });
    const old = await worker.fetch(new Request(`https://union-media.by/api/file/${oldId}/old.pdf`), env);
    assert.equal(old.status, 404);
    assert.equal(store.has(oldId), false);

    const plain = await worker.fetch(await withLength('https://union-media.by/api/lead', {
      method: 'POST',
      headers: { Origin: 'https://union-media.by', 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+375291111112', consent: true, files: 'https://evil.example/a.pdf' }),
    }), env);
    assert.equal(plain.status, 200);
    assert.equal(seen.at(-1).text.includes('evil.example'), false);
    assert.equal(seen.at(-1).text.includes('Файлы'), false);
  } finally {
    await new Promise(r => mock.close(r));
  }
});

test('заявка с файлом сохраняет его и шлёт ссылку в Telegram', async () => {
  const seen = [];
  let mode = 'ok';
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()));
      const fail = mode === 'fail';
      res.writeHead(fail ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end(fail ? '{"ok":false,"description":"no"}' : '{"ok":true}');
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  const dir = await mkdtemp(path.join(tmpdir(), 'um-leads-'));
  const child = spawn(process.execPath, ['server/lead.mjs'], {
    cwd: path.dirname(root),
    env: {
      ...process.env,
      PORT: '0',
      LEAD_FILES_DIR: dir,
      PUBLIC_ORIGIN: '',
      TELEGRAM_API: `http://127.0.0.1:${mockPort}`,
      TELEGRAM_BOT_TOKEN: 'test-token',
      TELEGRAM_LEADS_CHAT_ID: '1',
      ALLOWED_ORIGINS: ORIGIN,
      TURNSTILE_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const leadPort = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => { settled = true; reject(new Error('сервер не поднялся\n' + log)); }, 5000);
    const take = buf => {
      log += buf;
      const m = log.match(/lead: слушаю (\d+)/);
      if (m && !settled) { settled = true; clearTimeout(timer); resolve(m[1]); }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('exit', code => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('exit ' + code + '\n' + log)); } });
  });
  const leadUrl = `http://127.0.0.1:${leadPort}/api/lead`;
  const post = (body, headers, ip) => fetch(leadUrl, {
    method: 'POST',
    body,
    headers: { Origin: ORIGIN, 'X-Forwarded-For': ip, ...headers },
  });

  try {
    const fd = new FormData();
    fd.append('lead', JSON.stringify({
      phone: '+375291111111', consent: true, source: 'raschet', channel: 'Telegram', files: 'short.pdf',
    }));
    fd.append('file', pdfBlob('layout-bytes'), 'Макет.pdf');
    fd.append('file', jpgBlob('photo-bytes'), 'fasad.jpg');
    const ok = await post(fd, {}, '203.0.113.10');
    if (ok.status !== 200) throw new Error(`${ok.status} ${await ok.text()}\nSEEN ${seen.length}\n${log}`);
    const text = seen.at(-1).text;
    assert.match(text, new RegExp(`http://127\\.0\\.0\\.1:${leadPort}/api/file/[0-9a-f-]{36}/%D0%9C%D0%B0%D0%BA%D0%B5%D1%82\\.pdf`));
    assert.match(text, new RegExp(`http://127\\.0\\.0\\.1:${leadPort}/api/file/[0-9a-f-]{36}/fasad\\.jpg`));
    assert.equal(text.includes('short.pdf'), false);
    assert.equal(text.includes('<a '), false);
    const links = [...text.matchAll(/https?:\/\/\S+/g)].map(m => m[0]);
    const pdf = await fetch(links[0]);
    const jpg = await fetch(links[1]);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(PDF.length).toString(), 'layout-bytes');
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdf.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(pdf.headers.get('content-disposition'), /filename\*=UTF-8''%D0%9C%D0%B0%D0%BA%D0%B5%D1%82\.pdf/);
    assert.equal(jpg.status, 200);
    assert.equal(Buffer.from(await jpg.arrayBuffer()).subarray(JPG.length).toString(), 'photo-bytes');
    assert.equal(jpg.headers.get('content-type'), 'image/jpeg');

    mode = 'fail';
    const fd2 = new FormData();
    fd2.append('lead', JSON.stringify({ phone: '+375291111112', consent: true }));
    fd2.append('file', pdfBlob('gone'), 'gone.pdf');
    const failed = await post(fd2, {}, '203.0.113.11');
    assert.equal(failed.status, 502);
    const gone = [...seen.at(-1).text.matchAll(/https?:\/\/\S+/g)][0][0];
    assert.equal((await fetch(gone)).status, 404);

    mode = 'ok';
    const plain = await post(JSON.stringify({
      phone: '+375291111113', consent: true, source: 'kontakty', channel: 'Звонок',
    }), { 'Content-Type': 'application/json' }, '203.0.113.12');
    assert.equal(plain.status, 200);
    assert.equal(seen.at(-1).text.includes('Файлы'), false);
    assert.match(seen.at(-1).text, /Звонок/);

    const before = seen.length;
    const bad = new FormData();
    bad.append('lead', JSON.stringify({ phone: '+375291111114', consent: true }));
    bad.append('file', new Blob(['x']), 'virus.exe');
    const rejected = await post(bad, {}, '203.0.113.13');
    assert.equal(rejected.status, 400);
    assert.equal(seen.length, before);

    const spoof = await post(JSON.stringify({
      phone: '+375291111140', consent: true, files: 'https://evil.example/secret.pdf',
    }), { 'Content-Type': 'application/json' }, '203.0.113.40');
    assert.equal(spoof.status, 200);
    assert.equal(seen.at(-1).text.includes('evil.example'), false);
    assert.equal(seen.at(-1).text.includes('Файлы'), false);

    const htmlPdf = new FormData();
    htmlPdf.append('lead', JSON.stringify({ phone: '+375291111141', consent: true }));
    htmlPdf.append('file', new Blob(['<html><script>1</script></html>'], { type: 'application/pdf' }), 'x.pdf');
    const beforeMagic = seen.length;
    const magicRejected = await post(htmlPdf, {}, '203.0.113.41');
    assert.equal(magicRejected.status, 400);
    assert.equal(seen.length, beforeMagic);

    const many = new FormData();
    many.append('lead', JSON.stringify({ phone: '+375291111142', consent: true }));
    for (let i = 0; i < 7; i++) many.append('file', pdfBlob('x'), `f${i}.pdf`);
    const tooMany = await post(many, {}, '203.0.113.42');
    assert.equal(tooMany.status, 413);
    assert.equal(seen.length, beforeMagic);

    const fdHost = new FormData();
    fdHost.append('lead', JSON.stringify({ phone: '+375291111143', consent: true, source: 'raschet' }));
    fdHost.append('file', pdfBlob('host-bytes'), 'host.pdf');
    const hostRes = await post(fdHost, { 'X-Forwarded-Host': 'evil.example' }, '203.0.113.43');
    assert.equal(hostRes.status, 200, await hostRes.clone().text());
    assert.equal(seen.at(-1).text.includes('evil.example'), false);
    assert.match(seen.at(-1).text, new RegExp(`http://127\\.0\\.0\\.1:${leadPort}/api/file/`));

    const staleId = '33333333-3333-4333-8333-333333333333';
    const stale = path.join(dir, staleId);
    await mkdir(stale, { recursive: true });
    await writeFile(path.join(stale, 'meta.json'), JSON.stringify({ name: 'old.pdf', created: 1 }));
    await writeFile(path.join(stale, 'bin'), Buffer.from('%PDF-old'));
    const fdSweep = new FormData();
    fdSweep.append('lead', JSON.stringify({ phone: '+375291111144', consent: true }));
    fdSweep.append('file', pdfBlob('sweep'), 'sweep.pdf');
    const swept = await post(fdSweep, {}, '203.0.113.44');
    assert.equal(swept.status, 200);
    await assert.rejects(access(stale));

    const freshId = [...seen.at(-1).text.matchAll(/\/api\/file\/([0-9a-f-]{36})\//g)][0][1];
    const metaPath = path.join(dir, freshId, 'meta.json');
    const meta = JSON.parse(await readFile(metaPath, 'utf8'));
    meta.created = 1;
    await writeFile(metaPath, JSON.stringify(meta));
    const expiredLink = [...seen.at(-1).text.matchAll(/https?:\/\/\S+/g)][0][0];
    assert.equal((await fetch(expiredLink)).status, 404);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => child.on('exit', r));
    await new Promise(r => mock.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
