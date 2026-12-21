#!/bin/sh
# Добавляет новые видеообзоры: берёт исходники из видео/ (или из папки в аргументе),
# перекодирует в 720p со звуком, делает постер и дописывает заготовку в src/_data/videoReviews.yml.
# Уже добавленные ролики (по имени файла) пропускаются. Запуск: npm run videos [папка]
set -e
cd "$(dirname "$0")/.."
SRC="${1:-видео}"
OUT=images/uploads/video
DATA=src/_data/videoReviews.yml
mkdir -p "$OUT"
added=0
for f in "$SRC"/*; do
  [ -f "$f" ] || continue
  case "$(echo "$f" | tr 'A-Z' 'a-z')" in *.mov|*.mp4|*.m4v) ;; *) continue ;; esac
  b=$(basename "$f")
  n=$(echo "${b%.*}" | tr 'A-Z' 'a-z' | tr '_ ' '--')
  [ -f "$OUT/$n.mp4" ] && continue
  echo "→ $b"
  ffmpeg -v error -y -i "$f" -vf "scale=720:-2,fps=30" -c:v libx264 -crf 26 -preset slow -pix_fmt yuv420p \
    -c:a aac -b:a 96k -movflags +faststart "$OUT/$n.mp4"
  d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/$n.mp4")
  t=$(echo "$d * 0.35" | bc -l)
  ffmpeg -v error -y -ss "$t" -i "$OUT/$n.mp4" -frames:v 1 -vf scale=540:-2 "$OUT/$n.jpg"
  echo "  - { title: \"$n\", caption: \"тип работы\", type: letters, video: \"$n.mp4\", poster: \"$n.jpg\" }" >> "$DATA"
  added=$((added + 1))
done
echo "Добавлено роликов: $added. Допишите title/caption/type в $DATA."
