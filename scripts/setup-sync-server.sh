#!/bin/bash
# 同期サーバを別のMac（例: ryon-mini-server）へ移すためのセットアップ。
#
# 移行しなくても、このMacで再構築する時にもそのまま使える（冪等）。
# やること:
#   1. ビルド（dist/ が無ければ作る）
#   2. LaunchAgent を作成して常駐登録（ログイン時に自動起動）
#   3. 疎通確認（秘密のトークンは出力しない）
#
# 使い方（移行先のMacで、リポジトリを clone した後に実行）:
#   bash scripts/setup-sync-server.sh
#   bash scripts/setup-sync-server.sh --port 3000
#
# 前提: Node.js と pnpm/npm、Tailscale が入っていること。

set -euo pipefail

PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ $# -ge 2 ] || { echo '--port の値が必要です'; exit 1; }; PORT="$2"; shift 2 ;;
    *) echo "不明な引数: $1"; exit 1 ;;
  esac
done

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.ryon.timetable-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

echo "▶ リポジトリ: $REPO"
command -v python3 >/dev/null || { echo 'python3 が必要です'; exit 1; }
if [ -n "$PORT" ] && ! python3 -c 'import sys; p=sys.argv[1]; sys.exit(0 if p.isdecimal() and 1 <= int(p) <= 65535 else 1)' "$PORT"; then
  echo 'ポートは1〜65535の整数で指定してください'; exit 1
fi

# --- 1. 依存とビルド ---------------------------------------------------------
cd "$REPO"
if [ ! -d node_modules ]; then
  echo "▶ 依存をインストールします…"
  if command -v pnpm >/dev/null; then pnpm install; else npm install; fi
fi
echo "▶ ビルドします…"
npm run build

# --- 2. LaunchAgent 登録 -----------------------------------------------------
SETUP_ARGS=(--plist "$PLIST" --repo "$REPO")
[ -z "$PORT" ] || SETUP_ARGS+=(--port "$PORT")
PORT="$(python3 "$REPO/scripts/update-sync-launchagent.py" "${SETUP_ARGS[@]}")"
echo "▶ ポート: $PORT（既存の環境変数を保全しました）"
echo "▶ LaunchAgent を登録: $PLIST"
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
sleep 3

# --- 3. 疎通確認 -------------------------------------------------------------
echo ""
echo "▶ 疎通確認"
if curl -fsS --max-time 6 "http://localhost:$PORT/api/sync/health" | python3 -c 'import json,sys; value=json.load(sys.stdin); sys.exit(0 if value.get("ok") is True else 1)'; then
  echo ""
else
  echo "  ✗ 応答なし。/tmp/timetable-sync.err を確認してください"; exit 1
fi

HOSTNAME_TS="$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys;print((json.load(sys.stdin).get("Self") or {}).get("DNSName","").rstrip("."))' 2>/dev/null || true)"
SHORT="${HOSTNAME_TS%%.*}"
echo ""
echo "─────────────────────────────────────────────"
echo " セットアップ完了"
echo "─────────────────────────────────────────────"
[ -n "$SHORT" ] && echo " HTTP疎通確認先:  http://$SHORT:$PORT（PWA・Google連携には正式HTTPSアドレスを使用）"
echo " 同期認証: アプリの接続設定で確認してください。トークンはログに表示しません。"
echo ""
echo " 次の手順:"
echo "  1. 正式HTTPSアドレスで iPhone / Mac から開く（HTTPS経路は別途設定）"
echo "  2. 端末共有の設定で、接続先と認証を確認してから同期を有効化"
echo "  3. サーバー移行時は PUBLIC_HOST・Google認証設定・HTTPS経路も引き継ぐ"
echo ""
echo " 運用コマンド:"
echo "  停止: launchctl unload $PLIST"
echo "  開始: launchctl load $PLIST"
echo "  ログ: tail -f /tmp/timetable-sync.log"
echo "─────────────────────────────────────────────"
