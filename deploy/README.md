# Деплой на VM (устарело)

> Админка теперь Sveltia CMS на Cloudflare Pages, см. [CLOUDFLARE.md](CLOUDFLARE.md). Ниже старая схема с Decap и decap-server, актуальна только для `/api/lead`.

Одна VM (Debian/Ubuntu), Caddy + 4 systemd-сервиса. Схема: `/` статика из `_site`, `/admin` и `/api/v1` под basic auth (Decap + decap-server), `/api/lead` и `/api/file` Node-сервер заявок в Telegram. Прикреплённые макеты лежат в `data/lead-files` (каталог в `.gitignore`, не внутри `_site`). Ссылка на макет работает 30 дней.

## Первичная настройка
1. DNS `union-media.by` и `www` на IP VM, открыть 80/443.
2. Поставить Node 22, Caddy, git. `useradd -m unionmedia`.
3. `git clone https://github.com/<owner>/<repo>.git /srv/unionmedia && chown -R unionmedia /srv/unionmedia`, затем `sudo -u unionmedia npm ci && npm run build`.
4. `cp deploy/.env.example /etc/unionmedia.env`, заполнить, `chown root:unionmedia`, `chmod 640` (деплой-скрипт читает токен из этого файла). `GITHUB_TOKEN`: fine-grained PAT на один репозиторий (Contents RW). Для push настроить `git remote` на HTTPS (токен подставляет publisher).
5. Рабочая копия на VM всегда на ветке `main`.
6. `caddy hash-password`, вставить хэш в `deploy/Caddyfile`, `cp deploy/Caddyfile /etc/caddy/Caddyfile`, `systemctl reload caddy`.
7. `cp deploy/*.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now unionmedia-{eleventy,decap,lead,publisher}`.
8. Разрешить деплой без пароля: в `/etc/sudoers.d/unionmedia` строка `unionmedia ALL=(root) NOPASSWD: /usr/bin/systemctl restart unionmedia-lead unionmedia-decap unionmedia-eleventy unionmedia-publisher`.

## CI/CD (GitHub Actions, push-модель)
Workflow `.github/workflows/ci.yml`: на каждый push/PR в `main` собирает сайт и проверяет синтаксис `server/*.mjs`. На push в `main`, если менялся не только контент (`src/content`, `src/_data`, `images/uploads`), заходит на VM по SSH и запускает `deploy.sh`.
1. На своей машине: `ssh-keygen -t ed25519 -f deploy_key -N ""`.
2. На VM в `/home/unionmedia/.ssh/authorized_keys` одной строкой: `restrict,command="/srv/unionmedia/deploy/deploy.sh" <содержимое deploy_key.pub>`. Ключ может только запускать деплой.
3. В GitHub, Settings, Secrets and variables, Actions: `DEPLOY_SSH_KEY` (приватный ключ), `DEPLOY_HOST` (адрес VM), `DEPLOY_HOST_KEY` (вывод `ssh-keyscan -t ed25519 <адрес VM>`). Закрытый ключ после этого с машины удалить.
4. Порт 22 на VM должен принимать подключения с GitHub (диапазоны IP меняются, поэтому порт открывают для всех, вход только по ключу, пароли в sshd отключить).

## Как это работает
- Правка в `/admin` пишется decap-server в `src/content`, `src/_data`, `images/uploads`; `eleventy --watch` пересобирает сайт сразу.
- `publisher` через ~5 с коммитит правки прямо в `main` (один коммит на правку), делает `pull --rebase` и push. При конфликте или ошибке пишет алерт и повторяет через 5 минут.
- Код выкатывается автоматически после push в `main` (см. CI/CD выше). Вручную: на VM `sudo -u unionmedia /srv/unionmedia/deploy/deploy.sh`.
- Откат плохой правки: `git revert` (на VM или локально и деплой).

## Локальная разработка
`npm run dev` (сайт). Админка локально: `npm run cms` и `url: http://localhost:8081/api/v1` в `local_backend` (временно).
