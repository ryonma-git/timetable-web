#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if curl -fsS --max-time 2 http://localhost:3000/ | grep -q 'timetable\|時間割'; then
  open http://localhost:3000/
  exit
fi
exec pnpm exec vite --host localhost --port 3000 --strictPort --open
