// GAS（Apps Script）の代わりをする、テスト用のにせもの。
// これで api.js + core.js を、デプロイせずにパソコン上で動かせます。
const fs = require("fs"), path = require("path"), vm = require("vm");

function makeSheet(name){
  const rows = [];   // 2次元配列（1行目＝見出し）
  const sh = {
    name, rows,
    getName: () => name, setName: n => { name = n; sh.name = n; },
    getLastRow: () => { for(let i=rows.length-1;i>=0;i--) if(rows[i].some(v => v!=="" && v!=null)) return i+1; return 0; },
    getRange(a, b, c, d){
      if(typeof a === "string"){ return { setNumberFormat(){ return this; } }; }
      const r0=a, c0=b, nr=c||1, nc=d||1;
      return {
        getValues(){ const out=[]; for(let i=0;i<nr;i++){ const row=rows[r0-1+i]||[]; const o=[]; for(let j=0;j<nc;j++){ const v=row[c0-1+j]; o.push(v==null? "" : v); } out.push(o); } return out; },
        getValue(){ return this.getValues()[0][0]; },
        setValues(v){ for(let i=0;i<nr;i++){ while(rows.length<r0+i) rows.push([]); const row=rows[r0-1+i]; for(let j=0;j<nc;j++) row[c0-1+j]=v[i][j]; } return this; },
        setValue(v){ return this.setValues([[v]]); },
        clearContent(){ for(let i=0;i<nr;i++){ const row=rows[r0-1+i]; if(row) for(let j=0;j<nc;j++) row[c0-1+j]=""; } return this; },
        setFontWeight(){ return this; }, setNumberFormat(){ return this; }
      };
    },
    deleteRow(r){ rows.splice(r-1,1); },
    setFrozenRows(){}, setColumnWidth(){}
  };
  return sh;
}
function makeSpreadsheet(){
  const sheets=[makeSheet("シート1")];
  return { sheets, getId: () => "SHEET123", getUrl: () => "https://docs.google.com/spreadsheets/d/SHEET123",
    getSheets: () => sheets, getSheetByName: n => sheets.find(s => s.name===n) || null,
    insertSheet(n){ const s=makeSheet(n); sheets.push(s); return s; } };
}

// テストでは操作が同じミリ秒に重なり、開始時刻が同じ記録ができて順番が決まらなくなる。
// 本物では操作のあいだに何秒も空くので、にせものの時計は呼ぶたびに 1 秒ずつ進める。
class TickingDate extends Date {
  static now(){ TickingDate.t = Math.max((TickingDate.t||0)+1000, Date.now()); return TickingDate.t; }
}

function loadGas(){
  const props={}, logs=[];
  let ss=null;
  const ctx = {
    console, Date: TickingDate, Math, JSON, Set, Object, Array, String, Number, encodeURIComponent, isFinite,
    Logger: { log: m => logs.push(String(m)) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k,v) => { props[k]=String(v); } }) },
    SpreadsheetApp: { create: () => (ss = makeSpreadsheet()), openById: () => { if(!ss) throw new Error("none"); return ss; } },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock(){} }) },
    Utilities: { getUuid: () => "1234-5678-abcd", base64EncodeWebSafe: s => Buffer.from(s).toString("base64url") },
    // 本物もエディタから実行するとテスト用（/dev）の URL を返すことがある
    ScriptApp: { getService: () => ({ getUrl: () => "https://script.google.com/macros/s/TEST/dev" }) },
    ContentService: { MimeType:{JSON:"json", TEXT:"text"}, createTextOutput: s => ({ body:s, setMimeType(){ return this; } }) }
  };
  vm.createContext(ctx);
  const dir = path.join(__dirname, "..");
  for(const f of ["core.js","api.js"]) vm.runInContext(fs.readFileSync(path.join(dir,f),"utf8"), ctx, {filename:f});
  return { ctx, props, logs, sheet: () => ss };
}
module.exports = { loadGas };
