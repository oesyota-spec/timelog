// テストの実行：node tests/run.js  （または npm test）
// core.js の言葉の読み取りと、api.js（GASの窓口）の保存処理を、にせものの GAS で確かめます。
const assert = require("assert");
const { loadGas } = require("./gas-mock");

let pass = 0;
function test(name, fn){ try{ fn(); pass++; console.log("  ok  "+name); }catch(e){ console.log("  NG  "+name+"\n      "+e.message); process.exitCode=1; } }

const g = loadGas();
const C = g.ctx;
const get = p => { const r=C.doGet({parameter:p}); try{ return JSON.parse(r.body); }catch(e){ return r.body; } };
const post = b => JSON.parse(C.doPost({postData:{contents:JSON.stringify(b)}}).body);

C.setup();
const token = g.props.TOKEN;
const H = 3600000, now = Date.now();

console.log("GASの窓口");
test("合言葉がないと断る", () => { assert.equal(get({action:"all"}).code, "bad_token"); });
test("POST でも all が取れる（合言葉を URL に載せない）", () => { const r=post({action:"all", token}); assert.equal(r.ok, true); assert.ok(Array.isArray(r.entries)); });
test("POST の all も合言葉がないと断る", () => { assert.equal(post({action:"all"}).code, "bad_token"); });
test("最初は空っぽ", () => { const r=get({action:"all", token}); assert.equal(r.ok, true); assert.equal(r.entries.length, 0); });

test("バックアップを読み込める", () => {
  const data = { settings:{ categories:[{id:"dx",name:"DX業務",color:"#333"},{id:"tb",name:"たばこ",color:"#999"},{id:"meal",name:"食事・休憩",color:"#aaa"}], pins:[{cat:"tb",name:"たばこ"}] },
    entries:[ {id:"a1",cat:"dx",name:"AI調査",start:now-3*H,end:now-2*H}, {id:"a2",cat:"tb",name:"たばこ",start:now-2*H,end:now-2*H+5*60000} ] };
  const r = post({token, action:"import", data});
  assert.equal(r.ok, true); assert.equal(r.entries.length, 2);
  assert.equal(g.sheet().getSheetByName("記録").getLastRow(), 3);
});
test("「今からAI調査やります」で記録が始まる", () => {
  const r = get({action:"voice", token, text:"今からAI調査やります", format:"text"});
  assert.match(r, /AI調査.*始めました/);
  const st = get({action:"status", token}); assert.equal(st.status.main.name, "AI調査");
});
test("「タバコ行ってきます」でたばこに切り替わる（カタカナでもOK）", () => {
  const r = get({action:"voice", token, text:"タバコ行ってきます", format:"text"});
  assert.match(r, /たばこ/);
  const all = get({action:"all", token}).entries;
  assert.equal(all.filter(e => e.end==null).length, 1, "記録中は1つだけ");
});
test("「戻る」で直前の行動に戻る", () => {
  const r = get({action:"voice", token, text:"戻る", format:"text"});
  assert.match(r, /AI調査.*戻りました/);
});
test("ながら行動は作らない（「ながら」も普通の言葉として扱う）", () => {
  const before = get({action:"all", token}).entries.length;
  const r = get({action:"voice", token, text:"ながらで音楽", format:"text"});
  assert.doesNotMatch(r, /ながら行動として/);
  const all = get({action:"all", token}).entries;
  assert.equal(all.length, before+1); assert.ok(all.every(e => !e.side), "side の付いた記録がない");
  assert.equal(all.filter(e => e.end==null).length, 1, "記録中は1つだけ");
  get({action:"voice", token, text:"戻る", format:"text"});   // 次のテストのため AI調査 に戻す
  assert.equal(get({action:"status", token}).status.main.name, "AI調査");
});
test("知らない言葉は未分類カテゴリで始まる", () => {
  const r = get({action:"voice", token, text:"ストレッチ", format:"text"});
  assert.match(r, /未分類/);
  const s = get({action:"all", token}).settings;
  assert.ok(s.categories.some(c => c.id==="unsorted"));
});
test("「記録止めて」で全部止まる", () => {
  const r = get({action:"voice", token, text:"記録止めて", format:"text"});
  assert.match(r, /止めました/);
  assert.equal(get({action:"all", token}).entries.filter(e => e.end==null).length, 0);
  assert.match(get({action:"status", token, format:"text"}), /ありません/);
});
test("画面からの変更（追加・修正・削除）が保存される", () => {
  const all = get({action:"all", token}).entries;
  const a1 = all.find(e => e.id==="a1");
  const r = post({token, action:"sync", upserts:[Object.assign({}, a1, {name:"AI調査（修正）"}), {id:"n1",cat:"dx",name:"新規",start:now-10*H,end:now-9*H}], deletes:["a2"]});
  assert.equal(r.ok, true);
  assert.ok(r.entries.find(e => e.id==="n1"));
  assert.ok(!r.entries.find(e => e.id==="a2"));
  assert.equal(r.entries.find(e => e.id==="a1").name, "AI調査（修正）");
  const rows = g.sheet().getSheetByName("記録").rows.slice(1).filter(r => r[7]);
  assert.equal(rows.length, r.entries.length, "シートの行数と記録の数が一致");
});
test("2台で同時に始めても、記録中は1つに整う", () => {
  const t = Date.now();
  post({token, action:"sync", upserts:[{id:"x1",cat:"dx",name:"A",start:t-60000,end:null},{id:"x2",cat:"dx",name:"B",start:t-30000,end:null}], deletes:[]});
  const open = get({action:"all", token}).entries.filter(e => e.end==null && !e.side);
  assert.equal(open.length, 1); assert.equal(open[0].id, "x2");
});
test("カテゴリのアイコンが保存される（知らないアイコン名は捨てる）", () => {
  const s = get({action:"all", token}).settings;
  s.categories.find(c => c.id==="dx").icon = "pc";
  s.categories.find(c => c.id==="tb").icon = "smoke";
  s.categories.find(c => c.id==="meal").icon = "<script>";
  post({token, action:"sync", upserts:[], deletes:[], settings:s});
  const cats = get({action:"all", token}).settings.categories;
  assert.equal(cats.find(c => c.id==="dx").icon, "pc");
  assert.equal(cats.find(c => c.id==="tb").icon, "smoke");
  assert.ok(!("icon" in cats.find(c => c.id==="meal")));
});
test("バックアップの読み込みでもアイコンが残る", () => {
  const all = get({action:"all", token});
  const r = post({token, action:"import", data:{settings:all.settings, entries:all.entries}});
  assert.equal(r.settings.categories.find(c => c.id==="tb").icon, "smoke");
});
test("カテゴリ名を変えるとシートの表示も変わる", () => {
  const s = get({action:"all", token}).settings;
  s.categories.find(c => c.id==="dx").name = "DX部門";
  post({token, action:"sync", upserts:[], deletes:[], settings:s});
  const rows = g.sheet().getSheetByName("記録").rows.slice(1).filter(r => r[8]==="dx");
  assert.ok(rows.length>0 && rows.every(r => r[4]==="DX部門"));
});
const setupPayload = () => { const l=g.logs.find(l => l.includes("#setup=")); return l && JSON.parse(Buffer.from(l.split("#setup=")[1], "base64url").toString()); };
test("DEPLOYMENT_ID がないと、設定方法を出してリンクは作らない", () => {
  g.logs.length=0; C.showSetupLink();
  assert.ok(!setupPayload()); assert.ok(g.logs.some(l => l.includes("DEPLOYMENT_ID")));
});
test("設定用リンクは DEPLOYMENT_ID の公開用 URL（/exec）を使う", () => {
  g.props.DEPLOYMENT_ID = "AKfycbTESTdeploymentID_123-abc";
  g.logs.length=0; C.showSetupLink();
  const p = setupPayload();
  assert.equal(p.api, "https://script.google.com/macros/s/AKfycbTESTdeploymentID_123-abc/exec");
  assert.equal(p.token, token);
  assert.ok(!g.logs.some(l => l.includes("/dev")));   // ScriptApp のテスト用 URL は使わない
});
test("DEPLOYMENT_ID に URL をまるごと入れても ID を取り出す", () => {
  g.props.DEPLOYMENT_ID = " https://script.google.com/macros/s/AKfycbTESTdeploymentID_123-abc/exec ";
  g.logs.length=0; C.showSetupLink();
  assert.equal(setupPayload().api, "https://script.google.com/macros/s/AKfycbTESTdeploymentID_123-abc/exec");
});

console.log("\nなぞって塗る（paintRange）");
{
  const D0 = C.dayStart("2026-12-01"), M = 60000;
  const at = h => D0 + h*60*M;
  const setup = list => { C.setEntries(list); };
  const view = () => C.allEntries().map(e => e.name+":"+(e.start-D0)/M+"-"+(e.end==null? "now" : (e.end-D0)/M)+(e.side?":side":""));
  test("真ん中を塗ると前後の 2 つに分かれる", () => {
    setup([{id:"p1",cat:"dx",name:"A",start:at(1),end:at(4)}]);
    C.paintRange("tb","たばこ",at(2),at(3));
    assert.deepEqual(view(), ["A:60-120","たばこ:120-180","A:180-240"]);
    const ids = C.allEntries().filter(e => e.name==="A").map(e => e.id);
    assert.equal(ids[0], "p1"); assert.notEqual(ids[1], "p1");
  });
  test("はみ出している記録は短くなる（前も後ろも）", () => {
    setup([{id:"p1",cat:"dx",name:"A",start:at(1),end:at(3)},{id:"p2",cat:"dx",name:"B",start:at(3),end:at(5)}]);
    C.paintRange("tb","たばこ",at(2),at(4));
    assert.deepEqual(view(), ["A:60-120","たばこ:120-240","B:240-300"]);
    assert.equal(C.allEntries().find(e => e.name==="B").id, "p2");
  });
  test("すっぽり入る記録は全部置き換わる", () => {
    setup([{id:"p1",cat:"dx",name:"A",start:at(2),end:at(3)},{id:"p2",cat:"dx",name:"B",start:at(3),end:at(4)}]);
    const ent = C.paintRange("tb","",at(1),at(5));
    assert.deepEqual(view(), ["たばこ:60-300"]);
    assert.equal(ent.name, "たばこ", "名前が空ならカテゴリ名");
  });
  test("記録中の途中を塗ると、後ろの続きは記録中のまま残る", () => {
    setup([{id:"r1",cat:"dx",name:"A",start:at(1),end:null}]);
    C.paintRange("tb","たばこ",at(2),at(3));
    assert.deepEqual(view(), ["A:60-120","たばこ:120-180","A:180-now"]);
    assert.equal(C.allEntries().filter(e => e.end==null).length, 1);
  });
  test("記録中の始まりを含めて塗ると、記録中は塗った後ろから続く", () => {
    setup([{id:"r1",cat:"dx",name:"A",start:at(2),end:null}]);
    C.paintRange("tb","たばこ",at(1),at(3));
    assert.deepEqual(view(), ["たばこ:60-180","A:180-now"]);
    assert.equal(C.allEntries().find(e => e.name==="A").id, "r1");
  });
  test("ながら行動には触らない・範囲が逆なら何もしない", () => {
    setup([{id:"s1",cat:"fun",name:"音楽",start:at(1),end:at(5),side:true}]);
    C.paintRange("tb","たばこ",at(2),at(3));
    assert.deepEqual(view(), ["音楽:60-300:side","たばこ:120-180"]);
    assert.equal(C.paintRange("tb","たばこ",at(3),at(2)), null);
  });
}

console.log("\n"+pass+" 件 OK"+(process.exitCode? "（失敗あり）" : ""));
