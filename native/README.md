# 時間割の端末内読み取り

新しいネイティブアプリでは、iPad・iPhone・Mac上でApple Intelligenceを有効にすると、読み取り画面にAppleの利用可否が表示されます。写真の文字と表の行位置はVisionで認識し、Foundation Modelsで時間割、時程表、年間予定、特別時間割の候補に変換します。対応OSは26以降です。[Apple Foundation Models](https://developer.apple.com/documentation/foundationmodels/generating-content-and-performing-tasks-with-foundation-models)・[Visionの文字認識](https://developer.apple.com/documentation/vision/recognizing-text-in-images)

MacではOllamaを起動して端末内にQwenモデルを用意すると、同じ画面からQwenを選べます。インストール済みの画像対応モデルを優先し、文章専用モデルも使用できます。特定モデルの指定は環境変数 `TIMETABLE_QWEN_MODEL` です。例は `qwen3.5:9b` です。Ollamaの接続は127.0.0.1の11434番に固定し、モデルの実体と機能を読み取り直前に照合します。[Ollamaの画像入力](https://docs.ollama.com/capabilities/vision)・[モデルの機能確認](https://docs.ollama.com/api-reference/show-model-details)

## 接続先を選ぶ

Macでは「設定 → 接続先」、iPad・iPhoneでは画面上部の「接続先」でアカウント連携版を選べます。従来版のデータがある場合は、切り替える前に時間割を .timetable ファイルとして保存し、アカウント連携版で開いてください。接続先を従来版に戻すと、同じ端末に残っている以前のデータを開けます。ネイティブの推論は選択したサイトの時間割アプリのメイン画面で使用できます。

通常のブラウザでAppleまたはOllamaのQwenを使う場合は、時間割サーバーを同じMacで起動し、そのlocalhostの画面を開きます。QwenはOllamaが動作するWindows・Linuxのローカルサーバーからも呼び出せます。Appleをサーバーから呼び出す際はFoundation Modelsを含むSwift SDKをインストールしてください。オンラインのサイトを普通のブラウザで開いた場合、自宅や学校の他の端末のモデルは探索しません。

## ネイティブアプリのビルド

このディレクトリのSwiftソースとJSON定義が正本です。既存のネイティブラッパーは `~/Projects/TimetableiOS` と `~/Projects/TimetableMac` にあります。この改修を反映した両プロジェクトでは以下のコピーとビルドで更新できます。2026年6月版のラッパーを最初から更新する場合は、先に `~/Projects` を起点として `patch -p1 < /.../timetable-web/native/wrappers.patch` を1回適用してください。

```sh
# timetable-web に移動して実行
cp native/TimetableApple*.swift ~/Projects/TimetableiOS/Sources/
cp native/*.swift native/TimetablePatch.schema.json ~/Projects/TimetableMac/
(cd ~/Projects/TimetableiOS && xcodegen generate)
(cd ~/Projects/TimetableiOS && xcodebuild -project TimetableiOS.xcodeproj -scheme 時間割管理 -sdk iphoneos -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO build)
(cd ~/Projects/TimetableMac && swiftc main.swift TimetableAppleAI.swift TimetableAppleBridge.swift TimetableQwenAI.swift -framework AppKit -framework WebKit -o /tmp/timetable-mac-check)
```

Macの `build.sh` はアプリの組み立てに加えてApplicationsへのインストールも行います。iPadへのインストールにはXcodeから署名してビルドします。ローカルサーバーとして配布する際は `dist` と同じ階層に `native/TimetableAppleAI.swift` を含めてください。
