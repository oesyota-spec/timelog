/*
 * api.js — Google Apps Script（GAS）側。記録をスプレッドシートに保存する窓口です。
 *
 * 画面（GitHub Pages）とiPhoneのショートカットは、どちらもこの窓口に話しかけます。
 * 中身のルール（言葉の読み取り・記録の差し込み）は core.js にあり、GAS にも一緒に送られます。
 *
 * 最初に 1 回だけ、Apps Script のエディタで setup を実行してください（README 参照）。
 *
 * 呼び出し方（すべて token が必要）
 *   GET  ?action=all                         … 設定と全記録を返す（画面が使う）
 *   GET  ?action=voice&text=たばこ[&format=text]  … 言葉で記録する（ショートカットが使う）
 *   GET  ?action=status[&format=text]        … いま記録中のもの（ウィジェットが使う）
 *   POST {action:"sync", upserts, deletes, settings}  … 画面での変更を保存
 *   POST {action:"import", data:{settings, entries}}  … バックアップから丸ごと入れ直す
 */

// 公開した画面のURL（設定用リンクを作るときに使います）。違う場合は書き換えてください。
var PAGES_URL = "https://oesyota-spec.github.io/timelog/";

var SHEET_ENTRIES = "記録";
var SHEET_SETTINGS = "設定";
var HEADER = ["日付","開始","終了","分","カテゴリ","行動","種類","id","cat_id","start_ms","end_ms"];
var COL = { date:0, start:1, end:2, min:3, catName:4, name:5, kind:6, id:7, cat:8, startMs:9, endMs:10 };

/* ===================== 最初の準備（エディタから実行） ===================== */

/** 保存用のスプレッドシートと合言葉（token）を作ります。何度実行しても大丈夫です */
function setup(){
  var props=PropertiesService.getScriptProperties();
  var id=props.getProperty("SHEET_ID");
  var ss=null;
  if(id){ try{ ss=SpreadsheetApp.openById(id); }catch(e){ ss=null; } }
  if(!ss){
    ss=SpreadsheetApp.create("タイムログ（記録）");
    props.setProperty("SHEET_ID", ss.getId());
  }
  prepareSheets_(ss);
  if(!props.getProperty("TOKEN")) props.setProperty("TOKEN", Utilities.getUuid().replace(/-/g,""));
  Logger.log("スプレッドシート: "+ss.getUrl());
  Logger.log("合言葉（token）: "+props.getProperty("TOKEN"));
  Logger.log("このあと「デプロイ」→ ウェブアプリとして公開し、showSetupLink を実行してください。");
}

/**
 * 画面の初期設定用リンクを表示します（ウェブアプリとして公開したあとに実行）
 * ScriptApp.getService().getUrl() はエディタから実行すると持ち主しか使えないテスト用 URL を返すことがあるため、
 * スクリプト プロパティ DEPLOYMENT_ID（公開用のデプロイ ID）から URL を組み立てます。
 */
function showSetupLink(){
  var props=PropertiesService.getScriptProperties();
  var url=publicUrl_(props.getProperty("DEPLOYMENT_ID"));
  var token=props.getProperty("TOKEN");
  if(!url){
    Logger.log("公開用のデプロイ ID（DEPLOYMENT_ID）がまだ設定されていません。次の手順で設定してから、もう一度実行してください。");
    Logger.log("1. 左の歯車「プロジェクトの設定」→ いちばん下の「スクリプト プロパティ」→「スクリプト プロパティを追加」");
    Logger.log("2. プロパティに DEPLOYMENT_ID、値に clasp deploy で出たデプロイ ID（AKfycb… で始まる長い文字）を入れて「保存」");
    return;
  }
  var payload=Utilities.base64EncodeWebSafe(JSON.stringify({api:url, token:token}));
  Logger.log("ウェブアプリのURL: "+url);
  Logger.log("合言葉（token）: "+token);
  Logger.log("▼ PCとスマホで、それぞれ一度だけこのリンクを開いてください");
  Logger.log(PAGES_URL+"#setup="+payload);
  Logger.log("▼ ショートカット用（例：たばこ）");
  Logger.log(url+"?action=voice&format=text&token="+token+"&text="+encodeURIComponent("たばこ"));
}

/** 合言葉を作り直します（漏れたかもしれないとき）。作り直したら各端末で設定し直してください */
function resetToken(){
  var t=Utilities.getUuid().replace(/-/g,"");
  PropertiesService.getScriptProperties().setProperty("TOKEN", t);
  Logger.log("新しい合言葉（token）: "+t);
}

/* ===================== 窓口 ===================== */

function doGet(e){
  var p=(e && e.parameter) || {};
  var asText=p.format==="text";
  try{
    if(!p.action) return text_("タイムログの窓口です");
    checkToken_(p.token);
    if(p.action==="all"){ load_(); return json_(stateResponse_()); }
    if(p.action==="status"){
      load_();
      return asText ? text_(statusText(Date.now())) : json_({ok:true, status:statusInfo(), serverTime:Date.now()});
    }
    if(p.action==="voice"){
      var r=withLock_(function(){ return voice_(String(p.text||""), p.at); });
      return asText ? text_(r.message) : json_({ok:r.ok, message:r.message, status:r.status});
    }
    throw err_("bad_request", "知らない action です: "+p.action);
  }catch(ex){
    return asText ? text_(ex.userMessage || "うまく記録できませんでした") : json_(errBody_(ex));
  }
}

function doPost(e){
  try{
    var body=JSON.parse((e && e.postData && e.postData.contents) || "{}");
    checkToken_(body.token);
    if(body.action==="all"){ load_(); return json_(stateResponse_()); }   // 画面用：合言葉を URL に載せないため POST でも受ける
    if(body.action==="sync") return json_(withLock_(function(){ return sync_(body); }));
    if(body.action==="import") return json_(withLock_(function(){ return import_(body.data||{}); }));
    if(body.action==="voice"){
      var r=withLock_(function(){ return voice_(String(body.text||""), body.at); });
      return json_({ok:r.ok, message:r.message, status:r.status});
    }
    throw err_("bad_request", "知らない action です: "+body.action);
  }catch(ex){
    return json_(errBody_(ex));
  }
}

/* ===================== 処理 ===================== */

function voice_(text, at){
  load_();
  var now=Date.now();
  var t=now;
  if(at){ var a=Number(at); if(isFinite(a) && a>now-24*H && a<=now) t=a; }   // 少し前の時刻で記録したいとき用
  var before=snapshot_();
  var r=runVoice(text, t);
  normalizeOpen(now, new Set());
  persist_(before);
  return {ok:r.ok, message:r.message, status:statusInfo()};
}

function sync_(body){
  load_();
  var before=snapshot_();
  var now=Date.now();
  var list=allEntries();
  var byId={}; list.forEach(function(x){ byId[x.id]=x; });
  (body.deletes||[]).forEach(function(id){ delete byId[String(id)]; });
  (body.upserts||[]).forEach(function(x){ var c=cleanEntry(x); if(isFinite(c.start) && c.id) byId[c.id]=c; });
  setEntries(Object.keys(byId).map(function(k){ return byId[k]; }));
  if(body.settings){ S.settings=cleanSettings(body.settings); S.settingsDirty=true; }
  normalizeOpen(now, new Set());
  persist_(before);
  return stateResponse_();
}

function import_(data){
  var ss=sheet_();
  var sh=ss.getSheetByName(SHEET_ENTRIES);
  if(sh.getLastRow()>1) sh.getRange(2,1,sh.getLastRow()-1,HEADER.length).clearContent();
  S.settings=cleanSettings(data.settings);
  setEntries(data.entries||[]);
  S.settingsDirty=true;
  persist_({entries:{}, settings:""});
  return stateResponse_();
}

function stateResponse_(){
  return {ok:true, settings:S.settings, entries:allEntries(), serverTime:Date.now()};
}

/* ===================== スプレッドシートとのやり取り ===================== */

var ROWS_ = {};   // id → 行番号（読み込んだときの位置）

function sheet_(){
  var id=PropertiesService.getScriptProperties().getProperty("SHEET_ID");
  if(!id) throw err_("not_setup", "まだ準備ができていません（setup を実行してください）");
  var ss=SpreadsheetApp.openById(id);
  prepareSheets_(ss);
  return ss;
}

function prepareSheets_(ss){
  var sh=ss.getSheetByName(SHEET_ENTRIES);
  if(!sh){
    sh=ss.getSheets()[0];
    if(sh.getLastRow()>0 || sh.getName()!=="シート1" && sh.getName()!=="Sheet1") sh=ss.insertSheet(SHEET_ENTRIES); else sh.setName(SHEET_ENTRIES);
    sh.getRange(1,1,1,HEADER.length).setValues([HEADER]).setFontWeight("bold");
    sh.setFrozenRows(1);
    sh.getRange("A:C").setNumberFormat("@");
    sh.getRange("H:K").setNumberFormat("@");
    sh.setColumnWidth(6, 220);
  }
  var st=ss.getSheetByName(SHEET_SETTINGS);
  if(!st){
    st=ss.insertSheet(SHEET_SETTINGS);
    st.getRange(1,1,1,2).setValues([["settings", JSON.stringify(cleanSettings(null))]]);
    st.getRange("B:B").setNumberFormat("@");
  }
}

/** シートの中身を S に読み込む */
function load_(){
  var ss=sheet_();
  var raw=ss.getSheetByName(SHEET_SETTINGS).getRange(1,2).getValue();
  try{ S.settings=cleanSettings(JSON.parse(raw)); }catch(e){ S.settings=cleanSettings(null); }
  S.settingsDirty=false;
  var sh=ss.getSheetByName(SHEET_ENTRIES);
  var n=sh.getLastRow()-1;
  var list=[]; ROWS_={};
  if(n>0){
    var vals=sh.getRange(2,1,n,HEADER.length).getValues();
    vals.forEach(function(r,i){
      var id=String(r[COL.id]||""); if(!id) return;
      var e={id:id, cat:String(r[COL.cat]), name:String(r[COL.name]), start:Number(r[COL.startMs]), end:(r[COL.endMs]===""||r[COL.endMs]==null)? null : Number(r[COL.endMs])};
      if(r[COL.kind]==="ながら") e.side=true;
      list.push(e); ROWS_[id]=i+2;
    });
  }
  setEntries(list);
}

function snapshot_(){
  var m={}; allEntries().forEach(function(e){ m[e.id]=JSON.stringify(cleanEntry(e)); });
  return {entries:m, settings:JSON.stringify(S.settings)};
}

function rowOf_(e){
  var c=catOf(e.cat);
  var mins=e.end==null? "" : Math.round((e.end-e.start)/MIN);
  return [dayKey(e.start), hm(e.start), e.end==null? "記録中" : hm(e.end), mins, c.name, e.name, e.side? "ながら" : "メイン", e.id, e.cat, String(e.start), e.end==null? "" : String(e.end)];
}

/** 変わった行だけ書き込む */
function persist_(before){
  var ss=sheet_();
  var sh=ss.getSheetByName(SHEET_ENTRIES);
  var now=allEntries();
  var settingsChanged=S.settingsDirty || JSON.stringify(S.settings)!==before.settings;
  var nowIds={};
  var appends=[];
  if(settingsChanged){
    // カテゴリ名が変わったかもしれないので、カテゴリ列をまとめて書き直す
    var last=sh.getLastRow();
    if(last>1){
      var ids=sh.getRange(2,COL.cat+1,last-1,1).getValues();
      sh.getRange(2,COL.catName+1,last-1,1).setValues(ids.map(function(r){ return [r[0]? catOf(String(r[0])).name : ""]; }));
    }
  }
  now.forEach(function(e){
    nowIds[e.id]=1;
    var j=JSON.stringify(cleanEntry(e));
    if(before.entries[e.id]===j) return;
    if(ROWS_[e.id]) sh.getRange(ROWS_[e.id],1,1,HEADER.length).setValues([rowOf_(e)]);
    else appends.push(rowOf_(e));
  });
  if(appends.length){
    var start=sh.getLastRow()+1;
    sh.getRange(start,1,appends.length,HEADER.length).setValues(appends);
  }
  var dels=Object.keys(ROWS_).filter(function(id){ return !nowIds[id]; }).map(function(id){ return ROWS_[id]; }).sort(function(a,b){ return b-a; });
  dels.forEach(function(r){ sh.deleteRow(r); });
  if(settingsChanged){
    ss.getSheetByName(SHEET_SETTINGS).getRange(1,1,1,2).setValues([["settings", JSON.stringify(S.settings)]]);
    S.settingsDirty=false;
  }
  if(appends.length || dels.length) load_();   // 行番号を最新にしておく
}

/* ===================== 小道具 ===================== */

function checkToken_(token){
  var t=PropertiesService.getScriptProperties().getProperty("TOKEN");
  if(!t) throw err_("not_setup", "まだ準備ができていません（setup を実行してください）");
  if(String(token||"")!==t) throw err_("bad_token", "合言葉（token）が違います");
}
function withLock_(fn){
  var lock=LockService.getScriptLock();
  if(!lock.tryLock(20000)) throw err_("busy", "混み合っています。少し待ってからもう一度試してください");
  try{ return fn(); } finally { lock.releaseLock(); }
}
/** デプロイ ID から公開用（/exec）の URL を作る。URL をまるごと貼られても ID だけ取り出す */
function publicUrl_(id){
  var s=String(id||"").trim();
  var m=s.match(/\/macros\/s\/([^\/?#]+)/); if(m) s=m[1];
  if(!/^[A-Za-z0-9_-]{20,}$/.test(s)) return "";
  return "https://script.google.com/macros/s/"+s+"/exec";
}
function err_(code, msg){ var e=new Error(msg); e.code=code; e.userMessage=msg; return e; }
function errBody_(ex){ return {ok:false, code:ex.code||"error", message:ex.userMessage||String(ex && ex.message || ex)}; }
function json_(o){ return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function text_(s){ return ContentService.createTextOutput(String(s)).setMimeType(ContentService.MimeType.TEXT); }
