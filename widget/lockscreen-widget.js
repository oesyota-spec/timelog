// タイムログ：ロック画面ウィジェット（Scriptable 用）
//
// 使い方
//   1. App Store で「Scriptable」（無料）を入れる
//   2. Scriptable で「＋」→ このファイルの中身をまるごと貼り付け、名前を「タイムログ」にする
//   3. 下の STATUS_URL に、タイムログの「ショートカット用のURL」→「いま記録中のもの」の URL を貼り、
//      最後の「&format=text」だけ消す（ウィジェットは文字ではなくデータで受け取るため）
//   4. ロック画面を長押し →「カスタマイズ」→ ロック画面 → ウィジェットを追加 → Scriptable（長方形）
//      → 追加したウィジェットをタップ → Script に「タイムログ」を選ぶ
//
// 経過時間は iPhone 側で 1 秒ごとに進みます。
// ただし「何を記録しているか」は iPhone がウィジェットを更新するタイミング（数分〜十数分おき）でしか変わりません。

const STATUS_URL = "ここにURLを貼る";

const fam = config.widgetFamily || "accessoryRectangular";
let st = null, err = "";
try {
  const req = new Request(STATUS_URL);
  req.timeoutInterval = 10;
  const body = await req.loadJSON();
  if (body && body.ok) st = body.status; else err = (body && body.message) || "読み込めません";
} catch (e) { err = "通信できません"; }

const w = new ListWidget();
w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);   // 5分後に更新してほしいと伝える（実際は iPhone 任せ）

function timer(stack, startMs, size) {
  const d = stack.addDate(new Date(startMs));
  d.applyTimerStyle();
  d.font = Font.boldMonospacedSystemFont(size);
  return d;
}

if (fam === "accessoryInline") {
  w.addText(st && st.main ? "⏱ " + st.main.name : "タイムログ：記録なし");
} else if (fam === "accessoryCircular") {
  w.addAccessoryWidgetBackground = true;
  if (st && st.main) {
    const n = w.addText(st.main.name.slice(0, 4)); n.font = Font.boldSystemFont(11); n.centerAlignText();
    const d = timer(w, st.main.start, 11); d.centerAlignText();
  } else { const n = w.addText("—"); n.centerAlignText(); }
} else {
  // 長方形（ロック画面）／ホーム画面の小さいサイズ
  if (st && st.main) {
    const n = w.addText(st.main.name); n.font = Font.boldSystemFont(14); n.lineLimit = 1;
    const row = w.addStack(); row.centerAlignContent();
    const d = timer(row, st.main.start, 18);
    const c = w.addText(st.main.catName); c.font = Font.systemFont(11); c.textOpacity = 0.7; c.lineLimit = 1;
    if (st.side) { const s = w.addText("＋ " + st.side.name); s.font = Font.systemFont(11); s.lineLimit = 1; }
  } else {
    const n = w.addText(err || "記録中の行動はありません"); n.font = Font.systemFont(13);
  }
}

// ウィジェットをタップしたら、タイムログを開く（URL は自分の公開ページに合わせて変更）
w.url = "https://oesyota-spec.github.io/timelog/";

if (config.runsInWidget || config.runsInAccessoryWidget) Script.setWidget(w);
else if (w.presentAccessoryRectangular) await w.presentAccessoryRectangular();
else await w.presentSmall();
Script.complete();
