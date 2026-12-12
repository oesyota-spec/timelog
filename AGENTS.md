# AGENTS.md — このリポジトリで作業する AI（Cursor / Claude Code）へ

## 持ち主について
- 持ち主は IT の深い知見がない。説明・コミットメッセージ・画面の文言は、すべて**やさしい日本語**で書く。
- 作業の前に、何をするかを 1〜2 文で伝えてから進める。

## 構成
- 画面：`index.html` + `style.css` + `app.js`（GitHub Pages で公開。ビルドなしの素の JS）
- 中身のルール：`core.js`（**画面と GAS の両方で同じファイルを使う**）
- 保存の窓口：`api.js` + `appsscript.json`（Google Apps Script。clasp で push。`.claspignore` で 3 ファイルだけ送る）
- 保存先：Google スプレッドシート（「記録」シート＝1 行 1 記録、「設定」シート＝カテゴリの JSON）
- ロック画面ウィジェット：`widget/lockscreen-widget.js`（Scriptable 用）

## 守ること
1. `core.js` には、ブラウザ（`document`, `localStorage`, `fetch`）にも GAS（`SpreadsheetApp` など）にも依存するコードを書かない。トップレベルは `var` と `function` だけにする（GAS で読み込むため）。
2. データの形を変えない（変えるなら `cleanEntry` / `cleanSettings` と api.js の読み書き、バックアップの読み込みを一緒に直す）。
   - 記録：`{id, cat, name, start(ms), end(ms|null), side?}`
   - 設定：`{categories:[{id,name,color,icon?}], pins:[{cat,name}]}`
     - `icon` は core.js の `CAT_ICONS` のどれか。`pins` は以前のピン留め（画面では使っていないが、形を変えないため残している）
   - 記録の `side` は以前の「ながら行動」の記録だけに付いている（新しくは作らない）
3. 合言葉（token）や GAS の URL、自分の記録をリポジトリに入れない。`private/` は `.gitignore` 済み。リポジトリは公開されている。
4. `core.js` か `api.js` を変えたら：`npm test` → `clasp push` → **同じデプロイ ID で** `clasp deploy --deploymentId …`（新しいデプロイは作らない。URL が変わるため）→ `git push`。
5. 画面だけ変えたら `git push` だけでよい（GitHub Pages に反映）。
6. 画面の同期のしくみ（`app.js` の `Store`）：commit() で端末に一時保存 → 前回サーバーで確定した状態との差分だけを `sync` で送る。ほかの端末の変更は 30 秒ごと・画面に戻ったときに `all` で取る。初回の取得前は何も送らない（初期値でサーバーを上書きしないため）。

## テスト
- `npm test`：`tests/gas-mock.js`（にせものの GAS）で api.js + core.js を動かす。言葉の読み取りや保存のルールを変えたら、`tests/run.js` にテストを足す。
- 画面の確認：`npm run serve` → http://localhost:8080 （本番の GAS につながる）

## API（api.js）
- `GET ?action=all&token=…` → `{ok, settings, entries, serverTime}`
- `GET ?action=voice&text=…&token=…[&format=text]` → 言葉で記録（ショートカット用）。`format=text` なら読み上げ用の日本語だけ返す
- `GET ?action=status&token=…[&format=text]` → 記録中のもの
- `POST {token, action:"sync", upserts, deletes, settings}` → 保存して全体を返す
- `POST {token, action:"import", data:{settings, entries}}` → 丸ごと入れ直す
