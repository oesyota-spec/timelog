/*
 * app.js — タイムログの画面（記録・分析・各種ダイアログ）
 * 中身のルール（データの形・言葉の読み取りなど）は core.js、保存先は GAS（api.js）。
 */
(function(){
"use strict";
const IDEAL = {dx:7, ca:1.5, om:1.5};
const WD = ["日","月","火","水","木","金","土"];

Object.assign(S, { mode:"loading", loaded:false, slow:false, dbError:false });
const UI = { tab:"log", selCat:null, range:"day", dayOffset:0, pinEdit:false };

/* ---------- helpers ---------- */
function dayLabel(key){ const d=new Date(dayStart(key)); return (d.getMonth()+1)+"月"+d.getDate()+"日（"+WD[d.getDay()]+"）"; }
function fmtDur(ms){ if(ms<MIN) return Math.max(0,Math.round(ms/1000))+"秒"; const m=Math.max(0,Math.round(ms/MIN)); const h=Math.floor(m/60), r=m%60; return h ? h+"時間"+(r? r+"分":"") : r+"分"; }
function fmtShort(ms){ const m=Math.max(0,Math.round(ms/MIN)); return Math.floor(m/60)+":"+pad(m%60); }
function fmtClock(ms){ const s=Math.max(0,Math.floor(ms/1000)); return Math.floor(s/3600)+":"+pad(Math.floor(s%3600/60))+":"+pad(s%60); }
function esc(s){ return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function toMin(v){ const [h,m]=v.split(":").map(Number); return h*60+m; }
function floorHour(ts){ const d=new Date(ts); d.setMinutes(0,0,0); return d.getTime(); }
function ceilHour(ts){ const f=floorHour(ts); return f===ts? f : f+H; }
function todayKey(){ return dayKey(Date.now()); }
function clip(a,b,mode){
  const now=Date.now(), out=[];
  for(const [key,day] of Object.entries(S.days)) for(const e of day.entries){
    if(mode!=="all" && (mode==="side") !== !!e.side) continue;
    const s=e.start, t=(e.end==null? Math.max(now,s) : e.end);
    if(t<=a || s>=b) continue;
    out.push({e,key,s:Math.max(s,a),t:Math.min(t,b)});
  }
  return out.sort((x,y)=>x.s-y.s);
}
function recentNames(catId, n){
  const all=[];
  for(const day of Object.values(S.days)) for(const e of day.entries) if(!catId || e.cat===catId) all.push(e);
  all.sort((a,b)=>b.start-a.start);
  const seen=new Set(), out=[];
  for(const e of all){
    if(catOf(e.cat).gone) continue;
    const k=e.cat+"\u0001"+e.name; if(seen.has(k)) continue;
    seen.add(k); out.push({cat:e.cat,name:e.name}); if(out.length>=n) break;
  }
  return out;
}

function frequentNames(n, exclude){
  const since=Date.now()-14*24*H, map={};
  for(const day of Object.values(S.days)) for(const e of day.entries){
    if(catOf(e.cat).gone) continue;
    const k=e.cat+"\u0001"+e.name;
    if(!map[k]) map[k]={cat:e.cat,name:e.name,count:0,last:0};
    if(e.start>=since) map[k].count++;
    map[k].last=Math.max(map[k].last,e.start);
  }
  return Object.values(map)
    .filter(r=>!(exclude && r.cat===exclude.cat && r.name===exclude.name))
    .sort((a,b)=>(b.count-a.count)||(b.last-a.last)).slice(0,n);
}
function togglePin(cat,name){
  if(!canAct()) return;
  const pins=(S.settings.pins||[]).slice();
  const i=pins.findIndex(p=>p.cat===cat && p.name===name);
  if(i>=0) pins.splice(i,1); else pins.push({cat,name});
  S.settings={categories:S.settings.categories, pins};
  if(!pins.length) UI.pinEdit=false;
  Store.saveSettings();
  render();
  toast(i>=0 ? "ピン留めを外しました" : "「"+name+"」をピン留めしました");
}
/* ---------- 保存（GAS とのやり取り） ----------
 * 画面の中では S をそのまま書き換え、commit() を呼ぶと
 *   1) この端末に一時保存（オフラインでも消えない）
 *   2) 前回サーバーから受け取った状態との差分だけを GAS に送る
 * という流れになります。ほかの端末の変更は、開き直したときと 30 秒ごとに取りに行きます。
 */
const CONFIG_KEY="timelog-config", CACHE_KEY="timelog-cache";
const LS={
  get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } },
  set(k,v){ try{ if(v==null) localStorage.removeItem(k); else localStorage.setItem(k,v); }catch(e){} }
};
function entryMap(list){ const m={}; list.forEach(e=>{ const c=cleanEntry(e); m[c.id]=JSON.stringify(c); }); return m; }
const Store = {
  cfg:null, base:{entries:{}, settings:""}, flushing:false, again:false, fetching:false, offlineNoted:false, error:"",

  init(){
    this.readSetupHash();
    try{ this.cfg=JSON.parse(LS.get(CONFIG_KEY)||"null"); }catch(e){ this.cfg=null; }
    try{
      const c=JSON.parse(LS.get(CACHE_KEY)||"null");
      if(c && c.server){
        this.base={entries:c.server.entries||{}, settings:c.server.settings||""};
        setEntries(c.local ? c.local.entries : Object.values(this.base.entries).map(j=>JSON.parse(j)));
        S.settings=cleanSettings(c.local ? c.local.settings : JSON.parse(this.base.settings||"null"));
        S.loaded=true;
      }
    }catch(e){}
    if(!this.cfg || !this.cfg.api || !this.cfg.token){ S.mode="setup"; render(); return; }
    S.mode="cloud";
    render();
    this.flush().then(()=>this.fetchAll());
  },

  /** 設定用リンク（…#setup=xxxx）を開いたとき、接続先を保存する */
  readSetupHash(){
    const h=(location.hash||"").replace(/^#/,"");
    if(!/^setup=/.test(h)) return false;
    try{
      let b=h.slice(6).replace(/-/g,"+").replace(/_/g,"/"); while(b.length%4) b+="=";
      const json=decodeURIComponent(Array.prototype.map.call(atob(b),c=>"%"+("00"+c.charCodeAt(0).toString(16)).slice(-2)).join(""));
      const v=JSON.parse(json);
      if(v.api && v.token){ this.saveConfig(v.api, v.token); setTimeout(()=>toast("接続先を設定しました"),300); }
    }catch(e){ setTimeout(()=>toast("設定用リンクを読み取れませんでした"),300); }
    try{ history.replaceState(null,"",location.pathname+location.search); }catch(e){ location.hash=""; }
    return true;
  },
  saveConfig(api, token){
    this.cfg={api:String(api).trim(), token:String(token).trim()};
    LS.set(CONFIG_KEY, JSON.stringify(this.cfg));
  },

  async request(method, payload){
    if(!this.cfg) throw {code:"not_setup", message:"接続先が設定されていません"};
    let res;
    try{
    if(method==="GET"){
      const q=new URLSearchParams(Object.assign({token:this.cfg.token}, payload));
      res=await fetch(this.cfg.api+"?"+q.toString(), {method:"GET", redirect:"follow"});
    }else{
      // text/plain で送ると、GAS でも追加の確認（プリフライト）なしで受け取れる
      res=await fetch(this.cfg.api, {method:"POST", redirect:"follow", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(Object.assign({token:this.cfg.token}, payload))});
    }
    }catch(e){
      // fetch 自体の失敗：ネットが切れているか、URL の違い・GAS のエラーページなどで返事を読めなかった
      const offline=typeof navigator!=="undefined" && navigator.onLine===false;
      throw {code:"network", message: offline ? "インターネットにつながっていません" : "保存先（GAS）に届きませんでした。接続の設定のURLを確かめてください"};
    }
    let body=null;
    try{ body=await res.json(); }catch(e){ throw {code:"bad_response", message:"窓口から正しい返事がありませんでした（URLやデプロイを確かめてください）"}; }
    if(!body || body.ok===false) throw {code:(body&&body.code)||"error", message:(body&&body.message)||"保存先でエラーが起きました"};
    return body;
  },

  /** いまの画面の状態と、前回サーバーで確定した状態の差 */
  unsent(){
    // まだ一度もサーバーから受け取っていないときは、送るものはない（初期値で上書きしないため）
    if(!this.base.settings) return {upserts:[], deletes:[], settings:null, empty:true};
    const cur=entryMap(allEntries()), base=this.base.entries;
    const upserts=[], deletes=[];
    Object.keys(cur).forEach(id=>{ if(base[id]!==cur[id]) upserts.push(JSON.parse(cur[id])); });
    Object.keys(base).forEach(id=>{ if(!(id in cur)) deletes.push(id); });
    const st=JSON.stringify(cleanSettings(S.settings));
    return {upserts, deletes, settings: st!==this.base.settings ? JSON.parse(st) : null,
            empty: !upserts.length && !deletes.length && st===this.base.settings};
  },
  /** サーバーの状態を受け取り、まだ送れていない変更を上に重ねる */
  applyServer(state, pending){
    this.base={entries:entryMap(state.entries||[]), settings:JSON.stringify(cleanSettings(state.settings))};
    const byId={}; (state.entries||[]).forEach(e=>{ const c=cleanEntry(e); byId[c.id]=c; });
    let settings=cleanSettings(state.settings);
    if(pending){
      pending.deletes.forEach(id=>{ delete byId[id]; });
      pending.upserts.forEach(e=>{ byId[e.id]=e; });
      if(pending.settings) settings=pending.settings;
    }
    const keepSel=UI.selCat;
    setEntries(Object.values(byId));
    S.settings=settings;
    if(keepSel && catOf(keepSel).gone) UI.selCat=null;
    S.loaded=true;
    this.saveCache();
  },
  saveCache(){
    LS.set(CACHE_KEY, JSON.stringify({server:this.base, local:{entries:allEntries(), settings:S.settings}}));
  },

  async fetchAll(){
    if(S.mode!=="cloud" || this.fetching || this.flushing) return;
    this.fetching=true;
    try{
      const st=await this.request("GET", {action:"all"});
      if(this.flushing){ return; }            // 送信中に届いた古い返事は使わない
      this.applyServer(st, this.unsent());
      this.ok();
      if(!this.unsent().empty) this.flush();
    }catch(e){ this.fail(e); }
    finally{ this.fetching=false; render(); }
  },

  async flush(){
    if(S.mode!=="cloud") return;
    if(this.flushing){ this.again=true; return; }
    const u=this.unsent();
    if(u.empty) return;
    this.flushing=true;
    const sentEntries=entryMap(allEntries()), sentSettings=JSON.stringify(cleanSettings(S.settings));
    try{
      const st=await this.request("POST", {action:"sync", upserts:u.upserts, deletes:u.deletes, settings:u.settings});
      // 送っている間にさらに変えた分は、もう一度送る
      const cur=entryMap(allEntries());
      const newer={upserts:[], deletes:[], settings:null};
      Object.keys(cur).forEach(id=>{ if(sentEntries[id]!==cur[id]) newer.upserts.push(JSON.parse(cur[id])); });
      Object.keys(sentEntries).forEach(id=>{ if(!(id in cur)) newer.deletes.push(id); });
      const cs=JSON.stringify(cleanSettings(S.settings)); if(cs!==sentSettings) newer.settings=JSON.parse(cs);
      this.applyServer(st, newer);
      this.ok();
      if(newer.upserts.length || newer.deletes.length || newer.settings) this.again=true;
    }catch(e){ this.fail(e); }
    finally{
      this.flushing=false;
      render();
      if(this.again && !this.error){ this.again=false; this.flush(); }
    }
  },

  ok(){ this.error=""; this.offlineNoted=false; },
  fail(e){
    const code=e && e.code;
    if(code==="bad_token" || code==="not_setup"){ this.error=e.message; S.mode="setup"; render(); return; }
    this.error=(e && e.message) || "通信できませんでした";
    if(!this.offlineNoted){ this.offlineNoted=true; toast("保存先に届きませんでした。つながったら自動で送ります"); }
  },

  /** 画面で変えた設定を送る（カテゴリ・ピン留め） */
  saveSettings(){ this.saveCache(); this.flush(); },

  /** バックアップから丸ごと入れ直す */
  async importAll(data){
    const st=await this.request("POST", {action:"import", data:{settings:data.settings, entries:data.entries}});
    this.applyServer(st, null);
    render();
  }
};
function commit(keys){
  Object.keys(S.days).forEach(k=>S.days[k].entries.sort((a,b)=>a.start-b.start));
  S.settingsDirty=false;
  Store.saveCache();
  render();
  Store.flush();
}

/* ---------- actions ---------- */
function startAct(catId, name, opts){
  if(!canAct() || !catId) return;
  UI.miniOther=false;
  const now=Date.now(), touched=new Set();
  const cur=current(), sd=currentSide();
  const side=!!(opts && opts.side) && !!cur;
  UI.sideMode=false;
  if(side){
    if(sd){ sd.e.end=now; touched.add(sd.key); }
  }else{
    if(cur){ cur.e.end=now; touched.add(cur.key); }
    if(sd){ sd.e.end=now; touched.add(sd.key); }
  }
  const k=dayKey(now);
  if(!S.days[k]) S.days[k]={entries:[]};
  const ent={id:newId(), cat:catId, name:(name||"").trim()||catOf(catId).name, start:now, end:null};
  if(side) ent.side=true;
  S.days[k].entries.push(ent);
  touched.add(k);
  UI.selCat=null;
  const inp=document.getElementById("nameInput"); if(inp) inp.value="";
  commit(touched);
  window.scrollTo({top:0,behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
}
function stopAct(){
  if(!canAct()) return;
  const cur=current(), sd=currentSide(); if(!cur && !sd) return;
  const touched=new Set();
  if(cur){ cur.e.end=Math.max(Date.now(), cur.e.start+1000); touched.add(cur.key); }
  if(sd){ sd.e.end=Math.max(Date.now(), sd.e.start+1000); touched.add(sd.key); }
  commit(touched);
  toast("記録を止めました");
}
function stopSide(){
  if(!canAct()) return;
  const sd=currentSide(); if(!sd) return;
  sd.e.end=Math.max(Date.now(), sd.e.start+1000);
  commit(new Set([sd.key]));
  toast("ながら行動「"+sd.e.name+"」を終えました");
}
function sideNowHTML(mini){
  const sd=currentSide(); if(!sd) return "";
  const c=catOf(sd.e.cat), now=Date.now();
  return '<div class="side-now'+(mini?" mini":"")+'" style="--s:'+esc(c.color)+'"><span class="side-tag">ながら</span><b title="'+esc(sd.e.name)+'">'+esc(sd.e.name)+'</b>'+
    '<span class="num" data-live-clock="'+sd.e.start+'">'+fmtClock(now-sd.e.start)+'</span>'+
    '<button class="btn ghost" data-action="stop-side">終える</button></div>';
}
function sideModeHTML(cur, mini){
  if(!cur) return "";
  if(mini) return '<button class="btn side-toggle" data-action="side-mode" aria-pressed="'+!!UI.sideMode+'">'+(UI.sideMode?"ながらで重ねる：オン":"ながらで重ねる")+'</button>';
  return '<div class="seg mode-seg" role="group" aria-label="始め方"><button data-action="side-off" aria-pressed="'+!UI.sideMode+'">切り替える</button><button data-action="side-on" aria-pressed="'+!!UI.sideMode+'">ながらで重ねる</button></div>'+
    (UI.sideMode ? '<p class="mode-note">いまの「'+esc(cur.e.name)+'」を続けたまま、次に押した行動を「ながら行動」として記録します。</p>' : '');
}
function canAct(){ return S.loaded && !S.dbError; }

/* ---------- render ---------- */
const ICON_GEAR='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>';
const ICON_L='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_R='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

function render(){
  const app=document.getElementById("app");
  const inp=document.getElementById("nameInput");
  const keep = inp ? {v:inp.value, f:document.activeElement===inp, s:inp.selectionStart, e:inp.selectionEnd} : null;
  let body;
  const ready = S.mode==="cloud" && S.loaded && !S.dbError;
  const mini = S.mode!=="setup" && isCompact();
  document.documentElement.classList.toggle("is-mini", mini);
  if(mini){
    app.innerHTML = renderMini(ready);
    restoreInput(keep);
    setTimeout(maybeHashVoice,0);
    return;
  }
  if(S.mode==="setup"){
    body = renderSetup();
  }else if(S.mode==="loading" || (S.mode==="cloud" && !S.loaded)){
    body = '<div class="loading">'+(S.slow ? "記録を読み込めていません。通信状況を確かめてください。つながると自動で表示されます。" : "読み込んでいます…")+'</div>';
  }else if(S.dbError){
    body = '<div class="loading">記録の保存先に接続できなくなりました。ページを開き直してください。</div>';
  }else{
    body = UI.tab==="log" ? renderLog() : renderAnalysis();
  }
  app.innerHTML =
    '<header class="top"><div class="top-in">'+
      '<span class="brand">タイムログ</span>'+
      '<div class="seg" role="group" aria-label="表示の切り替え">'+
        '<button data-tab="log" aria-pressed="'+(UI.tab==="log")+'">記録</button>'+
        '<button data-tab="an" aria-pressed="'+(UI.tab==="an")+'">分析</button>'+
      '</div>'+
      (finePointer() && S.mode!=="setup" ? '<button class="icon-btn" data-action="compact-on" aria-label="小さく表示" title="小さく表示">'+ICON_SHRINK+'</button>' : '')+
      '<button class="icon-btn" data-action="cats" aria-label="カテゴリを編集" title="カテゴリを編集">'+ICON_GEAR+'</button>'+
    '</div></header>'+
    '<main>'+body+footer()+'</main>';
  restoreInput(keep);
  setTimeout(maybeHashVoice,0);
}
function restoreInput(keep){
  if(!keep) return;
  const n=document.getElementById("nameInput");
  if(n){ n.value=keep.v; if(keep.f){ n.focus(); try{ n.setSelectionRange(keep.s,keep.e); }catch(e){} } }
}
const ICON_PEN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
const ICON_PLAY='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const ICON_STAR='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>';
const ICON_STAR_ON='<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>';
const ICON_MIC='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const ICON_BACK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>';
const ICON_SHRINK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
const ICON_EXPAND='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
function backHTML(back, cls){
  if(!back) return "";
  const c=catOf(back.cat);
  return '<button class="back'+(cls?" "+cls:"")+'" style="--b:'+esc(c.color)+'" data-start-cat="'+esc(back.cat)+'" data-start-name="'+esc(back.name)+'" title="'+esc(back.name+"に戻る")+'">'+ICON_BACK+'<span>戻る：<b>'+esc(back.name)+'</b></span></button>';
}
function renderMini(ready){
  let h='<div class="mini"><div class="mini-bar"><span>タイムログ</span>'+
    '<button class="mini-wide" data-action="compact-off" title="大きく表示（分析も見られます）">'+ICON_EXPAND+'<span>大きく表示</span></button>'+'</div><div class="mini-body">';
  if(!ready){
    return h+'<div class="mini-now idle">'+(S.dbError? "記録の保存先に接続できません。開き直してください。" : S.slow? "記録を読み込めていません。" : "読み込んでいます…")+'</div></div></div>';
  }
  const cur=current(), now=Date.now();
  if(cur){
    const c=catOf(cur.e.cat);
    h+='<div class="mini-now" style="--c:'+esc(c.color)+'"><div class="mini-name"><span class="rec"></span><span title="'+esc(cur.e.name)+'">'+esc(cur.e.name)+'</span></div>'+
      '<div class="mini-clock num" data-live-clock="'+cur.e.start+'">'+fmtClock(now-cur.e.start)+'</div>'+sideNowHTML(true)+'</div>';
  }else{
    h+='<div class="mini-now idle">いまは何も記録していません。下から選ぶと始まります。</div>';
  }
  const back=backTarget(cur);
  if(back || cur){
    h+='<div class="mini-row">'+backHTML(back)+(cur?'<button class="btn" data-edit="'+esc(cur.e.id)+'">直す</button><button class="btn" data-action="stop">止める</button>':'')+'</div>';
  }
  h+=sideModeHTML(cur,true);
  const pinsM=validPins().filter(p=>!(cur && p.cat===cur.e.cat && p.name===cur.e.name));
  const quick=pinsM.length ? pinsM : frequentNames(8, cur&&cur.e);
  if(quick.length){
    h+='<div class="mini-quick">'+quick.map(q=>{ const c=catOf(q.cat);
      return '<button class="chip" style="--c:'+esc(c.color)+'" data-start-cat="'+esc(q.cat)+'" data-start-name="'+esc(q.name)+'" title="'+esc(q.name+"（"+c.name+"）")+'"><i class="dot"></i><span>'+esc(q.name)+'</span></button>'; }).join("")+'</div>';
  }
  h+='<div class="mini-other">';
  if(UI.miniOther || !quick.length){
    h+='<p class="sub-note" style="margin:10px 0 6px">'+(quick.length?"カテゴリを選んでください":"始める行動のカテゴリを選んでください")+'</p><div class="mini-quick">'+activeCats().map(c=>
      '<button class="chip" style="--c:'+esc(c.color)+'" data-cat="'+esc(c.id)+'" aria-pressed="'+(UI.selCat===c.id)+'"><i class="dot"></i><span>'+esc(c.name)+'</span></button>').join("")+'</div>';
    if(UI.selCat){
      h+='<div class="row"><input id="nameInput" type="text" autocomplete="off" placeholder="'+esc(catOf(UI.selCat).name)+'で何をする？" aria-label="行動の名前"><button class="btn primary" data-action="start">開始</button></div>';
    }
  }else{
    h+='<button class="link" data-action="mini-other">ほかの行動を始める</button>';
  }
  return h+'</div></div></div>';
}
function footer(){
  if(S.mode!=="cloud") return "";
  const sync = Store.error ? '<span class="sync-state off">'+(Store.unsent().empty ? '保存先とつながっていません' : '未送信の変更があります')+'（'+esc(Store.error)+'）</span>' :
               (!Store.unsent().empty ? '<span class="sync-state">送信中…</span>' : '<span class="sync-state">保存済み</span>');
  return '<div class="foot">'+sync+
    '<div class="foot-links"><button class="link" data-action="shortcuts">ショートカット用のURL</button>'+
    '<button class="link" data-action="backup">バックアップ</button>'+
    '<button class="link" data-action="setup">接続の設定</button></div>'+
    '<p>記録はあなたの Google スプレッドシートに保存されます。</p></div>';
}

function renderLog(){
  const cur=current(), now=Date.now();
  let h="";
  if(cur){
    const c=catOf(cur.e.cat);
    h+='<section class="now" style="--c:'+esc(c.color)+'" aria-live="polite">'+
      '<div class="now-label"><span class="rec"></span>記録中</div>'+
      '<div class="now-name">'+esc(cur.e.name)+'</div>'+
      '<div class="now-cat">'+esc(c.name)+'</div>'+
      '<div class="now-clock num" data-live-clock="'+cur.e.start+'">'+fmtClock(now-cur.e.start)+'</div>'+
      '<div class="now-foot"><span class="num">'+hm(cur.e.start)+' から</span>'+
      '<span class="row"><button class="btn ghost" data-edit="'+esc(cur.e.id)+'">直す</button><button class="btn" data-action="stop">記録を止める</button></span></div>'+
      sideNowHTML(false)+
      backHTML(backTarget(cur))+
    '</section>';
  }else{
    h+='<section class="now idle"><p class="idle-msg" style="margin:0">いまは何も記録していません</p></section>';
  }

  // next action
  h+='<div style="margin-top:16px"><button class="link" data-action="add" data-day="'+todayKey()+'">＋ 記録し忘れた行動を追加する</button></div>';
  h+='<section class="section" style="margin-top:14px"><h2 class="h2">次の行動</h2>';
  h+=sideModeHTML(cur,false);
  const pins=validPins();
  if(pins.length){
    h+='<div class="pin-head"><span>ピン留めした行動</span><span class="row" style="gap:16px"><button class="link" data-action="pin-add">＋ 追加</button><button class="link" data-action="pin-edit">'+(UI.pinEdit?"完了":"ピン留めを外す")+'</button></span></div>'+
      '<div class="chips" style="margin-bottom:14px">'+pins.map(p=>{
      const c=catOf(p.cat), isCur=cur && cur.e.cat===p.cat && cur.e.name===p.name;
      if(UI.pinEdit) return '<button class="chip pin-x" style="--c:'+esc(c.color)+'" data-unpin-cat="'+esc(p.cat)+'" data-unpin-name="'+esc(p.name)+'" aria-label="'+esc(p.name+"のピン留めを外す")+'"><i class="dot"></i><span>'+esc(p.name)+'</span><b aria-hidden="true">×</b></button>';
      return '<button class="chip" style="--c:'+esc(c.color)+'" data-start-cat="'+esc(p.cat)+'" data-start-name="'+esc(p.name)+'" title="'+esc(c.name)+'"'+(isCur?' disabled':'')+'><i class="dot"></i><span>'+esc(p.name)+(isCur?'（記録中）':'')+'</span></button>';
    }).join("")+'</div>';
  }
  if(!pins.length) h+='<div class="pin-head"><span>ピン留めした行動（まだありません）</span><button class="link" data-action="pin-add">＋ 追加</button></div>';
  h+='<div class="cat-divider"></div>';
  h+='<div class="cats">'+activeCats().map(c=>
    '<button class="cat" style="--c:'+esc(c.color)+'" data-cat="'+esc(c.id)+'" aria-pressed="'+(UI.selCat===c.id)+'"><i class="dot"></i>'+esc(c.name)+'</button>'
  ).join("")+'<button class="cat cat-add" data-action="cat-add">＋ カテゴリを追加</button></div>';
  if(UI.selCat){
    const c=catOf(UI.selCat);
    const rc=recentNames(UI.selCat,6);
    h+='<div class="next" style="--c:'+esc(c.color)+'">'+
      '<p class="next-title"><i class="dot"></i>'+esc(c.name)+'で何をしますか</p>'+
      '<div class="row"><input id="nameInput" type="text" enterkeyhint="go" autocomplete="off" placeholder="例：'+esc(placeholderFor(c.id))+'" aria-label="行動の名前">'+
      '<button class="btn primary" data-action="start" style="white-space:nowrap">開始</button></div>'+
      (rc.length ? '<p class="sub-note">最近の'+esc(c.name)+'</p><div class="chips">'+rc.map(r=>
        '<button class="chip" style="--c:'+esc(c.color)+'" data-start-cat="'+esc(r.cat)+'" data-start-name="'+esc(r.name)+'"><span>'+esc(r.name)+'</span></button>').join("")+'</div>'
        : '<p class="sub-note">名前を空のまま開始すると「'+esc(c.name)+'」として記録します。</p>')+
    '</div>';
  }
  h+='</section>';

  // today
  const tk=todayKey(), a=dayStart(tk), b=a+24*H;
  const items=clip(a,b), itemsAll=clip(a,b,"all");
  h+='<section class="section"><h2 class="h2">今日の記録<small class="num">'+(items.length? "合計 "+fmtDur(items.reduce((s,i)=>s+(i.t-i.s),0)) : "")+'</small></h2>';
  if(itemsAll.length){
    h+=ribbonHTML(a,b,items)+'<p class="sub-note" style="margin:12px 0 8px">行を押すと修正・削除、▶でもう一度始める、☆でピン留めできます</p>';
    h+=listHTML(itemsAll.slice().reverse());
  }else{
    h+='<div class="empty">まだ記録がありません</div>';
  }
  h+='</section>';
  return h;
}
function placeholderFor(id){
  return ({dx:"AI駆動開発の調査",ca:"1on1の準備",om:"インタビュー記事の執筆",side:"Uber Eats配達",study:"NestJSの学習",meal:"昼ごはん",home:"洗濯",move:"通勤",fun:"ゲーム",other:"買い物"})[id] || "やったこと";
}

function ribbonHTML(a,b,items){
  let lo,hi;
  if(items.length){
    lo=Math.max(a,floorHour(items[0].s));
    hi=Math.min(b,ceilHour(Math.max.apply(null,items.map(i=>i.t))));
  }else{ lo=a+8*H; hi=a+20*H; }
  if(hi-lo<6*H){ hi=Math.min(b,lo+6*H); if(hi-lo<6*H) lo=Math.max(a,hi-6*H); }
  const span=hi-lo;
  let s='<div class="ribbon" role="img" aria-label="時間帯ごとの記録">';
  for(const i of items){
    const c=catOf(i.e.cat);
    s+='<div class="seg-bar" style="--c:'+esc(c.color)+';left:'+((i.s-lo)/span*100).toFixed(3)+'%;width:'+((i.t-i.s)/span*100).toFixed(3)+'%" title="'+esc(hm(i.s)+"–"+hm(i.t)+" "+i.e.name)+'"></div>';
  }
  s+='</div><div class="ticks num">';
  const step = span>16*H ? 4*H : span>10*H ? 3*H : span>6*H ? 2*H : H;
  for(let t=lo;t<=hi;t+=step){
    const pos=(t-lo)/span*100;
    const label = t-a>=24*H ? "24" : String(new Date(t).getHours());
    const cls = t===lo ? "first" : (hi-t<step*0.5 && t!==lo ? "last" : "");
    s+='<span class="'+cls+'" style="left:'+pos.toFixed(3)+'%">'+label+'時</span>';
  }
  s+='</div><div class="legend-note"><i></i>記録のない時間</div>';
  return s;
}
function listHTML(items){
  const now=Date.now();
  return '<div class="list">'+items.map(i=>{
    const e=i.e, c=catOf(e.cat), run=e.end==null;
    const dur=(run? now : e.end)-e.start;
    const pinned=isPinned(e.cat,e.name);
    return '<div class="item'+(run?" running":"")+(e.side?" side":"")+'" style="--c:'+esc(c.color)+'">'+
      '<span class="item-bar"></span>'+
      '<button class="item-main" data-edit="'+esc(e.id)+'" aria-label="'+esc(e.name+"を直す")+'">'+
        '<span class="item-time num">'+hm(e.start)+'<br>'+(run?"記録中":hm(e.end))+'</span>'+
        '<span><span class="item-name">'+esc(e.name)+'</span><br><span class="item-cat">'+esc(c.name)+(e.side?'<span class="tag-side">ながら</span>':'')+'</span></span>'+
        '<span class="item-dur num"'+(run?' data-live-dur="'+e.start+'"':'')+'>'+(run? fmtShort(dur) : fmtDur(dur))+'</span>'+
        '<span class="item-edit" aria-hidden="true">'+ICON_PEN+'</span>'+
      '</button>'+
      (run || c.gone ? '<span></span>' : '<button class="item-act" data-start-cat="'+esc(e.cat)+'" data-start-name="'+esc(e.name)+'" title="もう一度始める" aria-label="'+esc(e.name+"をもう一度始める")+'">'+ICON_PLAY+'</button>')+
      (c.gone ? '<span></span>' : '<button class="item-act'+(pinned?" on":"")+'" data-pin-cat="'+esc(e.cat)+'" data-pin-name="'+esc(e.name)+'" aria-pressed="'+pinned+'" title="'+(pinned?"ピン留めを外す":"ピン留めする")+'">'+(pinned?ICON_STAR_ON:ICON_STAR)+'</button>')+
    '</div>';
  }).join("")+'</div>';
}
function rangeInfo(){
  const tk=todayKey();
  if(UI.range==="day"){
    const k=addDays(tk,-UI.dayOffset); const a=dayStart(k);
    return {keys:[k], a, b:a+24*H, n:1, key:k};
  }
  const n=UI.range==="7"?7:30, keys=[];
  for(let i=n-1;i>=0;i--) keys.push(addDays(tk,-i));
  return {keys, a:dayStart(keys[0]), b:dayStart(tk)+24*H, n};
}
function renderAnalysis(){
  const R=rangeInfo(), items=clip(R.a,R.b);
  const total=items.reduce((s,i)=>s+(i.t-i.s),0);
  const ids=new Set(items.map(i=>i.e.id));
  let h='<div class="an-head"><div class="seg" role="group" aria-label="期間">'+
    [["day","1日"],["7","7日間"],["30","30日間"]].map(([v,l])=>'<button data-range="'+v+'" aria-pressed="'+(UI.range===v)+'">'+l+'</button>').join("")+'</div>';
  if(UI.range==="day"){
    h+='<div class="daynav"><button class="icon-btn" data-action="prev" aria-label="前の日">'+ICON_L+'</button>'+
      '<strong>'+(UI.dayOffset===0?"今日":esc(dayLabel(R.key)))+'</strong>'+
      '<button class="icon-btn" data-action="next" aria-label="次の日"'+(UI.dayOffset===0?" disabled":"")+'>'+ICON_R+'</button></div>';
  }
  h+='</div>';

  // stats
  if(UI.range==="day"){
    h+='<div class="stats">'+stat(fmtShort(total),"記録した時間")+stat(ids.size+"件","行動の数")+stat(ids.size? fmtShort(total/ids.size):"–","1件あたり")+'</div>';
  }else{
    h+='<div class="stats">'+stat(fmtShort(total),"記録した時間")+stat(fmtShort(total/R.n),"1日あたり")+stat((ids.size/R.n).toFixed(1)+"回","1日の切り替え")+'</div>';
  }

  if(!items.length){
    h+='<div class="section"><div class="empty">この期間の記録はまだありません</div></div>';
    if(UI.range==="day") h+='<div style="margin-top:10px"><button class="link" data-action="add" data-day="'+R.key+'">この日の行動を追加する</button></div>';
    return h;
  }

  // timeline / stack
  if(UI.range==="day"){
    h+='<section class="section"><h2 class="h2">1日の流れ</h2>'+ribbonHTML(R.a,R.b,items)+'</section>';
  }else{
    h+='<section class="section"><h2 class="h2">日ごとの内訳</h2>'+stackHTML(R.keys)+'</section>';
  }

  // categories
  const byCat={};
  items.forEach(i=>{ byCat[i.e.cat]=(byCat[i.e.cat]||0)+(i.t-i.s); });
  const catRows=Object.entries(byCat).sort((x,y)=>y[1]-x[1]);
  const maxC=catRows[0][1];
  h+='<section class="section"><h2 class="h2">カテゴリ別</h2><div class="bars">'+catRows.map(([id,v])=>{
    const c=catOf(id);
    return '<div class="bar-row" style="--c:'+esc(c.color)+'"><span class="label"><i class="dot"></i><span>'+esc(c.name)+'</span></span>'+
      '<span class="val num">'+fmtShort(v)+'（'+Math.round(v/total*100)+'%）</span>'+
      '<span class="bar-track"><span class="bar-fill" style="display:block;width:'+(v/maxC*100).toFixed(2)+'%"></span></span></div>';
  }).join("")+'</div></section>';

  // work ratio
  const w={dx:byCat.dx||0, ca:byCat.ca||0, om:byCat.om||0};
  const ws=w.dx+w.ca+w.om;
  if(ws>0 && ["dx","ca","om"].every(id=>S.settings.categories.some(c=>c.id===id))){
    const r=id=>(w[id]/ws*10);
    const part=(id,val,tot)=>{ const c=catOf(id); const p=val/tot*100; return p>0? '<i style="--c:'+esc(c.color)+';width:'+p.toFixed(2)+'%">'+(p>=12? (id==="dx"?val.toFixed(1):val.toFixed(1)):"")+'</i>' : ""; };
    h+='<section class="section"><h2 class="h2">本業3部門の配分<small>目安 7 : 1.5 : 1.5</small></h2><div class="ratio">'+
      '<div class="ratio-line"><span>実際</span><div class="ratio-bar">'+part("dx",r("dx"),10)+part("ca",r("ca"),10)+part("om",r("om"),10)+'</div></div>'+
      '<div class="ratio-line"><span>目安</span><div class="ratio-bar">'+part("dx",IDEAL.dx,10)+part("ca",IDEAL.ca,10)+part("om",IDEAL.om,10)+'</div></div>'+
      '<div class="ratio-keys">'+["dx","ca","om"].map(id=>{const c=catOf(id);return '<span><i class="dot" style="--c:'+esc(c.color)+'"></i>'+esc(c.name)+' '+fmtShort(w[id])+'</span>';}).join("")+'</div>'+
    '</div></section>';
  }

  // ranking
  const byName={};
  items.forEach(i=>{ const k=i.e.cat+"\u0001"+i.e.name; if(!byName[k]) byName[k]={cat:i.e.cat,name:i.e.name,ms:0,ids:new Set()}; byName[k].ms+=i.t-i.s; byName[k].ids.add(i.e.id); });
  const ranks=Object.values(byName).sort((x,y)=>y.ms-x.ms).slice(0,10);
  h+='<section class="section"><h2 class="h2">時間を使った行動<small>上位'+ranks.length+'件</small></h2><div class="rank">'+ranks.map((r,idx)=>{
    const c=catOf(r.cat);
    return '<div class="rank-row" style="--c:'+esc(c.color)+'"><span class="pos num">'+(idx+1)+'</span>'+
      '<span class="nm"><i class="dot"></i><span>'+esc(r.name)+'</span></span>'+
      '<span class="v num">'+fmtShort(r.ms)+'<small>'+r.ids.size+'回</small></span></div>';
  }).join("")+'</div></section>';

  // side activities
  const sideItems=clip(R.a,R.b,"side");
  if(sideItems.length){
    const sTot=sideItems.reduce((x,i)=>x+(i.t-i.s),0);
    const g={};
    sideItems.forEach(si=>{
      const k=si.e.cat+"\u0001"+si.e.name;
      if(!g[k]) g[k]={cat:si.e.cat,name:si.e.name,ms:0,ids:new Set(),on:{}};
      g[k].ms+=si.t-si.s; g[k].ids.add(si.e.id);
      items.forEach(m=>{ const o=Math.min(si.t,m.t)-Math.max(si.s,m.s); if(o>=1000) g[k].on[m.e.cat]=(g[k].on[m.e.cat]||0)+o; });
    });
    const rows=Object.values(g).sort((x,y)=>y.ms-x.ms);
    h+='<section class="section"><h2 class="h2">ながら行動<small>合計 '+fmtShort(sTot)+'</small></h2>'+
      '<p class="sub-note" style="margin:-4px 0 10px">メインの行動に重ねた時間です。上の合計やカテゴリ別には含めていません。</p><div class="rank">'+rows.map(r=>{
        const c=catOf(r.cat);
        const on=Object.entries(r.on).sort((x,y)=>y[1]-x[1]).slice(0,2).map(([id,v])=>catOf(id).name+"中 "+fmtShort(v)).join("、");
        return '<div class="rank-row" style="--c:'+esc(c.color)+';grid-template-columns:1fr auto"><span class="nm" style="flex-wrap:wrap"><i class="dot"></i><span>'+esc(r.name)+'</span>'+(on?'<small class="side-on">'+esc(on)+'</small>':'')+'</span>'+
          '<span class="v num">'+fmtShort(r.ms)+'<small>'+r.ids.size+'回</small></span></div>';
      }).join("")+'</div></section>';
  }

  // list for day
  if(UI.range==="day"){
    h+='<section class="section"><h2 class="h2">この日の記録<small>押すと直せます</small></h2>'+listHTML(clip(R.a,R.b,"all"))+
      '<div style="margin-top:10px"><button class="link" data-action="add" data-day="'+R.key+'">この日の行動を追加する</button></div></section>';
  }
  h+='<div class="section"><button class="btn" data-action="csv">この期間の記録をCSVで書き出す</button></div>';
  return h;
}
function stat(v,l){ return '<div class="stat"><b class="num">'+esc(v)+'</b><span>'+esc(l)+'</span></div>'; }
function stackHTML(keys){
  const order=S.settings.categories.map(c=>c.id);
  const data=keys.map(k=>{
    const a=dayStart(k), by={}; let tot=0;
    clip(a,a+24*H).forEach(i=>{ const d=i.t-i.s; by[i.e.cat]=(by[i.e.cat]||0)+d; tot+=d; });
    return {k,by,tot};
  });
  const max=Math.max(H, ...data.map(d=>d.tot));
  const every = keys.length>10 ? 5 : 1;
  let s='<div class="stack-max num">いちばん長い日 '+fmtShort(Math.max(...data.map(d=>d.tot)))+'</div><div class="stack">';
  data.forEach(d=>{
    const cats=Object.keys(d.by).sort((x,y)=>{ const ix=order.indexOf(x), iy=order.indexOf(y); return (ix<0?99:ix)-(iy<0?99:iy); });
    s+='<div class="col" style="height:'+(d.tot/max*100).toFixed(2)+'%" title="'+esc(dayLabel(d.k)+" "+fmtShort(d.tot))+'">'+
      cats.map(id=>'<i style="--c:'+esc(catOf(id).color)+';height:'+(d.by[id]/d.tot*100).toFixed(2)+'%"></i>').join("")+'</div>';
  });
  s+='</div><div class="col-labels num">';
  data.forEach((d,idx)=>{
    const dt=new Date(dayStart(d.k));
    const show = keys.length<=10 || (keys.length-1-idx)%every===0;
    s+='<span>'+(show? (keys.length<=10? WD[dt.getDay()] : (dt.getMonth()+1)+"/"+dt.getDate()) : "")+'</span>';
  });
  return s+'</div>';
}

/* ---------- modals ---------- */
const modalRoot=document.getElementById("modal");
let lastFocus=null;
let modalOnClose=null;
function openModal(html, setup, opts){
  lastFocus=document.activeElement;
  modalOnClose=null;
  modalRoot.innerHTML='<div class="overlay'+(opts && opts.top ? ' top' : '')+'" data-close="1"><div class="sheet" role="dialog" aria-modal="true">'+html+'</div></div>';
  const sheet=modalRoot.querySelector(".sheet");
  setup && setup(sheet);
  if(finePointer()){ const f=sheet.querySelector("input,select,button"); f && f.focus(); }
}
function closeModal(){ if(modalOnClose){ const f=modalOnClose; modalOnClose=null; try{ f(); }catch(e){} } modalRoot.innerHTML=""; if(lastFocus && document.contains(lastFocus)) lastFocus.focus(); render(); }
modalRoot.addEventListener("click",e=>{ if(e.target.dataset && e.target.dataset.close) closeModal(); });
document.addEventListener("keydown",e=>{ if(e.key==="Escape" && modalRoot.innerHTML) closeModal(); });

function catOptions(sel){
  const list=S.settings.categories.slice();
  if(sel && !list.some(c=>c.id===sel)) list.push(catOf(sel));
  return list.map(c=>'<option value="'+esc(c.id)+'"'+(c.id===sel?" selected":"")+'>'+esc(c.name)+'</option>').join("");
}
function entryModal(entryId, defaultDay){
  if(!canAct()) return;
  const found=entryId? findEntry(entryId) : null;
  const isRun=found && found.e.end==null;
  let date, st, en, cat, name, side=false;
  if(found){
    date=dayKey(found.e.start); st=hm(found.e.start); en=isRun?"":hm(found.e.end); cat=found.e.cat; name=found.e.name; side=!!found.e.side;
  }else{
    date=defaultDay||todayKey();
    const prev=clip(dayStart(date),dayStart(date)+24*H).filter(i=>i.e.end!=null).pop();
    const base = prev ? prev.e.end : (date===todayKey()? Date.now()-30*MIN : dayStart(date)+9*H);
    const sb=Math.floor(base/(5*MIN))*5*MIN;
    st=hm(sb); en=hm(Math.min(sb+30*MIN, dayStart(date)+24*H-MIN)); cat=activeCats()[0]?.id||"other"; name="";
  }
  openModal(
    '<h3>'+(found?"記録を直す":"行動を追加する")+'</h3>'+
    '<div class="field"><label for="f-cat">カテゴリ</label><select id="f-cat">'+catOptions(cat)+'</select></div>'+
    '<div class="field"><label for="f-name">行動の名前</label><input id="f-name" type="text" value="'+esc(name)+'" autocomplete="off"></div>'+
    '<div class="field"><label for="f-date">日付（始めた日）</label><input id="f-date" type="date" value="'+date+'"></div>'+
    '<div class="grid2"><div class="field"><label for="f-st">開始</label><input id="f-st" type="time" value="'+st+'"></div>'+
    '<div class="field"><label for="f-en">終了</label><input id="f-en" type="time" value="'+en+'"></div></div>'+
    (isRun? '<p class="sub-note" style="margin-top:-4px">終了を空のままにすると、記録中のまま続きます。</p>' : '<p class="sub-note" style="margin-top:-4px">終了が開始より前なら、日付をまたいだものとして扱います。</p>')+
    '<label class="chk"><input type="checkbox" id="f-side"'+(side?" checked":"")+'>ながら行動（メインの行動に重ねて記録）</label>'+
    '<p class="err" id="f-err" role="alert"></p>'+
    '<div class="sheet-actions">'+(found?'<button class="btn danger" id="f-del">削除</button>':'')+
    '<span class="right"><button class="btn ghost" id="f-cancel">やめる</button><button class="btn primary" id="f-save">保存</button></span></div>',
    sheet=>{
      const $=id=>sheet.querySelector("#"+id);
      $("f-cancel").onclick=closeModal;
      if(found){
        let armed=false;
        $("f-del").onclick=()=>{
          if(!armed){ armed=true; $("f-del").textContent="もう一度押すと削除"; return; }
          const day=S.days[found.key]; if(day) day.entries=day.entries.filter(x=>x.id!==found.e.id);
          modalRoot.innerHTML=""; commit(new Set([found.key])); toast("削除しました");
        };
      }
      $("f-save").onclick=()=>{
        const err=m=>{ $("f-err").textContent=m; };
        const c=$("f-cat").value, nm=$("f-name").value.trim()||catOf(c).name;
        const d=$("f-date").value, sv=$("f-st").value, ev=$("f-en").value;
        if(!d || !sv) return err("日付と開始時刻を入れてください");
        const sameDay = found && d===dayKey(found.e.start);
        const s = (sameDay && sv===hm(found.e.start)) ? found.e.start : dayStart(d)+toMin(sv)*MIN;
        let t=null;
        if(ev){
          if(sameDay && found.e.end!=null && ev===hm(found.e.end)) t=found.e.end;
          else { t=dayStart(d)+toMin(ev)*MIN; if(t===s) return err("終了は開始より後の時刻にしてください"); if(t<s) t+=24*H; }
          if(t<=s) return err("終了は開始より後の時刻にしてください");
        }
        else if(!isRun) return err("終了時刻を入れてください");
        if(t==null && s>Date.now()) return err("開始時刻が今より後になっています");
        if(t!=null && t>Date.now()+MIN && !(found && found.e.end!=null && t===found.e.end)) return err("終了時刻が今より後になっています");
        const touched=new Set();
        const id=found? found.e.id : newId();
        if(found){ const day=S.days[found.key]; if(day) day.entries=day.entries.filter(x=>x.id!==id); touched.add(found.key); }
        const isSide=$("f-side").checked;
        if(t==null){ const other=isSide? currentSide() : current(); if(other){ other.e.end=Math.max(other.e.start+1000, s); touched.add(other.key); } }
        const k=dayKey(s);
        if(!S.days[k]) S.days[k]={entries:[]};
        const ne={id, cat:c, name:nm, start:s, end:t}; if(isSide) ne.side=true;
        S.days[k].entries.push(ne);
        touched.add(k);
        modalRoot.innerHTML="";
        commit(touched);
        toast("保存しました");
      };
    });
}
function countByCat(){
  const m={};
  for(const day of Object.values(S.days)) for(const e of day.entries) m[e.cat]=(m[e.cat]||0)+1;
  return m;
}
function catsModal(addNew){
  if(!canAct()) return;
  let list=S.settings.categories.map(c=>({id:c.id,name:c.name,color:c.color}));
  const removals=[]; // {id, to}
  const counts=countByCat();
  let confirming=null;
  const rows=()=>list.map((c,i)=>{
    let r='<div class="cat-edit">'+
      '<input type="color" value="'+esc(c.color)+'" data-i="'+i+'" data-f="color" aria-label="色">'+
      '<input type="text" value="'+esc(c.name)+'" data-i="'+i+'" data-f="name" aria-label="カテゴリ名" placeholder="カテゴリ名">'+
      '<button class="btn danger del" data-i="'+i+'" data-f="del">削除</button></div>';
    if(confirming===c.id){
      const n=counts[c.id]||0;
      const others=list.filter(o=>o.id!==c.id);
      r+='<div class="cat-confirm"><p>このカテゴリの記録が'+n+'件あります。記録を移す先を選んでください。</p><div class="row">'+
        '<select data-f="to" aria-label="移す先">'+others.map(o=>'<option value="'+esc(o.id)+'">'+esc(o.name||"（名前なし）")+'</option>').join("")+'</select>'+
        '<button class="btn danger" data-i="'+i+'" data-f="move">移して削除</button><button class="btn ghost" data-f="nomove">やめる</button></div></div>';
    }
    return r;
  }).join("");
  openModal(
    '<h3>カテゴリ</h3>'+
    '<div id="c-rows"></div><button class="link" id="c-add">カテゴリを追加する</button>'+
    '<p class="err" id="c-err" role="alert"></p>'+
    '<div class="sheet-actions"><span class="right"><button class="btn ghost" id="c-cancel">やめる</button><button class="btn primary" id="c-save">保存</button></span></div>',
    sheet=>{
      const box=sheet.querySelector("#c-rows"), errEl=sheet.querySelector("#c-err");
      const draw=()=>{ box.innerHTML=rows(); };
      draw();
      box.addEventListener("input",e=>{ const i=+e.target.dataset.i, f=e.target.dataset.f; if(f==="color"||f==="name") list[i][f]=e.target.value; });
      box.addEventListener("click",e=>{
        const b=e.target.closest("button"); if(!b) return;
        const f=b.dataset.f, i=+b.dataset.i;
        errEl.textContent="";
        if(f==="del"){
          if(list.length<=1){ errEl.textContent="カテゴリは1つ以上必要です"; return; }
          const c=list[i];
          if(!(counts[c.id]>0)){ list.splice(i,1); removals.push({id:c.id,to:null}); confirming=null; draw(); return; }
          confirming = confirming===c.id ? null : c.id; draw();
        }else if(f==="move"){
          const to=box.querySelector('select[data-f="to"]').value;
          const c=list[i];
          removals.push({id:c.id,to});
          counts[to]=(counts[to]||0)+(counts[c.id]||0); counts[c.id]=0;
          list.splice(i,1); confirming=null; draw();
        }else if(f==="nomove"){ confirming=null; draw(); }
      });
      sheet.querySelector("#c-add").onclick=()=>{
        list.push({id:"c"+newId(), name:"", color:"#6B7F99"}); draw();
        const ins=box.querySelectorAll('input[type="text"]'); ins[ins.length-1].focus();
      };
      sheet.querySelector("#c-cancel").onclick=closeModal;
      if(addNew) setTimeout(()=>sheet.querySelector("#c-add").click(),0);
      sheet.querySelector("#c-save").onclick=()=>{
        list=list.filter(c=>c.name.trim() || S.settings.categories.some(o=>o.id===c.id));
        if(list.some(c=>!c.name.trim())){ errEl.textContent="名前が空のカテゴリがあります"; return; }
        if(!list.length){ errEl.textContent="カテゴリは1つ以上必要です"; return; }
        list.forEach(c=>{ c.name=c.name.trim(); });
        // move records of deleted categories
        const resolve=id=>{ let t=id, guard=0; while(guard++<50){ const r=removals.find(x=>x.id===t); if(!r||!r.to) break; t=r.to; } return t; };
        const touched=new Set();
        const moving=removals.filter(r=>r.to);
        if(moving.length){
          for(const [key,day] of Object.entries(S.days)) for(const e of day.entries){
            if(moving.some(r=>r.id===e.cat)){ e.cat=resolve(e.cat); touched.add(key); }
          }
        }
        const seenPin=new Set();
        const pins=(S.settings.pins||[]).map(p=>({cat:resolve(p.cat),name:p.name}))
          .filter(p=>list.some(c=>c.id===p.cat))
          .filter(p=>{ const k=p.cat+"\u0001"+p.name; if(seenPin.has(k)) return false; seenPin.add(k); return true; });
        S.settings={categories:list, pins};
        if(UI.selCat && catOf(UI.selCat).gone) UI.selCat=null;
        modalRoot.innerHTML="";
        commit(touched);
        toast("カテゴリを保存しました");
      };
    });
}

/* ---------- category quick start ---------- */
function catStartModal(catId){
  if(!canAct()) return;
  const c=catOf(catId);
  const rc=recentNames(catId,6);
  openModal(
    '<h3 style="display:flex;align-items:center;gap:8px"><i class="dot" style="--c:'+esc(c.color)+'"></i>'+esc(c.name)+'で何をしますか</h3>'+
    '<div class="row"><input id="q-name" type="text" enterkeyhint="go" autocomplete="off" placeholder="例：'+esc(placeholderFor(c.id))+'" aria-label="行動の名前"><button class="btn primary" id="q-go" style="white-space:nowrap">開始</button></div>'+
    (rc.length ? '<p class="sub-note">最近の'+esc(c.name)+'</p><div class="chips" id="q-recent">'+rc.map((r,i)=>'<button class="chip" style="--c:'+esc(c.color)+'" data-i="'+i+'"><span>'+esc(r.name)+'</span></button>').join("")+'</div>'
      : '<p class="sub-note">名前を空のまま開始すると「'+esc(c.name)+'」として記録します。</p>')+
    '<div class="sheet-actions" style="margin-top:12px"><span class="right"><button class="btn ghost" id="q-cancel">やめる</button></span></div>',
    sheet=>{
      const $=id=>sheet.querySelector("#"+id);
      const go=name=>{ const side=UI.sideMode; modalRoot.innerHTML=""; startAct(catId, name, {side}); };
      $("q-go").onclick=()=>go($("q-name").value);
      $("q-name").addEventListener("keydown",e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); go($("q-name").value); } });
      const rec=$("q-recent"); if(rec) rec.onclick=e=>{ const b=e.target.closest("[data-i]"); if(!b) return; go(rc[+b.dataset.i].name); };
      $("q-cancel").onclick=closeModal;
      try{ $("q-name").focus(); }catch(e){}
    }, {top:true});
}

/* ---------- pin add ---------- */
function pinAddModal(){
  if(!canAct()) return;
  const names=recentNames(null,30);
  openModal(
    '<h3>ピン留めを追加</h3>'+
    '<div class="field"><label for="p-cat">カテゴリ</label><select id="p-cat">'+catOptions((activeCats()[0]||{}).id)+'</select></div>'+
    '<div class="field"><label for="p-name">行動の名前</label><input id="p-name" type="text" autocomplete="off" placeholder="例：記事執筆"></div>'+
    (names.length ? '<p class="sub-note" style="margin:-2px 0 6px">最近の行動から選ぶこともできます</p><div class="chips" id="p-recent" style="margin-bottom:12px">'+names.map((r,i)=>{ const c=catOf(r.cat); return '<button class="chip" style="--c:'+esc(c.color)+'" data-i="'+i+'"><i class="dot"></i><span>'+esc(r.name)+'</span></button>'; }).join("")+'</div>' : '')+
    '<p class="sub-note">Siriでこの名前を話すと、このカテゴリで記録されます。</p>'+
    '<p class="err" id="p-err" role="alert"></p>'+
    '<div class="sheet-actions"><span class="right"><button class="btn ghost" id="p-cancel">やめる</button><button class="btn primary" id="p-save">追加</button></span></div>',
    sheet=>{
      const $=id=>sheet.querySelector("#"+id);
      $("p-cancel").onclick=closeModal;
      const rec=$("p-recent");
      if(rec) rec.onclick=e=>{ const b=e.target.closest("[data-i]"); if(!b) return; const r=names[+b.dataset.i]; $("p-cat").value=r.cat; $("p-name").value=r.name; $("p-err").textContent=""; };
      $("p-save").onclick=()=>{
        const cat=$("p-cat").value, name=$("p-name").value.trim();
        if(!name){ $("p-err").textContent="行動の名前を入れてください"; return; }
        if(isPinned(cat,name)){ $("p-err").textContent="すでにピン留めされています"; return; }
        modalRoot.innerHTML="";
        togglePin(cat,name);
      };
    });
}

/* ---------- 接続の設定 ---------- */
function renderSetup(){
  const c=Store.cfg||{};
  return '<section class="section setup">'+
    '<h2 class="h2">保存先（GAS）とつなぐ</h2>'+
    (Store.error ? '<p class="err">'+esc(Store.error)+'</p>' : '')+
    '<p class="sub-note">GAS のエディタで <b>showSetupLink</b> を実行すると出てくる「設定用リンク」をこの端末で開くと、自動で入ります。手で入れる場合は、ウェブアプリの URL と合言葉（token）を貼り付けてください。</p>'+
    '<div class="field"><label for="cfg-api">ウェブアプリの URL</label><input id="cfg-api" type="text" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" value="'+esc(c.api||"")+'"></div>'+
    '<div class="field"><label for="cfg-token">合言葉（token）</label><input id="cfg-token" type="text" autocomplete="off" value="'+esc(c.token||"")+'"></div>'+
    '<button class="btn primary" data-action="cfg-save">つなぐ</button>'+
  '</section>';
}
function saveSetupForm(){
  const api=document.getElementById("cfg-api").value.trim(), token=document.getElementById("cfg-token").value.trim();
  if(!/^https:\/\/script\.google(usercontent)?\.com\//.test(api) || !token){ toast("URL と合言葉を入れてください"); return; }
  Store.saveConfig(api, token);
  Store.error="";
  S.mode="cloud";
  render();
  Store.flush().then(()=>Store.fetchAll());
}

/* ---------- ショートカット用の URL ---------- */
function apiLink(params){
  if(!Store.cfg) return "";
  return Store.cfg.api+"?"+new URLSearchParams(Object.assign({token:Store.cfg.token}, params)).toString();
}
function shortcutModal(){
  if(!Store.cfg){ toast("先に保存先とつないでください"); return; }
  const items=[
    {label:"声で記録（汎用）", sub:"最後に話した言葉をつなげる", url:apiLink({action:"voice", format:"text"})+"&text="},
    {label:"いま記録中のもの", sub:"Siriに読み上げてもらう・ウィジェット用", url:apiLink({action:"status", format:"text"})}
  ];
  validPins().forEach(p=>items.push({label:p.name, sub:catOf(p.cat).name, url:apiLink({action:"voice", format:"text", text:p.name})}));
  items.push({label:"戻る", sub:"中断前の行動に戻る", url:apiLink({action:"voice", format:"text", text:"戻る"})});
  items.push({label:"記録を止める", sub:"メインもながらも止める", url:apiLink({action:"voice", format:"text", text:"記録止めて"})});
  openModal(
    '<h3>ショートカット用の URL</h3>'+
    '<p class="sub-note" style="margin-top:-8px">iPhone の「ショートカット」で「URLの内容を取得」に貼り付けると、アプリを開かずに記録できます。この URL には合言葉が入っているので、人に見せないでください。</p>'+
    '<div class="siri-list">'+items.map((it,i)=>
      '<div class="siri-row"><div><b>'+esc(it.label)+'</b><span>'+esc(it.sub)+'</span></div>'+
      '<input type="text" readonly value="'+esc(it.url)+'" aria-label="'+esc(it.label+"のURL")+'">'+
      '<button class="btn" data-copy="'+i+'">コピー</button></div>').join("")+'</div>'+
    '<p class="sub-note">ピン留めを増やすと、ここにも自動で並びます。</p>'+
    '<div class="sheet-actions"><span class="right"><button class="btn primary" id="s-close">閉じる</button></span></div>',
    sheet=>{
      sheet.querySelector("#s-close").onclick=closeModal;
      sheet.addEventListener("click",async e=>{
        const b=e.target.closest("[data-copy]"); if(!b) return;
        const inp=b.parentElement.querySelector("input");
        let ok=false;
        try{ await navigator.clipboard.writeText(inp.value); ok=true; }catch(err){}
        if(!ok){ try{ inp.focus(); inp.setSelectionRange(0,inp.value.length); ok=document.execCommand("copy"); }catch(err){} }
        b.textContent = ok ? "コピーしました" : "長押しでコピー";
        setTimeout(()=>{ b.textContent="コピー"; },2000);
      });
    });
}

/* ---------- バックアップ（書き出し・読み込み） ---------- */
function downloadFile(name, text, type){
  const blob=new Blob([text], {type});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a"); a.href=url; a.download=name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 2000);
}
function backupModal(){
  openModal(
    '<h3>バックアップ</h3>'+
    '<p class="sub-note" style="margin-top:-8px">すべての記録とカテゴリ・ピン留めを 1 つのファイルにします。読み込むと、保存先の中身がそのファイルの内容に置き換わります。</p>'+
    '<div class="row" style="flex-wrap:wrap;margin:10px 0"><button class="btn" id="b-export">書き出す（JSON）</button>'+
    '<label class="btn" for="b-file" style="display:inline-block">ファイルから読み込む</label><input id="b-file" type="file" accept=".json,application/json" hidden></div>'+
    '<div id="b-confirm"></div><p class="err" id="b-err" role="alert"></p>'+
    '<div class="sheet-actions"><span class="right"><button class="btn primary" id="b-close">閉じる</button></span></div>',
    sheet=>{
      const $=id=>sheet.querySelector("#"+id);
      $("b-close").onclick=closeModal;
      $("b-export").onclick=()=>{
        const data={app:"timelog", version:1, exportedAt:new Date().toISOString(), settings:S.settings, entries:allEntries()};
        downloadFile("timelog-backup-"+todayKey()+".json", JSON.stringify(data,null,1), "application/json");
      };
      $("b-file").onchange=async ()=>{
        const f=$("b-file").files[0]; if(!f) return;
        let data=null;
        try{ data=JSON.parse(await f.text()); }catch(e){}
        if(!data || !Array.isArray(data.entries)){ $("b-err").textContent="タイムログのバックアップファイルではないようです"; return; }
        $("b-err").textContent="";
        $("b-confirm").innerHTML='<p class="sub-note">記録 '+data.entries.length+' 件を読み込み、今の保存先の中身を置き換えます。</p><button class="btn danger" id="b-go">置き換えて読み込む</button>';
        $("b-go").onclick=async ()=>{
          $("b-go").disabled=true; $("b-go").textContent="読み込んでいます…";
          try{ await Store.importAll(data); closeModal(); toast("記録 "+data.entries.length+" 件を読み込みました"); }
          catch(e){ $("b-err").textContent=(e && e.message) || "読み込めませんでした"; $("b-go").disabled=false; $("b-go").textContent="置き換えて読み込む"; }
        };
      };
    });
}

/* ---------- csv ---------- */
function exportCSV(){
  const R=rangeInfo();
  const rows=[["日付","開始","終了","分","カテゴリ","行動","種類"]];
  const list=[];
  for(const day of Object.values(S.days)) for(const e of day.entries) if(e.start>=R.a && e.start<R.b && e.end!=null) list.push(e);
  list.sort((x,y)=>x.start-y.start).forEach(e=>rows.push([dayKey(e.start),hm(e.start),hm(e.end),String(Math.round((e.end-e.start)/MIN)),catOf(e.cat).name,e.name,e.side?"ながら":"メイン"]));
  const csv="﻿"+rows.map(r=>r.map(v=>/[",\n]/.test(v)? '"'+v.replace(/"/g,'""')+'"' : v).join(",")).join("\r\n");
  downloadFile("timelog_"+R.keys[0]+(R.keys.length>1?"_"+R.keys[R.keys.length-1]:"")+".csv", csv, "text/csv");
}

function openVoice(initial){
  if(!canAct()) return;
  const dict=initial? null : S.dict;
  let started=null;
  if(dict){ try{ started=dict.start(); }catch(e){ started=Promise.reject(e); } }
  let text="", partial="", handled=false, mode=dict?"listen":"type", vcat=null, vside=false, timer=null;
  const subs=[];
  openModal(
    '<h3>話して記録</h3>'+
    '<p class="sub-note" style="margin-top:-8px">例：「今からAI調査やります」「たばこ行ってきます」「AI調査に戻ります」「記録止めて」</p>'+
    '<div id="v-area"></div><div id="v-confirm"></div>'+
    '<p class="err" id="v-err" role="alert"></p>'+
    '<div class="sheet-actions"><span class="right"><button class="btn ghost" id="v-cancel">やめる</button><button class="btn primary" id="v-go"></button></span></div>',
    sheet=>{
      const $=id=>sheet.querySelector("#"+id);
      const area=$("v-area"), go=$("v-go"), errEl=$("v-err");
      const cleanup=()=>{ clearTimeout(timer); subs.forEach(u=>{ try{u();}catch(e){} }); subs.length=0; if(dict && dict.active()) dict.stop().catch(()=>{}); };
      modalOnClose=cleanup;
      const finish=()=>{ closeModal(); };
      const showErr=m=>{ errEl.textContent=m; };
      const drawListen=()=>{
        area.innerHTML='<div class="v-live" id="v-live"><span class="rec"></span><span id="v-txt">聞いています。話してください…</span></div>';
        go.textContent="話し終わった";
      };
      const drawType=(msg)=>{
        mode="type";
        area.innerHTML='<div class="field"><input id="v-text" type="text" autocomplete="off" enterkeyhint="go" placeholder="今からAI調査やります" value="'+esc(text)+'"></div>'+
          '<p class="sub-note" style="margin-top:-4px">'+(msg||"スマホではキーボードのマイクボタンを押すと、話して入力できます。")+'</p>';
        go.textContent="開始";
        const inp=$("v-text");
        inp.addEventListener("keydown",e=>{ if(e.key==="Enter" && !e.isComposing){ e.preventDefault(); handleText(inp.value); } });
        setTimeout(()=>inp.focus(),0);
      };
      const drawConfirm=(r)=>{
        mode="confirm"; vcat=r.cat;
        area.innerHTML='<div class="field"><label for="v-name">行動の名前</label><input id="v-name" type="text" autocomplete="off" value="'+esc(r.name)+'"></div>';
        const box=$("v-confirm");
        const paint=()=>{ box.innerHTML='<p class="sub-note" style="margin:0">カテゴリを選んでください</p><div class="cats v-cats">'+activeCats().map(c=>
          '<button class="cat" style="--c:'+esc(c.color)+'" data-vcat="'+esc(c.id)+'" aria-pressed="'+(vcat===c.id)+'"><i class="dot"></i>'+esc(c.name)+'</button>').join("")+'</div>'; };
        paint();
        box.onclick=e=>{ const b=e.target.closest("[data-vcat]"); if(!b) return; vcat=b.dataset.vcat; paint(); showErr(""); };
        go.textContent="この内容で開始";
      };
      const handleText=(raw)=>{
        if(handled) return;
        const r=parseVoice(raw);
        if(r.kind==="none"){ showErr("聞き取れませんでした。もう一度話すか、入力してください"); if(mode!=="type") drawType(); return; }
        handled=true;
        if(r.kind==="stop"){ finish(); if(current()||currentSide()) stopAct(); else toast("記録中の行動はありません"); return; }
        if(r.kind==="stopSide"){ finish(); if(currentSide()) stopSide(); else toast("ながら行動は記録していません"); return; }
        if(r.kind==="back"){
          const b=backTarget(current());
          if(!b){ handled=false; showErr("戻る先の行動がありません"); if(mode!=="type") drawType(); return; }
          finish(); startAct(b.cat,b.name); toast("「"+b.name+"」に戻りました"); return;
        }
        const asSide=(r.side || UI.sideMode) && !!current();
        if(r.confident){ finish(); startAct(r.cat,r.name,{side:asSide}); toast("「"+r.name+"」を"+(asSide?"ながら行動として":"")+"開始しました（"+catOf(r.cat).name+"）"); return; }
        vside=asSide;
        handled=false; drawConfirm(r);
      };
      $("v-cancel").onclick=closeModal;
      go.onclick=()=>{
        showErr("");
        if(mode==="confirm"){
          const nm=$("v-name").value.trim();
          if(!vcat) return showErr("カテゴリを選んでください");
          handled=true; finish(); startAct(vcat, nm||catOf(vcat).name, {side:vside}); toast("「"+(nm||catOf(vcat).name)+"」を開始しました"); return;
        }
        if(mode==="type"){ handleText($("v-text").value); return; }
        // listen mode: finish listening, then use what we have
        const t0=(text+partial).trim();
        const p = dict ? dict.stop() : Promise.resolve();
        p.catch(()=>{}).then(()=>{ const t1=(text||t0).trim(); if(t1) handleText(t1); else { showErr("聞き取れませんでした。もう一度話すか、入力してください"); drawType(); } });
      };
      if(!dict){ if(initial) text=initial; drawType(); if(initial) handleText(initial); return; }
      drawListen();
      const show=()=>{ const el=$("v-txt"); if(!el) return; el.innerHTML = (text||partial) ? esc(text)+'<span class="p">'+esc(partial)+'</span>' : "聞いています。話してください…"; };
      subs.push(dict.onPartial(e=>{ partial=e.text||""; show(); if(timer){ clearTimeout(timer); timer=null; } }));
      subs.push(dict.onFinal(e=>{
        text=(text+(e.text||"")).replace(/^\s+/,""); partial=""; show();
        clearTimeout(timer);
        timer=setTimeout(()=>{ if(mode!=="listen" || handled) return; dict.stop().catch(()=>{}).then(()=>handleText(text)); },1100);
      }));
      subs.push(dict.onState(e=>{
        if(e.state!=="idle" || handled || mode!=="listen") return;
        const r=e.reason;
        if(r==="stopped" || r==="viewer_stopped"){ if(text.trim()) handleText(text); else drawType(); return; }
        if(r==="not_granted") drawType("マイクが使えないため、文字で入力してください。");
        else if(r==="unavailable"){ S.dict=null; drawType("この画面では音声入力が使えないため、文字で入力してください。"); }
        else if(r==="dismissed") drawType("文字で入力するか、もう一度「話して記録」を押してください。");
        else if(r) drawType("音声を受け取れませんでした。文字で入力してください。");
      }));
      started.catch(err=>{
        if(handled || mode!=="listen") return;
        const c=err && err.code;
        if(c==="unavailable"){ S.dict=null; drawType("この画面では音声入力が使えないため、文字で入力してください。"); }
        else if(c==="not_granted") drawType("マイクが使えないため、文字で入力してください。");
        else if(c==="stopped") return;
        else drawType("音声入力を始められませんでした。文字で入力してください。");
      });
    });
}

/* ---------- toast ---------- */
let toastTimer=null;
function toast(msg){
  const t=document.getElementById("toast"); t.textContent=msg; t.hidden=false;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>{ t.hidden=true; },2200);
}

/* ---------- events ---------- */
document.getElementById("app").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(!b) return;
  const d=b.dataset;
  if(d.tab){ UI.tab=d.tab; render(); window.scrollTo(0,0); return; }
  if(d.startCat){ startAct(d.startCat, d.startName, {side:UI.sideMode}); return; }
  if(d.pinCat){ togglePin(d.pinCat, d.pinName); return; }
  if(d.unpinCat){ togglePin(d.unpinCat, d.unpinName); return; }
  if(d.cat && !document.documentElement.classList.contains("is-mini")){ catStartModal(d.cat); return; }
  if(d.cat){ UI.selCat = UI.selCat===d.cat ? null : d.cat; render(); const n=document.getElementById("nameInput"); if(n && window.matchMedia("(pointer:fine)").matches) n.focus(); return; }
  if(d.edit){ entryModal(d.edit); return; }
  if(d.range){ UI.range=d.range; UI.dayOffset=0; render(); return; }
  switch(d.action){
    case "start": { const n=document.getElementById("nameInput"), m=document.getElementById("miniCat"); startAct(m? m.value : UI.selCat, n? n.value : "", {side:UI.sideMode}); break; }
    case "side-on": UI.sideMode=true; render(); break;
    case "side-off": UI.sideMode=false; render(); break;
    case "side-mode": UI.sideMode=!UI.sideMode; render(); break;
    case "stop-side": stopSide(); break;
    case "pin-edit": UI.pinEdit=!UI.pinEdit; render(); break;
    case "shortcuts": shortcutModal(); break;
    case "backup": backupModal(); break;
    case "setup": S.mode="setup"; render(); window.scrollTo(0,0); break;
    case "cfg-save": saveSetupForm(); break;
    case "compact-on": LS.set("timelog-compact","1"); render(); toast("ウィンドウを小さくして画面の端に置いてください"); break;
    case "compact-off": LS.set("timelog-compact","0"); render(); window.scrollTo(0,0); break;
    case "mini-other": UI.miniOther=true; render(); { const n=document.getElementById("nameInput"); n && n.focus(); } break;
    case "stop": stopAct(); break;
    case "cats": catsModal(); break;
    case "cat-add": catsModal(true); break;
    case "voice": openVoice(); break;
    case "add": entryModal(null, d.day); break;
    case "prev": UI.dayOffset++; render(); break;
    case "next": if(UI.dayOffset>0){ UI.dayOffset--; render(); } break;
    case "csv": exportCSV(); break;
    case "pin-add": pinAddModal(); break;
  }
});
document.getElementById("app").addEventListener("keydown",e=>{
  if(e.target.id==="nameInput" && e.key==="Enter" && !e.isComposing){ e.preventDefault(); const m=document.getElementById("miniCat"); startAct(m? m.value : UI.selCat, e.target.value, {side:UI.sideMode}); }
});
document.getElementById("app").addEventListener("change",e=>{ if(e.target.id==="miniCat") UI.selCat=e.target.value; });

/* ---------- ticking ---------- */
setInterval(()=>{
  const now=Date.now();
  document.querySelectorAll("[data-live-clock]").forEach(el=>{ el.textContent=fmtClock(now-Number(el.dataset.liveClock)); });
  document.querySelectorAll("[data-live-dur]").forEach(el=>{ el.textContent=fmtShort(now-Number(el.dataset.liveDur)); });
},1000);
let lastMinuteDay=todayKey();
setInterval(()=>{
  const a=document.activeElement;
  const typing = a && (a.tagName==="INPUT"||a.tagName==="SELECT");
  if(modalRoot.innerHTML || typing) return;
  if(todayKey()!==lastMinuteDay){ lastMinuteDay=todayKey(); }
  if(S.loaded) render();
},60000);

function finePointer(){ return !!(window.matchMedia && window.matchMedia("(pointer:fine)").matches); }
function isCompact(){
  const f=LS.get("timelog-compact");
  if(finePointer() && f==="1") return true;
  if(f==="0") return false;
  return !!(window.matchMedia && window.matchMedia("(pointer:fine) and (max-width:440px)").matches);
}
let lastCompact=isCompact();
window.addEventListener("resize",()=>{
  const c=isCompact();
  if(c!==lastCompact){ lastCompact=c; if(!modalRoot.innerHTML) render(); }
});

let lastHashDone="";
function maybeHashVoice(){
  if(!S.loaded || S.dbError || S.mode!=="cloud") return;
  const h=(location.hash||"").replace(/^#/,"");
  if(!/^v-/.test(h) || h===lastHashDone) return;
  lastHashDone=h;
  let text="";
  try{ text=decodeURIComponent(h.slice(2).replace(/-([0-9A-Fa-f]{2})/g,"%$1")); }catch(e){ toast("話した内容を読み取れませんでした"); }
  try{ location.hash=""; }catch(e){}
  if(text.trim()){ if(modalRoot.innerHTML) closeModal(); openVoice(text); }
}
window.addEventListener("hashchange",()=>{ if(Store.readSetupHash()){ S.mode="cloud"; Store.error=""; render(); Store.fetchAll(); } else maybeHashVoice(); });

/* ---------- ほかの端末の変更を取りに行く ---------- */
function idleEnough(){
  const a=document.activeElement;
  return !document.hidden && !modalRoot.innerHTML && !(a && (a.tagName==="INPUT"||a.tagName==="SELECT"));
}
setInterval(()=>{ if(S.mode==="cloud" && idleEnough()){ if(Store.unsent().empty) Store.fetchAll(); else Store.flush(); } },30000);
document.addEventListener("visibilitychange",()=>{ if(!document.hidden && S.mode==="cloud"){ Store.flush().then(()=>Store.fetchAll()); } });
window.addEventListener("online",()=>{ Store.flush(); });
window.addEventListener("pageshow",e=>{ if(e.persisted && S.mode==="cloud") Store.fetchAll(); });

Store.init();
})();
