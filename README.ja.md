# WinTouchBar

[English](README.md) · **日本語**

## WinTouchBarとは

WinTouchBarは、CORSAIR XENEON EDGE向けのカスタマイズ可能なWindows用タッチバーアプリです。画面の下端にタッチバーを表示し、起動中のアプリの切り替えや音量・メディアの操作などを指先で行えます。時計やCPU・GPUの使用率グラフも並べられるので、作業画面を開いたまま必要な情報を確認できます。

- **作業に合わせたプロファイル**

  ボタンの配置をプロファイルごとに保存できます。ウィンドウのタイトルに合わせてアプリ専用の配置へ切り替えたり、入力欄にフォーカスしたときやテキストを範囲選択したときに専用の配置を表示したりできます。テキスト編集では、コピーや貼り付けなどのショートカットのほか、絵文字や定型文も挿入できます。

- **ゲーム中のモニタリング**

  登録したゲームのウィンドウが前面に来ると緑色の枠が表示されます。ゲームモード中はタッチバーからの入力が無効になります。CPU・GPUの使用率、通信量、FPSなどは表示できます。FPSの表示にはIntel PresentMon Serviceが必要です。

- **自由な配置とプラグイン**

  配置編集画面で機能をタッチバーへドラッグし、対応するボタンの幅をブロック単位で調整できます。ボタンをグループにまとめたり、よく使うアプリやWebサイトを開くボタンを置いたりできます。プラグインでは、ボタン、スライダー、階層メニュー、表示専用タイルを追加できます。以下の開発ガイドでは、同梱のカウンターを使って配置と設定の手順を紹介します。

## ダウンロード

[最新リリース](https://github.com/hadnf/WinTouchBar/releases/latest)の **Assets** から、ファイル名が `_x64-setup.exe` で終わるWindows x64向けインストーラーをダウンロードしてください。インストーラーは未署名です。WebView2 Runtimeが未導入の場合、セットアップにはインターネット接続が必要です。

## 最初のプラグインを配置する

1. [カウンターのサンプル](examples/plugins/counter) を `%APPDATA%\app.wintouchbar.desktop\plugins\counter` にフォルダーごとコピーします。プラグインフォルダーの直下に `manifest.json` を置きます。
2. WinTouchBarを起動します。すでに起動している場合は再起動します。配置エディターの **Example** セクションから **Counter** をタッチバーへドラッグします。
3. レンチから設定を開き、ラベルや増分を変更します。**Apply** を押し、配置エディターで **Done** を押して保存します。
4. タップで加算、長押しでリセットします。幅を1ブロックにすると数値だけが表示されます。

サンプルはアプリにも同梱されています。同じパッケージIDのローカルコピーが有効に読み込まれると、そのコピーが使われます。独立したプラグインを作る場合は `id` を変更してください。

設定画面の **Preview Action** では、設定の下書き、幅、ゲームモードへの切替を試せます。プレビューでは外部通信、文字挿入、共有設定への書き込みが無効です。作者は `touchBar.preview` でプレビュー専用の値を表示できます。パッケージの読み込みエラーはカタログに、実行時のエラーと `touchBar.log()` は開発時のWebViewコンソールに出ます。

## パッケージと配置

パッケージはUTF-8の `manifest.json` と、そこから参照するJS・HTML・SVGで構成します。フォルダーごと配布してください。利用者は `%APPDATA%\app.wintouchbar.desktop\plugins` にパッケージのフォルダーをコピーします。追加や更新はWinTouchBarの起動時に反映されます。

```json
{
  "id": "com.example.counter",
  "name": "Counter Tools",
  "version": "1.0.0",
  "minHostVersion": "0.1.0",
  "actions": [
    {
      "id": "count",
      "name": "Counter",
      "kind": "button",
      "script": "counter.js",
      "icon": "＋",
      "longPress": true,
      "width": { "initial": 2, "min": 1, "max": 4 },
      "defaultSettings": { "increment": 1 },
      "settingsFields": {
        "increment": { "type": "number", "label": "Increment", "min": 1, "max": 100, "step": 1 }
      }
    }
  ]
}
```

- パッケージには `id`、`version`、1〜32件の `actions` が必要です。各アクションには `id`、`name`、`kind` が必要です。IDは80文字以内の英小文字・数字・ピリオド・ハイフンで、先頭は英小文字または数字です。公開後もIDを維持してください。
- `minHostVersion` は任意です。指定する場合は `major.minor.patch` 形式にします。パッケージとアクションの `name` に対して、`names` で `ja` などのロケール別の名前を指定できます。
- `width` は整数で `min ≤ initial ≤ max` にします。既定値は `initial: 2`、`min: 1`、`max: 30` です。グリッドは32列で、両端は本体の折りたたみ操作に使います。実際の幅は `touchBar.layout.span` に入ります。
- `maxInstances` は同一プロファイル内の上限です。省略または `null` なら上限なしです。`allowInGroup: false` でボタングループへの追加を禁止できます。
- `script`、`editor`、`iconFile` はパッケージ内の相対パスです。`icon` は短い文字や絵文字、`iconFile` はSVGです。切り替え用のSVGは `"images": { "on": "icons/on.svg" }` として最大8点を宣言できます。

同じアクションを複数配置すると、それぞれに `instanceId` と設定が割り当てられます。たとえば同じ照明アクションを2つ置いて、片方を机、もう片方を部屋にできます。

## アクションの種類

| `kind` | 宣言と操作 |
| --- | --- |
| `button` | タップで `tap`。`longPress: true` の場合は長押しで `longPress` が発生し、その指離しで `tap` は発生しません。 |
| `slider` | `slider` に `min`、`max`、`step`、`initial` を指定します。タップで展開し、`longPressDrag: true` なら指を置いたまま左右に調整できます。 |
| `menu` | `palette` に初期の階層を指定するか、スクリプトから `setMenu(items)` でセットします。横スクロール、戻る、閉じるは本体が描画します。 |
| `indicator` | 表示専用です。起動時や、許可されたシステム情報の変化に合わせて数値や進捗を更新できます。 |

スライダーでは `change` を表示のプレビューに、`commit` を外部サービスへの送信などの確定処理に使ってください。`change` は描画フレーム単位に間引かれます。確定値は必ず `commit` の `value` から読みます。操作が中断されると `cancel` が通知され、つまみは最後の確定値に戻ります。`setValue(number)` は外部サービスなどの現在値を反映するためのAPIで、操作イベントは発生しません。

### メニューの例

```js
touchBar.on('visible', () => {
  touchBar.setMenu([
    { label: 'Room', items: [
      { id: 'dim', label: 'Dim', icon: '◐' },
      { id: 'bright', label: 'Bright', icon: '☀' },
    ] },
    { id: 'off', label: 'Turn off' },
  ]);
});

touchBar.on('menuSelect', ({ id }) => {
  touchBar.setDisplay({ subtitle: id });
});
```

子階層は `label` と `items`、実行項目は一覧全体で一意の `id` と `label` を持ちます。それぞれに `icon` を付けられます。メニューを開いた時点で更新する場合は `menuOpen` から `setMenu()` を呼べます。`setMenu(items, { title: '質問' })` のように指定すると、最上位の一覧に見出しを表示できます。表示中のメニューを差し替えると最上位に戻ります。設定から初期項目を読み出す場合は `"palette": { "settingsKey": "items" }` とします。

定型文を挿入する項目には `id` の代わりに `insertText` を指定します。`text.insert` の許可が必要です。挿入できるのは最大1,024 UTF-16コード単位の制御文字を含まない1行で、メニューを開いたときと同じ編集可能な入力欄が対象です。メニューの上限は8階層、各階層の一覧は256件、全体で2,048件です。

## JavaScript API

スクリプトは配置ごとに隔離されたWorkerで実行されます。バンドラーを使う場合は、依存をまとめた単一のJSファイルを用意してください。スクリプトの先頭で `touchBar.on(name, handler)` を使ってイベントを登録します。戻り値は購読解除関数です。

| プロパティ | 内容 |
| --- | --- |
| `instanceId`、`locale`、`preview` | 配置ID、アプリのロケール、プレビュー中かどうか |
| `layout.span`、`appearance.scheme` | 実際の幅とWindowsの配色設定に基づく `dark` または `light` |
| `interaction` | `enabled`、`visible`、操作できない理由 `reason`。理由の例は `gameMode`、`covered`、`inactive` |
| `gameMode.active` | 本体が判定した、読み取り専用のゲームモード状態 |
| `settings`、`settingsVersion` | 配置ごとの設定と、保存された設定形式の番号 |
| `state` | Workerの実行中だけ保持する自由なオブジェクト |
| `sharedSettings` | 同じパッケージ内の配置から参照できる、永続化されたJSONオブジェクト |
| `permissions`、`profileId`、`system` | 許可済みの権限、許可がある場合のプロファイルID、システム状態 |

| イベント | ペイロード |
| --- | --- |
| `visible` | 初期スナップショット。ハンドラーを呼ぶ前に各プロパティも初期化されます。 |
| `hidden` | `{ reason }`。実行中のWorkerが停止する前の通知です。終了時の保存処理はこのイベントに依存させないでください。 |
| `tap`、`longPress`、`menuOpen` | なし |
| `change`、`commit` | `{ value }` |
| `cancel` | `{ reason, value? }`。本体が実行環境を停止する場合、理由だけのことがあります。 |
| `menuSelect` | `{ id }` |
| `layoutChanged`、`interactionChanged`、`gameModeChanged`、`appearanceChanged` | 対応するプロパティの最新値 |
| `settingsChanged`、`sharedSettingsChanged`、`permissionsChanged`、`profileChanged`、`systemChanged` | 対応するプロパティの最新値 |

- `setDisplay({ title, subtitle, icon, image, color, value, progress })` は指定した表示項目を更新します。`image` は同梱SVGのID、`color` は `#RRGGBB`、`progress` は0〜1です。ボタン・メニュー・表示専用タイルは進捗や補助テキストも表示できます。スライダーの値は `setValue()` で更新します。
- `setSharedSettings(object)` はパッケージ共有の設定を置き換えます。他の配置で書き換えると `sharedSettingsChanged` で通知されます。配置設定と共有設定はそれぞれ最大32,768 UTF-16コード単位のJSONオブジェクトです。パスワードやアクセストークンはこれらの保存領域に入れないでください。
- `log(message)` はアクションID付きで開発コンソールに出力します。

### ゲームモード

ゲームモードへの切替は本体が管理します。移行時に入力を遮断してメニューやスライダーを閉じ、カーソル位置の復帰を停止します。稼働中のWorkerには `gameModeChanged` などの終了通知を行い、短い猶予の後に破棄します。終了通知からの新しい外部操作は受け付けません。ゲーム中の表示は直近の状態を使い、再開時は新しいWorkerに最新の状態を渡します。

## 設定画面と権限

通常は `defaultSettings` と `settingsFields` を使います。フィールドの `type` は `text`、`number`、`boolean`、`select` です。`number` には `min`、`max`、`step`、`select` には `options: [{ "value": "...", "label": "..." }]` を指定できます。`settingsByLocale` は新規配置の既定値にロケール別の値を重ねます。設定形式を識別するには `settingsVersion` を設定し、必要なら保存済みの設定を読み取る処理で形式の違いを扱ってください。

カスタム画面には `"editor": "settings.html"` を指定します。HTML内のインラインCSSとJavaScriptを使用できます。`touchbar-ready` の後に `touchBar.getSettings()` で現在値を取得し、編集するたびに `touchBar.setSettings(object)` で下書きを更新します。**Apply** と **Done** で保存されます。設定画面で使えるAPIは設定の読み書きと `locale` です。

パッケージの `permissions` に必要な権限を配列で宣言し、ユーザーがレンチの **Plugin permissions** で配置ごとに許可します。

| 権限 | 取得・実行できること |
| --- | --- |
| `profile.read` | 現在のプロファイルID。前面ウィンドウのタイトルやプロセス情報は含みません。 |
| `system.usage` | `system.usage.cpu`、`system.usage.memory` の利用率。取得前は `null` です。 |
| `audio.read` | `system.audio` の `level`（0〜1）と `muted`。取得前は `null` です。 |
| `media.read` | `system.media` の `playing`、`title`、`artist`。 |
| `text.insert` | メニューから、ユーザーが選んだ定型文の挿入。 |
| `network:https://api.example.com` | 指定したHTTPSオリジンへの通信。ポートもオリジンの一部です。 |

通信は `await touchBar.request(url, { method, headers, body })` を使います。戻り値は `{ status, ok, body }` で、`body` は文字列です。メソッドは `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、ヘッダーは `Accept`、`Content-Type`、`Authorization` が使えます。本文は送受信ともに64 KiBまで、タイムアウトは10秒です。リダイレクトやブラウザーの認証情報は使用せず、接続先はWebViewからのCORSリクエストを許可する必要があります。状態の同期に定期取得する場合は、リクエスト完了後に次回の取得を予約してください。操作不可になると保留中の通信を中断します。送信済みの操作は接続先で完了する場合があります。

プラグインSDKからは、ゲームモードの変更、汎用のTauriコマンド、ファイル操作、シェル起動、任意のマウス・キーボード入力を実行できません。

## 同梱サンプル

| ファイル | 確認できる仕様 |
| --- | --- |
| [manifest.json](examples/plugins/counter/manifest.json) | 1パッケージ内の複数アクション、幅、標準設定とカスタム設定 |
| [counter.js](examples/plugins/counter/counter.js) | タップ・長押し、配置ごとの一時状態、幅に応じた表示 |
| [slider.js](examples/plugins/counter/slider.js) | スライダーのプレビュー、確定、中断 |
| [menu.js](examples/plugins/counter/menu.js) | 素数クイズ。開くたびに4択を作り、選んだ数字の次の階層に正誤を表示 |
| [settings.html](examples/plugins/counter/settings.html) | 素数クイズの出題範囲の上限を設定。初期値は100で、8〜10,000の範囲で変更可能 |

## ライセンス

WinTouchBarは[Apache License 2.0](LICENSE)で配布しています。
