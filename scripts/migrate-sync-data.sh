#!/bin/bash
# 停止した同期サーバーのデータを別のMacへコピーし、内容を照合する。
# 原本と移行先の既存データは上書きしない。サービス・HTTPS・OAuth設定は別途引継ぐ。
set -euo pipefail

TARGET="${1:-}"
REMOTE_REPO="${2:-~/timetable_app_manus_claude/timetable-web}"
if [[ -z "$TARGET" || "$TARGET" == -* || ! "$TARGET" =~ ^[a-zA-Z0-9_.@-]+$ ]]; then
  echo '使い方: bash scripts/migrate-sync-data.sh <SSHホスト名> [移行先リポジトリ]'; exit 1
fi
REPO="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${SYNC_DATA_DIR:-$REPO/.sync-data}"
LABEL="com.ryon.timetable-sync"
[ -d "$SRC" ] || { echo "同期データがありません: $SRC"; exit 1; }
command -v python3 >/dev/null || { echo 'python3 が必要です'; exit 1; }
if command -v launchctl >/dev/null && launchctl list "$LABEL" >/dev/null 2>&1; then
  echo '移行元の同期サービスを先に停止してください。転送は行っていません。'; exit 1
fi

# 引数をリモートシェルへ渡すときも、パス中の空白等をコマンドとして解釈させない。
remote_run() {
  local command='' argument
  for argument in "$@"; do printf -v command '%s%q ' "$command" "$argument"; done
  ssh "$TARGET" "$command"
}
REMOTE_REPO="$(remote_run python3 -c 'from pathlib import Path; import sys; print(Path(sys.argv[1]).expanduser().resolve())' "$REMOTE_REPO")"
DEST="$REMOTE_REPO/.sync-data"
remote_run python3 -c '
from pathlib import Path
import shutil, subprocess, sys
if Path(sys.argv[1]).exists():
    raise SystemExit("移行先の.sync-dataが既にあります。上書きせず中止しました。先に別の場所へ保全してください。")
if shutil.which("launchctl") and subprocess.run(["launchctl", "list", "com.ryon.timetable-sync"], capture_output=True).returncode == 0:
    raise SystemExit("移行先の同期サービスを先に停止してください。")
' "$DEST"

echo "移行元: $SRC"
echo "移行先: $TARGET:$DEST"
echo '両方のサーバーを停止し、ブラウザで編集しない状態で行います。'
echo '秘密のトークンや時間割の内容は表示しません。'
read -r -p '双方の停止と原本の保全を確認してコピーしますか？ [y/N] ' answer
case "$answer" in [yY]) ;; *) echo '中止しました'; exit 0 ;; esac

BEFORE="$(python3 "$REPO/scripts/sync-data-manifest.py" "$SRC")"
STAGING="$REMOTE_REPO/.sync-data.incoming-$(date +%Y%m%d-%H%M%S)-$$"
remote_run mkdir -m 700 "$STAGING"
echo "検証用コピー先: $TARGET:$STAGING"
# SSHで暗号化転送。既存の移行先には触れない。
tar -C "$SRC" -cf - . | remote_run tar -C "$STAGING" -xf -
AFTER="$(python3 "$REPO/scripts/sync-data-manifest.py" "$SRC")"
COPIED="$(remote_run python3 - "$STAGING" < "$REPO/scripts/sync-data-manifest.py")"
if [ "$BEFORE" != "$AFTER" ] || [ "$BEFORE" != "$COPIED" ]; then
  echo '内容が一致しません。切替を中止しました。原本と検証用コピーは保持されています。'; exit 1
fi
remote_run python3 -c '
from pathlib import Path
import os, sys
if Path(sys.argv[2]).exists():
    raise SystemExit("移行先が作成されたため切替を中止しました。検証用コピーを保持します。")
source = Path(sys.argv[1])
os.chmod(source, 0o700)
for item in source.rglob("*"):
    os.chmod(item, 0o700 if item.is_dir() else 0o600)
os.rename(sys.argv[1], sys.argv[2])
' "$STAGING" "$DEST"
echo 'コピーと内容照合が完了しました。サーバーはまだ起動していません。'
echo '次に移行先の環境変数・正式HTTPSアドレス・Googleのリダイレクト設定を確認してください。'
echo 'setup-sync-server.sh実行後、端末共有で接続先・認証を確認します。'
echo '正式URLを変更するとブラウザの保存領域も変わるため、各端末のデータを別途保全してください。'
echo '旧サーバーを同時に起動しないでください。原本は復旧用に保持してください。'
