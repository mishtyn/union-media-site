#!/bin/sh
# Заливает видео и постеры из images/uploads/video/ в Cloudflare R2 (бакет unionmedia-video).
# Нужен вход: npx wrangler login. Запуск: npm run videos:upload
# Уже загруженные файлы перезаписываются, кеш на год: файлы не меняются, при замене давайте новое имя.
set -e
cd "$(dirname "$0")/.."
export WRANGLER_HIDE_BANNER=true
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-ae65a10edabc8126f7d315e5b81c624a}"
BUCKET=unionmedia-video
for f in images/uploads/video/*.mp4 images/uploads/video/*.jpg; do
  [ -f "$f" ] || continue
  b=$(basename "$f")
  case "$b" in *.mp4) ct=video/mp4 ;; *) ct=image/jpeg ;; esac
  echo "↑ $b"
  npx wrangler r2 object put "$BUCKET/$b" --file "$f" --content-type "$ct" \
    --cache-control "public, max-age=31536000, immutable" --remote >/dev/null
done
echo "Готово."
