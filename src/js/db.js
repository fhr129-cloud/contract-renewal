import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getFirestore, collection, doc, getDoc, addDoc, setDoc,
  updateDoc, deleteDoc, query, orderBy, where, onSnapshot,
  serverTimestamp, writeBatch, getDocs, Timestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  onAuthStateChanged, signOut, setPersistence, browserLocalPersistence
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import firebaseConfig from './firebase-config.js';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ── 팀 구분 (FS / CS) ──────────────────────────
// 같은 앱을 FS팀·CS팀이 같이 쓰되 데이터는 따로: CS는 컬렉션 이름 앞에 'cs_'가 붙음 (cs_contracts, cs_supports …)
// 로그인한 사람의 allowedUsers.dept 로 정해짐: 'fs'(없으면 fs) · 'cs' · 'both'(두 팀을 오가는 관리자)
var TEAM='fs';
export function setTeam(t){ TEAM=(t==='cs')?'cs':'fs'; }
export function getTeam(){ return TEAM; }
function C(name){ return TEAM==='cs'?'cs_'+name:name; }   // 팀별 컬렉션 이름
function M(id){ return TEAM==='cs'?'cs_'+id:id; }         // 팀별 meta 문서 이름

// ── 무해화: 문자열 안의 < > " ' 를 전각 문자로 치환 (XSS 방어) ──
var SAN_MAP={'<':'＜','>':'＞','"':'＂',"'":'＇'};
export function sanitize(v){
  if(typeof v==='string') return v.replace(/[<>"']/g,function(ch){ return SAN_MAP[ch]; });
  if(Array.isArray(v)) return v.map(sanitize);
  if(v&&typeof v==='object'&&!(v instanceof Date)&&typeof v.toDate!=='function'&&!v._methodName){
    var o={}; for(var k in v) o[k]=sanitize(v[k]); return o;
  }
  return v;
}

// ── 인증 ──────────────────────────
function phoneToEmail(phone){ return phone.replace(/[^0-9]/g,'')+'@onjeong.app'; }
export async function checkAllowedUser(phone){
  var p=phone.replace(/[^0-9]/g,'');
  var snap=await getDoc(doc(db,'allowedUsers',p));
  return snap.exists()?snap.data():null;
}
export async function loginUser(phone,password){
  await setPersistence(auth,browserLocalPersistence);
  return signInWithEmailAndPassword(auth,phoneToEmail(phone),password);
}
export async function registerUser(phone,password){
  await setPersistence(auth,browserLocalPersistence);
  var cred=await createUserWithEmailAndPassword(auth,phoneToEmail(phone),password);
  var p=phone.replace(/[^0-9]/g,'');
  try{ await updateDoc(doc(db,'allowedUsers',p),{registered:true}); }catch(e){}
  return cred;
}
export function watchAuth(callback){ return onAuthStateChanged(auth,callback); }
export function logoutUser(){ return signOut(auth); }

export function listenContracts(cb) {
    return onSnapshot(collection(db,C('contracts')), function(snap) {
    var list=snap.docs.map(function(d) { return Object.assign({id:d.id}, sanitize(d.data())); });
    list.sort(function(a,b){ return String(a.endDate||'9999').localeCompare(String(b.endDate||'9999')); });
    cb(list);
  });
}

// ── 이름 대신 ID로 연결: 저장할 때 bizId·staffIds·respId를 붙여 줌 (app.js가 등록) ──
var supHook=null, conHook=null;
export function setWriteHooks(sh, ch){ supHook=sh; conHook=ch; }
function withSup(d){ try{ return supHook?supHook(d):d; }catch(e){ return d; } }
function withCon(d){ try{ return conHook?conHook(d):d; }catch(e){ return d; } }
function SC(t){ return t?(t==='cs'?'cs_':'')+'supports':C('supports'); }   // 일정 컬렉션 (t: 'fs'|'cs', 없으면 지금 팀)
function TC(t){ return t?(t==='cs'?'cs_':'')+'trash':C('trash'); }
function whoPhone(){ return auth.currentUser&&auth.currentUser.email?auth.currentUser.email.split('@')[0]:''; }

export function addContract(data) {
  data=withCon(data);
  return addDoc(collection(db,C('contracts')), Object.assign({}, sanitize(data), {
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
}

// 사업장 이름만 여러 개 한 번에 등록 (CS 처음 시작할 때)
export async function importContractNames(names){
  var batch=writeBatch(db);
  names.forEach(function(n){
    var o=typeof n==='string'?{name:n}:n, d={ name:sanitize(o.name), createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    if(o.cat) d.cat=o.cat;
    batch.set(doc(collection(db,C('contracts'))), d);
  });
  await batch.commit();
}

export function updateContract(id, data) {
  data=withCon(data);
  return updateDoc(doc(db,C('contracts'),id), Object.assign({}, sanitize(data), {
    updatedAt: serverTimestamp()
  }));
}

// 사업장 삭제: 계약·이력을 휴지통에 넣고 지움
export async function deleteContract(id, by) {
  var cs=await getDoc(doc(db,C('contracts'),id)), hs=await getDoc(doc(db,C('history'),id));
  var batch = writeBatch(db);
  if(cs.exists()) batch.set(doc(collection(db,C('trash'))), trashDoc('contract', cs.data().name||'', id, cs.data(), {history: hs.exists()?hs.data():null}, by));
  batch.delete(doc(db,C('contracts'),id));
  batch.delete(doc(db,C('history'),id));
  return batch.commit();
}

export async function addHistory(contractId, name, record) {
  var ref = doc(db,C('history'),contractId);
  var snap = await getDoc(ref);
  if(snap.exists()) {
    var ex = snap.data();
    return setDoc(ref, {
      contractId: contractId, name: name,
      records: (ex.records||[]).concat([record]),
      updatedAt: serverTimestamp()
    });
  }
  return setDoc(ref, {
    contractId: contractId, name: name,
    records: [record],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
}

export function listenHistory(cb) {
  return onSnapshot(collection(db,C('history')), function(snap) {
        cb(snap.docs.map(function(d) { return Object.assign({id:d.id}, sanitize(d.data())); }));
  });
}

export function addSupport(data, t) {
  data=withSup(data);
  var me=auth.currentUser&&auth.currentUser.email?auth.currentUser.email.split('@')[0]:'';
  return addDoc(collection(db,SC(t)), Object.assign({}, sanitize(data), {
    ownerPhone: me,
    createdAt: serverTimestamp()
  }));
}

// 운영지원 일정: from(YYYY-MM-DD) 이후만 실시간으로 (그 전 일정은 필요할 때 fetchSupports로)
export function listenSupports(cb, from) {
  var ref=from?query(collection(db,C('supports')), where('date','>=',from)):collection(db,C('supports'));
  return onSnapshot(ref, function(snap) {
        cb(snap.docs.map(function(d) { return Object.assign({id:d.id}, sanitize(d.data())); }));
  });
}
// 예전 일정 한 번 불러오기: {from,to} 기간 / {bizId} / {bizName} / {} 전부
export async function fetchSupports(o){
  o=o||{}; var col=collection(db,C('supports')), q;
  if(o.from) q=query(col, where('date','>=',o.from), where('date','<',o.to));
  else if(o.bizId) q=query(col, where('bizId','==',o.bizId));
  else if(o.bizName) q=query(col, where('bizName','==',o.bizName));
  else q=col;
  var snap=await getDocs(q);
  return snap.docs.map(function(d){ return Object.assign({id:d.id}, sanitize(d.data())); });
}

export async function deleteSupport(id, by, t, noTrash) {
  var ss=await getDoc(doc(db,SC(t),id));
  var batch=writeBatch(db);
  if(ss.exists()&&!noTrash){ var d=ss.data(); batch.set(doc(collection(db,TC(t))), trashDoc('support', [d.bizName||'', d.category||''].filter(Boolean).join(' · ')+(d.date?' ('+d.date+')':''), id, d, null, by)); }
  batch.delete(doc(db,SC(t),id));
  return batch.commit();
}

export function updateSupport(id, data, t) {
  data=withSup(data);
  return updateDoc(doc(db,SC(t),id), Object.assign({}, sanitize(data), {
    updatedAt: serverTimestamp()
  }));
}

export function updateSupportBizName(id, bizName) {
  return updateDoc(doc(db,C('supports'),id), { bizName: bizName, updatedAt: serverTimestamp() });
}


export function updateHistoryName(contractId, name) {
  return setDoc(doc(db,C('history'),contractId), { contractId: contractId, name: name, updatedAt: serverTimestamp() }, { merge: true });   // 이력 문서가 없어도 됨
}

export function saveHistoryRecords(contractId, name, records) {
  return setDoc(doc(db,C('history'),contractId), {
    contractId: contractId,
    name: name||'',
    records: records,
    updatedAt: serverTimestamp()
  });
}

// ── 직원 ──────────────────────────
export function listenStaff(cb){
  return onSnapshot(collection(db,'staff'), function(snap){   // 직원 명단은 FS·CS 한 곳 (소속으로 구분)
    cb(snap.docs.map(function(d){ return Object.assign({id:d.id}, sanitize(d.data())); }));
  });
}
export function saveStaff(id, data){
  var clean=Object.assign({}, sanitize(data), {updatedAt: serverTimestamp()});
  if(id) return updateDoc(doc(db,'staff',id), clean);
  clean.createdAt=serverTimestamp();
  return addDoc(collection(db,'staff'), clean);
}
export async function deleteStaff(id, by){
  var ss=await getDoc(doc(db,'staff',id));
  var batch=writeBatch(db);
  if(ss.exists()){ var d=ss.data(); batch.set(doc(collection(db,'trash')), trashDoc('staff', d.title?d.name+' '+d.title:(d.name||''), id, d, null, by)); }
  batch.delete(doc(db,'staff',id));
  return batch.commit();
}
export async function importStaff(list){
  var batch=writeBatch(db);
  list.forEach(function(s){ batch.set(doc(collection(db,'staff')), Object.assign({}, s, {createdAt: serverTimestamp(), updatedAt: serverTimestamp()})); });
  await batch.commit();
}
// 로그인 허용 목록에 번호 등록 (이미 있으면 이름·사용 앱·권한만 갱신)
// apps: ['fs','car'] 중 사용할 앱, role: 'admin' | 'staff'. 생략하면 기존 값 유지.
// dept: 'fs' | 'cs' | 'both' (생략하면 기존 값 유지)
export async function ensureAllowedUser(phone, name, apps, role, dept){
  var p=String(phone||'').replace(/[^0-9]/g,''); if(p.length<10) return false;
  var ref=doc(db,'allowedUsers',p), snap=await getDoc(ref);
  var patch={name:name}; if(apps) patch.apps=apps; if(role) patch.role=role; if(dept) patch.dept=dept;
  if(snap.exists()){ await updateDoc(ref,patch); return 'updated'; }
  await setDoc(ref,Object.assign({role:'staff', registered:false, createdAt: serverTimestamp()},patch));
  return 'created';
}
// 관리자 화면용: 번호별 권한 { '010…': 'admin' | 'staff' }
// 소속 한꺼번에 바꾸기 { '010…': 'cs' | 'fs' } (CS 열기/닫기)
export async function setDepts(map){
  var batch=writeBatch(db), n=0;
  Object.keys(map).forEach(function(p){ batch.update(doc(db,'allowedUsers',p),{dept:map[p]}); n++; });
  if(n) await batch.commit();
  return n;
}
export var ALLOWED_DEPT={};   // 번호별 소속 { '010…': 'fs' | 'cs' | 'both' | ''(예전 직원, 정해지지 않음) } — listAllowedRoles가 채움
export async function listAllowedRoles(){
  var snap=await getDocs(collection(db,'allowedUsers')), m={};
  snap.docs.forEach(function(d){ var x=d.data(); m[d.id]=x.role||'staff'; ALLOWED_DEPT[d.id]=x.dept||''; });
  return m;
}
// 직원 순서 저장 (드래그로 바꾼 순서대로 1,2,3…)
export async function saveStaffOrder(ids){
  var batch=writeBatch(db);
  ids.forEach(function(id,i){ batch.update(doc(db,'staff',id),{order:i+1}); });
  await batch.commit();
}
// 차량 예약 앱의 행선지 목록용: 사업장 이름만 meta/sites 에 복사 (관리자 접속 시 자동)
export async function syncSiteNames(names, id){
  var ref=doc(db,'meta',M(id||'sites')), snap=await getDoc(ref);
  var cur=snap.exists()?(snap.data().names||[]):[];
  if(cur.join('|')===names.join('|')) return false;
  await setDoc(ref,{names:names, updatedAt: serverTimestamp()});
  return true;
}
export function removeAllowedUser(phone){
  var p=String(phone||'').replace(/[^0-9]/g,''); if(!p) return Promise.resolve();
  return deleteDoc(doc(db,'allowedUsers',p));
}
// 마지막 백업 기록 (meta/backup)
// 홈 화면 앱 켜기/끄기 (회사 전체 공통): meta/homeApps { car:true|false, hyg:true|false }
export function setHomeApp(k,on){ var o={}; o[k]=!!on; o.updatedAt=serverTimestamp(); return setDoc(doc(db,'meta','homeApps'),o,{merge:true}); }
export async function getBackupInfo(){ var s=await getDoc(doc(db,'meta',M('backup'))); return s.exists()?s.data():null; }
export function setBackupInfo(by){ return setDoc(doc(db,'meta',M('backup')),{ at:new Date().toISOString(), by:by||'' }); }
export async function fetchAllForBackup(){
  var result={};
  var cols=['contracts','history','supports','allowedUsers','staff','reservations'];
  for(var i=0;i<cols.length;i++){
    var cn=['contracts','history','supports','staff'].indexOf(cols[i])>=0?C(cols[i]):cols[i];
    var snap=await getDocs(collection(db,cn));
    result[cols[i]]=snap.docs.map(function(d){ return {_id:d.id,data:d.data()}; });
  }
  return result;
}

// ── 휴지통 (지운 것 30일 보관, 관리자가 되돌리기) ──────────────────────────
function trashDoc(kind, name, docId, data, extra, by){
  return { kind:kind, name:name||'', docId:docId||'', data:data||{}, extra:extra||null, by:by||'', byPhone:whoPhone(), at:new Date().toISOString() };
}
// 계약 이력 한 줄 지울 때
export function trashHistRecord(contractId, name, record, by){
  return addDoc(collection(db,C('trash')), trashDoc('histRec', name, contractId, record, null, by));
}
export function listenTrash(cb, err){
  var cols=[C('trash')]; if(TEAM==='cs') cols.push('trash');   // 직원 삭제는 공용 휴지통(trash)에
  var res={}, uns=cols.map(function(cn){
    return onSnapshot(collection(db,cn), function(snap){
      res[cn]=snap.docs.map(function(d){ var x=d.data(); return { id:d.id, col:cn, kind:x.kind, name:sanitize(x.name||''), by:sanitize(x.by||''), at:x.at||'', docId:x.docId, raw:x }; })
        .filter(function(t){ return cn===C('trash')||t.kind==='staff'; });
      cb([].concat.apply([], cols.map(function(c){ return res[c]||[]; })));
    }, err);
  });
  return function(){ uns.forEach(function(u){ u(); }); };
}
export async function restoreTrash(t){
  var x=t.raw, b=writeBatch(db);
  if(x.kind==='contract'){
    b.set(doc(db,C('contracts'),x.docId), x.data);
    if(x.extra&&x.extra.history) b.set(doc(db,C('history'),x.docId), x.extra.history);
  } else if(x.kind==='support'){
    b.set(doc(db,C('supports'),x.docId), x.data);
  } else if(x.kind==='staff'){
    b.set(doc(db,'staff',x.docId), x.data);
  } else if(x.kind==='histRec'){
    var hs=await getDoc(doc(db,C('history'),x.docId));
    var h=hs.exists()?hs.data():{contractId:x.docId,name:x.name,records:[]};
    var recs=(h.records||[]).concat([x.data]).sort(function(a,b){ return String(a.startDate||a.endDate||'').localeCompare(String(b.startDate||b.endDate||'')); });
    b.set(doc(db,C('history'),x.docId), Object.assign({}, h, {records:recs, updatedAt:serverTimestamp()}));
  }
  b.delete(doc(db,t.col,t.id));
  return b.commit();
}
export function deleteTrash(t){ return deleteDoc(doc(db,t.col,t.id)); }
// 오래된 것 정리 (휴지통 30일, 기록 1년) — 관리자가 복구 탭 열 때
export async function purgeOld(trashDays, logDays){
  var n=0, tcut=new Date(Date.now()-trashDays*86400000).toISOString(), lcut=new Date(Date.now()-logDays*86400000).toISOString();
  var jobs=[[C('trash'),tcut],[C('logs'),lcut]]; if(TEAM==='fs') jobs.push(['trash',tcut]);
  for(var i=0;i<jobs.length;i++){
    try{
      var snap=await getDocs(query(collection(db,jobs[i][0]), where('at','<',jobs[i][1])));
      for(var j=0;j<snap.docs.length;j++){ await deleteDoc(doc(db,jobs[i][0],snap.docs[j].id)); n++; }
    }catch(e){ console.warn('정리 실패',jobs[i][0],e); }
  }
  return n;
}

// ── 변경 기록 (사업장별 무엇이 바뀌었는지, 1년 보관) ──────────────────────────
export function addLog(entry){
  return addDoc(collection(db,C('logs')), Object.assign({}, sanitize(entry), { byPhone:whoPhone(), at:new Date().toISOString() }));
}
export async function getLogs(cid){
  var snap=await getDocs(query(collection(db,C('logs')), where('cid','==',cid)));
  return snap.docs.map(function(d){ return Object.assign({id:d.id}, sanitize(d.data())); })
    .sort(function(a,b){ return String(b.at).localeCompare(String(a.at)); });
}

// ── 자동 백업 (매일 한 번, 앱 안에 14일치) ──────────────────────────
// backups/{날짜} = 목록, backupParts/{날짜}_{컬렉션}_{n} = 내용 (문서 하나 1MB 제한 때문에 나눠 저장)
function enc(v){
  if(v&&typeof v.toMillis==='function') return {__ts:v.toMillis()};
  if(Array.isArray(v)) return v.map(enc);
  if(v&&typeof v==='object'){ var o={}; for(var k in v) o[k]=enc(v[k]); return o; }
  return v;
}
function dec(v){
  if(Array.isArray(v)) return v.map(dec);
  if(v&&typeof v==='object'){
    var ks=Object.keys(v); if(ks.length===1&&ks[0]==='__ts') return Timestamp.fromMillis(v.__ts);
    var o={}; for(var k in v) o[k]=dec(v[k]); return o;
  }
  return v;
}
function ymd(d){ var p=function(n){ return String(n).padStart(2,'0'); }; return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()); }
var BACKUP_COLS=['contracts','history','supports','cs_contracts','cs_history','cs_supports','staff','allowedUsers','reservations'];
export async function runAutoBackup(by, keepDays){
  var today=ymd(new Date()), ref=doc(db,'backups',today);
  var s=await getDoc(ref); if(s.exists()) return false;
  var counts={}, parts={}, CH=250000;   // 글자 25만 개씩 (한글 3바이트 → 1MB 안쪽)
  for(var i=0;i<BACKUP_COLS.length;i++){
    var cn=BACKUP_COLS[i];
    try{
      var snap=await getDocs(collection(db,cn));
      var json=JSON.stringify(snap.docs.map(function(d){ return {id:d.id, d:enc(d.data())}; }));
      var n=Math.max(1,Math.ceil(json.length/CH));
      for(var k=0;k<n;k++) await setDoc(doc(db,'backupParts',today+'_'+cn+'_'+k), {date:today, col:cn, i:k, json:json.slice(k*CH,(k+1)*CH)});
      counts[cn]=snap.docs.length; parts[cn]=n;
    }catch(e){ /* 권한 없는 컬렉션은 건너뜀 */ }
  }
  await setDoc(ref, {date:today, at:new Date().toISOString(), by:by||'', counts:counts, parts:parts});
  // 오래된 백업 지우기
  try{
    var cut=ymd(new Date(Date.now()-(keepDays||14)*86400000));
    var old=await getDocs(query(collection(db,'backups'), where('date','<',cut)));
    for(var j=0;j<old.docs.length;j++){
      var od=old.docs[j].data(), pp=od.parts||{};
      for(var c in pp) for(var q=0;q<pp[c];q++) await deleteDoc(doc(db,'backupParts',od.date+'_'+c+'_'+q));
      await deleteDoc(doc(db,'backups',old.docs[j].id));
    }
  }catch(e){ console.warn('오래된 백업 정리 실패',e); }
  return true;
}
export async function listBackups(){
  var snap=await getDocs(collection(db,'backups'));
  return snap.docs.map(function(d){ return d.data(); }).sort(function(a,b){ return String(b.date).localeCompare(String(a.date)); });
}
// 백업 하루치에서 컬렉션 하나 읽기 (team=true면 지금 팀 기준 이름: contracts → cs_contracts)
export async function loadBackupCol(date, name, team){
  var cn=team?C(name):name;
  var ix=await getDoc(doc(db,'backups',date)); if(!ix.exists()) return null;
  var n=(ix.data().parts||{})[cn]; if(!n) return [];
  var json='';
  for(var k=0;k<n;k++){ var ps=await getDoc(doc(db,'backupParts',date+'_'+cn+'_'+k)); json+=ps.exists()?ps.data().json:''; }
  return JSON.parse(json).map(function(x){ return {id:x.id, d:dec(x.d)}; });
}
// 백업에서 사업장 하나 되돌리기 (계약 + 계약 이력)
export async function restoreContractFrom(date, id){
  var cs=await loadBackupCol(date,'contracts',true), hs=await loadBackupCol(date,'history',true);
  var c=(cs||[]).filter(function(x){ return x.id===id; })[0], h=(hs||[]).filter(function(x){ return x.id===id; })[0];
  if(!c) throw new Error('백업에 없음');
  var b=writeBatch(db);
  b.set(doc(db,C('contracts'),id), c.d);
  if(h) b.set(doc(db,C('history'),id), h.d);
  await b.commit();
  return c.d;
}
// 지금 팀 전체를 그날로 되돌리기: 그 뒤에 생긴 사업장·일정은 휴지통으로
export async function restoreTeamFrom(date, by){
  var names=['contracts','history','supports'], bk={};
  for(var i=0;i<names.length;i++){ bk[names[i]]=await loadBackupCol(date,names[i],true); if(!bk[names[i]]) throw new Error('백업 없음'); }
  var ops=[], curHist={};
  (await getDocs(collection(db,C('history')))).docs.forEach(function(d){ curHist[d.id]=d.data(); });   // 휴지통에 넣을 사업장의 계약 이력도 같이
  for(var i2=0;i2<names.length;i2++){
    var nm=names[i2], cn=C(nm), keep={};
    bk[nm].forEach(function(x){ keep[x.id]=1; ops.push(['set',doc(db,cn,x.id),x.d]); });
    var cur=await getDocs(collection(db,cn));
    cur.docs.forEach(function(d){
      if(keep[d.id]) return;
      var x=d.data();
      if(nm==='contracts') ops.push(['set',doc(collection(db,C('trash'))),trashDoc('contract',x.name||'',d.id,x,{history:curHist[d.id]||null},by)]);
      if(nm==='supports') ops.push(['set',doc(collection(db,C('trash'))),trashDoc('support',[x.bizName||'',x.category||''].filter(Boolean).join(' · '),d.id,x,null,by)]);
      ops.push(['del',doc(db,cn,d.id)]);
    });
  }
  for(var s0=0;s0<ops.length;s0+=400){
    var b=writeBatch(db);
    ops.slice(s0,s0+400).forEach(function(o){ if(o[0]==='set') b.set(o[1],o[2]); else b.delete(o[1]); });
    await b.commit();
  }
  return ops.length;
}

// ── 여러 문서 한꺼번에 고치기 (ID 연결 옮기기용) ──
export async function batchUpdate(name, list){
  for(var i=0;i<list.length;i+=400){
    var b=writeBatch(db);
    list.slice(i,i+400).forEach(function(x){ b.update(doc(db,C(name),x.id), x.data); });
    await b.commit();
  }
  return list.length;
}
export async function getMeta(id){ var s=await getDoc(doc(db,'meta',M(id))); return s.exists()?s.data():null; }
export function setMeta(id,obj){ return setDoc(doc(db,'meta',M(id)), obj); }
// 다른 팀 일정 (운영본부 사람 일정을 양쪽 달력에 같이 보여주기용, 읽기만)
export function listenSupportsOf(team, cb, from){
  var col=collection(db, team==='cs'?'cs_supports':'supports');
  var ref=from?query(col, where('date','>=',from)):col;
  return onSnapshot(ref, function(snap){ cb(snap.docs.map(function(d){ return Object.assign({id:d.id}, sanitize(d.data())); })); }, function(e){ console.warn('다른 팀 일정',e.code); });
}

// 다른 팀 사업장 목록 (운영본부가 일정 등록할 때 모든 사업장 검색용)
export function listenContractsOf(team, cb){
  return onSnapshot(collection(db, team==='cs'?'cs_contracts':'contracts'), function(snap){
    cb(snap.docs.map(function(d){ var x=d.data(); return {id:d.id, name:sanitize(x.name||''), terminated:!!x.terminated}; }));
  }, function(e){ console.warn('다른 팀 사업장',e.code); });
}
