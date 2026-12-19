/*
 * app.js — タイムログの画面（記録・分析・各種ダイアログ）
 * 中身のルール（データの形・言葉の読み取りなど）は core.js、保存先は GAS（api.js）。
 */
(function(){
"use strict";
const IDEAL = {dx:7, ca:1.5, om:1.5};
const WD = ["日","月","火","水","木","金","土"];

Object.assign(S, { mode:"loading", loaded:false, slow:false, dbError:false });
const UI = { tab:"home", selCat:null, range:"day", anOffset:0, anSel:null, fill:null, shift:null, logOffset:0, paint:null, scrollToNow:false };

/* ---------- helpers ---------- */
function dayLabel(key){ const d=new Date(dayStart(key)); return (d.getMonth()+1)+"月"+d.getDate()+"日（"+WD[d.getDay()]+"）"; }
function fmtDur(ms){ if(ms<MIN) return Math.max(0,Math.round(ms/1000))+"秒"; const m=Math.max(0,Math.round(ms/MIN)); const h=Math.floor(m/60), r=m%60; return h ? h+"時間"+(r? r+"分":"") : r+"分"; }
function fmtShort(ms){ const m=Math.max(0,Math.round(ms/MIN)); return Math.floor(m/60)+":"+pad(m%60); }
function fmtClock(ms){ const s=Math.max(0,Math.floor(ms/1000)); return pad(Math.floor(s/3600))+":"+pad(Math.floor(s%3600/60))+":"+pad(s%60); }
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
      const st=await this.request("POST", {action:"all"});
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
  if(cur){ cur.e.end=now; touched.add(cur.key); }
  if(sd){ sd.e.end=now; touched.add(sd.key); }   // 以前の「ながら行動」が残っていたら一緒に終える
  const k=dayKey(now);
  if(!S.days[k]) S.days[k]={entries:[]};
  const ent={id:newId(), cat:catId, name:(name||"").trim()||catOf(catId).name, start:now, end:null};
  S.days[k].entries.push(ent);
  touched.add(k);
  UI.selCat=null;
  const inp=document.getElementById("nameInput"); if(inp) inp.value="";
  if(!isCompact()) showShift(ent.id, cur ? cur.e.id : null);
  commit(touched);
  window.scrollTo({top:0,behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
}
function stopAct(){
  if(!canAct()) return;
  const cur=current(), sd=currentSide(); if(!cur && !sd) return;
  const touched=new Set();
  if(cur){ cur.e.end=Math.max(Date.now(), cur.e.start+1000); touched.add(cur.key); }
  if(sd){ sd.e.end=Math.max(Date.now(), sd.e.start+1000); touched.add(sd.key); }
  UI.shift=null;
  commit(touched);
  toast("記録を止めました");
}

/* ---------- 切り替え直後の「◯分前から」 ---------- */
let shiftTimer=null;
function showShift(id, prevId){
  UI.shift={id, prevId, fresh:true};
  clearTimeout(shiftTimer);
  shiftTimer=setTimeout(()=>{ UI.shift=null; const el=document.getElementById("shiftBar"); if(el) el.remove(); },7000);
}
function shiftBarHTML(){
  if(!UI.shift || !findEntry(UI.shift.id)) return "";
  const fresh=UI.shift.fresh; UI.shift.fresh=false;
  return '<div class="shift'+(fresh?" in":"")+'" id="shiftBar" role="group" aria-label="開始時刻を前にずらす"><span>じつは…</span>'+
    [5,15,30].map(m=>'<button data-shift="'+m+'">'+m+'分前から</button>').join("")+'</div>';
}
/** いま始めた記録の開始と、直前の記録の終了を m 分前にずらす（直前の記録の開始より前にはずらさない） */
function shiftStart(m){
  const sh=UI.shift; UI.shift=null; clearTimeout(shiftTimer);
  if(!sh || !canAct()){ render(); return; }
  const f=findEntry(sh.id), p=sh.prevId? findEntry(sh.prevId) : null;
  if(!f){ render(); return; }
  const e=f.e;
  let ns=e.start-m*MIN;
  if(p && p.e.end===e.start) ns=Math.max(ns, p.e.start+MIN);   // 直前の記録は最低 1 分残す
  else allEntries().forEach(x=>{ if(x.id!==e.id && x.end!=null && x.end<=e.start && x.end>ns) ns=x.end; });   // 前の記録と重ねない
  if(ns>=e.start){ toast("これ以上前にはずらせません"); render(); return; }
  const touched=new Set([f.key]);
  if(p && p.e.end===e.start){ p.e.end=ns; touched.add(p.key); }
  const nk=dayKey(ns);
  if(nk!==f.key){
    S.days[f.key].entries=S.days[f.key].entries.filter(x=>x.id!==e.id);
    if(!S.days[nk]) S.days[nk]={entries:[]};
    S.days[nk].entries.push(e); touched.add(nk);
  }
  e.start=ns;
  commit(touched);
  toast("「"+e.name+"」を "+hm(ns)+" からにしました");
}
function canAct(){ return S.loaded && !S.dbError; }

/* ---------- render ---------- */
const SVG_OPEN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const ICON_GEAR=SVG_OPEN+'<circle cx="12" cy="12" r="3"/><path d="M10.3 3h3.4l.5 2.4 1.7.9 2.3-.9 1.7 2.9-1.8 1.6v2.2l1.8 1.6-1.7 2.9-2.3-.9-1.7.9-.5 2.4h-3.4l-.5-2.4-1.7-.9-2.3.9-1.7-2.9 1.8-1.6v-2.2L3.9 8.3l1.7-2.9 2.3.9 1.7-.9z"/></svg>';
const ICON_L='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_R='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const ICON_TAB_HOME=SVG_OPEN+'<path d="M3 11l9-7 9 7"/><path d="M5 9.5V20h14V9.5"/><path d="M10 20v-5h4v5"/></svg>';
const ICON_TAB_LOG=SVG_OPEN+'<path d="M8 6h12M8 12h12M8 18h7"/><circle cx="4" cy="6" r=".6" fill="currentColor"/><circle cx="4" cy="12" r=".6" fill="currentColor"/><circle cx="4" cy="18" r=".6" fill="currentColor"/></svg>';
const ICON_TAB_AN=SVG_OPEN+'<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/></svg>';

/*
 * カテゴリのアイコン（このアプリ用に描いた線のアイコン。24×24、線の色は currentColor）
 * 名前は core.js の CAT_ICONS と同じ並び。
 */
const ICONS={
  work:  {label:"仕事",     d:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7"/><path d="M3 12.5h18"/><path d="M11 12.5v1.5h2v-1.5"/>'},
  pc:    {label:"パソコン", d:'<rect x="4.5" y="5" width="15" height="10.5" rx="1.5"/><path d="M2.5 19h19"/><path d="M10 19l.5-1.5h3L14 19"/>'},
  book:  {label:"本",       d:'<path d="M12 6.5C10.4 5.1 8 4.5 3.5 4.5v14c4.5 0 6.9.6 8.5 2 1.6-1.4 4-2 8.5-2v-14c-4.5 0-6.9.6-8.5 2z"/><path d="M12 6.5v14"/>'},
  meal:  {label:"食事",     d:'<path d="M5 3v5a2.5 2.5 0 0 0 5 0V3"/><path d="M7.5 3v18"/><path d="M18.5 21V3c-2.2 1.4-3.5 4-3.5 7.5V14h3.5"/>'},
  coffee:{label:"コーヒー", d:'<path d="M4 9.5h12.5v4.5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M16.5 11h1.3a2.5 2.5 0 0 1 0 5h-1.8"/><path d="M8 3.5c-.6.9.6 1.8 0 3M12 3.5c-.6.9.6 1.8 0 3"/>'},
  home:  {label:"家",       d:'<path d="M3 11l9-7 9 7"/><path d="M5 9.5V20h14V9.5"/><path d="M10 20v-5h4v5"/>'},
  move:  {label:"移動",     d:'<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 10h14"/><path d="M8.5 13.5h.01M15.5 13.5h.01"/><path d="M8 21l2-4M16 21l-2-4"/>'},
  sleep: {label:"睡眠",     d:'<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M15 4h3.5L15 8h3.5"/>'},
  sport: {label:"運動",     d:'<path d="M6.5 7.5v9M17.5 7.5v9M3.5 10v4M20.5 10v4M6.5 12h11"/>'},
  shop:  {label:"買い物",   d:'<path d="M5 8h14l-1.2 12H6.2z"/><path d="M9 10.5V6.5a3 3 0 0 1 6 0v4"/>'},
  study: {label:"勉強",     d:'<path d="M2.5 9L12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11v4.8c0 1.4 2.5 3.2 5.5 3.2s5.5-1.8 5.5-3.2V11"/><path d="M21.5 9v5.5"/>'},
  people:{label:"人",       d:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 4.7a3.5 3.5 0 0 1 0 6.6"/><path d="M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>'},
  bath:  {label:"お風呂",   d:'<path d="M3 12h18v1.5a5.5 5.5 0 0 1-5.5 5.5h-7A5.5 5.5 0 0 1 3 13.5z"/><path d="M6 12V6a2 2 0 0 1 3.7-1"/><path d="M7 19l-1 2M17 19l1 2"/>'},
  smoke: {label:"たばこ",   d:'<rect x="2.5" y="14" width="15.5" height="4" rx="1"/><path d="M13.5 14v4M21 14v4"/><path d="M17.5 3c-1 1.3 1 2.4 0 3.8s1 2.4 0 3.7"/>'},
  toilet:{label:"トイレ",   d:'<rect x="6" y="3" width="5" height="8" rx="1"/><path d="M4 11h16v.5a6.5 6.5 0 0 1-6.5 6.5h-3A6.5 6.5 0 0 1 4 11.5z"/><path d="M9 18l-.5 3h7L15 18"/>'},
  game:  {label:"ゲーム",   d:'<rect x="2.5" y="7" width="19" height="11" rx="5.5"/><path d="M7.5 10.5v4M5.5 12.5h4"/><path d="M15.5 11.5h.01M18 13.5h.01"/>'},
  music: {label:"音楽",     d:'<path d="M9 18V5.5l11-2V16"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>'},
  phone: {label:"電話",     d:'<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18h2"/>'},
  money: {label:"お金",     d:'<circle cx="12" cy="12" r="9"/><path d="M8.8 7.5L12 12l3.2-4.5M12 12v5M9.2 12.8h5.6M9.2 15.3h5.6"/>'},
  other: {label:"その他",   d:'<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>'}
};
function iconSVG(key){ return SVG_OPEN.replace('<svg ','<svg class="ic" ')+(ICONS[key]||ICONS.other).d+'</svg>'; }
/** アイコンが選ばれていないカテゴリには、id と名前から近いアイコンを当てる */
function guessIcon(c){
  const byId={dx:"pc",ca:"people",om:"book",side:"money",study:"study",meal:"meal",home:"home",move:"move",fun:"game",other:"other",unsorted:"other"};
  const n=String(c && c.name || "");
  const rules=[[/たばこ|タバコ|煙草/,"smoke"],[/睡眠|寝|仮眠/,"sleep"],[/トイレ/,"toilet"],[/風呂|シャワー/,"bath"],[/コーヒー|カフェ|休憩/,"coffee"],
    [/食|ご飯|ごはん|ランチ/,"meal"],[/移動|通勤|電車|車/,"move"],[/運動|筋トレ|ジム|散歩|ラン|ヨガ/,"sport"],[/買い物|買物|ショッピング/,"shop"],
    [/学習|勉強|資格|講座/,"study"],[/読書|本|記事|メディア|執筆/,"book"],[/ゲーム|趣味|娯楽/,"game"],[/音楽|ピアノ|ギター/,"music"],
    [/電話|連絡|メール/,"phone"],[/副業|バイト|配達|お金|家計|経理/,"money"],[/面談|1on1|採用|人|打ち合わせ|会議|MTG|ミーティング/i,"people"],[/開発|パソコン|PC|DX|IT/i,"pc"],
    [/家事|掃除|洗濯|料理|家/,"home"],[/仕事|業務/,"work"]];
  for(const [re,k] of rules) if(re.test(n)) return k;   // 名前の手がかりを先に見る（id は名前を変えても残るため）
  return (c && byId[c.id]) || "other";
}
function iconOf(c){ return c && c.icon && ICONS[c.icon] ? c.icon : guessIcon(c); }

function render(){
  if(Paint.on || Drag.on){ Paint.pendingRender=true; return; }   // なぞっている・並べ替えている途中は描き直さない
  const app=document.getElementById("app");
  const inp=document.getElementById("nameInput");
  const keep = inp ? {v:inp.value, f:document.activeElement===inp, s:inp.selectionStart, e:inp.selectionEnd} : null;
  let body;
  const ready = S.mode==="cloud" && S.loaded && !S.dbError;
  const mini = S.mode!=="setup" && isCompact();
  document.documentElement.classList.toggle("is-mini", mini);
  document.documentElement.classList.toggle("has-tabs", !mini && ready);
  document.documentElement.classList.toggle("on-log", !mini && ready && UI.tab==="log");
  if(mini){
    app.innerHTML = renderMini(ready);
    restoreInput(keep);
    setTimeout(maybeHashVoice,0);
    return;
  }
  if(S.mode==="setup"){
    body = '<div class="page-head"><h1>タイムログ</h1></div>'+renderSetup();
  }else if(S.mode==="loading" || (S.mode==="cloud" && !S.loaded)){
    body = '<div class="loading">'+(S.slow ? "記録を読み込めていません。通信状況を確かめてください。つながると自動で表示されます。" : "読み込んでいます…")+'</div>';
  }else if(S.dbError){
    body = '<div class="loading">記録の保存先に接続できなくなりました。ページを開き直してください。</div>';
  }else{
    body = UI.tab==="log" ? renderRecord()
         : UI.tab==="an" ? '<div class="page-head"><h1>分析</h1></div>'+renderAnalysis()
         : UI.tab==="set" ? renderSettings()
         : renderHome();
  }
  app.innerHTML = '<main>'+body+footer()+'</main>'+(ready ? shiftBarHTML()+undoBarHTML()+(UI.tab==="log" ? paintBarHTML() : '')+tabBar() : '');
  restoreInput(keep);
  { const on=app.querySelector('.paint-chip[aria-pressed="true"]'), row=on && on.parentElement;   // 選択中の色が見える位置に
    if(row) row.scrollLeft=Math.max(0, on.offsetLeft-16); }
  if(UI.scrollToFill){ UI.scrollToFill=false; UI.scrollToNow=false; const f=document.getElementById("tlFill"); if(f) f.scrollIntoView({block:"center"}); }
  if(UI.scrollToNow){ UI.scrollToNow=false; const n=document.getElementById("tlNow"); if(n) n.scrollIntoView({block:"center"}); else window.scrollTo(0,0); }
  setTimeout(maybeHashVoice,0);
}
function tabBar(){
  const t=(id,label,icon)=>'<button data-tab="'+id+'"'+(UI.tab===id?' aria-current="page"':'')+'>'+icon+'<span>'+label+'</span></button>';
  return '<nav class="tabbar" aria-label="画面の切り替え"><div class="tabbar-in">'+
    t("home","ホーム",ICON_TAB_HOME)+t("log","記録",ICON_TAB_LOG)+t("an","分析",ICON_TAB_AN)+'</div></nav>';
}
function restoreInput(keep){
  if(!keep) return;
  const n=document.getElementById("nameInput");
  if(n){ n.value=keep.v; if(keep.f){ n.focus(); try{ n.setSelectionRange(keep.s,keep.e); }catch(e){} } }
}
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
      '<div class="mini-clock num" data-live-clock="'+cur.e.start+'">'+fmtClock(now-cur.e.start)+'</div>'+'</div>';
  }else{
    h+='<div class="mini-now idle">いまは何も記録していません。下から選ぶと始まります。</div>';
  }
  const back=backTarget(cur);
  if(back || cur){
    h+='<div class="mini-row">'+backHTML(back)+(cur?'<button class="btn" data-edit="'+esc(cur.e.id)+'">直す</button><button class="btn" data-action="stop">止める</button>':'')+'</div>';
  }
  const quick=activeCats().filter(c=>!(cur && cur.e.cat===c.id)).map(c=>({cat:c.id, name:c.name}));
  if(quick.length){
    h+='<div class="mini-quick">'+quick.map(q=>{ const c=catOf(q.cat);
      return '<button class="chip" style="--c:'+esc(c.color)+'" data-start-cat="'+esc(q.cat)+'" data-start-name="'+esc(q.name)+'" title="'+esc(q.name+"（"+c.name+"）")+'"><i class="dot"></i><span>'+esc(q.name)+'</span></button>'; }).join("")+'</div>';
  }
  h+='<div class="mini-other">';
  if(UI.miniOther || !quick.length){
    h+='<p class="sub-note" style="margin:10px 0 6px">'+(quick.length?"カテゴリを選んでください":"始めるカテゴリを選んでください")+'</p><div class="mini-quick">'+activeCats().map(c=>
      '<button class="chip" style="--c:'+esc(c.color)+'" data-start-cat="'+esc(c.id)+'" data-start-name="'+esc(c.name)+'"><i class="dot"></i><span>'+esc(c.name)+'</span></button>').join("")+'</div>';
  }else{
    h+='<button class="link" data-action="mini-other">ほかの行動を始める</button>';
  }
  return h+'</div></div></div>';
}
function footer(){
  if(S.mode!=="cloud") return "";
  const sync = Store.error ? '<span class="sync-state off">'+(Store.unsent().empty ? '保存先とつながっていません' : '未送信の変更があります')+'（'+esc(Store.error)+'）</span>' :
               (!Store.unsent().empty ? '<span class="sync-state">送信中…</span>' : '<span class="sync-state">保存済み</span>');
  return '<div class="foot">'+sync+'</div>';
}

/* ---------- ホーム ---------- */
function tileHTML(c, label, attrs, on, extra){
  return '<button class="tile'+(on?" on":"")+'" style="--c:'+esc(c.color)+'" '+attrs+(on?' aria-current="true"':'')+' title="'+esc(label+"（"+c.name+"）")+'">'+
    '<span class="tile-ic">'+iconSVG(iconOf(c))+'</span><span class="tile-name">'+esc(label)+'</span>'+(extra||"")+'</button>';
}
function renderHome(){
  const cur=current(), now=Date.now();
  let h='<div class="home-head"><h1 class="date">'+esc(dayLabel(todayKey()))+'</h1>'+
    '<button class="icon-btn" data-action="settings" aria-label="設定" title="設定">'+ICON_GEAR+'</button></div>';

  // NOW カード
  if(cur){
    const c=catOf(cur.e.cat), back=backTarget(cur);
    h+='<section class="nowc" style="--c:'+esc(c.color)+'" aria-live="polite">'+
      '<div class="nowc-label">NOW</div>'+
      '<div class="nowc-name">'+iconSVG(iconOf(c))+'<span>'+esc(cur.e.name)+'</span></div>'+
      '<div class="nowc-clock num" data-live-clock="'+cur.e.start+'">'+fmtClock(now-cur.e.start)+'</div>'+
      '<div class="nowc-foot"><span class="num">'+hm(cur.e.start)+' から</span><span class="nowc-btns">'+
        (back ? '<button class="sbtn back-btn" data-start-cat="'+esc(back.cat)+'" data-start-name="'+esc(back.name)+'" title="'+esc(back.name+"に戻る")+'">'+ICON_BACK+'<span>戻る：'+esc(back.name)+'</span></button>' : '')+
        '<button class="sbtn" data-edit="'+esc(cur.e.id)+'">直す</button><button class="sbtn" data-action="stop">止める</button></span></div>'+
    '</section>';
  }else{
    h+='<section class="nowc idle"><div class="nowc-label">NOW</div><div class="nowc-idle">記録していません</div></section>';
  }

  // カテゴリのタイル（押すと、カテゴリ名ですぐ記録が始まる）
  h+='<div class="tiles home-tiles">'+activeCats().map(c=>
    tileHTML(c, c.name, 'data-go-cat="'+esc(c.id)+'"', cur && cur.e.cat===c.id)
  ).join("")+
    '<button class="tile tile-add" data-action="cats"><span class="tile-ic">＋</span><span class="tile-name">追加・編集</span></button></div>'+
    '<p class="sub-note tiles-hint">タイルを長押しして動かすと、並べ替えられます</p>';
  h+=todayListHTML();
  return h;
}
/** ホームの下：今日の記録（新しい順）。行を押すと「記録を直す」が開く */
function todayListHTML(){
  const a=dayStart(todayKey()), now=Date.now();
  const items=clip(a, a+24*H).slice().reverse();
  const total=items.reduce((x,i)=>x+(i.t-i.s),0);
  let h='<section class="section today-log"><h2 class="h2">今日の記録<small>合計 '+esc(fmtDur(total))+'</small></h2>';
  if(!items.length) return h+'<div class="empty">今日の記録はまだありません</div></section>';
  h+='<div class="tlist">'+items.map(i=>{
    const e=i.e, c=catOf(e.cat), run=e.end==null;
    const from=e.start<a ? "前日 "+hm(e.start) : hm(e.start);
    return '<button class="tlist-row'+(run?" run":"")+'" style="--c:'+esc(c.color)+'" data-edit="'+esc(e.id)+'" aria-label="'+esc(e.name+" "+from+"から、直す")+'">'+
      '<span class="tile-ic sm">'+iconSVG(iconOf(c))+'</span>'+
      '<span class="tlist-body"><b>'+esc(e.name)+'</b>'+(e.name!==c.name?'<small>'+esc(c.name)+'</small>':'')+'</span>'+
      '<span class="tlist-time num"><span>'+esc(from)+'〜'+(run?'<em>記録中</em>':hm(e.end))+'</span>'+
        '<small'+(run?' data-live-dur="'+e.start+'"':'')+'>'+esc(fmtShort((run?now:e.end)-e.start))+'</small></span>'+
      '<span class="tlist-go" aria-hidden="true">›</span></button>';
  }).join("")+'</div>';
  h+='<div class="tile-foot"><button class="pill-btn" data-action="add-today">＋ 記録を足す</button></div>';
  return h+'</section>';
}

/* ---------- ホームのタイルの並べ替え ----------
   指：長押し（0.4 秒）してから動かす。iPhone でも確実に動くよう、タッチの合図（touchstart など）で受け取る
   マウス：少し引っぱると動かせる（pointer の合図で受け取る） */
const Drag={on:false, wait:null, cat:null, ghost:null, x0:0, y0:0, dx:0, dy:0, kind:null, dropAt:0};
function dragTile(){ return Drag.cat ? document.querySelector('.home-tiles .tile[data-go-cat="'+CSS.escape(Drag.cat)+'"]') : null; }
function dragReset(){
  clearTimeout(Drag.wait); Drag.wait=null;
  if(Drag.ghost) Drag.ghost.remove();
  document.querySelectorAll(".home-tiles .drag-src,.home-tiles .drag-hold").forEach(t=>t.classList.remove("drag-src","drag-hold"));
  document.documentElement.classList.remove("tile-dragging");
  Drag.on=false; Drag.cat=null; Drag.ghost=null; Drag.kind=null;
}
function dragPrepare(t, x, y, kind){
  dragReset();
  Drag.cat=t.dataset.goCat; Drag.x0=x; Drag.y0=y; Drag.kind=kind;
  if(kind==="touch"){ t.classList.add("drag-hold"); Drag.wait=setTimeout(()=>dragBegin(Drag.x0, Drag.y0), 400); }
}
function dragBegin(x, y){
  clearTimeout(Drag.wait); Drag.wait=null;
  const t=dragTile(); if(!t){ dragReset(); return; }   // 待っている間に描き直されても、カテゴリで探し直す
  t.classList.remove("drag-hold");
  const r=t.getBoundingClientRect();
  Drag.dx=Drag.x0-r.left; Drag.dy=Drag.y0-r.top;
  const g=t.cloneNode(true); g.classList.add("tile-ghost"); g.removeAttribute("data-go-cat");
  g.style.width=r.width+"px"; g.style.height=r.height+"px";
  document.body.appendChild(g); Drag.ghost=g;
  t.classList.add("drag-src"); document.documentElement.classList.add("tile-dragging");
  Drag.on=true;
  if(navigator.vibrate) navigator.vibrate(12);
  dragMoveTo(x, y);
}
function dragMoveTo(x, y){
  const t=dragTile(); if(!t || !Drag.ghost) return;
  Drag.ghost.style.transform="translate("+(x-Drag.dx)+"px,"+(y-Drag.dy)+"px) scale(1.06)";
  const over=document.elementFromPoint(x, y), to=over && over.closest(".home-tiles .tile[data-go-cat]");
  if(!to || to===t) return;
  const box=to.parentNode, list=[...box.children];
  // 後ろへ動かすときは相手の後ろ、前へ動かすときは相手の前に入れる
  if(list.indexOf(to) > list.indexOf(t)) box.insertBefore(t, to.nextSibling); else box.insertBefore(t, to);
}
/** 動かしたあと：並べ替えた順で保存する */
function dragDrop(){
  if(!Drag.on){ dragReset(); return; }
  const order=[...document.querySelectorAll(".home-tiles .tile[data-go-cat]")].map(b=>b.dataset.goCat);
  dragReset();
  Drag.dropAt=Date.now();   // 指を離したあとの「押した」は、記録の開始にしない
  const cats=S.settings.categories, before=cats.map(c=>c.id).join();
  // 並べ替えたカテゴリだけを、その順で、もとの場所（ホームに出ているものの場所）に入れ直す
  const slots=[]; cats.forEach((c,i)=>{ if(order.includes(c.id)) slots.push(i); });
  const byId={}; cats.forEach(c=>{ byId[c.id]=c; });
  const next=cats.slice(); slots.forEach((pos,i)=>{ next[pos]=byId[order[i]]; });
  if(next.map(c=>c.id).join()===before){ render(); return; }
  S.settings.categories=next;
  commit(new Set());
  toast("並び順を保存しました");
}
// 指（タッチ）
function dragTouchStart(e){
  const t=e.target.closest(".home-tiles .tile[data-go-cat]");
  if(!t || e.touches.length!==1 || !canAct()) { if(Drag.cat) dragReset(); return; }
  dragPrepare(t, e.touches[0].clientX, e.touches[0].clientY, "touch");
}
function dragTouchMove(e){
  if(Drag.kind!=="touch") return;
  const p=e.touches[0]; if(!p) return;
  if(!Drag.on){ if(Math.hypot(p.clientX-Drag.x0, p.clientY-Drag.y0)>10) dragReset(); return; }   // 長押しの前に指が動いたら、ふつうのスクロール
  e.preventDefault();   // 並べ替えている間は、画面をスクロールさせない
  dragMoveTo(p.clientX, p.clientY);
}
function dragTouchEnd(e){
  if(Drag.kind!=="touch") return;
  if(Drag.on){ e.preventDefault(); dragDrop(); } else dragReset();
}
// マウス
function dragMouseDown(e){
  if(e.pointerType!=="mouse" || e.button!==0 || !canAct()) return;
  const t=e.target.closest(".home-tiles .tile[data-go-cat]"); if(!t) return;
  dragPrepare(t, e.clientX, e.clientY, "mouse");
}
function dragMouseMove(e){
  if(Drag.kind!=="mouse" || e.pointerType!=="mouse") return;
  if(!Drag.on){ if(Math.hypot(e.clientX-Drag.x0, e.clientY-Drag.y0)>6) dragBegin(e.clientX, e.clientY); return; }
  e.preventDefault(); dragMoveTo(e.clientX, e.clientY);
}
function dragMouseUp(e){ if(Drag.kind==="mouse" && e.pointerType==="mouse") dragDrop(); }
/* ---------- 記録（なぞって塗るタイムライン） ---------- */
const HOUR_PX=56;   // 1 時間の高さ
function recordRange(){
  const key=addDays(todayKey(),-UI.logOffset), a=dayStart(key), now=Date.now();
  const isToday=UI.logOffset===0;
  // 今日は「0時〜今の時刻の 1 時間先」、前の日は 0〜24 時
  const hours=isToday ? Math.min(24, Math.max(1, Math.ceil((now-a)/H)+1)) : 24;
  return {key, a, b:a+hours*H, hours, isToday, limit:Math.min(now, a+24*H)};
}
function renderRecord(){
  const R=recordRange(), now=Date.now();
  const main=clip(R.a, R.a+24*H), side=clip(R.a, R.a+24*H, "side");
  const total=main.reduce((s,i)=>s+(i.t-i.s),0);
  const y=t=>((t-R.a)/H*HOUR_PX).toFixed(1);

  let h='<section class="sum-card">'+
    '<button class="icon-btn" data-action="log-prev" aria-label="前の日">'+ICON_L+'</button>'+
    '<div class="sum-main"><span class="sum-label">'+(R.isToday?"今日のサマリー":"この日のサマリー")+'</span>'+
      '<b class="sum-date">'+esc(dayLabel(R.key))+'</b></div>'+
    '<div class="sum-total"><span class="sum-label">合計</span><b class="num">'+esc(fmtDur(total))+'</b></div>'+
    '<button class="icon-btn" data-action="log-next" aria-label="次の日"'+(R.isToday?" disabled":"")+'>'+ICON_R+'</button>'+
  '</section>';
  h+='<div class="tl-tools"><button class="pill-btn" data-action="add" data-day="'+R.key+'">＋ 追加</button></div>';

  // タイムライン
  h+='<div class="tl'+(UI.paint?" painting":"")+'" style="height:'+(R.hours*HOUR_PX)+'px" data-a="'+R.a+'" data-limit="'+R.limit+'">';
  for(let i=0;i<=R.hours;i++) h+='<div class="tl-hour num" style="top:'+(i*HOUR_PX)+'px"><span>'+i+':00</span></div>';
  h+='<div class="tl-track" id="tlTrack">';
  if(R.limit<R.b) h+='<div class="tl-future" style="top:'+y(R.limit)+'px"></div>';
  // 空き時間の「＋」（10 分以上空いているところ）
  let cursor=R.a;
  const gaps=[];
  main.forEach(i=>{ if(i.s-cursor>=10*MIN) gaps.push([cursor,i.s]); cursor=Math.max(cursor,i.t); });
  if(R.limit-cursor>=10*MIN) gaps.push([cursor,R.limit]);
  gaps.forEach(([s,t])=>{
    h+='<button class="tl-gap" style="top:'+y(s)+'px;height:'+(y(t)-y(s)).toFixed(1)+'px" data-gap-s="'+s+'" data-gap-e="'+t+'" aria-label="'+esc(hm(s)+"〜"+hm(t)+"の記録を追加")+'"><span>＋</span></button>';
  });
  // 記録のブロック
  main.forEach(i=>{
    const c=catOf(i.e.cat), hp=(i.t-i.s)/H*HOUR_PX, run=i.e.end==null;
    const size=hp>=30 ? "" : hp>=16 ? " sm" : " xs";
    h+='<button class="tl-block'+size+(run?" run":"")+'" style="--c:'+esc(c.color)+';top:'+y(i.s)+'px;height:'+Math.max(hp,3).toFixed(1)+'px" data-edit="'+esc(i.e.id)+'" title="'+esc(hm(i.s)+"–"+(run?"記録中":hm(i.t))+" "+i.e.name)+'">'+
      (size===" xs" ? '' : iconSVG(iconOf(c))+'<span class="tl-name">'+esc(i.e.name)+'</span><span class="tl-dur num"'+(run?' data-live-dur="'+i.e.start+'"':'')+'>'+(run? fmtShort(i.t-i.s) : fmtDur(i.t-i.s))+'</span>')+
    '</button>';
  });
  // ながら行動（以前の記録）は右側に細い帯
  side.forEach(i=>{
    const c=catOf(i.e.cat);
    h+='<button class="tl-side" style="--c:'+esc(c.color)+';top:'+y(i.s)+'px;height:'+Math.max((i.t-i.s)/H*HOUR_PX,3).toFixed(1)+'px" data-edit="'+esc(i.e.id)+'" title="'+esc("ながら："+i.e.name)+'" aria-label="'+esc("ながら行動 "+i.e.name)+'"></button>';
  });
  if(R.isToday) h+='<div class="tl-now" id="tlNow" style="top:'+y(now)+'px"></div>';
  if(UI.fill && UI.fill.s>=R.a && UI.fill.s<R.a+24*H){
    const f=UI.fill;
    h+='<div class="tl-fill" id="tlFill" style="top:'+y(f.s)+'px;height:'+(y(f.e)-y(f.s)).toFixed(1)+'px"><span class="num">'+hm(f.s)+'〜'+hm(f.e)+'</span></div>';
  }
  h+='<div class="tl-paint" id="tlPaint" hidden><span class="num"></span></div>';
  h+='</div></div>';
  h+='<p class="sub-note tl-hint">下の色を選んで、タイムラインをなぞると記録できます。空き（＋）を押しても追加できます。</p>';

  // カテゴリ別
  const byCat={};
  main.forEach(i=>{ byCat[i.e.cat]=(byCat[i.e.cat]||0)+(i.t-i.s); });
  const rows=Object.entries(byCat).sort((p,q)=>q[1]-p[1]);
  h+='<section class="section"><h2 class="h2">カテゴリ別</h2>';
  if(rows.length){
    const max=rows[0][1];
    h+='<div class="catsum">'+rows.map(([id,ms])=>{ const c=catOf(id);
      return '<div class="catsum-row" style="--c:'+esc(c.color)+'"><span class="tile-ic sm">'+iconSVG(iconOf(c))+'</span>'+
        '<div class="catsum-body"><div class="catsum-top"><b>'+esc(c.name)+'</b><span class="num">'+esc(fmtDur(ms))+'</span></div>'+
        '<div class="catsum-bar"><i style="width:'+(ms/max*100).toFixed(1)+'%"></i></div></div></div>';
    }).join("")+'</div>';
  }else{
    h+='<div class="empty">この日の記録はまだありません</div>';
  }
  h+='</section>';
  return h;
}
/** 画面の下：なぞって塗る色のボタン（カテゴリ） */
function paintBarHTML(){
  const sel=UI.fill ? null : UI.paint;
  return '<div class="paintbar">'+
    (UI.fill ? '<div class="paintbar-head fill"><span>'+esc(hm(UI.fill.s)+"〜"+hm(UI.fill.e))+' を塗る色を選んでください</span><button class="icon-x" data-action="fill-off" aria-label="やめる">×</button></div>'
      : sel ? '<div class="paintbar-head"><span>タイムラインをなぞって塗る</span><button class="icon-x" data-action="paint-off" aria-label="塗るのをやめる">×</button></div>' : '')+
    '<div class="paintbar-main"><button class="paint-list-btn" data-action="paint-list" aria-label="カテゴリを一覧で見る">☰ 一覧</button>'+
    '<div class="paintbar-row" role="group" aria-label="塗る色">'+activeCats().map(c=>
      '<button class="paint-chip" style="--c:'+esc(c.color)+'" data-paint="'+esc(c.id)+'" aria-pressed="'+(sel===c.id)+'">'+iconSVG(iconOf(c))+'<span>'+esc(c.name)+'</span></button>'
    ).join("")+'</div></div></div>';
}
/** 塗る色を一覧（タイル）から選ぶ。下から出る画面 */
function paintListModal(){
  const sel=UI.fill ? null : UI.paint;
  openModal(
    '<h3>塗る色を選ぶ</h3>'+
    '<div class="tiles">'+activeCats().map(c=>tileHTML(c, c.name, 'data-paint="'+esc(c.id)+'"', sel===c.id)).join("")+'</div>'+
    '<div class="sheet-actions"><span class="right"><button class="btn ghost" id="pl-close">閉じる</button></span></div>',
    sheet=>{
      sheet.querySelector("#pl-close").onclick=closeModal;
      sheet.addEventListener("click",e=>{
        const b=e.target.closest("[data-paint]"); if(!b) return;
        const id=b.dataset.paint;
        if(UI.fill){ fillWith(id); }
        else{ UI.paint=id; }
        closeModal();   // 最後に render() されるので、ここで画面も更新される
      });
    },
    {bottom:true}
  );
}

/* なぞって塗る：指（マウス）の動き */
const Paint={ on:false, a:0, limit:0, t0:0, t1:0, lastY:0, raf:0, pendingRender:false };
function paintTimeAt(clientY){
  const track=document.getElementById("tlTrack"); if(!track) return null;
  const r=track.getBoundingClientRect();
  const raw=Paint.a+(clientY-r.top)/HOUR_PX*H;
  const snapped=Paint.a+Math.round((raw-Paint.a)/(5*MIN))*5*MIN;   // 5 分きざみ
  return Math.max(Paint.a, Math.min(snapped, Paint.limit, Paint.a+24*H));
}
function paintDraw(){
  const el=document.getElementById("tlPaint"); if(!el) return;
  const lo=Math.min(Paint.t0,Paint.t1), hi=Math.max(Paint.t0,Paint.t1), c=catOf(UI.paint);
  el.hidden=false;
  el.style.setProperty("--c", c.color);
  el.style.top=((lo-Paint.a)/H*HOUR_PX)+"px";
  el.style.height=Math.max(2,(hi-lo)/H*HOUR_PX)+"px";
  const lab=t=>t-Paint.a>=24*H ? "24:00" : String(new Date(t).getHours())+":"+pad(new Date(t).getMinutes());
  el.firstChild.textContent=lab(lo)+" – "+lab(hi);
}
function paintAutoScroll(){
  if(!Paint.on) return;
  const y=Paint.lastY, top=70, bottom=window.innerHeight-200;
  let dy=0;
  if(y<top) dy=-Math.ceil((top-y)/6);
  else if(y>bottom) dy=Math.ceil((y-bottom)/6);
  if(dy){ window.scrollBy(0,dy); const t=paintTimeAt(y); if(t!=null){ Paint.t1=t; paintDraw(); } }
  Paint.raf=requestAnimationFrame(paintAutoScroll);
}
function paintStart(e){
  const tl=e.target.closest(".tl"); if(!tl || !UI.paint || !canAct()) return;
  if(e.button!=null && e.button!==0) return;
  e.preventDefault();
  Paint.on=true; Paint.a=Number(tl.dataset.a); Paint.limit=Number(tl.dataset.limit);
  Paint.lastY=e.clientY;
  Paint.t0=Paint.t1=paintTimeAt(e.clientY);
  if(Paint.t0>=Paint.limit){ Paint.on=false; toast("今の時刻より先は塗れません"); return; }
  paintDraw();
  try{ e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId); }catch(err){}
  Paint.raf=requestAnimationFrame(paintAutoScroll);
}
function paintMove(e){
  if(!Paint.on) return;
  e.preventDefault();
  Paint.lastY=e.clientY;
  const t=paintTimeAt(e.clientY); if(t==null) return;
  Paint.t1=t; paintDraw();
}
function paintEnd(){
  if(!Paint.on) return;
  Paint.on=false; cancelAnimationFrame(Paint.raf);
  const lo=Math.min(Paint.t0,Paint.t1), hi=Math.max(Paint.t0,Paint.t1);
  if(hi-lo<5*MIN || !UI.paint){ const el=document.getElementById("tlPaint"); if(el) el.hidden=true; if(Paint.pendingRender){ Paint.pendingRender=false; render(); } return; }
  const before=allEntries().map(x=>Object.assign({},x));
  const c=catOf(UI.paint);
  paintRange(c.id, c.name, lo, hi);
  Paint.pendingRender=false;
  commit(new Set());
  showUndo(before, "「"+c.name+"」で塗りました");
}
/* 分析の「空き〜・タップで塗る」：記録タブのその日に移り、その範囲を選んだ状態にする */
function goFill(s, e){
  UI.tab="log"; UI.paint=null; UI.anSel=null;
  UI.logOffset=Math.max(0, Math.round((dayStart(todayKey())-dayStart(dayKey(s)))/(24*H)));
  UI.fill={s, e}; UI.scrollToFill=true;
  render();
}
function fillWith(catId){
  const f=UI.fill; if(!f || !canAct()) return;
  const c=catOf(catId), before=allEntries().map(x=>Object.assign({},x));
  UI.fill=null;
  paintRange(c.id, c.name, f.s, Math.min(f.e, Date.now()));
  commit(new Set());
  showUndo(before, "「"+c.name+"」で塗りました");
}
/* 塗ったあとの「元に戻す」 */
let undoTimer=null, undoState=null;
function showUndo(before, msg){
  undoState={before, msg};
  clearTimeout(undoTimer);
  undoTimer=setTimeout(()=>{ undoState=null; const el=document.getElementById("undoBar"); if(el) el.remove(); },5000);
  render();
}
function undoBarHTML(){
  if(!undoState) return "";
  return '<div class="shift in" id="undoBar" role="status"><span>'+esc(undoState.msg)+'</span><button data-action="paint-undo">元に戻す</button></div>';
}
function undoPaint(){
  if(!undoState) return;
  setEntries(undoState.before);
  undoState=null; clearTimeout(undoTimer);
  commit(new Set());
  toast("塗る前に戻しました");
}

/* ---------- 色のモード（端末ごとに localStorage に保存） ---------- */
const THEME_KEY="timelog-theme-mode";
const THEME_MODES=[["auto","自動"],["light","ライト"],["dark","ダーク"]];
function themeMode(){ const v=LS.get(THEME_KEY); return v==="light"||v==="dark" ? v : "auto"; }
function applyTheme(){
  const m=themeMode(), root=document.documentElement;
  if(m==="auto") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", m);
  const metas=document.querySelectorAll('meta[name="theme-color"]');
  const fixed={light:"#EEF1F4", dark:"#121821"};
  metas.forEach(el=>{
    if(!el.dataset.media) el.dataset.media=el.getAttribute("media")||"";
    if(m==="auto"){ if(el.dataset.media) el.setAttribute("media", el.dataset.media); }
    else{
      el.setAttribute("content", fixed[m]);
      el.setAttribute("media", "all");
    }
  });
  if(m==="auto"){   // 元の色に戻す
    metas.forEach(el=>el.setAttribute("content", /dark/.test(el.dataset.media) ? fixed.dark : fixed.light));
  }
}
function setThemeMode(m){ LS.set(THEME_KEY, m==="auto" ? null : m); applyTheme(); render(); }
applyTheme();

/* ---------- 設定 ---------- */
function renderSettings(){
  const item=(action,label,sub)=>'<button class="menu-item" data-action="'+action+'"><span><b>'+label+'</b><small>'+sub+'</small></span>'+ICON_R+'</button>';
  return '<div class="page-head"><button class="back-link" data-tab="home">'+ICON_L+'<span>ホーム</span></button><h1>設定</h1></div>'+
    '<div class="menu">'+
      item("cats","カテゴリの編集","名前・色・アイコン")+
      item("shortcuts","ショートカット用のURL","iPhone のショートカットに貼る URL")+
      item("backup","バックアップ","書き出し・ファイルから読み込み")+
      item("setup","接続の設定","保存先（GAS）の URL と合言葉")+
      (finePointer() ? item("compact-on","小さく表示","PC で画面の端に置いて使う") : '')+
    '</div>'+
    '<h2 class="sub-note" style="margin:22px 4px 8px;font-size:13px;font-weight:700">色のモード</h2>'+
    '<div class="seg" role="group" aria-label="色のモード">'+
      THEME_MODES.map(t=>'<button data-theme-mode="'+esc(t[0])+'" aria-pressed="'+(themeMode()===t[0])+'">'+esc(t[1])+'</button>').join("")+
    '</div>'+
    '<p class="sub-note" style="margin:6px 4px 0">「自動」は、この端末の設定に合わせます。この端末だけに保存されます。</p>'+
    '<p class="sub-note" style="text-align:center;margin-top:18px">記録はあなたの Google スプレッドシートに保存されます。</p>';
}

/* ---------- 分析 ---------- */
/** いま見ている期間（日・週・月・全期間）。UI.anOffset は日・週・月の単位でいくつ前か */
function rangeInfo(){
  const tk=todayKey(), now=Date.now(), off=UI.anOffset;
  const keysFrom=(k0,n)=>{ const ks=[]; for(let i=0;i<n;i++) ks.push(addDays(k0,i)); return ks; };
  const fin=(o)=>{
    o.a=dayStart(o.keys[0]); o.b=dayStart(o.keys[o.keys.length-1])+24*H;
    o.n=Math.max(1, o.keys.filter(k=>k<=tk).length);   // 平均に使う日数（今日まで）
    return o;
  };
  if(UI.range==="week"){
    const d=new Date(dayStart(tk)), mon=addDays(tk, -((d.getDay()+6)%7) - 7*off);
    const keys=keysFrom(mon,7);
    const lab=k=>{ const x=new Date(dayStart(k)); return (x.getMonth()+1)+"月"+x.getDate()+"日"; };
    return fin({mode:"week", keys, title: off===0?"今週":off===1?"先週":off+"週間前", sub: lab(keys[0])+"〜"+lab(keys[6])});
  }
  if(UI.range==="month"){
    const d=new Date(dayStart(tk)); const first=new Date(d.getFullYear(), d.getMonth()-off, 1);
    const days=new Date(first.getFullYear(), first.getMonth()+1, 0).getDate();
    return fin({mode:"month", keys:keysFrom(dayKey(first.getTime()),days), title: off===0?"今月":off===1?"先月":off+"か月前", sub:first.getFullYear()+"年"+(first.getMonth()+1)+"月"});
  }
  if(UI.range==="all"){
    let first=null;
    for(const day of Object.values(S.days)) for(const e of day.entries) if(first==null || e.start<first) first=e.start;
    const k0=first==null? tk : dayKey(first);
    const n=Math.round((dayStart(tk)-dayStart(k0))/(24*H))+1;
    const keys=keysFrom(k0,n);
    return fin({mode:"all", keys, title:"全期間", sub: dayLabel(k0)+"から"});
  }
  const k=addDays(tk,-off);
  return fin({mode:"day", keys:[k], key:k, title: off===0?"今日":off===1?"昨日":dayLabel(k), sub: off<=1 ? dayLabel(k) : ""});
}
function renderAnalysis(){
  const R=rangeInfo(), items=clip(R.a,R.b);
  const total=items.reduce((s,i)=>s+(i.t-i.s),0);
  const ids=new Set(items.map(i=>i.e.id));
  let h='<div class="seg an-tabs" role="group" aria-label="期間">'+
    [["day","日"],["week","週"],["month","月"],["all","全期間"]].map(([v,l])=>'<button data-range="'+v+'" aria-pressed="'+(UI.range===v)+'">'+l+'</button>').join("")+'</div>';
  const unit={day:"日",week:"週",month:"月"}[R.mode];
  h+='<section class="an-nav">'+
    (unit ? '<button class="icon-btn" data-action="prev" aria-label="前の'+unit+'">'+ICON_L+'</button>' : '<span></span>')+
    '<div><b>'+esc(R.title)+'</b>'+(R.sub?'<small>'+esc(R.sub)+'</small>':'')+'</div>'+
    (unit ? '<button class="icon-btn" data-action="next" aria-label="次の'+unit+'"'+(UI.anOffset===0?" disabled":"")+'>'+ICON_R+'</button>' : '<span></span>')+
  '</section>';

  if(R.mode==="day"){
    h+='<section class="chart-card">'+donutSVG(R, items, total)+legendHTML(items)+selInfoHTML(items, true)+gapsHTML(R, items)+'</section>';
  }else if(R.mode==="week" || R.mode==="month"){
    h+='<div class="stats">'+stat(fmtShort(total),"記録した時間")+stat(fmtShort(total/R.n),"1日あたり")+stat((ids.size/R.n).toFixed(1)+"回","1日の切り替え")+'</div>';
    h+='<section class="chart-card">'+daysSVG(R, items)+selInfoHTML(items, false)+'</section>';
    if(items.length) h+=usualHTML(R, items);
  }else{
    const daysWith=new Set(items.map(i=>dayKey(i.s))).size;
    h+='<div class="stats">'+stat(daysWith+"日","記録した日数")+stat(fmtShort(daysWith? total/daysWith : 0),"1日の平均")+stat(fmtShort(total),"合計")+'</div>';
  }

  if(!items.length){
    h+='<div class="section"><div class="empty">この期間の記録はまだありません</div></div>';
    return h;
  }
  const byCat={};
  items.forEach(i=>{ byCat[i.e.cat]=(byCat[i.e.cat]||0)+(i.t-i.s); });
  h+=catSectionHTML(byCat, total, R.mode==="day" ? "カテゴリ別" : "カテゴリ別の合計");
  if(R.mode==="day") h+=ratioSectionHTML(byCat);
  h+=rankSectionHTML(items);
  h+=sideSectionHTML(R, items);
  return h;
}

/* --- 日：24 時間の円グラフ --- */
function arcPath(cx,cy,r,a0,a1){   // 角度は度（0 が上、時計回り）
  const p=a=>{ const t=(a-90)*Math.PI/180; return (cx+r*Math.cos(t)).toFixed(2)+" "+(cy+r*Math.sin(t)).toFixed(2); };
  if(a1-a0>=359.99) return "M "+p(0)+" A "+r+" "+r+" 0 1 1 "+p(180)+" A "+r+" "+r+" 0 1 1 "+p(359.99);
  return "M "+p(a0)+" A "+r+" "+r+" 0 "+(a1-a0>180?1:0)+" 1 "+p(a1);
}
function donutSVG(R, items, total){
  const cx=150, cy=150, r=104, sw=34, now=Date.now();
  const ang=t=>Math.max(0,Math.min(360,(t-R.a)/(24*H)*360));
  const past=ang(Math.min(now,R.b));
  let s='<svg class="chart-svg donut" viewBox="0 0 300 300" role="img" aria-label="24時間の円グラフ">';
  s+='<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke-width="'+sw+'" class="ring-future"/>';
  if(past>0) s+='<path d="'+arcPath(cx,cy,r,0,past)+'" fill="none" stroke-width="'+sw+'" class="ring-past"/>';
  items.forEach(i=>{
    let a0=ang(i.s), a1=ang(i.t); if(a1-a0<0.8) a1=Math.min(360,a0+0.8);
    const c=catOf(i.e.cat), sel=UI.anSel===i.e.id;
    s+='<path d="'+arcPath(cx,cy,r,a0,a1)+'" fill="none" stroke="'+esc(c.color)+'" stroke-width="'+(sel?sw+8:sw)+'" class="arc'+(sel?" sel":"")+'" data-arc="'+esc(i.e.id)+'"><title>'+esc(i.e.name+" "+hm(i.s)+"–"+hm(i.t))+'</title></path>';
  });
  for(let hh=0;hh<24;hh++){   // 1 時間ごとの小さな目盛り
    const t=(hh*15-90)*Math.PI/180, r0=r+sw/2+2, r1=r0+(hh%6===0?7:3);
    s+='<line x1="'+(cx+r0*Math.cos(t)).toFixed(1)+'" y1="'+(cy+r0*Math.sin(t)).toFixed(1)+'" x2="'+(cx+r1*Math.cos(t)).toFixed(1)+'" y2="'+(cy+r1*Math.sin(t)).toFixed(1)+'" class="tick'+(hh%6===0?" major":"")+'"/>';
  }
  [[0,cx,14],[6,290,cy+5],[12,cx,296],[18,10,cy+5]].forEach(([l,x,y])=>{ s+='<text x="'+x+'" y="'+y+'" class="ax" text-anchor="middle">'+l+'</text>'; });
  s+='<text x="'+cx+'" y="'+(cy+4)+'" class="big num" text-anchor="middle">'+esc(total? fmtDur(total) : "0分")+'</text>';
  s+='<text x="'+cx+'" y="'+(cy+28)+'" class="small" text-anchor="middle">記録した時間</text>';
  return s+'</svg>';
}
function legendHTML(items){
  const seen=[]; items.forEach(i=>{ if(!seen.includes(i.e.cat)) seen.push(i.e.cat); });
  if(!seen.length) return "";
  return '<div class="legend">'+seen.map(id=>{ const c=catOf(id); return '<span><i class="dot" style="--c:'+esc(c.color)+'"></i>'+esc(c.name)+'</span>'; }).join("")+'</div>';
}
function selInfoHTML(items, again){
  const it=UI.anSel && items.find(i=>i.e.id===UI.anSel);
  if(!it) return '<p class="sub-note chart-hint">'+(again? "色の部分を押すと、行動と時刻が出ます" : "棒の色の部分を押すと、行動と時刻が出ます")+'</p>';
  const e=it.e, c=catOf(e.cat), run=e.end==null;
  return '<div class="sel-info" style="--c:'+esc(c.color)+'"><span class="tile-ic sm">'+iconSVG(iconOf(c))+'</span>'+
    '<div><b>'+esc(e.name)+'</b><small class="num">'+esc(dayLabel(dayKey(e.start)))+' '+hm(e.start)+'〜'+(run?"記録中":hm(e.end))+'（'+esc(fmtDur((run?Date.now():e.end)-e.start))+'）・'+esc(c.name)+'</small></div>'+
    '<button class="sbtn" data-edit="'+esc(e.id)+'">直す</button></div>'+
    (again ? '<p class="sub-note chart-hint">もう一度押すと「記録を直す」が開きます</p>' : '');
}
function gapsHTML(R, items){
  const end=Math.min(Date.now(), R.b), gaps=[];
  let cur=R.a;
  items.forEach(i=>{ if(i.s-cur>=10*MIN) gaps.push([cur,i.s]); cur=Math.max(cur,i.t); });
  if(end-cur>=10*MIN) gaps.push([cur,end]);
  if(!gaps.length) return "";
  const lab=t=>t-R.a>=24*H ? "24:00" : String(new Date(t).getHours())+":"+pad(new Date(t).getMinutes());
  return '<div class="gaps">'+gaps.map(([s,t])=>'<button class="gap-btn" data-fill-s="'+s+'" data-fill-e="'+t+'">空き <span class="num">'+lab(s)+'〜'+lab(t)+'</span>・タップで塗る</button>').join("")+'</div>';
}

/* --- 週・月：毎日の縦の棒（上が 0 時） --- */
function daysSVG(R, items){
  const W=340, axis=26, top=6, hourPx=R.mode==="week" ? 18 : 12, H24=hourPx*24, foot=R.mode==="week" ? 34 : 20;
  const n=R.keys.length, gap=R.mode==="week" ? 5 : 1.5, colW=(W-axis-4-(n-1)*gap)/n, now=Date.now(), tk=todayKey();
  const x=i=>axis+4+i*(colW+gap), y=t=>top+t/H*hourPx;
  let s='<svg class="chart-svg days" viewBox="0 0 '+W+' '+(top+H24+foot)+'" role="img" aria-label="毎日の時間の使い方">';
  for(let hh=0;hh<=24;hh++){
    const major=hh%3===0;
    if(R.mode==="week" || major) s+='<line x1="'+axis+'" x2="'+W+'" y1="'+y(hh*H).toFixed(1)+'" y2="'+y(hh*H).toFixed(1)+'" class="grid'+(major?" major":"")+'"/>';
    if(major) s+='<text x="'+(axis-5)+'" y="'+(y(hh*H)+4).toFixed(1)+'" class="ax" text-anchor="end">'+hh+'</text>';
  }
  R.keys.forEach((k,i)=>{
    const a=dayStart(k), pastH=Math.max(0,Math.min(24*H, now-a)), isT=k===tk;
    s+='<rect x="'+x(i).toFixed(2)+'" y="'+top+'" width="'+colW.toFixed(2)+'" height="'+H24+'" rx="'+(R.mode==="week"?4:1.5)+'" class="col-future"/>';
    if(pastH>0) s+='<rect x="'+x(i).toFixed(2)+'" y="'+top+'" width="'+colW.toFixed(2)+'" height="'+(y(pastH)-top).toFixed(2)+'" rx="'+(R.mode==="week"?4:1.5)+'" class="col-past"/>';
    items.forEach(it=>{
      const s0=Math.max(it.s,a), t0=Math.min(it.t,a+24*H); if(t0<=s0) return;
      const c=catOf(it.e.cat), hgt=Math.max(1,(t0-s0)/H*hourPx), sel=UI.anSel===it.e.id;
      s+='<rect x="'+x(i).toFixed(2)+'" y="'+y(s0-a).toFixed(2)+'" width="'+colW.toFixed(2)+'" height="'+hgt.toFixed(2)+'" fill="'+esc(c.color)+'" class="blk'+(sel?" sel":"")+'" data-arc="'+esc(it.e.id)+'"><title>'+esc(it.e.name+" "+hm(it.s)+"–"+hm(it.t))+'</title></rect>';
      if(R.mode==="week" && hgt>=20 && colW>=26){   // 大きいブロックにはカテゴリのアイコン
        const sz=14, ix=x(i)+colW/2-sz/2, iy=y(s0-a)+hgt/2-sz/2;
        s+='<g class="blk-ic" stroke="'+(isLight(c.color)?"#1D2A3A":"#fff")+'" transform="translate('+ix.toFixed(1)+' '+iy.toFixed(1)+') scale('+(sz/24)+')" pointer-events="none">'+ICONS[iconOf(c)].d+'</g>';
      }
    });
    if(isT) s+='<rect x="'+(x(i)-1.5).toFixed(2)+'" y="'+(top-1.5)+'" width="'+(colW+3).toFixed(2)+'" height="'+(H24+3)+'" rx="5" class="col-today"/>';
    const d=new Date(a);
    if(R.mode==="week"){
      s+='<text x="'+(x(i)+colW/2).toFixed(1)+'" y="'+(top+H24+15)+'" class="ax'+(isT?" today":"")+'" text-anchor="middle">'+WD[d.getDay()]+'</text>';
      s+='<text x="'+(x(i)+colW/2).toFixed(1)+'" y="'+(top+H24+29)+'" class="ax'+(isT?" today":"")+'" text-anchor="middle">'+(d.getMonth()+1)+'/'+d.getDate()+'</text>';
    }else if(d.getDate()===1 || d.getDate()%5===0 || isT){
      s+='<text x="'+(x(i)+colW/2).toFixed(1)+'" y="'+(top+H24+15)+'" class="ax'+(isT?" today":"")+'" text-anchor="middle">'+d.getDate()+'</text>';
    }
  });
  if(R.keys.includes(tk)){ const yy=y(Math.min(24*H, now-dayStart(tk))); s+='<line x1="'+axis+'" x2="'+W+'" y1="'+yy.toFixed(1)+'" y2="'+yy.toFixed(1)+'" class="nowline"/>'; }
  return s+'</svg>';
}
/** 明るい色か（上に載せるアイコンを濃い色にするため） */
function isLight(hex){
  const m=/^#?([0-9a-f]{6})$/i.exec(String(hex||"")); if(!m) return false;
  const n=parseInt(m[1],16), r=n>>16&255, g=n>>8&255, b=n&255;
  return (0.299*r+0.587*g+0.114*b) > 170;
}
/** いつもの時間割：1 時間ごとに、その期間でいちばん長く記録されたカテゴリ */
function usualHTML(R, items){
  const slots=[];
  for(let hh=0;hh<24;hh++){
    const ms={}, days={};
    R.keys.forEach(k=>{
      const a=dayStart(k)+hh*H, b=a+H;
      items.forEach(it=>{ const o=Math.min(it.t,b)-Math.max(it.s,a); if(o>0){ ms[it.e.cat]=(ms[it.e.cat]||0)+o; (days[it.e.cat]=days[it.e.cat]||new Set()).add(k); } });
    });
    const best=Object.entries(ms).sort((p,q)=>q[1]-p[1])[0];
    slots.push(best && best[1]>=5*MIN ? {cat:best[0], days:days[best[0]]} : null);
  }
  const runs=[];
  slots.forEach((sl,hh)=>{
    const last=runs[runs.length-1];
    if(sl && last && last.cat===sl.cat && last.to===hh){ last.to=hh+1; sl.days.forEach(d=>last.days.add(d)); }
    else if(sl) runs.push({cat:sl.cat, from:hh, to:hh+1, days:new Set(sl.days)});
  });
  const cell=13;
  let strip='<svg class="usual-strip" viewBox="0 0 46 '+(24*cell+8)+'" role="img" aria-label="1時間ごとのいつものカテゴリ">';
  slots.forEach((sl,hh)=>{
    strip+='<rect x="22" y="'+(4+hh*cell)+'" width="20" height="'+(cell-1.5)+'" rx="2.5" '+(sl? 'fill="'+esc(catOf(sl.cat).color)+'"' : 'class="col-past"')+'/>';
    if(hh%3===0) strip+='<text x="17" y="'+(4+hh*cell+9)+'" class="ax" text-anchor="end">'+hh+'</text>';
  });
  strip+='</svg>';
  return '<section class="section"><h2 class="h2">いつもの時間割<small>1時間ごとに、いちばん長かったカテゴリ</small></h2>'+
    '<div class="usual">'+strip+'<ul class="usual-list">'+(runs.length ? runs.map(r=>{ const c=catOf(r.cat);
      return '<li style="--c:'+esc(c.color)+'"><span class="num">'+r.from+'〜'+r.to+'時</span><i class="dot"></i><b>'+esc(c.name)+'</b><small>（'+r.days.size+'日）</small></li>'; }).join("")
      : '<li>まだ傾向が出るほどの記録がありません</li>')+'</ul></div></section>';
}

/* --- 下の枠（カテゴリ別・本業3部門・時間を使った行動・ながら行動） --- */
function catSectionHTML(byCat, total, title){
  const rows=Object.entries(byCat).sort((x,y)=>y[1]-x[1]), max=rows[0][1];
  return '<section class="section"><h2 class="h2">'+title+'</h2><div class="catsum">'+rows.map(([id,v])=>{ const c=catOf(id);
    return '<div class="catsum-row" style="--c:'+esc(c.color)+'"><span class="tile-ic sm">'+iconSVG(iconOf(c))+'</span>'+
      '<div class="catsum-body"><div class="catsum-top"><b>'+esc(c.name)+'</b><span class="num">'+esc(fmtShort(v))+'（'+Math.round(v/total*100)+'%）</span></div>'+
      '<div class="catsum-bar"><i style="width:'+(v/max*100).toFixed(1)+'%"></i></div></div></div>';
  }).join("")+'</div></section>';
}
function ratioSectionHTML(byCat){
  const w={dx:byCat.dx||0, ca:byCat.ca||0, om:byCat.om||0}, ws=w.dx+w.ca+w.om;
  if(!(ws>0 && ["dx","ca","om"].every(id=>S.settings.categories.some(c=>c.id===id)))) return "";
  const r=id=>(w[id]/ws*10);
  const part=(id,val,tot)=>{ const c=catOf(id); const p=val/tot*100; return p>0? '<i style="--c:'+esc(c.color)+';width:'+p.toFixed(2)+'%">'+(p>=12? val.toFixed(1):"")+'</i>' : ""; };
  return '<section class="section"><h2 class="h2">本業3部門の配分<small>目安 7 : 1.5 : 1.5</small></h2><div class="ratio">'+
    '<div class="ratio-line"><span>実際</span><div class="ratio-bar">'+part("dx",r("dx"),10)+part("ca",r("ca"),10)+part("om",r("om"),10)+'</div></div>'+
    '<div class="ratio-line"><span>目安</span><div class="ratio-bar">'+part("dx",IDEAL.dx,10)+part("ca",IDEAL.ca,10)+part("om",IDEAL.om,10)+'</div></div>'+
    '<div class="ratio-keys">'+["dx","ca","om"].map(id=>{const c=catOf(id);return '<span><i class="dot" style="--c:'+esc(c.color)+'"></i>'+esc(c.name)+' '+fmtShort(w[id])+'</span>';}).join("")+'</div>'+
  '</div></section>';
}
function rankSectionHTML(items){
  const byName={};
  items.forEach(i=>{ const k=i.e.cat+"\u0001"+i.e.name; if(!byName[k]) byName[k]={cat:i.e.cat,name:i.e.name,ms:0,ids:new Set()}; byName[k].ms+=i.t-i.s; byName[k].ids.add(i.e.id); });
  const ranks=Object.values(byName).sort((x,y)=>y.ms-x.ms).slice(0,10);
  return '<section class="section"><h2 class="h2">時間を使った行動<small>上位'+ranks.length+'件</small></h2><div class="rank">'+ranks.map((r,idx)=>{
    const c=catOf(r.cat);
    return '<div class="rank-row" style="--c:'+esc(c.color)+'"><span class="pos num">'+(idx+1)+'</span>'+
      '<span class="nm"><i class="dot"></i><span>'+esc(r.name)+'</span></span>'+
      '<span class="v num">'+fmtShort(r.ms)+'<small>'+r.ids.size+'回</small></span></div>';
  }).join("")+'</div></section>';
}
function sideSectionHTML(R, items){
  const sideItems=clip(R.a,R.b,"side");
  if(!sideItems.length) return "";
  const sTot=sideItems.reduce((x,i)=>x+(i.t-i.s),0);
  const g={};
  sideItems.forEach(si=>{
    const k=si.e.cat+"\u0001"+si.e.name;
    if(!g[k]) g[k]={cat:si.e.cat,name:si.e.name,ms:0,ids:new Set(),on:{}};
    g[k].ms+=si.t-si.s; g[k].ids.add(si.e.id);
    items.forEach(m=>{ const o=Math.min(si.t,m.t)-Math.max(si.s,m.s); if(o>=1000) g[k].on[m.e.cat]=(g[k].on[m.e.cat]||0)+o; });
  });
  const rows=Object.values(g).sort((x,y)=>y.ms-x.ms);
  return '<section class="section"><h2 class="h2">ながら行動<small>合計 '+fmtShort(sTot)+'</small></h2>'+
    '<p class="sub-note" style="margin:-4px 0 10px">以前の記録で、メインの行動に重ねた時間です。上の合計やグラフには含めていません。</p><div class="rank">'+rows.map(r=>{
      const c=catOf(r.cat);
      const on=Object.entries(r.on).sort((x,y)=>y[1]-x[1]).slice(0,2).map(([id,v])=>catOf(id).name+"中 "+fmtShort(v)).join("、");
      return '<div class="rank-row" style="--c:'+esc(c.color)+';grid-template-columns:1fr auto"><span class="nm" style="flex-wrap:wrap"><i class="dot"></i><span>'+esc(r.name)+'</span>'+(on?'<small class="side-on">'+esc(on)+'</small>':'')+'</span>'+
        '<span class="v num">'+fmtShort(r.ms)+'<small>'+r.ids.size+'回</small></span></div>';
    }).join("")+'</div></section>';
}

function stat(v,l){ return '<div class="stat"><b class="num">'+esc(v)+'</b><span>'+esc(l)+'</span></div>'; }

/* ---------- modals ---------- */
const modalRoot=document.getElementById("modal");
let lastFocus=null;
let modalOnClose=null;
function openModal(html, setup, opts){
  lastFocus=document.activeElement;
  modalOnClose=null;
  modalRoot.innerHTML='<div class="overlay'+(opts && opts.top ? ' top' : '')+(opts && opts.bottom ? ' bottom' : '')+'" data-close="1"><div class="sheet" role="dialog" aria-modal="true">'+html+'</div></div>';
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
function entryModal(entryId, defaultDay, pre){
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
    if(pre){ date=dayKey(pre.s); st=hm(pre.s); en=hm(pre.e); }   // 空き時間の「＋」から開いたとき
  }
  openModal(
    '<h3>'+(found?"記録を直す":"行動を追加する")+'</h3>'+
    '<div class="field"><label for="f-cat">カテゴリ</label><select id="f-cat">'+catOptions(cat)+'</select></div>'+
    '<div class="field"><label for="f-date">日付（始めた日）</label><input id="f-date" type="date" value="'+date+'"></div>'+
    '<div class="grid2"><div class="field"><label for="f-st">開始</label><input id="f-st" type="time" value="'+st+'"></div>'+
    '<div class="field"><label for="f-en">終了</label><input id="f-en" type="time" value="'+en+'"></div></div>'+
    (isRun? '<p class="sub-note" style="margin-top:-4px">終了を空のままにすると、記録中のまま続きます。</p>' : '<p class="sub-note" style="margin-top:-4px">終了が開始より前なら、日付をまたいだものとして扱います。</p>')+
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
        const c=$("f-cat").value, nm=(found && found.e.cat===c && name) ? name : catOf(c).name;   // 名前の欄はない。カテゴリを変えたらカテゴリ名にする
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
        const isSide=side;   // 以前の「ながら行動」の記録だけ、そのまま残す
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
  let list=S.settings.categories.map(c=>({id:c.id,name:c.name,color:c.color,icon:iconOf(c)}));
  const removals=[]; // {id, to}
  const counts=countByCat();
  let confirming=null, picking=null;
  const rows=()=>list.map((c,i)=>{
    const ic=c.icon||guessIcon(c);
    let r='<div class="cat-edit">'+
      '<button class="icon-pick" style="--c:'+esc(c.color)+'" data-i="'+i+'" data-f="icon" aria-expanded="'+(picking===i)+'" aria-label="アイコンを選ぶ（いま：'+esc(ICONS[ic].label)+'）" title="アイコンを選ぶ">'+iconSVG(ic)+'</button>'+
      '<input type="color" value="'+esc(c.color)+'" data-i="'+i+'" data-f="color" aria-label="色">'+
      '<input type="text" value="'+esc(c.name)+'" data-i="'+i+'" data-f="name" aria-label="カテゴリ名" placeholder="カテゴリ名">'+
      '<button class="btn danger del" data-i="'+i+'" data-f="del">削除</button></div>';
    if(picking===i){
      r+='<div class="icon-grid" role="group" aria-label="アイコン">'+CAT_ICONS.map(k=>
        '<button data-f="seticon" data-i="'+i+'" data-k="'+k+'" aria-pressed="'+(k===ic)+'" style="--c:'+esc(c.color)+'">'+iconSVG(k)+'<small>'+esc(ICONS[k].label)+'</small></button>').join("")+'</div>';
    }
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
      box.addEventListener("input",e=>{
        const i=+e.target.dataset.i, f=e.target.dataset.f;
        if(f==="color"||f==="name") list[i][f]=e.target.value;
        if(f==="color") box.querySelectorAll('[data-i="'+i+'"].icon-pick, .icon-grid [data-i="'+i+'"]').forEach(b=>b.style.setProperty("--c", e.target.value));
      });
      box.addEventListener("click",e=>{
        const b=e.target.closest("button"); if(!b) return;
        const f=b.dataset.f, i=+b.dataset.i;
        errEl.textContent="";
        if(f==="icon"){ picking = picking===i ? null : i; draw(); return; }
        if(f==="seticon"){ list[i].icon=b.dataset.k; picking=null; draw(); box.querySelector('.icon-pick[data-i="'+i+'"]').focus(); return; }
        if(f==="del"){
          if(list.length<=1){ errEl.textContent="カテゴリは1つ以上必要です"; return; }
          const c=list[i];
          if(!(counts[c.id]>0)){ list.splice(i,1); removals.push({id:c.id,to:null}); confirming=null; picking=null; draw(); return; }
          confirming = confirming===c.id ? null : c.id; draw();
        }else if(f==="move"){
          const to=box.querySelector('select[data-f="to"]').value;
          const c=list[i];
          removals.push({id:c.id,to});
          counts[to]=(counts[to]||0)+(counts[c.id]||0); counts[c.id]=0;
          list.splice(i,1); confirming=null; picking=null; draw();
        }else if(f==="nomove"){ confirming=null; draw(); }
      });
      sheet.querySelector("#c-add").onclick=()=>{
        list.push({id:"c"+newId(), name:"", color:"#6B7F99", icon:null}); draw();
        const ins=box.querySelectorAll('input[type="text"]'); ins[ins.length-1].focus();
      };
      sheet.querySelector("#c-cancel").onclick=closeModal;
      if(addNew) setTimeout(()=>sheet.querySelector("#c-add").click(),0);
      sheet.querySelector("#c-save").onclick=()=>{
        list=list.filter(c=>c.name.trim() || S.settings.categories.some(o=>o.id===c.id));
        if(list.some(c=>!c.name.trim())){ errEl.textContent="名前が空のカテゴリがあります"; return; }
        if(!list.length){ errEl.textContent="カテゴリは1つ以上必要です"; return; }
        list.forEach(c=>{ c.name=c.name.trim(); c.icon=c.icon||guessIcon(c); });   // 選んでいなければ名前から近いもの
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

function renderSetup(){
  const c=Store.cfg||{};
  return '<section class="section setup">'+
    '<h2 class="h2">保存先（GAS）とつなぐ</h2>'+
    (Store.error ? '<p class="err">'+esc(Store.error)+'</p>' : '')+
    '<p class="sub-note">GAS のエディタで <b>showSetupLink</b> を実行すると出てくる「設定用リンク」をこの端末で開くと、自動で入ります。手で入れる場合は、ウェブアプリの URL と合言葉（token）を貼り付けてください。</p>'+
    '<div class="field"><label for="cfg-api">ウェブアプリの URL</label><input id="cfg-api" type="text" autocomplete="off" placeholder="https://script.google.com/macros/s/…/exec" value="'+esc(c.api||"")+'"></div>'+
    '<div class="field"><label for="cfg-token">合言葉（token）</label><input id="cfg-token" type="text" autocomplete="off" value="'+esc(c.token||"")+'"></div>'+
    '<div class="row"><button class="btn primary" data-action="cfg-save">つなぐ</button>'+
    (c.api && c.token ? '<button class="btn ghost" data-action="setup-cancel">やめる</button>' : '')+'</div>'+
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
  activeCats().forEach(c=>items.push({label:c.name, sub:"カテゴリ", url:apiLink({action:"voice", format:"text", text:c.name})}));
  items.push({label:"戻る", sub:"中断前の行動に戻る", url:apiLink({action:"voice", format:"text", text:"戻る"})});
  items.push({label:"記録を止める", sub:"記録中の行動を止める", url:apiLink({action:"voice", format:"text", text:"記録止めて"})});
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

function openVoice(initial){
  if(!canAct()) return;
  const dict=initial? null : S.dict;
  let started=null;
  if(dict){ try{ started=dict.start(); }catch(e){ started=Promise.reject(e); } }
  let text="", partial="", handled=false, mode=dict?"listen":"type", vcat=null, vname="", timer=null;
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
        vname=r.name;
        area.innerHTML='<p class="v-heard">「'+esc(r.name)+'」</p>';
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
        if(r.kind==="back"){
          const b=backTarget(current());
          if(!b){ handled=false; showErr("戻る先の行動がありません"); if(mode!=="type") drawType(); return; }
          finish(); startAct(b.cat,b.name); toast("「"+b.name+"」に戻りました"); return;
        }
        if(r.confident){ finish(); startAct(r.cat,r.name); toast("「"+r.name+"」を開始しました（"+catOf(r.cat).name+"）"); return; }
        handled=false; drawConfirm(r);
      };
      $("v-cancel").onclick=closeModal;
      go.onclick=()=>{
        showErr("");
        if(mode==="confirm"){
          const nm=String(vname||"").trim();
          if(!vcat) return showErr("カテゴリを選んでください");
          handled=true; finish(); startAct(vcat, nm||catOf(vcat).name); toast("「"+(nm||catOf(vcat).name)+"」を開始しました"); return;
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
  if(Date.now()-Drag.dropAt<500){ e.preventDefault(); return; }   // 並べ替えた直後は押したことにしない
  if(UI.paint && e.target.closest(".tl-track")) return;   // 塗る状態のときは、タイムラインを押しても開かない
  const arc=e.target.closest("[data-arc]");
  if(arc){   // 分析のグラフ：1 回目は行動と時刻を出す。円グラフでもう一度押すと「記録を直す」
    const id=arc.dataset.arc;
    if(UI.anSel===id && UI.range==="day"){ entryModal(id); return; }
    UI.anSel=id; render(); return;
  }
  const b=e.target.closest("button"); if(!b) return;
  const d=b.dataset;
  if(d.themeMode){ setThemeMode(d.themeMode); return; }
  if(d.paint){ if(UI.fill){ fillWith(d.paint); return; } UI.paint = UI.paint===d.paint ? null : d.paint; render(); return; }
  if(d.gapS){ entryModal(null, dayKey(+d.gapS), {s:+d.gapS, e:+d.gapE}); return; }
  if(d.tab){ UI.tab=d.tab; UI.fill=null; UI.anSel=null; if(d.tab==="log"){ UI.logOffset=0; UI.scrollToNow=true; } render(); if(!UI.scrollToNow) window.scrollTo(0,0); return; }
  if(d.goCat){ const cur=current(); if(cur && cur.e.cat===d.goCat) return; startAct(d.goCat, catOf(d.goCat).name); return; }
  if(d.shift){ shiftStart(+d.shift); return; }
  if(d.startCat){ const cur=current(); if(cur && cur.e.cat===d.startCat && cur.e.name===d.startName) return; startAct(d.startCat, d.startName); return; }
  if(d.cat && !document.documentElement.classList.contains("is-mini")){ startAct(d.cat, catOf(d.cat).name); return; }
  if(d.cat){ UI.selCat = UI.selCat===d.cat ? null : d.cat; render(); const n=document.getElementById("nameInput"); if(n && window.matchMedia("(pointer:fine)").matches) n.focus(); return; }
  if(d.edit){ entryModal(d.edit); return; }
  if(d.range){ UI.range=d.range; UI.anOffset=0; UI.anSel=null; render(); return; }
  if(d.fillS){ goFill(+d.fillS, +d.fillE); return; }
  switch(d.action){
    case "start": { const n=document.getElementById("nameInput"), m=document.getElementById("miniCat"); startAct(m? m.value : UI.selCat, n? n.value : ""); break; }
    case "settings": UI.tab="set"; render(); window.scrollTo(0,0); break;
    case "log-prev": UI.logOffset++; UI.fill=null; render(); window.scrollTo(0,0); break;
    case "log-next": if(UI.logOffset>0){ UI.logOffset--; UI.fill=null; UI.scrollToNow=UI.logOffset===0; render(); if(!UI.scrollToNow) window.scrollTo(0,0); } break;
    case "paint-off": UI.paint=null; render(); break;
    case "paint-list": paintListModal(); break;
    case "paint-undo": undoPaint(); break;
    case "setup-cancel": S.mode="cloud"; render(); Store.fetchAll(); break;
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
    case "prev": UI.anOffset++; UI.anSel=null; render(); break;
    case "next": if(UI.anOffset>0){ UI.anOffset--; UI.anSel=null; render(); } break;
    case "add-today": entryModal(null, todayKey()); break;
    case "fill-off": UI.fill=null; render(); break;
  }
});
// なぞって塗る（指でもマウスでも同じ Pointer Events で受ける）
document.getElementById("app").addEventListener("pointerdown",e=>{ if(UI.paint && e.target.closest(".tl-track")) paintStart(e); });
window.addEventListener("pointermove",paintMove,{passive:false});
document.getElementById("app").addEventListener("touchstart",dragTouchStart,{passive:true});
document.addEventListener("touchmove",dragTouchMove,{passive:false});
document.addEventListener("touchend",dragTouchEnd,{passive:false});
document.addEventListener("touchcancel",()=>{ if(Drag.kind==="touch") dragReset(); });
document.getElementById("app").addEventListener("pointerdown",dragMouseDown);
window.addEventListener("pointermove",dragMouseMove,{passive:false});
window.addEventListener("pointerup",dragMouseUp);
document.getElementById("app").addEventListener("contextmenu",e=>{ if(e.target.closest(".home-tiles .tile")) e.preventDefault(); });
window.addEventListener("pointerup",paintEnd);
window.addEventListener("pointercancel",()=>{ if(!Paint.on) return; Paint.on=false; cancelAnimationFrame(Paint.raf); const el=document.getElementById("tlPaint"); if(el) el.hidden=true; if(Paint.pendingRender){ Paint.pendingRender=false; render(); } });
document.getElementById("app").addEventListener("keydown",e=>{
  if(e.target.id==="nameInput" && e.key==="Enter" && !e.isComposing){ e.preventDefault(); const m=document.getElementById("miniCat"); startAct(m? m.value : UI.selCat, e.target.value); }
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
