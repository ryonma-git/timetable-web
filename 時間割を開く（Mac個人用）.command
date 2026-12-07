#!/bin/zsh -l
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || [[ ! -d node_modules/vite ]]; then
  print '時間割アプリの初回セットアップが必要です。Node.jsを用意し、このフォルダで pnpm install --frozen-lockfile を実行してください。'
  read -r '?Enterキーで閉じます。'
  exit 1
fi
exec node scripts/open-personal-timetable.mjs
