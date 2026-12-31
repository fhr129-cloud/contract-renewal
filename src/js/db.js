import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {
  getFirestore, collection, doc, getDoc, addDoc, setDoc,
  updateDoc, deleteDoc, query, orderBy, where, onSnapshot,
  serverTimestamp, writeBatch, getDocs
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

export function addContract(data) {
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
  return updateDoc(doc(db,C('contracts'),id), Object.assign({}, sanitize(data), {
    updatedAt: serverTimestamp()
  }));
}

export function deleteContract(id) {
  var batch = writeBatch(db);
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

export function addSupport(data) {
  var me=auth.currentUser&&auth.currentUser.email?auth.currentUser.email.split('@')[0]:'';
  return addDoc(collection(db,C('supports')), Object.assign({}, sanitize(data), {
    ownerPhone: me,
    createdAt: serverTimestamp()
  }));
}

export function listenSupports(cb) {
  return onSnapshot(collection(db,C('supports')), function(snap) {
        cb(snap.docs.map(function(d) { return Object.assign({id:d.id}, sanitize(d.data())); }));
  });
}

export function deleteSupport(id) {
  return deleteDoc(doc(db,C('supports'),id));
}

export function updateSupport(id, data) {
  return updateDoc(doc(db,C('supports'),id), Object.assign({}, sanitize(data), {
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
export function deleteStaff(id){ return deleteDoc(doc(db,'staff',id)); }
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
