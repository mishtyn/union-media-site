# Деплой на Cloudflare Pages + админка Sveltia CMS

Сайт собирается Pages из ветки `main` (`npm run build` → `_site`). Админка `/admin/` (Sveltia CMS) пишет коммиты прямо в GitHub `mishtyn/union-media-site`, каждый коммит запускает новую сборку (1–2 минуты до появления на сайте).

## 1. Cloudflare Pages
1. Workers & Pages → Create → Pages → Connect to Git → `mishtyn/union-media-site`.
2. Production branch: `main`. Build command: `npm run build`. Output directory: `_site`.
3. Переменная окружения `NODE_VERSION=22` (файл `.node-version` в репозитории тоже её задаёт).
4. Custom domains: `union-media.by`. Редирект `www` → apex делается не в `_redirects` (он не умеет по хосту), а в Cloudflare: Rules → Redirect Rules, `www.union-media.by/*` → `https://union-media.by/${1}`, 301.

## 2. OAuth-прокси для входа через GitHub (Worker)
Sveltia не может сам обменять GitHub-код на токен, нужен маленький Worker: https://github.com/sveltia/sveltia-cms-auth
1. Задеплоить Worker (кнопка Deploy to Cloudflare из README проекта или `wrangler deploy`). Запомнить его URL, например `https://sveltia-cms-auth.<аккаунт>.workers.dev`.
2. В настройках Worker добавить переменную `ALLOWED_DOMAINS=union-media.by`.
3. GitHub → Settings → Developer settings → OAuth Apps → New:
   - Homepage URL: `https://union-media.by`
   - Authorization callback URL: `https://<URL Worker>/callback`
4. Client ID и сгенерированный Client Secret добавить в Worker как переменные `GITHUB_CLIENT_ID` и `GITHUB_CLIENT_SECRET` (Secret — именно как secret). В репозиторий они не попадают.
5. В `admin/config.yml` заменить `base_url: https://ЗАМЕНИТЬ.workers.dev` на URL Worker, закоммитить.

## 3. Доступ редакторов
- Каждый редактор: аккаунт GitHub + права Write на репозиторий (Settings → Collaborators).
- Вход: `https://union-media.by/admin/` → «Sign in with GitHub».
- Без Worker можно войти по personal access token (fine-grained, Contents: Read and write на один репозиторий).
- По желанию закрыть `/admin/*` через Cloudflare Access (Zero Trust) как второй барьер вместо прежнего basic auth в Caddy.

## 4. Проверка
- Локально: `npm run dev`, открыть `http://localhost:8080/admin/`, в Chrome/Edge выбрать «Work with Local Repository» и указать папку проекта.
- На проде: изменить поле в «Контакты и общие данные», сохранить → появился коммит в `main` → Pages пересобрал → изменение видно на сайте.
- Открыть любую услугу с вложенными полями (например «Объёмные буквы»), сохранить без изменений и убедиться по `git diff`, что вложенные списки не пропали.

## Заявки с сайта (`/api/lead`)
Обрабатывает Worker `worker/index.js` (порт `server/lead.mjs`): `wrangler.jsonc` запускает его только для `/api/*`, остальное раздаётся как статика.
1. Секреты (в каталоге проекта, имя Worker берётся из `wrangler.jsonc`):
   ```
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_LEADS_CHAT_ID
   npx wrangler secret put TURNSTILE_SECRET   # только если включаете капчу
   ```
   Значения Telegram взять из `/etc/unionmedia.env` на VM. Либо добавить в Cloudflare: проект → Settings → Variables and Secrets (тип Secret).
2. `ALLOWED_ORIGINS` задан в `wrangler.jsonc` (`https://union-media.by`). Для проверки на `*.workers.dev` добавьте этот адрес через запятую и верните обратно.
3. Лимит заявок: Security → WAF → Rate limiting rules, путь `/api/lead`, метод POST, например 5 запросов за 10 минут с одного IP. В коде лимита нет (память Worker не общая между экземплярами).
4. Turnstile (по желанию): Turnstile → Add widget для `union-media.by`, site key вписать в `src/_data/site.yml` (`turnstile_site_key`), secret положить как `TURNSTILE_SECRET`.
5. Проверка: отправить форму на сайте, заявка приходит в чат; `npx wrangler tail` показывает ошибки.
