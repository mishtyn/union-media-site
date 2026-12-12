/* Следит за контентом, который пишет админка, и коммитит правки прямо в main (rebase на origin/main, push).
   Сайт при этом обновляется сразу (eleventy --watch), publisher нужен для истории и бэкапа в GitHub.
   Env: GITHUB_TOKEN (fine-grained PAT: Contents RW), REPO_DIR (по умолчанию cwd), BASE_BRANCH (main),
   TELEGRAM_BOT_TOKEN + TELEGRAM_ADMIN_CHAT_ID (необязательно, алерты). */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { watch, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const run = promisify(execFile);
const REPO_DIR = path.resolve(process.env.REPO_DIR || process.cwd());
const BASE = process.env.BASE_BRANCH || 'main';
const TOKEN = process.env.GITHUB_TOKEN;
const WATCHED = ['src/content', 'src/_data', 'images/uploads'];
const LOCK = path.join(REPO_DIR, '.deploy.lock');
const DEBOUNCE = 5000;
const RETRY = 5 * 60 * 1000;
const IDENT = ['-c', 'user.name=Union Media Admin', '-c', 'user.email=admin@union-media.by'];

const git = (...args) => run('git', args, { cwd: REPO_DIR }).then(r => r.stdout.trim());
const authArgs = TOKEN
  ? ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`]
  : [];

async function notify(text) {
  console.error('publisher:', text);
  const t = process.env.TELEGRAM_BOT_TOKEN, c = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!t || !c) return;
  await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: c, text: `publisher: ${text}` }), signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

async function commitChanges() {
  const dirty = await git('status', '--porcelain', '--', ...WATCHED);
  if (!dirty) return;
  await git('add', '-A', '--', ...WATCHED);
  const files = (await git('diff', '--cached', '--name-only')).split('\n').filter(Boolean);
  if (!files.length) return;
  const msg = `admin: ${files.length === 1 ? files[0] : `${files.length} файлов`}`;
  await git(...IDENT, 'commit', '-m', msg, '-m', files.join('\n'));
}

async function sync() {
  if (!TOKEN) { console.error('publisher: GITHUB_TOKEN не задан, правки только в локальных коммитах'); return; }
  try {
    await git(...authArgs, ...IDENT, 'pull', '--rebase', 'origin', BASE);
  } catch (e) {
    await git('rebase', '--abort').catch(() => {});
    throw new Error(`конфликт при rebase на origin/${BASE}, нужно разобрать вручную`);
  }
  await git(...authArgs, 'push', 'origin', `HEAD:${BASE}`);
}

let needSync = true, running = false, again = false, timer;
function schedule(ms = DEBOUNCE) { clearTimeout(timer); timer = setTimeout(tick, ms); }

async function tick() {
  if (running) { again = true; return; }
  running = true;
  try {
    if (existsSync(LOCK)) { schedule(30000); return; }
    if ((await git('rev-parse', '--abbrev-ref', 'HEAD')) !== BASE) throw new Error(`рабочая копия не на ${BASE}`);
    const before = await git('rev-parse', 'HEAD');
    await commitChanges();
    if ((await git('rev-parse', 'HEAD')) !== before) needSync = true;
    if (needSync) { await sync(); needSync = false; }
  } catch (e) {
    needSync = true;
    await notify(`ошибка: ${e.message.split('\n')[0]}`);
    schedule(RETRY);
  } finally {
    running = false;
    if (again) { again = false; schedule(); }
  }
}

for (const p of WATCHED) {
  const dir = path.join(REPO_DIR, p);
  mkdirSync(dir, { recursive: true });
  watch(dir, { recursive: true }, () => schedule());
}
console.log('publisher: слежу за', WATCHED.join(', '));
schedule();
