# 時間割管理の Google OAuth 審査手順

対象は Vercel で配布する「時間割管理（Timetable Manager）」と、Google Cloud プロジェクト `timetable-manager-495800` です。公開ステータスは「本番環境」です。通常の端末間同期には Google ログインだけを使えます。一般の利用者が Google カレンダーへ直接書き出すときの「未確認のアプリ」警告と累計100人の上限を解消するには、運営者がブランドを確認・公開した後、カレンダーの機密権限の審査を受けます。[Googleの公開状態とユーザー上限](https://support.google.com/cloud/answer/15549945?hl=ja)

## 1. 公開サイトの所有権を確認する

1. Google Cloud プロジェクトのオーナーまたは編集者の Google アカウントで Search Console を開きます。「プロパティを追加」で「URL プレフィックス」を選び、`https://ryonma-timetable.vercel.app/` を入力します。すでにこのアカウントで所有権を確認済みなら次に進みます。[Search Console](https://search.google.com/search-console/welcome)
2. 「HTML タグ」を選んで表示されるメタタグをコピーし、アプリの `client/index.html` の `<head>` 内に追加して Vercel 本番に反映します。公開サイトのトップページのソースに同じタグがあることを確かめ、Search Console の「確認」を押します。所有権の定期確認に備え、タグを以後の配布にも含めます。[Googleの所有権確認手順](https://support.google.com/webmasters/answer/9008080?hl=ja)
3. ブランディングの「承認済みドメイン」と、各 OAuth クライアントの「承認済みの JavaScript 生成元」「承認済みのリダイレクト URI」を照合します。Vercel 版の戻り先は `https://ryonma-timetable.vercel.app/api/account/callback` です。前回の設定には Manus、GitHub Pages、自宅サーバーのドメインもあります。どの稼働版で使い、誰が所有権を証明できるかを、登録を変更する前に確認します。[このプロジェクトのクライアント](https://console.cloud.google.com/auth/clients?project=timetable-manager-495800)・[Googleのドメイン要件](https://developers.google.com/identity/verification/authentication-policy-compliance#only-use-domains-you-own)

Search Console での確認と、Google OAuth のブランド確認は別の手続きです。共有ホストのドメインがブランド確認で指摘されたら、まず対象の登録 URL を特定します。現役の旧版で必要なドメインの所有権を証明できない場合は、旧版の移行、または所有権を確認できるドメインだけを使う新しい本番用 OAuth プロジェクトを検討します。プロジェクトを分けると、新しい OAuth アプリで再同意が必要になり、従来の Drive のアプリ専用領域をそのまま参照できないため、先に旧版で時間割ファイルの書き出しと復元を試します。[Googleのホームページ要件](https://support.google.com/cloud/answer/13807376)

## 2. ブランドを確認して公開する

1. 「ブランディング」を開き、アプリ名 `Timetable Manager`、サポートメール、開発者の連絡先を確認します。登録してある3ページをログインしていないブラウザーで開き、アプリ案内からプライバシーポリシーへ進めることを確かめます。[このプロジェクトのブランディング](https://console.cloud.google.com/auth/branding?project=timetable-manager-495800)・[アプリ案内](https://ryonma-timetable.vercel.app/about.html)・[プライバシーポリシー](https://ryonma-timetable.vercel.app/privacy.html)・[利用規約](https://ryonma-timetable.vercel.app/terms.html)
2. プライバシーポリシーの説明と実際の運用を確認します。Google 由来の情報の用途、保存先、第三者との共有、削除依頼の窓口、Google の Limited Use 要件への対応が確認点です。AI 機能については、利用者が読み取り用に選ぶ資料と Workspace API で取得する情報の扱いを区別し、汎用モデルの開発・改善・訓練に関する記載も実際の運用に合わせます。[Googleのプライバシーポリシーの確認項目](https://support.google.com/cloud/answer/13806988?hl=en)
3. 「ブランディングを確認」を押します。指摘があれば該当する箇所を修正して再確認します。「公開準備完了」になったら **7日以内に「ブランディングを公開」** を押します。その後、検証センターからデータアクセスの申請に進めます。[Googleのブランド確認手順](https://developers.google.com/identity/verification/authentication-verification)

## 3. カレンダー権限の理由を用意する

「データアクセス」に登録した内容と、実際に公開中の各クライアントが要求する権限を照合します。下表の `drive.` と `calendar.` で始まる権限には `https://www.googleapis.com/auth/` が付きます。[このプロジェクトのデータアクセス](https://console.cloud.google.com/auth/scopes?project=timetable-manager-495800)

| 利用者の操作 | 現行 Vercel 版で要求する権限 | 用途 |
| --- | --- | --- |
| Google ログインと時間割の端末間同期 | `openid`、`email` | 本人を判別し、自分の時間割を同期する。 |
| 任意の Google ドライブへのバックアップ | `drive.file` | マイドライブにこのアプリのバックアップを保存・復元する。非機密の権限。 |
| 旧版のバックアップを探す | `drive.file`、`drive.appdata` | 追加同意の後、旧版が使っていたアプリ専用領域の控えも一覧に表示する。どちらも非機密の権限。 |
| カレンダーへの直接書き出し | `calendar.calendarlist.readonly`、`calendar.events` | 書き込み可能な保存先を選び、そこで予定の追加・更新・削除を行う。今回の設定で機密権限として審査を受けるのは `calendar.events`。 |

旧版向けに登録済みの `calendar.readonly` は、現在の Vercel 版では新たに要求しません。旧版で付与済みの権限を受け付ける処理と、旧版が今も新しい利用者に許可を求めているかは分けて確認します。稼働中の旧版が要求していれば、その旧版の用途も申請対象です。すべての配布先で要求を終了できた段階で、不要になった登録を整理します。[Googleのデータアクセス設定](https://support.google.com/cloud/answer/15549135?hl=en)・[Driveの権限分類](https://developers.google.com/workspace/drive/api/guides/api-specific-auth?hl=ja)

**`calendar.events` の申請用英文例**

> Teachers export selected lessons to an existing Google calendar they choose, including shared calendars where they have write access. Timetable Manager looks up previously exported events to update them without creating duplicates. Teachers can also confirm deletion of exported events, or explicitly choose to delete all events in a selected date range. Read-only access cannot write these changes. The owned-calendar and app-created-calendar scopes would exclude existing shared calendars that teachers are authorized to edit.

`calendar.calendarlist.readonly` の用途は、書き出し先の選択欄に、利用者が書き込めるカレンダーの名前を表示することです。コードでは CalendarList API を `minAccessRole=writer` で呼びます。この一覧の表示に、すべての予定を読む `calendar.readonly` は不要です。[Calendar API の権限一覧](https://developers.google.com/workspace/calendar/api/auth?hl=ja)

## 4. デモ動画を撮って申請する

1. 架空の時間割と、架空の予定だけを置いた検証用 Google カレンダーを用意します。通常ログインと追加同意の両方が映るよう、まだこのアプリを許可していない検証用アカウントを使います。
2. Google のログインと同意画面の言語を英語にして録画します。本番アプリでログインし、カレンダー書き出しを選び、カレンダー利用の追加同意までを続けて映します。**同意画面のアプリ名と、アドレスバーの OAuth クライアント ID** を読める状態にします。パスワードや認証コードを入力する場面は録画から外します。
3. アプリで検証用カレンダーを選び、授業を1件書き出します。Google カレンダーに追加された予定を開き、アプリから同じ授業を更新できることと、削除の確認・結果を示します。共有カレンダーへの書き出しを申請理由に含める場合は、検証用に共有したカレンダーで撮ると理由と映像が一致します。
4. 動画を YouTube に**限定公開**し、検証センターの「Prepare for verification」から、権限の理由・動画 URL・関連する公開ページを入力して送信します。送信後は検証センターのステータスと、登録したサポート・開発者メールに届く追加質問を確認します。[このプロジェクトの検証センター](https://console.cloud.google.com/auth/verification?project=timetable-manager-495800)・[Googleの動画・審査要件](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
