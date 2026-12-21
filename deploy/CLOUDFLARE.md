# Деплой на Cloudflare Pages + админка Sveltia CMS

Сайт и API — один Worker `union-media-site` (конфиг в [`wrangler.jsonc`](../wrangler.jsonc)), он собирается из ветки `main` (`npm run build` → `_site`). Админка `/admin/` (Sveltia CMS) пишет коммиты прямо в GitHub `mishtyn/union-media-site`, каждый коммит запускает новую сборку (1–2 минуты до появления на сайте).

## 1. Деплой Worker из git
1. Workers & Pages → `union-media-site` → Settings → Builds: подключён репозиторий `mishtyn/union-media-site`, production branch `main`. Каждый push в `main` деплоит Worker автоматически, `wrangler deploy` вручную не нужен.
2. Build command: `npm run build` (создаёт `_site`, который отдаётся как статика). Переменная `NODE_VERSION=22` (файл `.node-version` в репозитории тоже её задаёт).
3. Pages-проект не используется. Если он где-то остался, его можно удалить, он на сайт не влияет.
4. Custom domains: `union-media.by` добавляется в Worker → Settings → Domains & Routes, когда домен перейдёт на Cloudflare. Редирект `www` → apex делается в Cloudflare: Rules → Redirect Rules, `www.union-media.by/*` → `https://union-media.by/${1}`, 301.

## 2. Вход в админку через Google
Sveltia пишет коммиты в GitHub одним сервисным токеном. Редактор входит почтой Google: Cloudflare Access стоит перед `/admin` и `/api/cms-auth`, воркер [`worker/cms-auth.js`](../worker/cms-auth.js) проверяет JWT и передаёт токен окну админки. Кнопка на экране входа называется «Sign in with GitHub». Окно Google показывает Cloudflare Access.

Админку открывать на том же хосте, что `base_url` в [`admin/config.yml`](../admin/config.yml). Сейчас это `https://union-media.by/admin/`.

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained. Доступ только к `mishtyn/union-media-site`, Contents: Read and write. Задать срок и запомнить дату ротации. Все коммиты из админки идут от владельца этого токена.
2. Cloudflare Zero Trust → Settings → Authentication → добавить Google (OAuth-клиент создаётся в Google Cloud).
3. Access → Applications → Self-hosted. Домены `union-media.by` и `union-media-site.mishtyn.workers.dev` в одном приложении (AUD тогда один), пути `/admin` и `/api/cms-auth`. Политика Allow — те же почты, что в `CMS_EDITORS`. Скопировать AUD tag приложения и имя команды из адреса `https://<имя>.cloudflareaccess.com`.
4. Секреты воркера `union-media-site`. В репозиторий они не попадают, `wrangler deploy` их не стирает:
   ```
   npx wrangler secret put GITHUB_CMS_TOKEN
   npx wrangler secret put CF_ACCESS_TEAM
   npx wrangler secret put CF_ACCESS_AUD
   npx wrangler secret put CMS_EDITORS
   ```
   `CF_ACCESS_TEAM` — имя команды. `CMS_EDITORS` — почты через запятую. Пустой список никого не пускает.
5. `npx wrangler deploy`.

Когда `union-media.by` будет указывать на этот воркер: приложение Access на этот домен, новый AUD в секрет `CF_ACCESS_AUD`, в `admin/config.yml` заменить `base_url` на `https://union-media.by` и закоммитить. Пока домен обслуживает старая VM, окно входа на `union-media.by` до этого воркера не дойдёт.

## 3. Доступ редакторов
- Редактору аккаунт GitHub не нужен. Его почта Google должна быть и в политике Access, и в `CMS_EDITORS`.
- Вход: открыть `/admin/` на хосте из `base_url`, нажать «Sign in with GitHub», войти через Google.
- Токен после входа лежит в браузере редактора и даёт запись только в этот репозиторий. После ротации PAT редакторы входят заново.
- Локально Google не используется: `npm run dev`, в Chrome/Edge выбрать «Work with Local Repository».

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
2. `ALLOWED_ORIGINS` задан в `wrangler.jsonc` (`https://union-media.by`). Хост самого деплоя (включая `*.workers.dev`) разрешён автоматически.
3. Лимит заявок: Security → WAF → Rate limiting rules, путь `/api/lead`, метод POST, например 5 запросов за 10 минут с одного IP. В коде лимита нет (память Worker не общая между экземплярами).
4. Turnstile (по желанию): Turnstile → Add widget для `union-media.by`, site key вписать в `src/_data/site.yml` (`turnstile_site_key`), secret положить как `TURNSTILE_SECRET`.
5. Проверка: отправить форму на сайте, заявка приходит в чат; `npx wrangler tail` показывает ошибки.
6. Макет из формы сохраняется в Workers KV, в чат уходит полная ссылка `https://<домен>/api/file/<id>/<имя>`, а не имя файла. Ссылка и есть доступ к файлу, её не публикуют. Через 30 дней KV удаляет значение, и воркер перестаёт его отдавать. Binding `LEADS` и id namespace уже в `wrangler.jsonc`. Новый аккаунт: `npx wrangler kv namespace create LEADS` и подставить выданный id. Заявка без файла от этого хранилища не зависит.
