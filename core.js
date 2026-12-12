/*
 * core.js — タイムログの「中身のルール」をまとめたファイル
 *
 * このファイルは 2 か所で同じものが使われます。
 *   1. 画面（index.html から読み込み）
 *   2. GAS（clasp push で Apps Script にも送られる）
 * そのため、ここには画面（document など）にも GAS（SpreadsheetApp など）にも
 * 依存しない処理だけを書きます。
 *
 * データはグローバル変数 S に入っています。
 *   S.days     = { "2026-12-13": { entries: [ 記録, ... ] }, ... }   （開始日ごとにまとめたもの）
 *   S.settings = { categories: [ {id,name,color,icon?}, ... ], pins: [ {cat,name}, ... ] }
 *     icon は CAT_ICONS のどれか（なければ画面が名前から近いものを選んで表示する）
 * 記録（entry）の形：
 *   { id, cat, name, start(ミリ秒), end(ミリ秒 or null=記録中), side? }
 *     side は以前の「ながら行動」の記録だけに付いている（新しくは作らない。古い記録を壊さないため残している）
 *
 * GAS でも読み込めるよう、トップレベルは var と function だけで書いています。
 */

var H = 3600000, MIN = 60000;

var DEFAULT_CATS = [
  {id:"dx",name:"DX業務",color:"#3B6FB6",icon:"pc"},
  {id:"ca",name:"CA業務",color:"#2A9187",icon:"people"},
  {id:"om",name:"オウンドメディア",color:"#D2672E",icon:"book"},
  {id:"side",name:"副業",color:"#8B5CC0",icon:"money"},
  {id:"study",name:"自己学習",color:"#4E9A3A",icon:"study"},
  {id:"meal",name:"食事・休憩",color:"#D9A520",icon:"meal"},
  {id:"home",name:"家事・身支度",color:"#C2507A",icon:"home"},
  {id:"move",name:"移動",color:"#7C8A99",icon:"move"},
  {id:"fun",name:"趣味・娯楽",color:"#4FA3D1",icon:"game"},
  {id:"other",name:"その他",color:"#A0896B",icon:"other"}
];

/** カテゴリに付けられるアイコンの名前（絵は app.js の ICONS にある） */
var CAT_ICONS = ["work","pc","book","meal","coffee","home","move","sleep","sport","shop","study","people","bath","smoke","toilet","game","music","phone","money","other"];

var S = { days:{}, settings:{ categories: DEFAULT_CATS.map(function(c){ return Object.assign({}, c); }), pins:[] } };

/* ---------- 日付まわり（端末／GAS のタイムゾーン＝日本時間で計算） ---------- */
function pad(n){ return String(n).padStart(2,"0"); }
function dayKey(ts){ var d=new Date(ts); return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); }
function dayStart(key){ var p=key.split("-").map(Number); return new Date(p[0],p[1]-1,p[2]).getTime(); }
function addDays(key,n){ var p=key.split("-").map(Number); return dayKey(new Date(p[0],p[1]-1,p[2]+n).getTime()); }
function hm(ts){ var d=new Date(ts); return pad(d.getHours())+":"+pad(d.getMinutes()); }
function newId(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }

/* ---------- データの出し入れ ---------- */
function cleanEntry(e){
  var o={ id:String(e.id), cat:String(e.cat), name:String(e.name), start:Number(e.start), end:(e.end==null || e.end==="" ? null : Number(e.end)) };
  if(e.side) o.side=true;
  return o;
}
/** 記録の配列 → S.days（開始日ごと）に入れ直す */
function setEntries(list){
  var days={};
  (list||[]).forEach(function(e){
    var x=cleanEntry(e); if(!isFinite(x.start)) return;
    var k=dayKey(x.start);
    if(!days[k]) days[k]={entries:[]};
    days[k].entries.push(x);
  });
  Object.keys(days).forEach(function(k){ days[k].entries.sort(function(a,b){ return a.start-b.start; }); });
  S.days=days;
}
/** S.days → 記録の配列（開始時刻順） */
function allEntries(){
  var out=[];
  Object.keys(S.days).forEach(function(k){ (S.days[k].entries||[]).forEach(function(e){ out.push(e); }); });
  return out.sort(function(a,b){ return a.start-b.start; });
}
function cleanSettings(s){
  s=s||{};
  return {
    categories: Array.isArray(s.categories) && s.categories.length ? s.categories.map(function(c){
      var o={id:String(c.id), name:String(c.name), color:String(c.color||"#9AA4B0")};
      if(c.icon && CAT_ICONS.indexOf(String(c.icon))>=0) o.icon=String(c.icon);   // 知らないアイコン名は捨てる
      return o;
    }) : DEFAULT_CATS.map(function(c){ return Object.assign({}, c); }),
    pins: Array.isArray(s.pins) ? s.pins.map(function(p){ return {cat:String(p.cat), name:String(p.name)}; }) : []
  };
}

/* ---------- 参照 ---------- */
function catOf(id){ return S.settings.categories.find(function(c){ return c.id===id; }) || {id:id, name:"（削除したカテゴリ）", color:"#9AA4B0", gone:true}; }
function activeCats(){ return S.settings.categories; }
function validPins(){ return (S.settings.pins||[]).filter(function(p){ return !catOf(p.cat).gone; }); }
function isPinned(cat,name){ return (S.settings.pins||[]).some(function(p){ return p.cat===cat && p.name===name; }); }

function current(){
  var best=null;
  Object.keys(S.days).forEach(function(key){ S.days[key].entries.forEach(function(e){
    if(e.end==null && !e.side && (!best || e.start>best.e.start)) best={e:e,key:key};
  }); });
  return best;
}
function currentSide(){
  var best=null;
  Object.keys(S.days).forEach(function(key){ S.days[key].entries.forEach(function(e){
    if(e.end==null && e.side && (!best || e.start>best.e.start)) best={e:e,key:key};
  }); });
  return best;
}
function findEntry(id){
  var keys=Object.keys(S.days);
  for(var i=0;i<keys.length;i++){ var es=S.days[keys[i]].entries; for(var j=0;j<es.length;j++) if(es[j].id===id) return {e:es[j],key:keys[i]}; }
  return null;
}
/** 直前の行動（「戻る」の行き先）。中断してすぐ切り替えたときだけ出す */
function backTarget(cur){
  if(!cur) return null;
  var prev=null;
  Object.keys(S.days).forEach(function(k){ S.days[k].entries.forEach(function(e){
    if(e.end!=null && !e.side && e.start<cur.e.start && (!prev || e.start>prev.start)) prev=e;
  }); });
  if(!prev || Math.abs(prev.end-cur.e.start)>2*MIN) return null;
  if(prev.cat===cur.e.cat && prev.name===cur.e.name) return null;
  if(catOf(prev.cat).gone) return null;
  return prev;
}

/* ---------- 時刻を指定した差し込み（GAS・音声コマンド用） ---------- */
function entriesOf(side){ var out=[]; Object.keys(S.days).forEach(function(key){ S.days[key].entries.forEach(function(e){ if(!!e.side===side) out.push({e:e,key:key}); }); }); return out; }
function mainAt(t){ var best=null; entriesOf(false).forEach(function(x){ var e=x.e; if(e.start<=t && (e.end==null || e.end>t) && (!best || e.start>best.e.start)) best=x; }); return best; }
function endSpanningAt(t, side, touched){
  var origEnd;
  entriesOf(side).forEach(function(x){ var e=x.e; if(e.start<t && (e.end==null || e.end>t)){ if(origEnd===undefined || e.end==null || (origEnd!=null && e.end>origEnd)) origEnd=e.end; e.end=Math.max(t, e.start+1000); touched.add(x.key); } });
  return origEnd;
}
function insertAt(cat, name, t, side, touched){
  var origEnd=endSpanningAt(t, side, touched);
  if(!side) endSpanningAt(t, true, touched);
  var next=null; entriesOf(side).forEach(function(x){ if(x.e.start>t && (next==null || x.e.start<next)) next=x.e.start; });
  var end=next;
  if(origEnd!=null && (end==null || origEnd<end)) end=origEnd;
  var k=dayKey(t); if(!S.days[k]) S.days[k]={entries:[]};
  var ent={id:newId(), cat:cat, name:(name||"").trim()||catOf(cat).name, start:t, end:end};
  if(side) ent.side=true;
  S.days[k].entries.push(ent); touched.add(k);
  return ent;
}
function backAt(t){
  var cur=mainAt(t); if(!cur) return null;
  var prev=null; entriesOf(false).forEach(function(x){ var e=x.e; if(e.end!=null && e.start<cur.e.start && (!prev || e.start>prev.start)) prev=e; });
  if(!prev || Math.abs(prev.end-cur.e.start)>2*MIN) return null;
  if(prev.cat===cur.e.cat && prev.name===cur.e.name) return null;
  if(catOf(prev.cat).gone) return null;
  return prev;
}
/**
 * 時刻 a〜b を、この行動で「塗る」（記録タブのなぞって塗る）。
 * 重なったメインの記録は、新しく塗ったほうに置き換える：
 *   ・範囲にすっぽり入る記録 → 消す
 *   ・はみ出している記録 → 範囲の外側だけ残す（短くする）
 *   ・真ん中を塗られた記録 → 前と後ろの 2 つに分ける（後ろは新しい id）
 *   ・記録中（end が null）の記録 → 後ろ側の続きを記録中のまま残す
 * ながら行動（side）には触らない。塗った記録を返す（a>=b なら null）。
 */
function paintRange(cat, name, a, b){
  a=Number(a); b=Number(b);
  if(!isFinite(a) || !isFinite(b) || a>=b || !cat) return null;
  var out=[];
  allEntries().forEach(function(e){
    var E=(e.end==null)? Infinity : e.end;
    if(e.side || E<=a || e.start>=b){ out.push(e); return; }
    if(e.start<a) out.push(Object.assign({}, e, {end:a}));                       // 前側が残る
    if(E>b) out.push(Object.assign({}, e, {id:(e.start<a ? newId() : e.id), start:b}));   // 後ろ側が残る（記録中ならそのまま記録中）
  });
  var ent={id:newId(), cat:String(cat), name:(String(name||"")).trim()||catOf(cat).name, start:a, end:b};
  out.push(ent);
  setEntries(out);
  return ent;
}
/** カテゴリが分からないときの置き場所。作ったら S.settingsDirty が true になる */
function ensureUnsorted(){
  if(!S.settings.categories.some(function(c){ return c.id==="unsorted"; })){
    S.settings={categories:S.settings.categories.concat([{id:"unsorted", name:"未分類", color:"#9AA4B0", icon:"other"}]), pins:S.settings.pins||[]};
    S.settingsDirty=true;
  }
  return "unsorted";
}

/**
 * 記録中が 2 つ以上になってしまったとき（別々の端末でほぼ同時に操作した場合など）に整える。
 * 一番新しいもの以外は、次の行動が始まった時刻で終わらせる。
 */
function normalizeOpen(now, touched){
  [false,true].forEach(function(side){
    var all=entriesOf(side).sort(function(a,b){ return a.e.start-b.e.start; });
    var open=all.filter(function(x){ return x.e.end==null; });
    for(var i=0;i<open.length-1;i++){
      var x=open[i], next=null;
      all.forEach(function(y){ if(y.e.start>x.e.start && (next==null || y.e.start<next)) next=y.e.start; });
      x.e.end=Math.max(x.e.start+1000, Math.min(next==null? now : next, now));
      touched.add(x.key);
    }
  });
}

/* ---------- 声やショートカットの言葉を読み取る ---------- */
var CAT_LABELS={dx:["DX","ディーエックス"], ca:["CA","シーエー"], om:["オウンドメディア","オウンド"]};
var CAT_ACTS={
  side:["副業","バイト","アルバイト","配達","ウーバー","UberEats","コンビニ"],
  study:["勉強","学習","自習"],
  meal:["ご飯","ごはん","昼ごはん","晩ごはん","朝ごはん","昼食","夕食","朝食","ランチ","休憩","食事"],
  home:["家事","身支度","掃除","洗濯","料理","お風呂","風呂","皿洗い","買い出し"],
  move:["移動","通勤","帰宅","電車"],
  fun:["ゲーム","趣味","娯楽","テレビ","YouTube","ユーチューブ","野球"]
};
function catTokens(c){
  var label=[c.name, c.name.replace(/業務$/,"")].concat(c.name.split(/[・\/／]/)).concat(CAT_LABELS[c.id]||[]);
  return {label:label.filter(function(x){ return x && x.length>=2; }), act:(CAT_ACTS[c.id]||[])};
}
/** 比べるための正規化（カタカナ→ひらがな、英字は大文字、「煙草」→「たばこ」） */
function kn(s){ return String(s).toUpperCase().replace(/[ァ-ヶ]/g,function(c){ return String.fromCharCode(c.charCodeAt(0)-0x60); }).replace(/煙草/g,"たばこ"); }

/**
 * 「今からAI調査やります」→ {cat:"dx", name:"AI調査", confident:true}
 * 「記録止めて」→ {kind:"stop"} / 「戻る」→ {kind:"back"}
 */
function parseVoice(raw){
  var t=String(raw||"").replace(/[\s　。、，,．.！!？?「」『』]/g,"");
  if(!t) return {kind:"none"};
  if(/^(記録を?)?(止め|とめ|ストップ|終わり|おわり|終了)/.test(t) || /記録(を)?(止め|とめ|終わ|おわ|終了)/.test(t)) return {kind:"stop"};
  if(/^(戻る|もどる|戻り|もどり|戻って|もどって)/.test(t)) return {kind:"back"};
  t=t.replace(/^(じゃあ|じゃ|では|よし|えっと|えーと|えー|はい|さて)/,"");
  t=t.replace(/^(今から|いまから|これから|ここから|今日は|次は|次に|つぎは|今)/,"");
  var SUF=/(を|に|の|は|で)?(やっていきます|やっていく|やります|やる|します|する|しよう|しましょう|始めます|はじめます|始める|はじめる|開始します|開始|行ってきます|いってきます|行きます|いきます|行く|入ります|はいります|取ります|とります|戻ります|もどります|戻る|もどる|取りかかります|とりかかります|やってきます|してきます|してくる|食べます|たべます|食べる|吸います|すいます|吸ってきます|すってきます)$/;
  for(var k=0;k<2;k++) t=t.replace(SUF,"");
  t=t.replace(/(を|に|の|は|で)$/,"");
  if(!t) return {kind:"none"};
  // これまでの行動（ピン留め → 履歴の順）から探す
  var known=[], seen={};
  var add=function(cat,name){ if(catOf(cat).gone) return; var key=cat+"\u0001"+name; if(seen[key]) return; seen[key]=1; known.push({cat:cat,name:name}); };
  validPins().forEach(function(p){ add(p.cat,p.name); });
  allEntries().slice().reverse().forEach(function(e){ add(e.cat,e.name); });
  var T=kn(t);
  var best=null;
  for(var i=0;i<known.length;i++){
    var kk=known[i], N=kn(kk.name);
    if(N===T){ best={cat:kk.cat,name:kk.name,score:1e9}; break; }
    if(N.length>=2 && T.indexOf(N)>=0 && (!best || N.length>best.score)) best={cat:kk.cat,name:kk.name,score:N.length};
  }
  if(best && (best.score===1e9 || best.score>=T.length*0.5)) return {cat:best.cat,name:best.name,confident:true};
  if(T.length>=2){
    var pre=known.filter(function(x){ return kn(x.name).indexOf(T)===0; });
    if(pre.length===1) return {cat:pre[0].cat,name:pre[0].name,confident:true};
  }
  // カテゴリを表す言葉から探す
  var hit=null;
  activeCats().forEach(function(c){
    var tk=catTokens(c);
    tk.label.forEach(function(w){ var W=kn(w); if(T.indexOf(W)>=0 && (!hit || W.length>hit.w.length)) hit={c:c,w:W,type:"label"}; });
    tk.act.forEach(function(w){ var W=kn(w); if(T.indexOf(W)>=0 && (!hit || W.length>hit.w.length)) hit={c:c,w:W,type:"act"}; });
  });
  if(hit){
    if(hit.type==="act") return {cat:hit.c.id,name:t,confident:true};
    var p=T.indexOf(hit.w);
    var rest=(t.slice(0,p)+t.slice(p+hit.w.length)).replace(/^(の|で|を|は|、)+/,"").replace(/(の|で|を|は)+$/,"");
    return {cat:hit.c.id,name:rest||hit.c.name,confident:true};
  }
  return {cat:best?best.cat:null,name:t,confident:false};
}

/**
 * 言葉を受け取って、時刻 t の記録として反映する（ショートカット・Siri から使う）。
 * 戻り値：{ ok, kind, message, touched(Set) }
 *   message はそのまま Siri に読み上げさせる日本語。
 */
function runVoice(text, t){
  var touched=new Set();
  var r=parseVoice(text);
  var out=function(ok, kind, message){ return {ok:ok, kind:kind, message:message, touched:touched}; };
  if(!r || r.kind==="none") return out(false, "none", "聞き取れませんでした");
  if(r.kind==="stop"){
    var m=mainAt(t), sd=entriesOf(true).filter(function(x){ return x.e.start<t && (x.e.end==null || x.e.end>t); })[0];
    if(!m && !sd) return out(false, "stop", "記録中の行動はありません");
    endSpanningAt(t, false, touched); endSpanningAt(t, true, touched);
    return out(true, "stop", "「"+(m? m.e.name : sd.e.name)+"」を止めました");
  }
  if(r.kind==="back"){
    var b=backAt(t);
    if(!b) return out(false, "back", "戻る先の行動がありません");
    insertAt(b.cat, b.name, t, false, touched);
    return out(true, "back", "「"+b.name+"」に戻りました");
  }
  var cat=r.cat, unsorted=false;
  if(!r.confident || !cat || catOf(cat).gone){ cat=ensureUnsorted(); unsorted=true; }
  var ent=insertAt(cat, r.name, t, false, touched);
  if(unsorted) return out(true, "start", "「"+ent.name+"」を未分類で始めました。あとでカテゴリを選んでください");
  return out(true, "start", "「"+ent.name+"」を始めました（"+catOf(cat).name+"）");
}

/** いま記録中のもの（ロック画面のウィジェット用） */
function statusInfo(){
  var pick=function(x){ if(!x) return null; var c=catOf(x.e.cat); return {id:x.e.id, name:x.e.name, cat:x.e.cat, catName:c.name, color:c.color, start:x.e.start}; };
  return {main:pick(current()), side:pick(currentSide())};
}
function statusText(now){
  var st=statusInfo();
  if(!st.main && !st.side) return "記録中の行動はありません";
  var f=function(x){ var m=Math.max(0,Math.round((now-x.start)/MIN)); return "「"+x.name+"」"+(m>=60? Math.floor(m/60)+"時間"+(m%60)+"分" : m+"分")+"（"+hm(x.start)+"から）"; };
  var s=st.main? f(st.main)+"を記録中です" : "";
  if(st.side) s+=(s? "。" : "")+"ながら行動："+f(st.side);
  return s;
}

// Node（テスト）から読み込めるようにするための出口。ブラウザと GAS では何もしない
if(typeof module!=="undefined" && module.exports){
  module.exports={ get S(){ return S; }, setEntries:setEntries, allEntries:allEntries, cleanSettings:cleanSettings, parseVoice:parseVoice, runVoice:runVoice, statusInfo:statusInfo, statusText:statusText, normalizeOpen:normalizeOpen, paintRange:paintRange, current:current, currentSide:currentSide, dayKey:dayKey };
}
