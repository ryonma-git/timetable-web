# 同期の運用ガイド（サーバ移行・ユーザー向け提供方針）

## 配布版のアカウント同期（2026-11-19）

元の端末で「端末間で同期」を開き、Googleにログインして「この端末の時間割を同期する」をオンにします。別の端末でも同じアカウントで同期をオンにすると、同じ時間割を開けます。Google ドライブへの手動バックアップは「その他の保存方法」、Google カレンダーへの書き出しは時間割の「Google カレンダー」でそれぞれ許可します。[時間割管理を開く](https://ryonma-timetable.vercel.app)

- 旧配布先やネイティブ版の端末内データを移すときは、元のアプリで最新の `.timetable` を保存し、配布先のブラウザーで読み込んでから同期をオンにします。学校用・個人用の時間割を切り替える端末では、表示中の内容とログイン先を確認してください。
- アカウント同期はGoogleが発行する不変IDごとに時間割を分けます。この端末とサーバーの双方に変更があるときは選択を求めます。同期時のファイルサイズや通信の制限に達したときは、設定画面から端末の時間割をファイルへ書き出せます。
- Googleのアプリ専用領域に置いた従来の控えは、同じGoogleアカウントと既存OAuthアプリで「Google ドライブにバックアップ」を開き、「旧版のバックアップを探す」で追加のアクセスを許可すると、保存済みのバックアップから復元できます。自宅サーバーの従来の時間割は、ファイルとして書き出して移行できます。
- Mac・iOS版のアプリ内WebビューからGoogle連携を使うには、同期画面の「ブラウザー版を開く」を利用します。ブラウザーとアプリの保存領域は別です。以前のCloudflare Workerトークンブローカーの設定は配布版には不要です。

### 運用者向けの設定

1. 従来のDrive控えを読むには同じGoogle Cloud OAuthアプリを使います。Google CloudにWebアプリの承認済みリダイレクトURI `https://ryonma-timetable.vercel.app/api/account/callback` を登録し、Drive API・Calendar APIを有効にします。
2. Vercelの本番環境だけに `ACCOUNT_PUBLIC_ORIGIN`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` と暗号学的乱数から作った `ACCOUNT_SESSION_SECRET`（例 `openssl rand -base64 32`）を設定します。秘密値はリポジトリや `VITE_*` へ置きません。秘密をローテーションすると、利用者は再ログインします。
3. 配布版は専用のNeon PostgreSQLを `TIMETABLE_DATABASE_URL` で選択します。新しいDBの場合は [スキーマ定義](../scripts/account-storage.sql) を適用します。1アカウントの書き込みをトランザクションで順序づけ、確認した版との一致時に保存し、最新30版を保持します。利用者は「端末間で同期」→「同期した時間割の履歴」で選んだ版をファイル保存し、「ファイルを開く」で確認できます。Vercelは有効な永続ストアがあるときにアカウント同期を有効にします。既存Upstashを使う構成も `KV_REST_API_URL` と `KV_REST_API_TOKEN`（または `UPSTASH_REDIS_REST_*`）に対応します。自宅Expressではアカウント用のファイルを `.sync-data/accounts/` に保存できます。
4. 同じサイト上の `/api/account/status` で `configured` と `syncAvailable` を確認します。短期のGoogleアクセストークンはブラウザーのメモリだけで使用し、更新用トークンはサーバーだけが復号できるHttpOnly Cookieに入れます。端末のログアウトはそのCookieを削除します。Googleアカウントの接続そのものを取り消す場合はGoogle側でアプリの権限を解除します。


## 自宅サーバーを使っている場合

> 自宅サーバーの共有トークンは一人が自分の端末で使うためのものです。同じトークンを使う端末は同じ時間割にアクセスできます。
>
> 本番ではトークンの自動取得APIを無効化しました。既存の設定済みトークンはそのまま利用できます。新しい端末には、サーバー管理者が `SYNC_TOKEN` または同期データフォルダーの `token.txt` を安全に確認して設定します。開発時の自動取得は `NODE_ENV=development`、`SYNC_ALLOW_LOCAL_BOOTSTRAP=1`、直接localhost接続の場合のみ有効です。トークンをログや共有資料へ掲載しないでください。

## 1. Mac上に置く構成
```
iPhone (PWA) ──Tailscale──▶ ryon-book-m5pro:3000
                              express（LaunchAgentで常駐）
                              └ .sync-data/（スナップショット＋版履歴＋トークン）
```
- Macがスリープ／電源オフの間は同期できない（閲覧はPWAキャッシュで可）。
- 常時稼働させたくなったら → 下の「2. mini-serverへの移行」。

## 2. mini-server への移行（下準備だけ済み・実行はいつでも）
移行は**2コマンド**でできるようにしてある。まだ実行しなくてよい。

### 手順
```bash
# ① 同期データ（スナップショット＋トークン）を移行先へコピー
#    トークンごと持っていくので iPhone 側の再設定が不要
bash scripts/migrate-sync-data.sh ryon-mini-server

# ② 移行先のMacで、サーバをセットアップ（ビルド＋常駐登録＋疎通確認）
ssh ryon-mini-server
cd ~/timetable_app_manus_claude/timetable-web   # 事前に git clone しておく
bash scripts/setup-sync-server.sh
```

### 移行後
```bash
# このMacの同期サーバを止める
launchctl unload ~/Library/LaunchAgents/com.ryon.timetable-sync.plist
```
アプリの「スマホ連動」→ サーバURLを `http://ryon-mini-server:3000` に変更（トークンは同じ）。

### 事前に必要なこと（移行先で一度だけ）
- Node.js と pnpm（または npm）
- Tailscale にログイン済み（同じ tailnet）
- SSH 有効化：システム設定 → 一般 → 共有 → **リモートログイン** をON
- リポジトリを clone

## 3. 自宅サーバーの運用コマンド
```bash
# 状態
launchctl list | grep timetable-sync
curl http://ryon-book-m5pro:3000/api/sync/health

# ログ（どの端末がいつ同期したか）
grep '\[sync\]' /tmp/timetable-sync.log | tail -20

# 停止 / 開始
launchctl unload ~/Library/LaunchAgents/com.ryon.timetable-sync.plist
launchctl load   ~/Library/LaunchAgents/com.ryon.timetable-sync.plist

# コード更新の反映
npm run build && launchctl kickstart -k gui/$(id -u)/com.ryon.timetable-sync
```
