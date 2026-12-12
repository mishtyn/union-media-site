#!/usr/bin/env bash
# Деплой кода на VM: rebase на origin/main, зависимости, пересборка, перезапуск сервисов.
set -euo pipefail
cd /srv/unionmedia
set -a; . /etc/unionmedia.env; set +a
export GIT_AUTHOR_NAME="Union Media Admin" GIT_AUTHOR_EMAIL=admin@union-media.by
export GIT_COMMITTER_NAME="Union Media Admin" GIT_COMMITTER_EMAIL=admin@union-media.by
AUTH="Authorization: Basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\n')"
LOCK=.deploy.lock
trap 'rm -f "$LOCK"' EXIT
touch "$LOCK"

sleep 10 # дать publisher дозафиксировать последние правки админки
if [ -n "$(git status --porcelain)" ]; then
  echo "Есть незакоммиченные изменения, повторите деплой через минуту:" >&2
  git status --short >&2
  exit 1
fi

if ! git -c "http.extraHeader=$AUTH" pull --rebase origin main; then
  git rebase --abort
  echo "Конфликт при rebase на origin/main, разберите вручную" >&2
  exit 1
fi

npm ci
npm run build
sudo systemctl restart unionmedia-lead unionmedia-decap unionmedia-eleventy unionmedia-publisher
echo "Готово: $(git rev-parse --short HEAD)"
