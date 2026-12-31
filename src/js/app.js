import { listenContracts, listenHistory, listenSupports, listenSupportsOf, listenContractsOf, fetchSupports, setWriteHooks, trashHistRecord, addLog, getLogs, runAutoBackup, addContract, updateContract, deleteContract as _delContract, addHistory, addSupport as _addSupport, updateSupport as _updSupport, updateSupportBizName, deleteSupport as _delSupport,  saveHistoryRecords, importContractNames, sanitize, updateHistoryName, checkAllowedUser, loginUser, registerUser, watchAuth, logoutUser, fetchAllForBackup, listenStaff, syncSiteNames, db, setTeam, getTeam } from './db.js';
import { calcStatus, STATUS_META, fmtDate, toInputDate, dDiff, dDayLabel, priceLabel } from './utils.js';
import { COORDS } from './coords.js';
import { STAFF_MAP, STAFF_ORDER, DEFAULT_STAFF, applyStaff, teamLead, fullName, getStaffColor, getStaffBorderColor, getStaffBg } from './staff.js';
import { initAdmin } from './admin.js';
import { initDashboard } from './dashboard.js';
import { initRecover, autoBackupMaybe, migrateIdsMaybe } from './recover.js';
import { renderRegionTab, destroyRegionMap } from './region.js';
import { collection, doc, query, where, onSnapshot } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
var contracts = [];
var historyData = [];
var supports = [];
// ── ID 연결 + 기간별 불러오기 ──────────────────────────
// 화면에서는 예전처럼 이름(bizName·staffNames·resp)을 쓰되, 저장된 ID가 있으면 지금 이름으로 바꿔서 보여줌
var rawContracts=[], rawSupLive=[], supOld={};
var SUP_FROM=(new Date().getFullYear()-1)+'-01-01';   // 작년 1월 1일부터만 실시간 (그 전은 필요할 때)
function staffAll(){ return lastStaff&&lastStaff.length?lastStaff:DEFAULT_STAFF; }
// 책임: 직원 관리 '책임' 체크. 아직 아무도 체크 안 했으면 예전 책임 3명
var OLD_RESP=['이소영','김상준','견병록'];
function isRespStaff(x){
  var l=staffAll(), any=l.some(function(y){ return y.respRole===true; });
  return any?x.respRole===true:OLD_RESP.indexOf(x.name)>=0;
}
window.isRespStaff=isRespStaff;
function staffById(id){ if(!id) return null; var l=staffAll(); for(var i=0;i<l.length;i++) if(l[i].id===id) return l[i]; return null; }
function staffByName(n){ if(!n) return null; var l=staffAll(), hit=null; for(var i=0;i<l.length;i++){ if(fullName(l[i])===n) return l[i]; if(!hit&&l[i].name===n) hit=l[i]; } return hit; }
var OLD_FIXED={'온정본사':'본사','온정CS':'CS'};   // 예전 이름으로 저장된 일정도 새 이름으로
function resolveSup(sp){
  var o=sp;
  if(OLD_FIXED[sp.bizName]) o=Object.assign({},o,{bizName:OLD_FIXED[sp.bizName]});
  if(sp.bizId){ var c=null; for(var i=0;i<rawContracts.length;i++) if(rawContracts[i].id===sp.bizId){ c=rawContracts[i]; break; } if(c&&c.name!==sp.bizName) o=Object.assign({},o,{bizName:c.name}); }
  if(sp.staffIds&&sp.staffIds.length){
    var old=sp.staffNames||[], names=sp.staffIds.map(function(id,i){ var st=staffById(id); return st?fullName(st):(old[i]||''); }).filter(Boolean);
    if(names.join('|')!==old.join('|')) o=Object.assign({},o,{staffNames:names,staffName:names.join(', ')});
  }
  return o;
}
function resolveCon(c){
  if(c.respId){ var st=staffById(c.respId); if(st&&fullName(st)!==c.resp) return Object.assign({},c,{resp:fullName(st)}); }
  return c;
}
function rebuildSupports(){
  var m={}; Object.keys(supOld).forEach(function(id){ m[id]=supOld[id]; }); rawSupLive.forEach(function(x){ m[x.id]=x; });
  supports=Object.keys(m).map(function(id){ return resolveSup(m[id]); });
  rebuildBonbu();
  if(window.syncDashData) window.syncDashData(contracts,historyData,supports);
}
function rebuildContracts(){ contracts=rawContracts.map(resolveCon); }
// 운영본부(FS·CS 둘 다) 사람은 상대 팀에서 잡힌 일정도 이 달력 그 사람 줄에 같이 보여줌 (보기만)
var bonbuRaw=[], bonbuSup=[], bonbuUnsub=null;
function bonbuNames(){ return staffAll().filter(function(x){ return x.active!==false&&(x.group||'')==='운영본부'; }).map(fullName); }
function rebuildBonbu(){
  var names=bonbuNames(), other=getTeam()==='cs'?'FS':'CS';
  bonbuSup=!names.length?[]:bonbuRaw.filter(function(x){ return x.type!=='team'; }).map(resolveSup)
    .filter(function(x){ var n=x.staffNames&&x.staffNames.length?x.staffNames:(x.staffName?[x.staffName]:[]); return n.some(function(v){ return names.indexOf(v)>=0; }); })
    .map(function(x){ return Object.assign({},x,{_x:true, _xTeam:other.toLowerCase()}); });
}
function ensureBonbu(){
  if(bonbuUnsub||!bonbuNames().length) return;
  bonbuUnsub=listenSupportsOf(getTeam()==='cs'?'fs':'cs', function(list){
    bonbuRaw=list; rebuildBonbu();
    if(currentPage==='support') renderCalendar();
  }, SUP_FROM);
}
function stopBonbu(){ if(bonbuUnsub){ try{ bonbuUnsub(); }catch(e){} } bonbuUnsub=null; bonbuRaw=[]; bonbuSup=[]; }
// 저장할 때 ID 붙이기
setWriteHooks(function(d){
  d=Object.assign({},d);
  if(d.bizName&&(!d.type||d.type==='support')&&!d.bizId){ var c=null; for(var i=0;i<rawContracts.length;i++) if(rawContracts[i].name===d.bizName){ c=rawContracts[i]; break; } d.bizId=c?c.id:(d.bizId||null); }
  if(Array.isArray(d.staffNames)) d.staffIds=d.staffNames.map(function(n){ var st=staffByName(n); return st&&st.id?st.id:null; });
  return d;
}, function(d){
  if('resp' in d){ var st=staffByName(d.resp); d=Object.assign({},d,{respId:st&&st.id?st.id:null}); }
  return d;
});
// 예전 일정: 달력에서 그 달로 가거나, 사업장 상세를 열거나, 검색할 때만 불러옴
var oldMonths={}, oldBiz={}, oldAll=false;
function addOld(list){ var n=0; list.forEach(function(x){ if(String(x.date||'')<SUP_FROM){ supOld[x.id]=x; n++; } }); return n; }
function ensureOldRange(from,to,after){
  if(oldAll||from>=SUP_FROM) return;
  var end=to<SUP_FROM?to:SUP_FROM, d=new Date(from.slice(0,7)+'-01T00:00:00'), jobs=[];
  while(true){
    var k=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'); if(k+'-01'>=end) break;
    var nx=new Date(d.getFullYear(),d.getMonth()+1,1), nk=nx.getFullYear()+'-'+String(nx.getMonth()+1).padStart(2,'0')+'-01';
    if(!oldMonths[k]){ oldMonths[k]=1; jobs.push(fetchSupports({from:k+'-01',to:nk})); }
    d=nx;
  }
  if(!jobs.length) return;
  Promise.all(jobs).then(function(rs){ var n=0; rs.forEach(function(r){ n+=addOld(r); }); if(n){ rebuildSupports(); if(after) after(); } }).catch(function(e){ console.warn('예전 일정',e); });
}
function ensureOldBiz(c,after){
  if(oldAll||!c||oldBiz[c.id]) return; oldBiz[c.id]=1;
  Promise.all([fetchSupports({bizId:c.id}),fetchSupports({bizName:c.name})]).then(function(rs){ var n=addOld(rs[0])+addOld(rs[1]); if(n){ rebuildSupports(); if(after) after(); } }).catch(function(e){ console.warn('예전 일정',e); });
}
function ensureOldAll(after){
  if(oldAll) return; oldAll=true;
  fetchSupports({}).then(function(r){ if(addOld(r)){ rebuildSupports(); if(after) after(); } }).catch(function(e){ oldAll=false; console.warn('예전 일정',e); });
}
// 운영본부: 다른 팀 사업장 목록 + 일정이 어느 팀 것인지
var otherCons=[], otherConsUnsub=null;
function isBonbuUser(){ return window.myTeam==='both'; }
function ensureOtherCons(){
  if(otherConsUnsub||!isBonbuUser()) return;
  otherConsUnsub=listenContractsOf(getTeam()==='cs'?'fs':'cs', function(l){ otherCons=l.sort(function(a,b){ return a.name.localeCompare(b.name,'ko'); }); });
}
function stopOtherCons(){ if(otherConsUnsub){ try{ otherConsUnsub(); }catch(e){} } otherConsUnsub=null; otherCons=[]; }
function allSup(){ return supports.concat(bonbuSup); }
function findSup(id){ var l=allSup(); for(var i=0;i<l.length;i++) if(l[i].id===id) return l[i]; return null; }
function supTeamOf(id){ for(var i=0;i<bonbuSup.length;i++) if(bonbuSup[i].id===id) return bonbuSup[i]._xTeam; return getTeam(); }
function addSupport(data,t){ return _addSupport(data, t&&t!==getTeam()?t:undefined); }
function deleteSupport(id){ var t=supTeamOf(id); return _delSupport(id, window.currentUserName||'', t!==getTeam()?t:undefined).then(function(){ if(supOld[id]){ delete supOld[id]; rebuildSupports(); } }); }
function updateSupport(id,data){ var t=supTeamOf(id); return _updSupport(id,data,t!==getTeam()?t:undefined).then(function(){ if(supOld[id]||String(data.date||'9')<SUP_FROM){ supOld[id]=Object.assign({},supOld[id]||{id:id},data); rebuildSupports(); } }); }
function deleteContract(id){ return _delContract(id, window.currentUserName||''); }
var editingId = null;
var editingSupportId = null;
var currentPage = '';
var currentBizTab = 'team';
var mapInstance = null;
var calYear = new Date().getFullYear();
var calMonth = new Date().getMonth();
var calView = 'week';
var staffFilter = null;
var supportBizFilter = '';

window.renderSupportSearch=function(val){
  var q=val.trim();
  var resultEl=document.getElementById('support-search-result');
  var countEl=document.getElementById('support-search-count');
  var calCard=document.getElementById('calendar') ? document.getElementById('calendar').closest('.card') : null;
  var supStatCard=document.getElementById('sup-stat-card');
  var calToolbar=document.getElementById('cal-toolbar-wrap');
  if(!q){
    if(resultEl){ resultEl.style.display='none'; resultEl.innerHTML=''; }
    if(countEl){ countEl.style.display='none'; countEl.textContent=''; }
    if(calCard) calCard.style.display='';
    if(calToolbar) calToolbar.style.display='flex';
    if(calToolbar) calToolbar.style.flexDirection='column';
    if(supStatCard) supStatCard.style.display='';
    var calBtns=document.getElementById('cal-toolbar-btns');
    var calViewBtns=document.getElementById('cal-view-btns');
    if(calBtns) calBtns.style.display='flex';
    if(calViewBtns) calViewBtns.style.display='flex';
    var regBtn=document.querySelector('#cal-toolbar-wrap .btn.primary');
    if(regBtn) regBtn.style.display='';
    supportBizFilter='';
    renderCalendar();
    return;
  }
  supportBizFilter=q;
  ensureOldAll(function(){ var e=document.getElementById('support-biz-search'); if(e&&e.value.trim()) window.renderSupportSearch(e.value); });   // 검색은 예전 일정까지
  if(calCard) calCard.style.display='none';
  if(supStatCard) supStatCard.style.display='none';
  var calBtns=document.getElementById('cal-toolbar-btns');
  var calViewBtns=document.getElementById('cal-view-btns');
  var regBtn=document.querySelector('#cal-toolbar-wrap .btn.primary');
  if(calBtns) calBtns.style.display='none';
  if(calViewBtns) calViewBtns.style.display='none';
  if(regBtn) regBtn.style.display='none';
  var filtered=supports.filter(function(s){
    if(!s.type||s.type==='support'){
      if(s.bizName&&s.bizName.includes(q)) return true;
      if(s.content&&s.content.includes(q)) return true;
    }
    return false;
  }).sort(function(a,b){ return (b.date||'').localeCompare(a.date||''); });
  if(countEl){ countEl.textContent=filtered.length+'건'; countEl.style.display='inline'; }
  if(!resultEl) return;
  if(!filtered.length){
    resultEl.style.display='block';
    resultEl.innerHTML='<div class="card"><div class="card-body"><div class="empty-state"><i class="ti ti-search"></i>검색 결과가 없어요</div></div></div>';
    return;
  }
  resultEl.style.display='block';
  resultEl.innerHTML='<div class="card"><div style="padding:0 16px;">'+
    filtered.map(function(s){
      var c=contracts.find(function(x){ return x.name===s.bizName; });
      var cid=c?c.id:'';
      var staffStr=s.staffNames&&s.staffNames.length?s.staffNames.map(function(n){ return n.split(' ')[0]; }).join(', '):(s.staffName?s.staffName.split(' ')[0]:'');
      var dateStr=s.date?fmtDate(s.date):'';
      if(s.dateEnd&&s.dateEnd!==s.date) dateStr+=(' ~ '+fmtDate(s.dateEnd).slice(5));
      var menuStr=s.content&&(s.category==='특식지원'||s.category==='이벤트')?s.content.split(' / ')[0]:'';
      return '<div class="dash-mini-item" style="padding:10px 0;align-items:flex-start;gap:10px;" '+(cid?'onclick="goDetail(\''+cid+'\')" ':'')+'>'+
        '<div style="min-width:0;flex:1;">'+
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">'+
            '<span style="font-size:13px;font-weight:600;'+(cid?'color:#185FA5;':'')+';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+(s.bizName||'')+'</span>'+
            '<span style="font-size:11px;color:#888;white-space:nowrap;flex-shrink:0;">'+dateStr+'</span>'+
          '</div>'+
          '<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">'+
            '<span class="badge-cat">'+(s.category||'')+'</span>'+
            (staffStr?'<span class="badge-cat '+(getStaffColor(s.staffNames&&s.staffNames.length?s.staffNames[0]:(s.staffName||'')))+'">'+(staffStr)+'</span>':'')+
            (menuStr?'<span style="font-size:11px;color:#854F0B;">'+menuStr+'</span>':'')+
            (s.content&&!menuStr?'<span style="font-size:11px;color:#888;">'+s.content+'</span>':
             s.content&&menuStr&&s.content.includes(' / ')?'<span style="font-size:11px;color:#888;">'+s.content.split(' / ').slice(1).join(' / ')+'</span>':'')+
          '</div>'+
        '</div>'+
        '<div style="flex-shrink:0;text-align:right;">'+
          '<div style="display:none;">'+dateStr+'</div>'+
        '</div>'+
        '<div style="display:flex;gap:4px;flex-shrink:0;" onclick="event.stopPropagation();">'+
          '<button class="btn sm" onclick="closeCalPopup();editSupport(\''+s.id+'\')"><i class="ti ti-edit"></i></button>'+
          '<button class="btn sm danger" onclick="delSupportSearch(\''+s.id+'\')"><i class="ti ti-trash"></i></button>'+
        '</div>'+
      '</div>';
    }).join('')+
  '</div></div>';
};
window.delSupportSearch=async function(id){
  if(!window.guardSupportEdit(id)) return;
  if(!confirm('삭제할까요?')) return;
  try{
    await deleteSupport(id);
    showToast('삭제했어요.');
    var q=document.getElementById('support-biz-search').value;
    window.renderSupportSearch(q);
  } catch(e){ showToast('문제가 생겼어요.'); }
};
var ssOptions = [];
var currentModalTab = 'basic';
var weekOffset = 0;
window.detailId = null;
window._typeSelectDate = null;
window._typeSelectStaff = null;

var HOLIDAYS_2025 = {
  '2025-01-01':'신정','2025-01-28':'설날 연휴','2025-01-29':'설날','2025-01-30':'설날 연휴',
  '2025-03-01':'삼일절','2025-03-03':'대체공휴일','2025-05-05':'어린이날','2025-05-06':'대체공휴일',
  '2025-05-15':'부처님오신날','2025-06-06':'현충일','2025-08-15':'광복절',
  '2025-10-03':'개천절','2025-10-05':'추석 연휴','2025-10-06':'추석','2025-10-07':'추석 연휴','2025-10-08':'대체공휴일',
  '2025-07-17':'제헌절','2025-10-09':'한글날','2025-12-25':'크리스마스'
};
var HOLIDAYS_2026 = {
  '2026-01-01':'신정',
  '2026-02-16':'설날 연휴','2026-02-17':'설날','2026-02-18':'설날 연휴',
  '2026-03-01':'삼일절','2026-03-02':'대체공휴일',
  '2026-05-01':'노동절',
  '2026-05-05':'어린이날','2026-05-24':'부처님오신날','2026-05-25':'대체공휴일',
  '2026-06-03':'지방선거','2026-06-06':'현충일',
  '2026-07-17':'제헌절',
  '2026-08-15':'광복절','2026-08-17':'대체공휴일',
  '2026-09-24':'추석 연휴','2026-09-25':'추석','2026-09-26':'추석 연휴',
  '2026-10-03':'개천절','2026-10-05':'대체공휴일','2026-10-09':'한글날',
  '2026-12-25':'크리스마스'
};
var HOLIDAYS_2027 = {
  '2027-01-01':'신정',
  '2027-02-06':'설날 연휴','2027-02-07':'설날','2027-02-08':'설날 연휴','2027-02-09':'대체공휴일',
  '2027-03-01':'삼일절',
  '2027-05-01':'노동절','2027-05-03':'대체공휴일',
  '2027-05-05':'어린이날','2027-05-13':'부처님오신날',
  '2027-06-06':'현충일',
  '2027-07-17':'제헌절','2027-07-19':'대체공휴일',
  '2027-08-15':'광복절','2027-08-16':'대체공휴일',
  '2027-09-14':'추석 연휴','2027-09-15':'추석','2027-09-16':'추석 연휴',
  '2027-10-03':'개천절','2027-10-04':'대체공휴일',
  '2027-10-09':'한글날','2027-10-11':'대체공휴일',
  '2027-12-25':'크리스마스','2027-12-27':'대체공휴일'
};
function getHoliday(dateStr) {
  return HOLIDAYS_2025[dateStr]||HOLIDAYS_2026[dateStr]||HOLIDAYS_2027[dateStr]||'';
}

function localDateStr(d) {
  var dt=d||new Date();
  return dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0')+'-'+String(dt.getDate()).padStart(2,'0');
}



// ── 전화번호 ──────────────────────────
// 0000-0000(8자리 대표번호), 02-000-0000, 010-0000-0000
function phoneFmt(raw){
  var v=String(raw||'').replace(/[^0-9]/g,'');
  if(!v) return '';
  if(v.charAt(0)!=='0'){                       // 1588-0000 같은 대표번호
    return v.length<=4?v:v.slice(0,4)+'-'+v.slice(4,8);
  }
  if(v.startsWith('02')){
    if(v.length<=2) return v;
    if(v.length<=5) return v.slice(0,2)+'-'+v.slice(2);
    if(v.length<=9) return v.slice(0,2)+'-'+v.slice(2,5)+'-'+v.slice(5);
    return v.slice(0,2)+'-'+v.slice(2,6)+'-'+v.slice(6,10);
  }
  if(v.length<=3) return v;
  if(v.length<=6) return v.slice(0,3)+'-'+v.slice(3);
  if(v.length<=10) return v.slice(0,3)+'-'+v.slice(3,6)+'-'+v.slice(6);
  return v.slice(0,3)+'-'+v.slice(3,7)+'-'+v.slice(7,11);
}
window.phoneFmt=phoneFmt;
window.formatPhone = function(input) { input.value=phoneFmt(input.value); };

// ── 끼니 칩 (계약 모달) ──────────────────────────
window.updateChip = function(cb) {
  var label=cb.closest('.meal-chip');
  if(label) label.classList.toggle('checked',cb.checked);
  if(cb.dataset&&cb.dataset.day==='weekday'&&cb.value){
    var rows=document.querySelectorAll('.meal-time-row');
    rows.forEach(function(row){
      if(row.getAttribute('data-meal')===cb.value){
        row.style.display=cb.checked?'flex':'none';
        if(!cb.checked){
          var st=row.querySelector('.meal-time-start'); if(st) st.value='';
          var en=row.querySelector('.meal-time-end'); if(en) en.value='';
          var cn=row.querySelector('.meal-cnt'); if(cn) cn.value='';
        }
      }
    });
  }
};
window.toggleWeekend = function(day) {
  var cb=document.getElementById('meal-'+day),sub=document.getElementById('meal-'+day+'-sub');
  if(!cb||!sub) return;
  sub.style.display=cb.checked?'flex':'none';
  if(!cb.checked) sub.querySelectorAll('input[type=checkbox]').forEach(function(c){ c.checked=false; c.closest('.meal-chip')&&c.closest('.meal-chip').classList.remove('checked'); });
};
function getMeals() {
  var r={weekday:[],sat:[],sun:[],times:{},counts:{}};
  document.querySelectorAll('.meal-cb[data-day="weekday"]:checked').forEach(function(cb){ r.weekday.push(cb.value); });
  document.querySelectorAll('.meal-time-row').forEach(function(row){
    var meal=row.dataset.meal;
    var start=row.querySelector('.meal-time-start').value;
    var end=row.querySelector('.meal-time-end').value;
    if(start) r.times[meal]={start:start,end:end||''};
    var cn=row.querySelector('.meal-cnt'), n=cn?parseInt(cn.value)||0:0;
    if(n>0&&row.style.display!=='none') r.counts[meal]=n;
  });
  if(document.getElementById('meal-sat')&&document.getElementById('meal-sat').checked)
    document.querySelectorAll('.meal-cb[data-day="sat"]:checked').forEach(function(cb){ r.sat.push(cb.value); });
  if(document.getElementById('meal-sun')&&document.getElementById('meal-sun').checked)
    document.querySelectorAll('.meal-cb[data-day="sun"]:checked').forEach(function(cb){ r.sun.push(cb.value); });
  return r;
}
function setMeals(meals) {
  document.querySelectorAll('.meal-cb').forEach(function(cb){ cb.checked=false; cb.closest('.meal-chip')&&cb.closest('.meal-chip').classList.remove('checked'); });
  ['sat','sun'].forEach(function(d){ var cb=document.getElementById('meal-'+d),sub=document.getElementById('meal-'+d+'-sub'); if(cb)cb.checked=false; if(sub)sub.style.display='none'; });
  document.querySelectorAll('.meal-time-row').forEach(function(row){
    row.style.display='none';
    row.querySelector('.meal-time-start').value='';
    row.querySelector('.meal-time-end').value='';
    var cn=row.querySelector('.meal-cnt'); if(cn) cn.value='';
  });
  if(!meals) return;
  if(typeof meals==='string'){ meals.split('/').forEach(function(v){ var cb=document.querySelector('.meal-cb[data-day="weekday"][value="'+v.trim()+'"]'); if(cb){cb.checked=true;cb.closest('.meal-chip')&&cb.closest('.meal-chip').classList.add('checked');var tr=document.querySelector('.meal-time-row[data-meal="'+v.trim()+'"]');if(tr)tr.style.display='flex';} }); return; }
  ['weekday','sat','sun'].forEach(function(day){
    if(!meals[day]||!meals[day].length) return;
    if(day!=='weekday'){ var cb=document.getElementById('meal-'+day),sub=document.getElementById('meal-'+day+'-sub'); if(cb)cb.checked=true; if(sub)sub.style.display='flex'; }
    meals[day].forEach(function(v){ var cb=document.querySelector('.meal-cb[data-day="'+day+'"][value="'+v+'"]'); if(cb){cb.checked=true;cb.closest('.meal-chip')&&cb.closest('.meal-chip').classList.add('checked');if(day==='weekday'){var tr=document.querySelector('.meal-time-row[data-meal="'+v+'"]');if(tr)tr.style.display='flex';}} });
  });
  if(meals.counts){
    Object.keys(meals.counts).forEach(function(meal){
      var cn=document.querySelector('.meal-time-row[data-meal="'+meal+'"] .meal-cnt'); if(cn) cn.value=meals.counts[meal]||'';
    });
  }
  if(meals.times){
    Object.keys(meals.times).forEach(function(meal){
      var row=document.querySelector('.meal-time-row[data-meal="'+meal+'"]');
      if(row){
        row.style.display='flex';
        row.querySelector('.meal-time-start').value=meals.times[meal].start||'';
        row.querySelector('.meal-time-end').value=meals.times[meal].end||'';
      }
    });
  }
}
// 식수: 끼니별 (예: 중식 240 · 석식 100). 예전에 월평균식수만 넣은 곳은 그대로 보여줌
function mealCountText(c){
  var m=c.meals&&typeof c.meals==='object'&&c.meals.counts, p=[];
  if(m) [['조','조식'],['중','중식'],['석','석식'],['야','야식']].forEach(function(x){ if(m[x[0]]) p.push(x[1]+' '+Number(m[x[0]]).toLocaleString()+'명'); });
  if(p.length) return p.join(' · ');
  return c.avgMeals?'월평균 '+Number(c.avgMeals).toLocaleString()+'명':'-';
}
function mealsDisplay(meals) {
  if(!meals) return '-';
  if(typeof meals==='string') return meals;
  var mealNames={조:'조식',중:'중식',석:'석식',야:'야식'};
  var p=[];
  if(meals.weekday&&meals.weekday.length){
    var wd=meals.weekday.map(function(v){
      var label=mealNames[v]||v;
      if(meals.times&&meals.times[v]){
        label+=' '+meals.times[v].start;
        if(meals.times[v].end) label+='~'+meals.times[v].end;
      }
      return label;
    });
    p.push('평일: '+wd.join(' / '));
  }
  if(meals.sat&&meals.sat.length) p.push('토: '+meals.sat.map(function(v){ return mealNames[v]||v; }).join('/'));
  if(meals.sun&&meals.sun.length) p.push('일: '+meals.sun.map(function(v){ return mealNames[v]||v; }).join('/'));
  return p.join('\n')||'-';
}

function isTerminatedNow(c){
  if(!c.terminated) return false;
  if(!c.endDate) return true;
  return dDiff(c.endDate)<0;
}
function isTerminatePending(c){
  return c.terminated&&!!c.endDate&&dDiff(c.endDate)>=0;
}
function priceHistLabel(r) {
  if(r.priceType==='management') return '관리비제';
  if(r.priceType==='fixed') return (r.price?Number(r.price).toLocaleString()+'원':'0원')+' (고정)';
  return (r.price?Number(r.price).toLocaleString()+'원':'0원')+'/식';
}

// ── 담당자 ──────────────────────────
function contactRowHtml(ct){
  ct=ct||{};
  function v(x){ return String(x||'').replace(/"/g,'&quot;'); }
  return '<div class="ct-f">'+
      '<input type="text" placeholder="이름 · 직책" class="contact-name" value="'+v(ct.name)+'">'+
      '<input type="text" placeholder="연락처" class="contact-phone" value="'+v(phoneFmt(ct.phone))+'" oninput="formatPhone(this)">'+
      '<input type="text" placeholder="대표번호" class="contact-tel" value="'+v(phoneFmt(ct.tel))+'" oninput="formatPhone(this)">'+
      '<input type="email" placeholder="이메일" class="contact-email" value="'+v(ct.email)+'">'+
    '</div>'+
    '<button type="button" class="row-del" onclick="removeContactRow(this)" aria-label="삭제">×</button>';
}
window.addContactRow = function() {
  var wrap=document.getElementById('contact-rows'); if(!wrap) return;
  var div=document.createElement('div'); div.className='contact-row';
  div.innerHTML=contactRowHtml();
  wrap.appendChild(div);
};
window.removeContactRow = function(btn) {
  var row=btn.closest('.contact-row'),wrap=document.getElementById('contact-rows');
  if(wrap&&wrap.children.length>1) row.remove(); else row.querySelectorAll('input').forEach(function(i){ i.value=''; });
};
function getContacts() {
  var rows=document.querySelectorAll('#contact-rows .contact-row'),r=[];
  rows.forEach(function(row){
    var n=row.querySelector('.contact-name').value.trim(),p=row.querySelector('.contact-phone').value.trim(),t=row.querySelector('.contact-tel').value.trim();
    var em=row.querySelector('.contact-email'); em=em?em.value.trim():'';
    if(n||p||em) r.push({name:n,phone:p,tel:t,email:em});
  }); return r;
}
function setContacts(contacts) {
  var wrap=document.getElementById('contact-rows'); if(!wrap) return;
  wrap.innerHTML='';
  var list=contacts&&contacts.length?contacts:[{name:'',phone:'',tel:'',email:''}];
  list.forEach(function(ct){
    var div=document.createElement('div'); div.className='contact-row';
    div.innerHTML=contactRowHtml(ct);
    wrap.appendChild(div);
  });
}
window.addNutriRow = function() {
  var wrap=document.getElementById('nutritionist-rows'); if(!wrap) return;
  var div=document.createElement('div'); div.className='nutri-row'; div.style.cssText='display:flex;gap:8px;align-items:center;margin-bottom:6px;';
  div.innerHTML='<input type="text" placeholder="'+(getTeam()==='cs'?'이름':'이름 · 직책')+'" class="nutri-name" style="flex:1;padding:7px 10px;border:.5px solid #ccc;border-radius:8px;font-size:13px;">'+
    '<input type="text" placeholder="연락처" class="nutri-phone" oninput="formatPhone(this)" style="flex:1;padding:7px 10px;border:.5px solid #ccc;border-radius:8px;font-size:13px;">'+
    '<button type="button" class="row-del" onclick="removeNutriRow(this)" aria-label="삭제">×</button>';
  wrap.appendChild(div);
};
window.removeNutriRow = function(btn) {
  var row=btn.closest('.nutri-row'),wrap=document.getElementById('nutritionist-rows');
  if(wrap&&wrap.children.length>1) row.remove();
  else { wrap.querySelector('.nutri-name').value=''; wrap.querySelector('.nutri-phone').value=''; }
};
function getNutritionists() {
  var rows=document.querySelectorAll('#nutritionist-rows .nutri-row'),r=[];
  rows.forEach(function(row){
    var n=row.querySelector('.nutri-name').value.trim(),p=row.querySelector('.nutri-phone').value.trim();
    if(n||p){
      if(getTeam()!=='cs'&&n&&!n.includes('영양사')&&!n.includes('팀장')&&!n.includes('과장')&&!n.includes('대리')&&!n.includes('주임')&&!n.includes('차장')&&!n.includes('부장')&&!n.includes('이사')&&!n.includes('사원')) n=n+' 영양사';
      r.push({name:n,phone:p});
    }
  }); return r;
}
function setNutritionists(list) {
  var wrap=document.getElementById('nutritionist-rows'); if(!wrap) return;
  wrap.innerHTML='';
  var data=list&&list.length?list:[{name:'',phone:''}];
  data.forEach(function(nt){
    var div=document.createElement('div'); div.className='nutri-row'; div.style.cssText='display:flex;gap:8px;align-items:center;margin-bottom:6px;';
    div.innerHTML='<input type="text" placeholder="'+(getTeam()==='cs'?'이름':'이름 · 직책')+'" class="nutri-name" value="'+(nt.name||'')+'" style="flex:1;padding:7px 10px;border:.5px solid #ccc;border-radius:8px;font-size:13px;">'+
      '<input type="text" placeholder="연락처" class="nutri-phone" value="'+phoneFmt(nt.phone)+'" oninput="formatPhone(this)" style="flex:1;padding:7px 10px;border:.5px solid #ccc;border-radius:8px;font-size:13px;">'+
      '<button type="button" class="row-del" onclick="removeNutriRow(this)" aria-label="삭제">×</button>';
    wrap.appendChild(div);
  });
}

// ── 운영지원 칩 ──────────────────────────
window.toggleStaffChip = function(el, name) {
  revealSupStep('sup-step-content');
  el.classList.toggle('selected');
  var cls=getStaffColor(name);
  if(el.classList.contains('selected')){ if(cls){ el.className='staff-chip '+cls; el.classList.add('selected'); } }
  else el.className='staff-chip';
};
window.toggleMealChip = function(el) { el.classList.toggle('selected'); revealSupStep('sup-step-staff'); };
window.toggleTeamDropdown = function(id) {
  closeDropdowns();
  var el=document.getElementById(id); if(el) el.style.display=el.style.display==='none'?'block':'none';
};
window.closeDropdowns = function() {
  ['op-dropdown','sup-dropdown'].forEach(function(id){ var el=document.getElementById(id); if(el) el.style.display='none'; });
};
document.addEventListener('click',function(e){
  if(!e.target.closest('[onclick*="toggleTeamDropdown"]')&&!e.target.closest('[id$="-dropdown"]')) window.closeDropdowns();
});
function getSelectedMeals() {
  var r=[]; document.querySelectorAll('#meal-chip-wrap .staff-chip.selected').forEach(function(c){ r.push(c.textContent.trim()); }); return r;
}
function resetMealChips() {
  document.querySelectorAll('#meal-chip-wrap .staff-chip').forEach(function(c){ c.className='staff-chip'; });
}
function setSelectedMeals(meals) {
  resetMealChips();
  if(!meals||!meals.length) return;
  document.querySelectorAll('#meal-chip-wrap .staff-chip').forEach(function(c){ if(meals.indexOf(c.textContent.trim())!==-1) c.classList.add('selected'); });
}
function getSelectedStaff() {
  var r=[]; document.querySelectorAll('#staff-chip-wrap .staff-chip.selected').forEach(function(c){ r.push(c.textContent.trim()); }); return r;
}
function resetStaffChips() {
  document.querySelectorAll('#staff-chip-wrap .staff-chip').forEach(function(c){ c.classList.remove('selected'); });
}
function setSelectedStaff(names) {
  resetStaffChips();
  if(!names||!names.length) return;
  document.querySelectorAll('#staff-chip-wrap .staff-chip').forEach(function(c){ if(names.some(function(n){ return n===c.textContent.trim(); })) c.classList.add('selected'); });
}
window.toggleSpecialMenu=function(cat){
  var wrap=document.getElementById('special-menu-wrap');
  if(!wrap) return;
  var show=cat==='특식지원'||cat==='이벤트';
  wrap.style.display=show?'block':'none';
  if(!show){ var inp=document.getElementById('sup-special-menu'); if(inp) inp.value=''; }
};

// ── 모달 탭 ──────────────────────────
window.switchModalTab = function(tab) {
  currentModalTab=tab;
  document.getElementById('tab-basic').style.display=tab==='basic'?'block':'none';
  document.getElementById('tab-hist').style.display=tab==='hist'?'block':'none';
  document.getElementById('tab-basic-btn').classList.toggle('active',tab==='basic');
  document.getElementById('tab-hist-btn').classList.toggle('active',tab==='hist');
  document.getElementById('modal-save-btn').style.display=tab==='basic'?'inline-flex':'none';
  if(tab==='hist') renderHistTab();
};

// ── 히스토리 탭 ──────────────────────────
function renderHistTab() {
  var el=document.getElementById('hist-list'); if(!el) return;
  el.innerHTML='';
  var h=editingId?historyData.find(function(x){ return x.contractId===editingId; }):null;
  var records=h&&h.records?h.records:[];
  if(!records.length){ el.innerHTML='<div class="empty-state"><i class="ti ti-history"></i>이력이 없어요</div>'; return; }
  el.innerHTML=records.map(function(r,i){
    var isCurrent=i===records.length-1,label=i===0?'최초':i+'차';
    if(isCurrent) label=r.addType==='terminate'?'해지':'현재';
    return '<div class="hist-tab-row">'+
      '<span class="hist-tab-label'+(isCurrent?' current':'')+(r.addType==='terminate'?' style="background:#FCEBEB;color:#A32D2D;"':'')+'">'+label+'</span>'+
      '<span class="hist-tab-info">'+(r.addType==='terminate'?
        '해지일: '+(r.endDate?fmtDate(r.endDate):'-')+(r.note?' · '+r.note:''):
        [(r.startDate?fmtDate(r.startDate):'-')+' ~ '+(r.endDate?fmtDate(r.endDate):'-'),priceHistLabel(r),r.note||''].filter(Boolean).join(' · ')
      )+'</span>'+
      '<div style="display:flex;gap:4px;flex-shrink:0;">'+
        '<button class="btn sm" onclick="editHistRow('+i+')"><i class="ti ti-edit"></i></button>'+
        '<button class="btn sm danger" onclick="delHistRow('+i+')"><i class="ti ti-trash"></i></button>'+
      '</div></div>';
  }).join('');
}
window.addHistRow=function(type){ showHistForm(-1,{startDate:'',endDate:'',price:'',priceType:'per-meal',note:'',addType:type||'renewal'}); };
window.editHistRow=function(idx){
  var h=editingId?historyData.find(function(x){ return x.contractId===editingId; }):null;
  if(!h||!h.records||!h.records[idx]) return;
  showHistForm(idx,h.records[idx]);
};
window.delHistRow=async function(idx){
  if(!confirm('이 이력을 삭제할까요?')) return;
  var h=historyData.find(function(x){ return x.contractId===editingId; });
  if(!h||!h.records) return;
  var deletedRecord=h.records[idx];
  var isTerminate=deletedRecord&&deletedRecord.addType==='terminate';
  var records=h.records.slice(); records.splice(idx,1);
  var prevRecord=records.length?records[records.length-1]:null;
    var c=contracts.find(function(x){ return x.id===editingId; });
  try{
  try{ await trashHistRecord(editingId,(c&&c.name)||h.name||'',deletedRecord,window.currentUserName||''); }catch(e0){ console.warn('휴지통',e0); }
  await saveHistRecords(records,h.name);
  logContract(editingId,(c&&c.name)||h.name||'','histDel',[{f:'이력',a:fmtDate(deletedRecord.startDate)+' ~ '+fmtDate(deletedRecord.endDate),b:'삭제'}]);
  if(isTerminate){
    var restoreStart=prevRecord&&prevRecord.startDate?prevRecord.startDate:(c&&c.startDate?c.startDate:'');
    var restoreEnd=prevRecord&&prevRecord.endDate?prevRecord.endDate:(c&&c.endDate?c.endDate:'');
    var restorePrice=prevRecord&&prevRecord.price!=null?prevRecord.price:(c&&c.price!=null?c.price:0);
    var restoreType=prevRecord&&prevRecord.priceType?prevRecord.priceType:(c&&c.priceType?c.priceType:'per-meal');
        await updateContract(editingId,stampEdit({
      terminated:false,
      startDate:restoreStart||'',
      endDate:restoreEnd||'',
      price:restorePrice||0,
            priceType:restoreType||'per-meal'
    }));
  }
  }catch(e){ console.error(e); showToast('삭제하지 못했어요.'); return; }
  showToast('삭제했어요.');
  if(isTerminate){
    // contracts 배열 즉시 업데이트 (리스너 대기 없이)
    var c2=contracts.find(function(x){ return x.id===editingId; });
    if(c2){
      c2.terminated=false;
      if(prevRecord){
        c2.startDate=prevRecord.startDate||c2.startDate;
        c2.endDate=prevRecord.endDate||c2.endDate;
        c2.price=prevRecord.price||0;
        c2.priceType=prevRecord.priceType||'per-meal';
      }
      if(document.getElementById('detail-screen').style.display==='flex'){
        renderDetail(c2);
      }
      renderAdmin();
      renderBizTab();
    }
  }
};
window.addHfNoteRow=function(val){
  var wrap=document.getElementById('hf-note-wrap'); if(!wrap) return;
  var row=document.createElement('div');
  row.style.cssText='display:flex;gap:6px;align-items:center;';
  row.innerHTML='<input type="text" class="hf-note-item" value="'+(typeof val==='string'?val.replace(/"/g,'&quot;'):'')+'" placeholder="특이사항" style="flex:1;">'+
    '<button class="btn sm" onclick="this.parentElement.remove()" style="flex-shrink:0;"><i class="ti ti-x"></i></button>';
  wrap.appendChild(row);
};
function showHistForm(idx,r) {
  var existing=document.getElementById('hist-form-popup'); if(existing) existing.remove();
  var isNew=idx===-1;
  var addType=r.addType||'renewal';
  var popup=document.createElement('div');
  popup.id='hist-form-popup';
  popup.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:500;display:flex;align-items:center;justify-content:center;';
  var c=contracts.find(function(x){ return x.id===editingId; });
  var defaultEndDate=r.endDate||(c&&c.endDate?c.endDate:'');
  // 재계약 새로 추가: 시작일 = 지금 종료일 다음 날, 종료일 = 그로부터 1년
  var renStart=r.startDate||'', renEnd=r.endDate||'';
  if(isNew&&addType!=='terminate'&&!renStart&&c&&c.endDate){
    var _p=String(c.endDate).slice(0,10).split('-'), _d=new Date(+_p[0],+_p[1]-1,+_p[2]+1);
    renStart=_d.getFullYear()+'-'+ymdPad(_d.getMonth()+1)+'-'+ymdPad(_d.getDate()); renEnd=ymdPlusYear(renStart);
  }
  popup.innerHTML='<div style="background:#fff;border-radius:14px;width:400px;max-width:95vw;padding:20px;">'+
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">'+
      '<h4 style="font-size:14px;font-weight:600;">'+(isNew?(addType==='terminate'?'계약 해지':'재계약'):(idx===0?'최초':idx+'차')+' 수정')+'</h4>'+
      '<button class="btn sm" onclick="closeHistForm()"><i class="ti ti-x"></i></button></div>'+
    '<div style="display:flex;flex-direction:column;gap:10px;">'+
    (addType==='terminate'?
      '<div class="form-group"><label>해지일</label><input type="date" id="hf-end" class="ymd-src" value="'+defaultEndDate+'"></div>'+
      '<input type="hidden" id="hf-start" value="'+(r.startDate||'')+'">'+
      '<input type="hidden" id="hf-priceType" value="'+(r.priceType||'per-meal')+'">'+
      '<input type="hidden" id="hf-price" value="'+(r.price||0)+'">'+
      '<div class="form-group"><label>해지 사유</label><input type="text" id="hf-note" value="'+(r.note||'')+'" placeholder="해지 사유 (선택)"></div>'
    :
      '<div class="form-group"><label>시작일</label><input type="date" id="hf-start" class="ymd-src" data-auto-end="hf-end" value="'+renStart+'"></div>'+
      '<div class="form-group"><label>종료일</label><input type="date" id="hf-end" class="ymd-src" value="'+renEnd+'"></div>'+
      '<div class="form-group"><label>단가 구분</label><select id="hf-priceType">'+
        '<option value="per-meal"'+((!r.priceType||r.priceType==='per-meal')?' selected':'')+'>식단가 (원/식)</option>'+
        '<option value="management"'+(r.priceType==='management'?' selected':'')+'>관리비제</option>'+
        '<option value="fixed"'+(r.priceType==='fixed'?' selected':'')+'>고정금액</option>'+
      '</select></div>'+
      '<div class="form-group"><label>단가 (원)</label><input type="number" id="hf-price" value="'+(r.price||0)+'"></div>'+
      '<div class="form-group"><label>비고 <span onclick="addHfNoteRow()" style="font-size:11px;color:#185FA5;cursor:pointer;font-weight:500;margin-left:4px;"><i class="ti ti-plus"></i> 추가</span></label><div id="hf-note-wrap" style="display:flex;flex-direction:column;gap:6px;"></div></div>'
    )+
      '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px;">'+
        '<button class="btn" onclick="closeHistForm()">취소</button>'+
        '<button class="btn primary" onclick="saveHistForm('+idx+')"><i class="ti ti-check"></i> 저장</button>'+
      '</div></div></div>';
  popup.setAttribute('data-addtype', addType);
  var _mouseDownTarget=null;
  popup.addEventListener('mousedown',function(e){ _mouseDownTarget=e.target; });
  popup.addEventListener('click',function(e){ if(e.target===popup&&_mouseDownTarget===popup) closeHistForm(); });
  document.body.appendChild(popup);
  ymdEnhance(popup);
  if(addType!=='terminate'){
    var noteParts=(r.note||'').split(/[①②③④⑤⑥⑦⑧⑨⑩]/).map(function(t){ return t.trim(); }).filter(Boolean);
    if(!noteParts.length) noteParts=[''];
    noteParts.forEach(function(t){ addHfNoteRow(t); });
  }
  pushModalState();
}
window.closeHistForm=function(){ var p=document.getElementById('hist-form-popup'); if(p) p.remove(); };
window.saveHistForm=async function(idx){
  var h=editingId?historyData.find(function(x){ return x.contractId===editingId; }):null;
  var records=h&&h.records?h.records.slice():[];
  var c=contracts.find(function(x){ return x.id===editingId; });
  var popup=document.getElementById('hist-form-popup');
  var detectedType=popup?popup.getAttribute('data-addtype')||'':'';
  var newRecord={
    startDate:document.getElementById('hf-start').value,
    endDate:document.getElementById('hf-end').value,
    price:parseInt(document.getElementById('hf-price').value)||0,
    priceType:document.getElementById('hf-priceType').value,
    note:(function(){
      var el=document.getElementById('hf-note');
      if(el) return el.value.trim();
      var items=Array.prototype.slice.call(document.querySelectorAll('.hf-note-item')).map(function(x){ return x.value.trim(); }).filter(Boolean);
      if(!items.length) return '';
      if(items.length===1) return items[0];
      var nums=['①','②','③','④','⑤','⑥','⑦','⑧','⑨','⑩'];
      return items.map(function(t,i){ return (nums[i]||(i+1)+'.')+' '+t; }).join('\n');
    })(),
    updatedAt:new Date().toISOString(),
    addType:idx===-1?(detectedType==='terminate'?'terminate':h&&h.records&&h.records.length>0?'renewal':'new'):(records[idx]&&records[idx].addType?records[idx].addType:'edit'),
    createdAt:idx===-1?new Date().toISOString():(records[idx]&&records[idx].createdAt?records[idx].createdAt:records[idx]&&records[idx].updatedAt?records[idx].updatedAt:new Date().toISOString())
  };
    if(idx===-1){ records.push(newRecord); } else records[idx]=newRecord;
  try{
  await saveHistRecords(records,c?c.name:'');
  var lastRecord=records[records.length-1];
  if(lastRecord&&lastRecord.endDate){
    var updateData={
      startDate:lastRecord.startDate||c.startDate,
      endDate:lastRecord.endDate,
      price:lastRecord.price||0,
      priceType:lastRecord.priceType||'per-meal'
    };
        if(lastRecord.addType==='terminate') updateData.terminated=true;
     await updateContract(editingId,stampEdit(updateData));
  }
  var hAct=newRecord.addType==='renewal'?'renew':newRecord.addType==='terminate'?'terminate':idx===-1?'histAdd':'histEdit';
  logContract(editingId,c?c.name:'',hAct,updateData?diffContract(c,updateData):[]);
  }catch(e){ console.error(e); showToast('저장하지 못했어요.'); return; }
  closeHistForm(); showToast(idx===-1?'이력을 추가했어요.':'이력을 수정했어요.');
  renderHistTab();
  if(c&&document.getElementById('detail-screen').style.display==='flex') renderDetail(c);
};
async function saveHistRecords(records,name) {
  await saveHistoryRecords(editingId,name,records);
}

// ── 시간 드롭다운 ──────────────────────────
function buildTimeOptions(selectEl, includeEmpty) {
  var html = includeEmpty ? '<option value="">-</option>' : '';
  for(var h=0;h<24;h++){
    for(var m=0;m<60;m+=30){
      var val=String(h).padStart(2,'0')+':'+String(m).padStart(2,'0');
      html+='<option value="'+val+'">'+val+'</option>';
    }
  }
  selectEl.innerHTML=html;
}
document.addEventListener('DOMContentLoaded',function(){
  document.querySelectorAll('.meal-time-start').forEach(function(el){ buildTimeOptions(el,true); });
  document.querySelectorAll('.meal-time-end').forEach(function(el){ buildTimeOptions(el,true); });
});

// ── 일정 타입 선택 ──────────────────────────
window.openTypeSelect=function(date){
  window._typeSelectDate=date||null;
  window._typeSelectStaff=null;
  var modal=document.getElementById('type-select-modal');
  modal.classList.add('open');
};
window.openYearMonthPicker=function(){
  var existing=document.getElementById('ym-picker'); if(existing) existing.remove();
  var popup=document.createElement('div');
  popup.id='ym-picker';
  popup.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:400;display:flex;align-items:center;justify-content:center;';
  var years=[];
  for(var y=2023;y<=2028;y++) years.push(y);
  var months=['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];
  popup.innerHTML='<div style="background:#fff;border-radius:14px;padding:20px;width:320px;max-width:90vw;">'+
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">'+
      '<span style="font-size:14px;font-weight:600;">연도/월 선택</span>'+
      '<button class="btn sm" onclick="document.getElementById(\'ym-picker\').remove()"><i class="ti ti-x"></i></button>'+
    '</div>'+
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">'+
      years.map(function(y){
        return '<div onclick="ymPickYear('+y+',this)" style="padding:6px 14px;border-radius:8px;border:.5px solid #ccc;cursor:pointer;font-size:13px;'+(y===calYear?'background:#185FA5;color:#fff;border-color:#185FA5;':'')+'" data-year="'+y+'">'+y+'년</div>';
      }).join('')+
    '</div>'+
    '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;">'+
      months.map(function(m,i){
        return '<div onclick="ymPickMonth('+(i)+',this)" style="padding:8px 4px;border-radius:8px;border:.5px solid #ccc;cursor:pointer;font-size:13px;text-align:center;'+(i===calMonth?'background:#185FA5;color:#fff;border-color:#185FA5;':'')+'" data-month="'+i+'">'+m+'</div>';
      }).join('')+
    '</div>'+
    '<div style="margin-top:16px;display:flex;justify-content:flex-end;">'+
      '<button class="btn primary" onclick="ymConfirm()"><i class="ti ti-check"></i> 이동</button>'+
    '</div>'+
  '</div>';
  popup.addEventListener('click',function(e){ if(e.target===popup) popup.remove(); });
  document.body.appendChild(popup);
  pushModalState();
};
window.ymPickYear=function(y,el){
  document.querySelectorAll('#ym-picker [data-year]').forEach(function(e){ e.style.background=''; e.style.color=''; e.style.borderColor='#ccc'; });
  el.style.background='#185FA5'; el.style.color='#fff'; el.style.borderColor='#185FA5';
  window._ymYear=y;
};
window.ymPickMonth=function(m,el){
  document.querySelectorAll('#ym-picker [data-month]').forEach(function(e){ e.style.background=''; e.style.color=''; e.style.borderColor='#ccc'; });
  el.style.background='#185FA5'; el.style.color='#fff'; el.style.borderColor='#185FA5';
  window._ymMonth=m;
};
window.ymConfirm=function(){
  var y=window._ymYear||calYear, m=window._ymMonth!=null?window._ymMonth:calMonth;
  calYear=y; calMonth=m; calView='month';
  document.getElementById('view-month-btn').classList.add('active-filter');
  document.getElementById('view-week-btn').classList.remove('active-filter');
  document.getElementById('ym-picker').remove();
  renderCalendar();
};
window.closeTypeSelect=function(){
  var modal=document.getElementById('type-select-modal');
  modal.classList.remove('open');
  modal.removeAttribute('data-pushed');
};
window._closeTypeSelectSilent=function(){
  var modal=document.getElementById('type-select-modal');
  modal.classList.remove('open');
  modal.removeAttribute('data-pushed');
};
window.selectScheduleType=function(type){
  window._closeTypeSelectSilent();
  var date=window._typeSelectDate;
  var staff=window._typeSelectStaff;
  window._typeSelectDate=null;
  window._typeSelectStaff=null;
  if(type==='support'){
    openSupportModal();
    if(date) document.getElementById('sup-date').value=date;
    if(staff) setTimeout(function(){ setSelectedStaff([staff]); },50);
  } else if(type==='personal'){
    openPersonalModal();
    if(date) document.getElementById('personal-date').value=date;
    if(staff) setTimeout(function(){ setPersonalStaff([staff]); },50);
  } else if(type==='team'){
    openTeamModal();
    if(date) document.getElementById('team-date').value=date;
  }
};

// ── 개인 일정 모달 ──────────────────────────
function setPersonalStaff(names){
  document.querySelectorAll('#personal-staff-wrap .staff-chip').forEach(function(c){ c.classList.remove('selected'); });
  if(!names||!names.length) return;
  document.querySelectorAll('#personal-staff-wrap .staff-chip').forEach(function(c){
    if(names.some(function(n){ return n===c.textContent.trim(); })) c.classList.add('selected');
  });
}
function getPersonalStaff(){
  var r=[];
  document.querySelectorAll('#personal-staff-wrap .staff-chip.selected').forEach(function(c){ r.push(c.textContent.trim()); });
  return r;
}
window.togglePersonalStaffChip=function(el,name){
  el.classList.toggle('selected');
};
window.selectPersonalType=function(el,type){
  document.querySelectorAll('#personal-type-wrap .staff-chip').forEach(function(c){ c.classList.remove('selected'); });
  el.classList.add('selected');
  document.getElementById('personal-type-val').value=type;
};
window.openPersonalModal=function(){
  document.getElementById('personal-modal-title').textContent='개인 일정 등록';
  document.getElementById('personal-type-val').value='';
  document.getElementById('personal-date').value='';
  document.getElementById('personal-date-end').value='';
  document.getElementById('personal-content').value='';
  document.querySelectorAll('#personal-type-wrap .staff-chip').forEach(function(c){ c.classList.remove('selected'); });
  document.querySelectorAll('#personal-staff-wrap .staff-chip').forEach(function(c){ c.classList.remove('selected'); });
  document.getElementById('personal-modal').classList.add('open');
  pushModalState();
};
window.closePersonalModal=function(){
  document.getElementById('personal-modal').classList.remove('open');
  var footer=document.querySelector('#personal-modal .sup-modal-footer');
  if(footer) footer.innerHTML='<button class="btn" onclick="closePersonalModal()">취소</button><button class="btn primary" onclick="submitPersonal()"><i class="ti ti-check"></i> 등록</button>';
};
window.submitPersonal=async function(){
  var pType=document.getElementById('personal-type-val').value;
  var date=document.getElementById('personal-date').value;
  var dateEnd=document.getElementById('personal-date-end').value;
  var content=document.getElementById('personal-content').value.trim();
  var staffNames=getPersonalStaff();
  if(!pType||!date||!staffNames.length){ showToast('일정 종류, 날짜, 담당자는 꼭 넣어주세요.'); return; }
  var data={
    type:'personal',
    bizName:pType,
    personalType:pType,
    date:date,
    dateEnd:dateEnd,
    staffNames:staffNames,
    staffName:staffNames.join(', '),
    category:'개인일정',
    content:content,
    meals:[]
  };
  try{
    await addSupport(data);
    showToast('등록했어요.');
    closePersonalModal();
  } catch(e){ showToast('문제가 생겼어요. 다시 해주세요.'); }
};

// ── 팀 공지 모달 ──────────────────────────
window.openTeamModal=function(){
  document.getElementById('team-modal-title').textContent='팀 공지 등록';
  document.getElementById('team-title').value='';
  document.getElementById('team-date').value='';
  document.getElementById('team-date-end').value='';
  document.getElementById('team-content').value='';
  document.getElementById('team-modal').classList.add('open');
  pushModalState();
};
window.closeTeamModal=function(){
  document.getElementById('team-modal').classList.remove('open');
  var footer=document.querySelector('#team-modal .sup-modal-footer');
  if(footer) footer.innerHTML='<button class="btn" onclick="closeTeamModal()">취소</button><button class="btn primary" onclick="submitTeam()"><i class="ti ti-check"></i> 등록</button>';
};
window.submitTeam=async function(){
  var title=document.getElementById('team-title').value.trim();
  var date=document.getElementById('team-date').value;
  var dateEnd=document.getElementById('team-date-end').value;
  var content=document.getElementById('team-content').value.trim();
  if(!title||!date){ showToast('제목과 날짜는 꼭 넣어주세요.'); return; }
  var data={
    type:'team',
    bizName:title,
    date:date,
    dateEnd:dateEnd,
    staffNames:[],
    staffName:'',
    category:'팀공지',
    content:content,
    meals:[]
  };
  try{
    await addSupport(data);
    showToast('등록했어요.');
    closeTeamModal();
  } catch(e){ showToast('문제가 생겼어요. 다시 해주세요.'); }
};

// ── 초기화 ──────────────────────────
async function init() {
  autoBackupMaybe();
  listenStaff(function(list){
    lastStaff=list;
    applyStaff(list.length?list:DEFAULT_STAFF);
    rebuildContracts(); rebuildSupports();   // 이름·직급이 바뀌면 일정·책임 표시도 지금 이름으로
    staffLoaded=true; migrateIdsMaybe(); ensureBonbu();
    var modalOpen=document.getElementById('modal-overlay').classList.contains('open');
    if(currentPage&&!modalOpen) renderPage(currentPage);
        if(window.renderStaffAdmin) window.renderStaffAdmin();
    // 관리자가 접속해 있으면 직원 이름을 차량 예약 앱 '지원자' 목록으로 복사
    if(isAdmin()&&list.length&&getTeam()!=='cs'){   // 직원 명단은 하나라 FS 화면에서만 동기화
      var carStaff=list.filter(function(s){ return s.active!==false&&(!s.apps||s.apps.indexOf('car')>=0); })
        .sort(function(a,b){ return (a.order||99)-(b.order||99); })
                .map(function(s){ return (s.title?s.name+' '+s.title:s.name)+'|'+String(s.phone||'').replace(/[^0-9]/g,'')+'|'+(s.group||''); });
      syncSiteNames(carStaff,'staff').catch(function(e){ console.warn('직원 목록 동기화 실패',e); });
    }
  });

  startTeamData();
}
// 팀 데이터(계약·이력·운영지원) 구독 — FS/CS 바꿀 때 새로 연결
var teamUnsubs=[];
function startTeamData(){
  teamUnsubs.forEach(function(f){ try{ f&&f(); }catch(e){} }); teamUnsubs=[];
  stopBonbu(); ensureBonbu(); stopOtherCons(); ensureOtherCons();
  teamUnsubs.push(listenContracts(function(data){
    rawContracts=data; rebuildContracts(); rebuildSupports(); paintHygCount();
    contractsLoaded=true; migrateIdsMaybe();
    paintCsImport();
    if(window.syncDashData) window.syncDashData(contracts,historyData,supports);
    ssOptions=data.slice().sort(function(a,b){ return a.name.localeCompare(b.name,'ko'); });
    // 관리자가 접속해 있으면 사업장 이름을 차량 예약 앱 행선지 목록으로 복사
    if(isAdmin()){
      clearTimeout(window._siteSyncT);
      window._siteSyncT=setTimeout(function(){
        var names=ssOptions.filter(function(c){ return !c.terminated&&c.name; }).map(function(c){ return c.name; });
        syncSiteNames(names).catch(function(e){ console.warn('사업장 목록 동기화 실패',e); });
      },3000);
    }
    // 모달이 열려있으면 renderPage 스킵 (히스토리 탭 버튼 중복 방지)
    var modalOpen=document.getElementById('modal-overlay').classList.contains('open');
    if(currentPage&&!modalOpen) renderPage(currentPage);
    updateHomeBadge();
    if(document.getElementById('detail-screen').style.display==='flex'&&window.detailId){
      var c=contracts.find(function(x){ return x.id===window.detailId; });
      if(c) renderDetail(c);
    }
  }));
  teamUnsubs.push(listenHistory(function(data){
    var prevData=historyData;
    historyData=data;
    if(window.syncDashData) window.syncDashData(contracts,historyData,supports);
    if(currentModalTab==='hist'&&editingId){
      var prev=prevData.find(function(x){ return x.contractId===editingId; });
      var curr=data.find(function(x){ return x.contractId===editingId; });
      var prevLen=prev&&prev.records?prev.records.length:0;
      var currLen=curr&&curr.records?curr.records.length:0;
      if(prevLen!==currLen) renderHistTab();
    }
  }));
  teamUnsubs.push(listenSupports(function(data){
    rawSupLive=data; rebuildSupports();
    if(currentPage==='support'){ renderCalendar(); renderSupStat(window.supStatTab||'month'); }
    if(currentPage==='dashboard') renderDashboard();
  }, SUP_FROM));
}
// ── 로그인 ──────────────────────────
var _loginPhone='',_isNewUser=false,_appStarted=false;
window.checkPhone=async function(){
  var phone=document.getElementById('login-phone').value.replace(/[^0-9]/g,'');
  if(phone.length<10){ showLoginError('올바른 전화번호를 입력해주세요.'); return; }
  try{
    var allowed=await checkAllowedUser(phone);
    if(!allowed){ showLoginError('등록되지 않은 번호예요. 관리자에게 문의하세요.'); return; }
    if(!canMain(allowed)){
      if(hasAppAccess(allowed,'car')) showLoginError('차량 예약만 사용할 수 있는 번호예요. <a href="./car/" style="color:#185FA5;font-weight:600;">차량 예약으로 이동 →</a>',true);
      else showLoginError('사업장 관리 권한이 없는 번호예요. 관리자에게 문의하세요.');
      return;
    }
    _loginPhone=phone;
    hideLoginError();
    document.getElementById('login-step-phone').style.display='none';
    document.getElementById('login-step-pw').style.display='block';
    // 가입 여부는 로그인 시도로 판별하므로 일단 로그인 모드로 표시
    _isNewUser=!allowed.registered;
    if(_isNewUser){
      document.getElementById('login-hello').textContent=(allowed.name||'')+'님, 처음 오셨네요! 사용하실 비밀번호를 만들어주세요.';
      document.getElementById('login-pw-label').textContent='새 비밀번호 (6자 이상)';
      document.getElementById('login-pw2-wrap').style.display='block';
      document.getElementById('login-submit-btn').textContent='비밀번호 만들고 시작하기';
    } else {
      document.getElementById('login-hello').textContent=(allowed.name||'')+'님, 안녕하세요!';
      document.getElementById('login-pw-label').textContent='비밀번호';
      document.getElementById('login-pw2-wrap').style.display='none';
      document.getElementById('login-submit-btn').textContent='로그인';
    }
    document.getElementById('login-pw').focus();
  } catch(e){ showLoginError('확인 중 오류가 발생했어요.'); }
};
window.doLogin=async function(){
  var pw=document.getElementById('login-pw').value;
  if(pw.length<6){ showLoginError('비밀번호는 6자 이상이에요.'); return; }
  hideLoginError();
  if(_isNewUser){
    var pw2=document.getElementById('login-pw2').value;
    if(pw!==pw2){ showLoginError('비밀번호가 일치하지 않아요.'); return; }
    try{ await registerUser(_loginPhone,pw); }
    catch(e){
      if(e.code==='auth/email-already-in-use'){
        try{ await loginUser(_loginPhone,pw); }
        catch(e2){ showLoginError('이미 가입된 번호예요. 기존 비밀번호로 로그인해주세요.'); }
      } else showLoginError('가입 중 오류: '+(e.code||''));
    }
    return;
  }
  try{ await loginUser(_loginPhone,pw); }
  catch(e){
    if(e.code==='auth/user-not-found'||e.code==='auth/invalid-credential'||e.code==='auth/wrong-password'){
      showLoginError('비밀번호가 틀렸어요.');
    } else {
      showLoginError('로그인 오류: '+(e.code||''));
    }
  }
};
window.backToPhone=function(){
  document.getElementById('login-step-pw').style.display='none';
  document.getElementById('login-step-phone').style.display='block';
  document.getElementById('login-pw').value='';
  document.getElementById('login-pw2').value='';
  hideLoginError();
};
function showLoginError(msg,html){ var el=document.getElementById('login-error'); if(html) el.innerHTML=msg; else el.textContent=msg; el.style.display='block'; }
function hideLoginError(){ document.getElementById('login-error').style.display='none'; }
window.currentUserRole='staff';
function isAdmin(){ return window.currentUserRole==='admin'; }
// '계약 수정' 권한 (팀장 등): 사업장 계약·히스토리 수정, 모든 일정 수정. 직원 관리·홈 설정·백업은 관리자만
function hasEdit(){ var a=window.currentUserApps; return !!(a&&a.indexOf('edit')>=0); }
// 상대 팀 화면을 보는 중이면 보기만 (관리자는 두 팀 다 고침)
function viewOnly(){ return !isAdmin()&&!!window.myTeam&&window.myTeam!=='both'&&getTeam()!==window.myTeam; }
window.viewOnly=viewOnly;
function canSwitchTeam(){ return isAdmin()||window.myTeam==='both'||(window.HOME_APPS||{}).cs===true; }
function paintTeamSw(){
  var on=canSwitchTeam(), t=getTeam(), other=viewOnly();
  document.querySelectorAll('.team-sw').forEach(function(sw){
    sw.style.display=on?'inline-flex':'none';
    sw.querySelectorAll('button').forEach(function(b){ var a=b.dataset.t===t; b.classList.toggle('on',a); b.classList.toggle('other',a&&other); });
  });
  // 보기만일 때 고치는 버튼 숨김
  var ro=viewOnly();
  var rb=document.querySelector('#cal-toolbar-wrap .sx-btn'); if(rb) rb.style.display=ro?'none':'';
  var eb=document.getElementById('detail-edit-btn'); if(eb) eb.style.display=canEditContracts()?'':'none';
  var ab=document.getElementById('home-admin-btn'); if(ab) ab.style.display=canEditContracts()?'':'none';
  var tb=document.getElementById('tab-admin'); if(tb) tb.style.display=canEditContracts()?'flex':'none';
}
window.paintTeamSw=paintTeamSw;
function canEditContracts(){ return isAdmin()||(hasEdit()&&!viewOnly()); }
window.canEditContracts=canEditContracts;
window.guardSupportEdit=function(id){
  var s=findSup(id);
  if(!canEditSupport(s)){ showToast('본인 일정만 수정/삭제할 수 있어요.'); return false; }
  return true;
};
function canEditSupport(s){
  if(s&&s._x) return isAdmin()||isBonbuUser();   // 다른 팀에 저장된 운영본부 일정: 운영본부·관리자는 여기서도 고침
  if(viewOnly()) return false;   // 상대 팀 일정은 보기만
  if(isAdmin()||hasEdit()) return true;
  if(!s) return false;
  if(s.type==='team') return true;
  var myName=window.currentUserName||'';
  if(!myName) return false;
  var names=s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]);
  return names.some(function(n){ return n===myName||n.split(' ')[0]===myName.split(' ')[0]; });
}
window.applyRoleUI=function(){};
window.doLogout=async function(){
  if(!confirm('로그아웃할까요?')) return;
  await logoutUser();
  location.reload();
};
initAdmin({
  getContracts:function(){ return contracts; },
  getHistory:function(){ return historyData; },
  showToast:showToast,
  mealsDisplay:mealsDisplay,
  deleteContract:deleteContract
});
var contractsLoaded=false, staffLoaded=false;
initRecover({ isAdmin:function(){ return isAdmin(); }, hasEdit:function(){ return hasEdit(); }, showToast:function(m){ showToast(m); },
  rawContracts:function(){ return rawContracts; }, staffByName:function(n){ return staffByName(n); },
  ready:function(){ return contractsLoaded&&staffLoaded; } });
initDashboard({
  priceHistLabel:priceHistLabel,
  localDateStr:localDateStr,
  pushModalState:pushModalState
});
watchAuth(function(user){
  var loginEl=document.getElementById('login-screen');
  if(user){
    loginEl.style.display='none';
    var phone=(user.email||'').split('@')[0];
    // 권한 확인을 먼저 하고, FS 권한이 있을 때만 데이터를 불러온다 (차량 전용 직원 보호)
    checkAllowedUser(phone).then(function(info){
      if(!info||!canMain(info)){ showNoFsAccess(info); return; }
      window.currentUserRole=(info&&info.role)||'staff';
      window.currentUserName=(info&&info.name)||'';
      window.currentUserApps=info.apps||null;
      // 팀: 'cs'면 CS 데이터, 'both'(두 팀 관리자)는 고른 팀, 나머지는 FS
      // 직원 관리에서 체크한 대로: FS만 → FS / CS만 → CS / 둘 다 → 홈에서 바꿔 보기
      // 자기 팀: 직원 관리 소속(운영팀 CS → cs, 나머지 → fs). 예전 데이터는 CS만 체크된 사람도 cs
      var myTeam=info.dept==='both'?'both':info.dept==='cs'||(hasCs(info)&&!canFs(info))?'cs':'fs';
      window.myTeam=myTeam;
      // 보는 팀: 마지막으로 고른 팀 (서로 보기가 꺼져 있으면 아래 applyHomeApps에서 자기 팀으로 되돌림)
      var team=myTeam==='both'?'fs':myTeam; try{ var lt=localStorage.getItem('fsTeam'); if(lt==='cs'||lt==='fs') team=lt; }catch(e){}
      setTeam(team); try{ localStorage.setItem('fsTeam',team); }catch(e){} window.currentDept=info.role==='admin'?'both':myTeam; applyTeamUI();
      // CS팀은 차량 예약·위생점검을 쓰지 않음
      window._canCar=hasAppAccess(info,'car'); window._canHyg=team!=='cs'&&(hasAppAccess(info,'hyg')||info.role==='admin');
      applyHomeApps(); listenHomeApps();
      if(!_appStarted){ _appStarted=true; init(); }
      var el=document.getElementById('home-welcome');
      if(el&&info&&info.name) el.innerHTML='<span style="font-weight:600;color:#185FA5;">'+escHtml(info.name)+'</span>님, 반갑습니다 👋';
      applyRoleUI();
    }).catch(function(e){ console.error(e); showNoFsAccess(null); });
  } else {
    var splash=document.getElementById('splash-screen');
    if(splash) splash.remove();
    loginEl.style.display='flex';
  }
});
// 팀에 맞게 이름 바꾸기 (FS 사업장 관리 ↔ CS 사업장 관리) + 두 팀 관리자용 팀 고르기
function teamLabel(){ return getTeam()==='cs'?'CS':'FS'; }
function applyTeamUI(){
  var T=teamLabel();
  document.title=T+' 사업장 관리';
  var lg=document.getElementById('home-logo-text'); if(lg) lg.textContent=T+' 사업장 관리';
  var sb=document.getElementById('home-sub-anim'); if(sb) sb.textContent=T+' 사업장 현황 관리 시스템';
  var bl=document.getElementById('home-biz-lbl'); if(bl) bl.textContent=T+' 사업장 현황';
  [].forEach.call(document.querySelectorAll('.team-lbl'), function(e){ e.textContent=T; });
  paintTeamSw();
  // CS는 이동급식: 영양사 → 배송기사 (나머지 입력 칸은 FS와 똑같이)
  var cs=getTeam()==='cs';
  var ln=document.getElementById('lbl-nutri'); if(ln) ln.textContent=cs?'배송기사':'담당 영양사';
  var bs=document.getElementById('biz-search'); if(bs) bs.placeholder=cs?'사업장명 검색...':'사업장명 · 영양사명 검색...';
  var ln2=document.getElementById('lbl-nutri'); if(ln2&&ln2.closest('.form-group')) ln2.closest('.form-group').style.display=cs?'none':'';   // CS는 배송기사 입력 없음
  var fc=document.getElementById('fg-cat'); if(fc) fc.style.display=cs?'':'none';
  // 관리자는 한 명(FS·CS 둘 다): 직원 관리·홈 화면 설정은 어느 쪽에서든 같은 명단·설정
  var hd=document.getElementById('home-biz-desc'); if(hd) hd.textContent=cs?'전체 · 담당별 · 지도':'팀별 · 책임별 · 지도';
  var rb=document.querySelector('.tab-btn[onclick="setBizTab(\'resp\')"]'); if(rb) rb.textContent=cs?'담당별':'책임별';
  var rl=document.getElementById('lbl-resp'); if(rl) rl.textContent=cs?'담당 직원':'책임';
  // CS는 팀·책임 구분 없이 한 팀: 담당은 CS 직원 누구나
  window.STAFF_RESP_FILTER=cs?function(){ return true; }:isRespStaff;
  var bt=document.querySelector('.tab-btn[onclick="setBizTab(\'team\')"]'); if(bt) bt.textContent=cs?'전체':'팀별';
  var ft=document.getElementById('f-team'); if(ft&&ft.parentNode) ft.parentNode.style.display=cs?'none':'';
}
// CS 사업장 이름 한 번에 등록 (CS 사업장이 하나도 없을 때만 관리자 화면에 나타남)
var CS_NAMES=["피앤씨랩스", "한국알박크라이오", "엔코스1공장", "엔코스2공장", "아토텍코리아", "장원에스알", "㈜영재모터스", "나노테크미쿠니", "투원포장(서브원內)", "판토스(서브원內)", "컴투게더(서브원內)", "에쓰씨엠 컴퍼니(서브원內)", "이루케미칼(서브원內)", "럭키로지스(서브원內)", "오피스디포", "CJ대한통운", "맥서브(고렴)", "알앤알(고렴)", "코스맥스(고렴)", "발렉스코리아(2공장)", "(오산)삼천리 모터스 (동탄BMW서비스센터)", "인테그리스 코리아", "쥴릭파마코리아㈜", "유안에이치알", "성원시스텍", "삼성제약", "대웅바이오", "델콤", "(주)코디", "놀이터컴퍼니", "유니젯", "(주)화이트생명과학", "디인엔티(향남)", "제이디아이", "티오에스", "한국케이밸브", "신세계코스매틱", "삼원코로넷", "티오케이", "진영정기", "케이에스팩", "시디즈", "디엘(안성, 천안)", "Jy로지스", "한길설비(에이렘)", "우진로지스", "파란구슬", "안중방정환", "안중푸른학교", "현덕언더스쿨", "해피홈방정환", "서평택방정환", "평택청소년문화센터", "세인트폴프랩동탄", "화성고", "삼괴고", "두레자연고", "발안바이오과학고", "동탄국제고", "평택고", "신한고", "병점고", "현화고", "뽀득화성센터"];
// CS 구분: 지역아동센터·고등학교 (계약기간 없어도 됨). 없으면 산업체
var CS_CAT={"파란구슬": "center", "안중방정환": "center", "안중푸른학교": "center", "현덕언더스쿨": "center", "해피홈방정환": "center", "서평택방정환": "center", "평택청소년문화센터": "center", "세인트폴프랩동탄": "center", "화성고": "school", "삼괴고": "school", "두레자연고": "school", "발안바이오과학고": "school", "동탄국제고": "school", "평택고": "school", "신한고": "school", "병점고": "school", "현화고": "school"};
var CAT_LABEL={center:'지역아동센터',school:'고등학교'};
function catOf(c){ return getTeam()==='cs'&&c&&CAT_LABEL[c.cat]?c.cat:''; }
function catBadge(c){ var k=catOf(c); return k?'<span class="cat-tag cat-'+k+'">'+CAT_LABEL[k]+'</span>':''; }
// 상태 배지 (상태만): 해지 예정 / 해지 / 긴급·임박·여유·자동연장 / 종료일 없음 → 미입력 (아동센터·고등학교는 '-')
function statusBadge(c){
  if(isTerminatePending(c)) return '<span class="badge urgent">해지 예정</span>';
  if(c.terminated) return '<span class="badge urgent">해지</span>';
  if(!c.endDate) return catOf(c)?'<span class="badge cat-'+c.cat+'">'+CAT_LABEL[c.cat]+'</span>':'<span class="badge none">미입력</span>';   // 종료일 없음: 아동센터(보라)·고등학교(청록)는 구분 이름, 산업체는 회색 미입력
  var s=calcStatus(c); return '<span class="badge '+s+'">'+STATUS_META[s].label+'</span>';
}
window.csCatChanged=function(){
  var cat=getTeam()==='cs'?document.getElementById('f-cat').value:'';
  var l=document.getElementById('lbl-end'); if(l) l.textContent=cat?'계약 종료일':'계약 종료일 *';
};
window.applyCsCats=async function(){
  var list=contracts.filter(function(c){ return CS_CAT[c.name]&&!c.cat; });
  if(!list.length) return;
  try{ for(var i=0;i<list.length;i++) await updateContract(list[i].id,{cat:CS_CAT[list[i].name]}); showToast(list.length+'곳 구분을 지정했어요.'); }
  catch(e){ console.error(e); showToast('구분 지정에 실패했어요.'); }
};
// 회사명 (주) 표기 통일: ㈜·주식회사·뒤에 붙은 (주) → 앞에 (주)
function normCorp(n){
  var s=String(n||'').trim();
  if(!/\(주\)|㈜|주식회사/.test(s)) return s;
  return '(주)'+s.replace(/\(주\)|㈜|주식회사/g,'').replace(/\s+/g,' ').trim();
}
window.normCorp=normCorp;
function corpTodo(){ return contracts.filter(function(c){ return normCorp(c.name)!==c.name; }); }
window.applyCorpNames=async function(){
  var list=corpTodo(); if(!list.length) return;
  if(!confirm('회사명 '+list.length+'곳의 (주) 표기를 통일할까요?\n'+list.map(function(c){ return c.name+' → '+normCorp(c.name); }).join('\n'))) return;
  try{
    for(var i=0;i<list.length;i++){
      var c=list[i],nn=normCorp(c.name),old=c.name;
      await updateContract(c.id,{name:nn});
      var sp=supports.filter(function(x){ return x.bizName===old; });
      for(var j=0;j<sp.length;j++) await updateSupportBizName(sp[j].id,nn);
      await updateHistoryName(c.id,nn);
    }
    showToast(list.length+'곳을 바꿨어요.');
  }catch(e){ console.error(e); showToast('바꾸기에 실패했어요.'); }
};
function paintCsImport(){
  var card=document.getElementById('cs-import-card'); if(!card) return;
  var corp=isAdmin()&&!viewOnly()?corpTodo().length:0;
  if(corp){
    card.style.display='flex';
    card.querySelector('span').textContent='회사명 (주) 표기 '+corp+'곳 통일';
    var bb=card.querySelector('button'); bb.textContent='통일'; bb.setAttribute('onclick','applyCorpNames()');
    return;
  }
  var on=getTeam()==='cs'&&isAdmin()&&!contracts.length;
  // 이미 이름만 등록된 곳: 아동센터·고등학교 구분이 비어 있으면 한 번에 지정하는 버튼으로
  var need=getTeam()==='cs'&&isAdmin()&&contracts.length?contracts.filter(function(c){ return CS_CAT[c.name]&&!c.cat; }).length:0;
  card.style.display=(on||need)?'flex':'none';
  var t=card.querySelector('span'), b=card.querySelector('button');
  if(need&&!on){ if(t) t.textContent='지역아동센터·고등학교 '+need+'곳 구분 지정'; if(b){ b.textContent='지정'; b.setAttribute('onclick','applyCsCats()'); } }
  else{ if(t) t.innerHTML='CS 사업장 이름 <span id="cs-import-n"></span>곳 등록'; if(b){ b.textContent='등록'; b.setAttribute('onclick','importCsNames()'); } }
  var n=document.getElementById('cs-import-n'); if(n) n.textContent=CS_NAMES.length;
}
window.importCsNames=async function(){
  if(getTeam()!=='cs'||contracts.length) return;
  if(!confirm('CS 사업장 '+CS_NAMES.length+'곳을 이름만 등록할까요?')) return;
  try{ await importContractNames(CS_NAMES.map(function(n){ return CS_CAT[n]?{name:n,cat:CS_CAT[n]}:n; })); showToast(CS_NAMES.length+'곳을 등록했어요.'); }
  catch(e){ console.error(e); showToast('등록하지 못했어요.'); }
};
window.switchTeam=function(v){
  v=v==='cs'?'cs':'fs'; if(v===getTeam()) return;
  try{ localStorage.setItem('fsTeam', v); }catch(e){}
  // 로고 아래에 바뀌는 앱 이름을 잠깐 보여줌 (새로고침 없이 바로 바뀜)
  var old=document.getElementById('team-flash'); if(old) old.remove();
  var fl=document.createElement('div'); fl.id='team-flash';
  fl.style.cssText='position:fixed;inset:0;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;z-index:9999;transition:opacity .25s ease;';
  fl.innerHTML='<img src="./logo.jpg" style="width:220px;object-fit:contain;" onerror="this.style.display=\'none\'"><div style="font-size:18px;font-weight:700;color:#185FA5;">'+(v==='cs'?'CS':'FS')+' 사업장 관리</div>';
  document.body.appendChild(fl);
  setTimeout(function(){ fl.style.opacity='0'; setTimeout(function(){ fl.remove(); },260); },450);
  // 팀 바꾸고 데이터 다시 연결
  setTeam(v);
  closeModal();
  ['sup-modal','personal-modal','team-modal','cal-popup'].forEach(function(id){ var m=document.getElementById(id); if(m) m.classList.remove('open'); });   // 열려 있던 창은 닫기 (팀이 바뀌면 목록이 달라짐)
  var bk=document.getElementById('bk-modal'); if(bk) bk.remove();
  contractsLoaded=false; contracts=[]; historyData=[]; supports=[]; rawContracts=[]; rawSupLive=[]; supOld={}; oldMonths={}; oldBiz={}; oldAll=false;
  applyTeamUI();   // 먼저 (담당 직원 목록 거르는 기준이 여기서 정해짐)
  if(lastStaff) applyStaff(lastStaff.length?lastStaff:DEFAULT_STAFF);
  startTeamData();
  updateHomeBadge();
  // 보던 화면 그대로 (상세 화면이면 사업장 현황으로)
  var onDetail=document.getElementById('detail-screen').style.display==='flex';
  var page=onDetail?'businesses':currentPage;
  if(page){ var st={screen:'page',page:page}; history.replaceState(st,'',''); applyState(st); }
};
// 홈 화면 앱 켜기/끄기 (관리자 → 홈 화면 탭에서 체크). 끄면 모든 직원 홈에서 버튼이 사라짐
var homeApps={}, homeAppsUnsub=null, homeAppsLoaded=false;
function applyHomeApps(){
  // 설정을 불러오기 전엔 숨김 (켜져 있다고 가정했다가 꺼지면서 깜빡이던 문제)
  var car=homeAppsLoaded&&!!window._canCar&&homeApps.car!==false, hyg=homeAppsLoaded&&!!window._canHyg&&homeApps.hyg!==false;
  var hl=document.querySelector('a.home-link[href="./car/"]'); if(hl) hl.style.display=car?'':'none';
  var hh=document.querySelector('a.home-link[href="./hygiene/"]'); if(hh) hh.style.display=hyg?'':'none';
  if(hyg) startHygCount();
  if(window.renderHomeAppsAdmin) window.renderHomeAppsAdmin();
  paintCalTeamSw(); paintTeamSw();
  // 서로 보기가 꺼졌는데 상대 팀을 보고 있으면 자기 팀으로
  if(homeAppsLoaded&&!canSwitchTeam()&&window.myTeam&&window.myTeam!=='both'&&getTeam()!==window.myTeam) switchTeam(window.myTeam);
}
function listenHomeApps(){
  if(homeAppsUnsub) return;
  homeAppsUnsub=onSnapshot(doc(db,'meta','homeApps'), function(s){ homeApps=s.exists()?s.data():{}; window.HOME_APPS=homeApps; homeAppsLoaded=true; applyHomeApps(); },
    function(e){ console.warn('홈 화면 설정', e.code); homeAppsLoaded=true; applyHomeApps(); });
}
// apps 필드가 없으면(기존 직원) 모든 앱 허용
function hasAppAccess(info,app){ return !info||!info.apps||info.apps.indexOf(app)>=0; }
function hasCs(x){ return !!(x&&x.apps&&x.apps.indexOf('cs')>=0); }   // CS는 체크한 사람만 (예전 직원은 없음)
function canFs(info){ return hasAppAccess(info,'fs'); }
function canMain(info){ return canFs(info)||hasCs(info); }
// 홈 화면 위생점검 버튼에 이번 분기 진행 (완료 / 전체)
var hygDone={}, hygUnsub=null;
function hygRound(){ var d=new Date(); return d.getFullYear()+'Q'+(Math.floor(d.getMonth()/3)+1); }
function paintHygCount(){
  var el=document.getElementById('hl-hyg-cnt'); if(!el||!hygUnsub) return;
  var act=contracts.filter(function(c){ return c.name&&!c.terminated; });
  if(!act.length){ el.innerHTML=''; return; }
  var n=act.filter(function(c){ return hygDone[c.id]; }).length;
  el.innerHTML='<b>'+n+'</b> / '+act.length;
}
function startHygCount(){
  if(hygUnsub) return;
  hygUnsub=onSnapshot(query(collection(db,'hygChecks'), where('round','==',hygRound())), function(snap){
    hygDone={}; snap.docs.forEach(function(d){ var x=d.data(); if(x.status==='done') hygDone[x.siteId]=true; });
    paintHygCount();
  }, function(e){ console.warn('위생점검 집계', e.code); });
}
function escHtml(v){ return String(v==null?'':v).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function showNoFsAccess(info){
  var splash=document.getElementById('splash-screen'); if(splash) splash.remove();
  var car=info&&hasAppAccess(info,'car');
  var d=document.createElement('div');
  d.id='no-fs-access';
  d.style.cssText='position:fixed;inset:0;z-index:9500;background:#f0f0ee;display:flex;align-items:center;justify-content:center;padding:20px;';
  d.innerHTML='<div style="background:#fff;border-radius:14px;padding:28px 22px;max-width:340px;width:100%;text-align:center;border:.5px solid #ddd;">'+
    '<div style="font-size:15px;font-weight:600;margin-bottom:8px;">FS 사업장 관리 권한이 없어요</div>'+
    '<div style="font-size:13px;color:#777;line-height:1.6;margin-bottom:18px;">'+(car?'차량 예약만 사용할 수 있는 계정이에요.':'관리자에게 권한을 요청해주세요.')+'</div>'+
    (car?'<a href="./car/" class="btn primary" style="width:100%;justify-content:center;padding:11px;text-decoration:none;margin-bottom:8px;">차량 예약으로 이동</a>':'')+
    '<button class="btn" style="width:100%;justify-content:center;padding:10px;" onclick="logoutNoConfirm()">다른 번호로 로그인</button></div>';
  document.body.appendChild(d);
}
window.logoutNoConfirm=async function(){ await logoutUser(); location.reload(); };

function updateHomeBadge() {
  var urgent=contracts.filter(function(c){ return !c.terminated&&calcStatus(c)==='urgent'; }).length;
  var badge=document.getElementById('home-urgent-badge');
  if(badge){ badge.style.display=urgent>0?'block':'none'; badge.textContent=urgent; }
}

// ── 네비게이션 ──────────────────────────
function pushModalState(){ history.pushState({modal:true},'',''); }
window.pushModalState=pushModalState;
window.addEventListener('popstate',function(e){
  var state=e.state||{screen:'home'};
  
  // state.modal이거나, 모달이 열려있으면 모달 닫기 우선
  var dashModal=document.getElementById('dash-modal');
  if(dashModal){ dashModal.remove(); document.querySelectorAll('.stat-card,.kpi-cell').forEach(function(c){ c.classList.remove('active-card'); }); return; }
  if(document.getElementById('hist-form-popup')){ closeHistForm(); return; }
  if(document.getElementById('ym-picker')){ document.getElementById('ym-picker').remove(); return; }
  var tsModal=document.getElementById('type-select-modal');
  if(tsModal&&tsModal.classList.contains('open')){ closeTypeSelect(); return; }
  var calPopup=document.getElementById('cal-popup');
  if(calPopup&&calPopup.classList.contains('open')){ calPopup.classList.remove('open'); return; }
  if(document.getElementById('modal-overlay').classList.contains('open')){ closeModal(); return; }
  if(document.getElementById('sup-modal').classList.contains('open')){ closeSupportModal(); return; }
  
  if(document.getElementById('personal-modal').classList.contains('open')){ closePersonalModal(); return; }
  if(document.getElementById('team-modal').classList.contains('open')){ closeTeamModal(); return; }
  var sm=document.getElementById('staff-modal'); if(sm&&sm.classList.contains('open')){ closeStaffModal(); return; }
  if(state.modal){ history.back(); return; }
  applyState(state);
});
// 다른 화면으로 옮기면 검색어 지우기 (상세 보고 목록으로 돌아올 땐 유지)
var lastListPage='';
function clearSearches(){
  ['support-biz-search','biz-search','admin-search'].forEach(function(id){ var e=document.getElementById(id); if(e) e.value=''; });
  var sc=document.getElementById('support-search-count'); if(sc) sc.style.display='none';
  if(window.renderSupportSearch) try{ renderSupportSearch(''); }catch(e){}
}
function applyState(state) {
  if(state.screen==='home'){ if(lastListPage) clearSearches(); lastListPage=''; }
  else if(state.screen==='page'){ if(state.page!==lastListPage) clearSearches(); lastListPage=state.page; }
  document.getElementById('home-screen').style.display='none';
  document.getElementById('app').style.display='none';
  document.getElementById('detail-screen').style.display='none';
   if(mapInstance&&state.screen!=='page'){ mapInstance.remove(); mapInstance=null; }
  if(state.screen!=='page') destroyRegionMap();
  var tabBar=document.getElementById('bottom-tab-bar');
  if(state.screen==='home'){
    document.getElementById('home-screen').style.display='flex'; currentPage='';
    if(tabBar) tabBar.style.display='none';
  } else if(state.screen==='page'){
    document.getElementById('app').style.display='flex'; currentPage=state.page;
    var titles={dashboard:'대시보드',support:'운영지원',businesses:teamLabel()+' 사업장 현황',admin:'관리'};
    document.getElementById('page-title').textContent=titles[state.page]||'';
    var actions=document.getElementById('top-actions'); actions.innerHTML='';
        if(state.page==='admin') actions.innerHTML='<button class="btn primary" onclick="openAddModal()"><i class="ti ti-plus"></i> 추가</button>'+(isAdmin()?'<button class="btn" onclick="toggleAdminMore(this)" aria-label="더보기"><i class="ti ti-dots"></i> 더보기</button>':'');
    // 계약 수정 권한만 있으면 '사업장 계약' 탭만
    ['staff','home','recover'].forEach(function(t){ var b=document.querySelector('#admin-tabs [data-t="'+t+'"]'); if(b) b.style.display=isAdmin()?'':'none'; });
    ['dashboard','support','businesses','admin'].forEach(function(p){
      var el=document.getElementById('page-'+p); if(el) el.style.display=p===state.page?'block':'none';
    });
    if(state.page==='admin'&&!canEditContracts()){ showToast('계약 수정 권한이 없어요.'); history.replaceState({screen:'home'},'',''); applyState({screen:'home'}); return; }
    var pageEl=document.getElementById('page-'+state.page);
    if(pageEl){ pageEl.classList.remove('page-anim'); void pageEl.offsetWidth; pageEl.classList.add('page-anim'); }
    renderPage(state.page);
    if(tabBar){ tabBar.style.display='flex'; }
    ['dashboard','support','businesses','admin'].forEach(function(p){
      var tab=document.getElementById('tab-'+p);
      if(!tab) return;
      var icon=tab.querySelector('i');
      var label=tab.querySelector('span');
      var active=p===state.page;
      if(icon) icon.style.color=active?'#185FA5':'#aaa';
      if(label) label.style.color=active?'#185FA5':'#aaa';
      tab.style.background=active?'#E6F1FB':'';
    });
  } else if(state.screen==='detail'){
    if(tabBar) tabBar.style.display='none';
    var detailEl=document.getElementById('detail-screen');
    detailEl.style.display='flex';
    detailEl.classList.remove('detail-anim'); void detailEl.offsetWidth; detailEl.classList.add('detail-anim');
    window.detailId=state.id;
    var c=contracts.find(function(x){ return x.id===state.id; });
    if(c) renderDetail(c);
  }
}
window.goHome=function(){ var s={screen:'home'}; history.pushState(s,'',''); applyState(s); };
window._goHome=window.goHome;
// 무거운 외부 기능은 필요할 때 한 번만 불러옴 (엑셀, 지도)
var _loaded={};
window.loadScriptOnce=function(src){
  if(!_loaded[src]) _loaded[src]=new Promise(function(res,rej){ var sc=document.createElement('script'); sc.src=src; sc.onload=res; sc.onerror=function(){ delete _loaded[src]; rej(new Error('load fail')); }; document.head.appendChild(sc); });
  return _loaded[src];
};
function loadLeaflet(){
  if(!document.getElementById('leaflet-css')){ var l=document.createElement('link'); l.id='leaflet-css'; l.rel='stylesheet'; l.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l); }
  return loadScriptOnce('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js');
}
// 관리자 화면 상단 '더보기' 메뉴 (가끔 쓰는 기능 모음)
window.toggleAdminMore=function(btn){
  var m=document.getElementById('admin-more-menu'); if(m){ m.remove(); return; }
  m=document.createElement('div'); m.id='admin-more-menu'; m.className='more-menu';
  m.innerHTML='<button onclick="exportExcel()"><i class="ti ti-download"></i> 엑셀 내보내기</button>'+
    '<button onclick="downloadBackup()"><i class="ti ti-database-export"></i> 백업 받기</button>'+
    '<div class="more-sep"></div>'+
    '<button onclick="syncContractsFromHistory()"><i class="ti ti-refresh"></i> 이력으로 계약 동기화</button>'+
    '<button onclick="recalcCoords()"><i class="ti ti-map-pin"></i> 좌표 다시 계산</button>';
  document.body.appendChild(m);
  var r=btn.getBoundingClientRect();
  m.style.top=(r.bottom+6)+'px'; m.style.right=Math.max(8,window.innerWidth-r.right)+'px';
  setTimeout(function(){ document.addEventListener('click',function(){ var x=document.getElementById('admin-more-menu'); if(x) x.remove(); },{once:true}); },0);
};
window.goPage=function(page){ var s={screen:'page',page:page}; history.pushState(s,'',''); applyState(s); };
window._goPage=window.goPage;
window.goDetail=function(id){ if(!id||id==='undefined') return; var s={screen:'detail',id:id}; history.pushState(s,'',''); applyState(s); };
window.goDetailByName=function(name){ var c=contracts.find(function(x){ return x.name===name; }); if(c) goDetail(c.id); };
window.goBackFromDetail=function(){ history.back(); };
function renderPage(page) {
  paintCalTeamSw(); paintTeamSw();
  if(page==='dashboard') renderDashboard();
  if(page==='support'){ renderCalendar(); initSS(); }
  if(page==='businesses') renderBizTab();
  if(page==='admin') renderAdmin();
}




// ── 대시보드 ──────────────────────────


// ── 사업장 상세 ──────────────────────────
function renderDetail(c) {
  var s=calcStatus(c),d=dDiff(c.endDate),col=s==='urgent'?'#A32D2D':s==='auto'?'#185FA5':s==='near'?'#854F0B':'#3B6D11';
  document.getElementById('detail-title').textContent=c.name;
  var contactHtml='';
  function fmtPhone(p){ return p?'<a href="tel:'+p.replace(/[^0-9]/g,'')+'" style="color:inherit;text-decoration:none;">'+phoneFmt(p)+'</a>':''; }
  function dotJoin(arr){ return arr.filter(function(x){ return x; }).join(' · '); }
  if(c.contacts&&c.contacts.length) contactHtml=c.contacts.map(function(ct){ return '<div>'+(dotJoin([escHtml(ct.name||''),fmtPhone(ct.phone),fmtPhone(ct.tel),ct.email?'<a href="mailto:'+escHtml(ct.email)+'" style="color:#185FA5;">'+escHtml(ct.email)+'</a>':''])||'-')+'</div>'; }).join('');
  else contactHtml=dotJoin([c.contactName||'',fmtPhone(c.contactPhone),fmtPhone(c.tel)])||'-';
  var h=historyData.find(function(x){ return x.contractId===c.id; });
  var histHtml=h&&h.records&&h.records.length?h.records.map(function(r,i){
    var isCurrent=i===h.records.length-1,label=i===0?'최초':i+'차';
    if(isCurrent) label=r.addType==='terminate'?'해지':'현재';
    return '<div class="hist-record"><span class="hist-round">'+label+'</span>'+
      '<span class="hist-dates">'+(r.addType==='terminate'?'해지일: '+(r.endDate?fmtDate(r.endDate):'-'):(r.startDate?fmtDate(r.startDate):'-')+' ~ '+(r.endDate?fmtDate(r.endDate):'-'))+'</span>'+
      '<span class="hist-price">'+(r.addType==='terminate'?'':priceHistLabel(r))+'</span></div>'+
      (r.note?'<div style="font-size:11px;color:#888;padding:2px 0 6px 8px;white-space:pre-line;">'+r.note+'</div>':'');
  }).join(''):'<div style="color:#aaa;font-size:13px;padding:12px 0;">히스토리 없음</div>';
  ensureOldBiz(c,function(){ if(window.detailId===c.id) renderDetail(contracts.find(function(x){ return x.id===c.id; })||c); });
  var bizSups=supports.filter(function(sp){ return sp.bizName===c.name&&(!sp.type||sp.type==='support'); }).sort(function(a,b){ return (b.date||'').localeCompare(a.date||''); });
  var supHtml=bizSups.length?bizSups.map(function(sp){
    var staffStr=sp.staffNames&&sp.staffNames.length?sp.staffNames.join(', '):(sp.staffName||'');
    var dateStr=sp.date?fmtDate(sp.date):'';
    if(sp.dateEnd&&sp.dateEnd!==sp.date) dateStr+=(' ~ '+fmtDate(sp.dateEnd));
    return '<div class="sup-hist-row">'+
      '<span class="badge-cat">'+(sp.category||'')+'</span>'+
      '<span style="font-size:12px;color:#666;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+dateStr+(staffStr?' · '+staffStr:'')+'</span>'+
      '<span style="font-size:12px;color:#555;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:80px;">'+(sp.content||'')+'</span>'+
      (canEditSupport(sp)?'<div style="display:flex;gap:4px;flex-shrink:0;">'+
        '<button class="ibtn" onclick="editSupport(\''+sp.id+'\')" aria-label="수정"><i class="ti ti-edit"></i></button>'+
        '<button class="ibtn del" onclick="delSupportFromDetail(\''+sp.id+'\',\''+c.id+'\')" aria-label="삭제"><i class="ti ti-trash"></i></button>'+
      '</div>':'')+
    '</div>';
  }).join(''):'<div style="color:#aaa;font-size:13px;padding:12px 0;">지원 이력 없음</div>';
  document.getElementById('detail-body').innerHTML=
    '<div class="detail-section">'+
    '<div class="detail-row"><span class="detail-label">계약 상태</span><div class="detail-val" style="display:flex;align-items:center;gap:8px;">'+(isTerminatePending(c)?'<span class="badge urgent">해지 예정</span><span style="color:#A32D2D;font-weight:500;">'+fmtDate(c.endDate)+' 해지</span>':c.terminated?'<span class="badge urgent">해지</span>':!c.endDate?statusBadge(c):'<span class="badge '+s+'">'+STATUS_META[s].label+'</span><span style="color:'+col+';font-weight:500;">'+dDayLabel(d)+'</span>')+'</div></div>'+
    (getTeam()==='cs'?'<div class="detail-row"><span class="detail-label">구분</span><span class="detail-val">'+(CAT_LABEL[c.cat]||'산업체')+'</span></div>':'')+
    '<div class="detail-row"><span class="detail-label">소재지</span><span class="detail-val">'+(c.addr||'-')+'</span></div>'+
    '<div class="detail-row"><span class="detail-label">담당자</span><span class="detail-val">'+contactHtml+'</span></div>'+
    (getTeam()==='cs'?'':'<div class="detail-row"><span class="detail-label">담당영양사</span><span class="detail-val">'+(c.nutritionists&&c.nutritionists.length?c.nutritionists.map(function(nt){ return dotJoin([nt.name||'',fmtPhone(nt.phone)])||'-'; }).join('<br>'):'-')+'</span></div>')+
    (getTeam()==='cs'?'<div class="detail-row"><span class="detail-label">담당 직원</span><span class="detail-val">'+(c.resp||'-')+'</span></div>'
      :'<div class="detail-row"><span class="detail-label">팀/책임</span><span class="detail-val">'+(c.team?c.team+'팀':'-')+' / '+(c.resp||'-')+'</span></div>')+
    '</div>'+
    '<div class="detail-section"><div class="detail-section-title">계약 정보</div>'+
    '<div class="detail-row"><span class="detail-label">계약기간</span><span class="detail-val">'+fmtDate(c.startDate)+' ~ '+fmtDate(c.endDate)+'</span></div>'+
    '<div class="detail-row"><span class="detail-label">계약단가</span><span class="detail-val">'+priceLabel(c)+'</span></div>'+
    '<div class="detail-row"><span class="detail-label">식수</span><span class="detail-val">'+mealCountText(c)+'</span></div>'+
    '<div class="detail-row"><span class="detail-label">운영끼니</span><span class="detail-val" style="white-space:pre-line;">'+mealsDisplay(c.meals)+'</span></div>'+
    '<div class="detail-row"><span class="detail-label">특이사항</span><span class="detail-val">'+(c.note||'-')+'</span></div>'+
    '</div>'+
    '<div class="detail-section"><div class="detail-section-title">계약 히스토리</div>'+histHtml+'</div>'+
        '<div class="detail-section"><div class="detail-section-title">운영지원 이력</div>'+supHtml+'</div>'+'<div id="detail-logs" data-cid="'+c.id+'"></div>';
  paintDetailLogs(c);
}

// ── 달력 ──────────────────────────
window.monthStaffFilter=[];
window.toggleStaffFilter=function(){
  var dd=document.getElementById('staff-filter-dd');
  if(dd.style.display==='none'){ renderStaffFilterDD(); dd.style.display='block'; }
  else dd.style.display='none';
};
function renderStaffFilterDD(){
  var dd=document.getElementById('staff-filter-dd');
  var html='<div onclick="clearStaffFilter()" style="font-size:12px;padding:8px 12px;border-radius:6px;cursor:pointer;color:'+(window.monthStaffFilter.length===0?'#185FA5;font-weight:600':'#555')+';">전체 보기</div>';
  html+='<div style="height:.5px;background:#e8e8e4;margin:4px 8px;"></div>';
  STAFF_ORDER.forEach(function(name){
    var checked=window.monthStaffFilter.indexOf(name)!==-1;
    html+='<div onclick="toggleStaffInFilter(\''+name+'\')" style="font-size:12px;padding:8px 12px;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:8px;'+(checked?'background:#E6F1FB;color:#185FA5;font-weight:600;':'color:#555;')+'">'+
      '<span style="width:15px;height:15px;border-radius:4px;flex-shrink:0;display:flex;align-items:center;justify-content:center;'+(checked?'background:#185FA5;':'border:.5px solid #ccc;')+'">'+(checked?'<i class="ti ti-check" style="font-size:11px;color:#fff;"></i>':'')+'</span>'+name+'</div>';
  });
  dd.innerHTML=html;
}
window.toggleStaffInFilter=function(name){
  var i=window.monthStaffFilter.indexOf(name);
  if(i===-1) window.monthStaffFilter.push(name);
  else window.monthStaffFilter.splice(i,1);
  renderStaffFilterDD();
  updateStaffFilterLabel();
  renderCalendar();
};
window.clearStaffFilter=function(){
  window.monthStaffFilter=[];
  renderStaffFilterDD();
  updateStaffFilterLabel();
  renderCalendar();
};
function updateStaffFilterLabel(){
  var el=document.getElementById('staff-filter-label');
  var f=window.monthStaffFilter;
  if(!el) return;
  el.textContent=f.length===0?'전체':f.length===1?f[0].split(' ')[0]:f[0].split(' ')[0]+' 외'+(f.length-1);
}
window.setCalView=function(view){
  calView=view;
  document.getElementById('view-month-btn').classList.toggle('active-filter',view==='month');
  document.getElementById('view-week-btn').classList.toggle('active-filter',view==='week');
  var mb=document.getElementById('month-mode-btns');
  if(mb) mb.style.display=(view==='month'&&!calOther)?'flex':'none';
  
  renderCalendar();
};

window.changeMonth=function(dir){
  if(calView==='week'){
    if(dir===0){ weekOffset=0; }
    else weekOffset+=dir;
    renderCalendar();
    return;
  }
  if(dir===0){calYear=new Date().getFullYear();calMonth=new Date().getMonth();}
  else{calMonth+=dir;if(calMonth>11){calMonth=0;calYear++;}if(calMonth<0){calMonth=11;calYear--;}}
  renderCalendar();
};
// ── 운영지원: 상대 팀 달력 보기 (보기만) ──
var calOther=false, otherSup=[], otherUnsub=null;
function calList(){ return calOther?otherSup:supports.concat(bonbuSup); }
function otherStaffOrder(){
  // 상대 팀 직원 줄: 직원관리 순서대로 (CS 달력은 소속 운영팀(CS), FS 달력은 나머지 소속)
  var wantCs=getTeam()!=='cs', out=[];
  (window.STAFF_ALL||[]).forEach(function(s){
    if(s.active===false) return;
    if((s.group||'')==='운영본부') return hasCs(s)||hasAppAccess(s,'fs');   // 운영본부는 FS·CS 둘 다
  var isCs=(s.group||'')==='CS';
    if(isCs!==wantCs||!(hasCs(s)||hasAppAccess(s,'fs'))||(!wantCs&&!hasAppAccess(s,'fs'))) return;
    out.push(s.title?s.name+' '+s.title:s.name);
  });
  otherSup.forEach(function(s){ if(s.type==='team') return;   // 명단에 없는 이름이 일정에 있으면 뒤에
    (s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[])).forEach(function(n){ if(n&&!out.some(function(o){ return o.indexOf(n)===0; })) out.push(n); }); });
  return out;
}
// 직원 명단은 하나: 소속 '운영팀 (CS)'은 CS 화면에, 나머지는 FS 화면에 (CS를 열기 전에는 모두 FS)
var lastStaff=null;
// 달력 줄·담당자 선택: FS 화면엔 FS 권한, CS 화면엔 CS 권한이 있는 직원
window.STAFF_TEAM_FILTER=function(s){
  if((s.group||'')==='운영본부') return hasCs(s)||hasAppAccess(s,'fs');   // 운영본부는 FS·CS 둘 다
  var isCs=(s.group||'')==='CS';   // 달력 줄은 소속으로: 운영팀(CS)은 CS 달력, 나머지는 FS 달력 (차량만 쓰는 사람 제외)
  var main=hasCs(s)||hasAppAccess(s,'fs');   // 사업장 관리 권한
  return main&&(getTeam()==='cs'?isCs:!isCs);
};
function reapplyStaff(){
  if(!lastStaff) return;
  applyStaff(lastStaff.length?lastStaff:DEFAULT_STAFF);
  var modalOpen=document.getElementById('modal-overlay').classList.contains('open');
  if(currentPage&&!modalOpen) renderPage(currentPage);
}
function canSeeOtherCal(){ return false; }   // 이제 위쪽 FS/CS 전환으로 대신함
function paintCalTeamSw(){
  var sw=document.getElementById('cal-team-sw'); if(!sw) return;
  var on=currentPage==='support'&&canSeeOtherCal();
  sw.style.display=on?'inline-flex':'none';
  if(!on&&calOther){ calOther=false; applyCalOther(); }
  var shown=calOther?(getTeam()==='cs'?'fs':'cs'):getTeam();
  sw.querySelectorAll('.btn').forEach(function(b){ b.classList.toggle('active-filter',b.dataset.t===shown); });
}
function applyCalOther(){
  var row=document.querySelector('#cal-toolbar-wrap > div'); if(row) row.style.display=calOther?'none':'flex';
  var st=document.getElementById('sup-stat-card'); if(st) st.style.display=calOther?'none':'';
  var mm=document.getElementById('month-mode-btns'); if(mm) mm.style.display=(!calOther&&calView==='month')?'flex':'none';
}
window.setCalTeam=function(t){
  var want=t!==getTeam();
  if(want===calOther) return;
  calOther=want;
  if(calOther&&!otherUnsub){
    var col=(getTeam()==='cs'?'':'cs_')+'supports';
    otherUnsub=onSnapshot(collection(db,col),function(snap){
      otherSup=snap.docs.map(function(d){ return Object.assign({id:d.id,_other:true},sanitize(d.data())); });
      if(currentPage==='support'&&calOther) renderCalendar();
    },function(e){ console.warn('상대 팀 일정',e.code); showToast('상대 팀 일정을 불러오지 못했어요.'); });
  }
  applyCalOther(); paintCalTeamSw(); renderCalendar();
};
function filterSupports(){
  if(calOther) return otherSup;
  var all=supports.concat(bonbuSup);
  if(!staffFilter) return all;
  return all.filter(function(s){
    if(s.type==='team') return true;
    var names=s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]);
    return names.some(function(n){ return n&&n.includes(staffFilter.split(' ')[0]); });
  });
}


function renderCalendar(){
  var el=document.getElementById('cal-title');
  if(calView==='week'){
    var today2=new Date();
    var dow2=today2.getDay();
    var diff2=dow2===0?-6:1-dow2;
    var base=new Date(today2.getFullYear(),today2.getMonth(),today2.getDate()+diff2+(weekOffset*7));
    var end=new Date(base.getFullYear(),base.getMonth(),base.getDate()+6);
    var baseM=base.getMonth()+1,endM=end.getMonth()+1;
    var p2=function(n){ return String(n).padStart(2,'0'); };
    ensureOldRange(localDateStr(base),localDateStr(new Date(end.getFullYear(),end.getMonth(),end.getDate()+1)),renderCalendar);
    if(el) el.textContent=window.innerWidth<=600?p2(baseM)+'.'+p2(base.getDate())+' ~ '+p2(endM)+'.'+p2(end.getDate()):p2(baseM)+'월 '+p2(base.getDate())+'일 ~ '+p2(endM)+'월 '+p2(end.getDate())+'일';
    renderWeekView();
    return;
  }
  ensureOldRange(localDateStr(new Date(calYear,calMonth,-6)),localDateStr(new Date(calYear,calMonth+1,8)),renderCalendar);
  if(el) el.textContent=calYear+'년 '+(calMonth+1)+'월';
  renderMonthView();
}
function renderDots(items){
  var teamItems=items.filter(function(s){ return s.type==='team'; });
  var others=items.filter(function(s){ return s.type!=='team'; });
  var html=teamItems.slice(0,1).map(function(s){
    return '<div class="cal-event" style="background:#FFECEC;color:#A32D2D;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📢 '+s.bizName+'</div>';
  }).join('');
  if(!others.length) return html;
  var dots=others.slice(0,5).map(function(s){
    var staffStr=s.staffNames&&s.staffNames.length?s.staffNames[0]:(s.staffName||'');
    var col=getStaffBorderColor(staffStr);
    return '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:'+col+';margin:1px;"></span>';
  }).join('');
  var more=others.length>5?'<span style="font-size:9px;color:#888;margin-left:2px;">+'+(others.length-5)+'</span>':'';
  html+='<div style="display:flex;align-items:center;flex-wrap:wrap;margin-top:3px;">'+dots+more+'</div>';
  return html;
}
function renderMonthView(){
  var filtered=filterSupports(),dayMap={};
    if(window.monthStaffFilter&&window.monthStaffFilter.length){
    filtered=filtered.filter(function(s){
      if(s.type==='team') return true;
      var names=s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]);
      return names.some(function(n){
        return window.monthStaffFilter.some(function(f){ return n===f||n.split(' ')[0]===f.split(' ')[0]; });
      });
    });
  }
  filtered.forEach(function(s){
    if(!s.date) return;
    var start=s.date.slice(0,10),end=s.dateEnd?s.dateEnd.slice(0,10):start;
    var cur=new Date(start),endD=new Date(end);
    while(cur<=endD){
      var k=localDateStr(cur);
      if(!dayMap[k]) dayMap[k]=[];
      dayMap[k].push(s);
      cur.setDate(cur.getDate()+1);
    }
  });
  var firstDay=new Date(calYear,calMonth,1).getDay(),lastDate=new Date(calYear,calMonth+1,0).getDate();
  var today=localDateStr();
  var html='<div class="cal-grid" style="min-width:900px;width:100%;">';
  ['일','월','화','수','목','금','토'].forEach(function(d,i){ html+='<div class="cal-header" style="'+(i===0?'color:#C0392B;font-weight:700;':i===6?'color:#1A5276;font-weight:700;':'')+'">'+d+'</div>'; });
  for(var i=0;i<firstDay;i++) html+='<div class="cal-day empty"></div>';
  for(var d=1;d<=lastDate;d++){
    var key=calYear+'-'+String(calMonth+1).padStart(2,'0')+'-'+String(d).padStart(2,'0');
    var items=dayMap[key]||[],isToday=key===today;
    var seen={},uniqueItems=[];
    items.forEach(function(s){ if(!seen[s.id]){seen[s.id]=true;uniqueItems.push(s);} });
    var mealOrder=['조식','오전','중식','오후','석식','야식'];
    uniqueItems.sort(function(a,b){
      var am=a.meals&&a.meals.length?mealOrder.indexOf(a.meals[0]):-1;
      var bm=b.meals&&b.meals.length?mealOrder.indexOf(b.meals[0]):-1;
      if(am===-1) am=99; if(bm===-1) bm=99;
      return am-bm;
    });
    var holiday=getHoliday(key);
    var dayOfWeek=new Date(key).getDay();
    var dayColor=dayOfWeek===0?'color:#C0392B;':dayOfWeek===6?'color:#1A5276;':'';
   html+='<div class="cal-day'+(isToday?' today':'')+(holiday?' holiday':'')+'" onclick="openCalPopup(\''+key+'\')">'+
      '<div class="cal-num" style="'+dayColor+'">'+d+'</div>'+(holiday?'<div style="font-size:8px;color:#E24B4A;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 2px;margin-top:-2px;">'+holiday+'</div>':'')+
                  (uniqueItems.slice(0,3).map(function(s){
        var isPersonal=s.type==='personal',isTeam=s.type==='team';
        var staffStr=s.staffNames&&s.staffNames.length?s.staffNames[0]:(s.staffName||'');
                var _sn=s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]);
        var allStaff=_sn.length===0?'':_sn.length===1?_sn[0].split(' ')[0]:_sn[0].split(' ')[0]+' 외'+(_sn.length-1);
        var cls=isTeam?'':isPersonal?'':getStaffColor(staffStr);
        var ptColors={'연차':'#A32D2D','반차(오전)':'#A32D2D','반차(오후)':'#A32D2D','외근':'#185FA5','교육':'#6B2FA0','기타':'#666'};
        var evStyle=isTeam?'background:#FFECEC;color:#A32D2D;font-weight:700;':isPersonal?'background:transparent;color:'+(ptColors[s.personalType]||'#666')+';font-weight:600;':'';
        var catLabel=s.category==='이벤트'?'이벤트':s.category?s.category.slice(0,2):'';
        var mainName=isTeam?'📢 '+s.bizName:isPersonal?s.bizName+(allStaff?'/'+allStaff:''):(allStaff?allStaff+' ':'')+s.bizName;
        return '<div class="cal-event '+(cls||'')+'" style="'+evStyle+';display:flex;align-items:center;justify-content:space-between;gap:2px;">'+
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">'+mainName+'</span>'+
          (!isTeam&&!isPersonal&&catLabel?'<span style="font-size:8px;color:#aaa;flex-shrink:0;white-space:nowrap;">'+catLabel+'</span>':'')+
        '</div>';
                 }).join(''))+
      (uniqueItems.length>3?'<div class="cal-more">+'+(uniqueItems.length-3)+'건</div>':'')+
      '</div>';
  }
  html+='</div>';
  var calEl=document.getElementById('calendar'); if(calEl) calEl.innerHTML=html;
  // 자동 스크롤 제거
}
function renderWeekView(){
  var today=new Date(),startOfWeek=new Date(today);
  var dow=today.getDay();
  var diff=dow===0?-6:1-dow;
  startOfWeek.setDate(today.getDate()+diff+(weekOffset*7));
  var days=[];
  for(var i=0;i<7;i++){
    var d=new Date(startOfWeek.getFullYear(),startOfWeek.getMonth(),startOfWeek.getDate()+i);
    days.push(d);
  }
  var todayStr=localDateStr(today);
  var filtered=filterSupports();
  var staffOrder=calOther?otherStaffOrder():STAFF_ORDER;
  var dayLabels=['월','화','수','목','금','토','일'];

  // 팀 공지 행
  var html='<div class="week-grid" style="min-width:900px;width:100%;">';
  // 헤더 행
  html+='<div class="week-header"></div>';
  days.forEach(function(d,i){
    var dStr=localDateStr(d),isToday=dStr===todayStr;
    var hday=getHoliday(dStr);
    var wdColor=i===5?'color:#1A5276;':i===6?'color:#C0392B;':'';
    html+='<div class="week-header'+(isToday?' today-col':'')+(hday?' holiday':'')+'" style="'+(hday?'color:#E24B4A;':wdColor)+'">' +dayLabels[i]+'<br><div style="display:flex;align-items:center;justify-content:center;gap:3px;"><span class="wk-num" style="font-weight:600;">'+d.getDate()+'</span>'+(hday?'<span style="font-size:8px;font-weight:400;color:#E24B4A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:36px;">'+hday+'</span>':'')+' </div></div>';
  });

  // 팀공지 행
  html+='<div class="week-staff-label" style="background:#FFF9E6;"><span style="font-size:10px;font-weight:700;color:#854F0B;">📢 팀공지</span></div>';
  days.forEach(function(d){
    var dStr=localDateStr(d),isToday=dStr===todayStr;
    var teamItems=filtered.filter(function(s){
      if(s.type!=='team'||!s.date) return false;
      var start=s.date.slice(0,10),end=s.dateEnd?s.dateEnd.slice(0,10):start;
      return dStr>=start&&dStr<=end;
    });
    html+='<div class="week-cell'+(isToday?' today-col':'')+'" style="background:'+(isToday?'#fffdf0':'#FFFDF5')+';"'+((calOther||viewOnly())?'':' onclick="openTypeSelectWithStaff(\''+dStr+'\',\'\')"')+'>'+
      teamItems.map(function(s){
        return '<div class="week-event" onclick="event.stopPropagation();openCalPopupSingle(\''+s.id+'\')" style="cursor:pointer;background:#FFECEC;color:#A32D2D;font-weight:700;font-size:11px;display:flex;align-items:center;gap:2px;">'+
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">'+s.bizName+'</span>'+
        '</div>';
      }).join('')+'</div>';
  });

  // 담당자 행
  staffOrder.forEach(function(staff){
    var staffBg=getStaffBg(staff);
    
   html+='<div class="week-staff-label"><span style="font-size:10px;font-weight:600;color:#555;padding:2px 8px;background:'+staffBg+';border-radius:4px;display:inline-block;">'+staff.split(' ')[0]+'</span></div>';
    days.forEach(function(d){
      var dStr=localDateStr(d),isToday=dStr===todayStr;
      var items=filtered.filter(function(s){
        if(s.type==='team') return false;
        if(!s.date) return false;
        var start=s.date.slice(0,10),end=s.dateEnd?s.dateEnd.slice(0,10):start;
        if(dStr<start||dStr>end) return false;
        var names=s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]);
        return names.some(function(n){ return n&&n.includes(staff.split(' ')[0]); });
      });
      var mealOrder=['조식','오전','중식','오후','석식','야식'];
      items.sort(function(a,b){
        var am=a.meals&&a.meals.length?mealOrder.indexOf(a.meals[0]):-1;
        var bm=b.meals&&b.meals.length?mealOrder.indexOf(b.meals[0]):-1;
        if(am===-1) am=99; if(bm===-1) bm=99;
        return am-bm;
      });
      // 연차/반차면 셀 배경색 변경
      var cellBg='';
      var dow=new Date(dStr).getDay();
      if(isToday){
        cellBg='background:#fafff8;';
      } else if(dow===6){
        cellBg='background:#F2F7FD;';
      } else if(getHoliday(dStr)||dow===0){
        cellBg='background:#FDF2F2;';
      }
      html+='<div class="week-cell'+(isToday?' today-col':'')+'" style="'+cellBg+'"'+((calOther||viewOnly())?'':' onclick="openTypeSelectWithStaff(\''+dStr+'\',\''+staff+'\')"')+'>'+
        items.map(function(s){
          var isPersonal=s.type==='personal';
          var borderColor=getStaffBorderColor(staff);
          
          var evStyle='',label='';
          if(isPersonal){
            var ptColors={'연차':'#A32D2D','반차(오전)':'#A32D2D','반차(오후)':'#A32D2D','외근':'#185FA5','교육':'#6B2FA0','기타':'#666'};
            var ptCol=ptColors[s.personalType]||'#666';
            evStyle='background:transparent;color:'+ptCol+';font-weight:600;';
            var isLeaveType=s.personalType==='연차'||s.personalType==='반차(오전)'||s.personalType==='반차(오후)';
            label=isLeaveType?s.bizName:'개인일정: '+(s.personalType||'기타');
          } else {
            evStyle='background:'+getStaffBg(staff)+';color:#1a1a18;border-left:3px solid '+borderColor+';font-weight:600;';
            label=s.bizName;
          }
          return '<div class="week-event" onclick="event.stopPropagation();openCalPopupSingle(\''+s.id+'\')" style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:2px;'+evStyle+'">'+
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">'+label+'</span>'+
            (s.category&&!isPersonal?'<span style="font-size:8px;color:#aaa;flex-shrink:0;white-space:nowrap;">'+(s.category==='이벤트'?'이벤트':s.category.slice(0,2))+'</span>':'')+
          '</div>';
        }).join('')+'</div>';
    });
  });
  html+='</div>';
  var calEl=document.getElementById('calendar'); if(calEl) calEl.innerHTML=html;
  // 오늘 열 맨 아래 칸에 테두리 마무리
  if(calEl){ var tcs=calEl.querySelectorAll('.week-cell.today-col'); if(tcs.length) tcs[tcs.length-1].classList.add('today-last'); }
  // 모바일: 오늘 열로 자동 스크롤
  if(weekOffset===0&&calEl){
    setTimeout(function(){
      var scroller=calEl.parentElement;
      if(!scroller||scroller.scrollWidth<=scroller.clientWidth) return;
     var todayHeader=calEl.querySelector('.week-header.today-col');
      if(todayHeader){
        var colW=todayHeader.offsetWidth;
        var left=todayHeader.offsetLeft-92-Math.round(colW/2);
        scroller.scrollTo({left:Math.max(0,left),behavior:'smooth'});
      }
    },100);
  }
}

// ── 팝업 공통 헬퍼 ──────────────────────────
function getOrCreatePopup(){
  var popup=document.getElementById('cal-popup');
  if(!popup){
    popup=document.createElement('div'); popup.className='cal-popup'; popup.id='cal-popup';
    popup.innerHTML='<div class="cal-popup-inner"><div class="cal-popup-header"><h4 id="cal-popup-title"></h4><button class="btn sm" onclick="closeCalPopup()"><i class="ti ti-x"></i></button></div><div class="cal-popup-body" id="cal-popup-body"></div></div>';
    popup.addEventListener('click',function(e){ if(e.target===popup) closeCalPopup(); });
    document.body.appendChild(popup);
  }
  return popup;
}
function supItemHtml(s,dateKey){
  var staffStr=s.staffNames&&s.staffNames.length?s.staffNames.join(', '):(s.staffName||'');
  var mealStr=s.meals&&s.meals.length?s.meals.join('/'):'';
  var dateStr=s.date?fmtDate(s.date):'';
  if(s.dateEnd&&s.dateEnd!==s.date) dateStr+=(' ~ '+fmtDate(s.dateEnd));
  var ro=!!s._other||(!!s._x&&!(isAdmin()||isBonbuUser()))||viewOnly();   // 상대 팀 일정·다른 팀에서 잡힌 운영본부 일정: 보기만
  var c=ro?null:contracts.find(function(x){ return x.name===s.bizName; });
  var cid=(c&&(!s.type||s.type==='support'))?c.id:'';
  var isPersonal=s.type==='personal',isTeam=s.type==='team';
  return '<div class="cal-sup-item">'+
    '<div style="min-width:0;flex:1;">'+
      '<div style="font-weight:600;font-size:14px;margin-bottom:6px;'+(cid?'color:#185FA5;cursor:pointer;':isTeam?'color:#854F0B;':'')+'" '+(cid?'onclick="goDetailByName(\''+s.bizName.replace(/'/g,"\\'")+'\')"':'')+'>'+
        (isTeam?'📢 ':isPersonal?'👤 ':'')+s.bizName+
      '</div>'+
      '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">'+
        (staffStr?'<span class="badge-cat '+(getStaffColor(staffStr)||'')+'">'+staffStr+'</span>':'')+
        '<span class="badge-cat">'+(s.category||'')+'</span>'+
        (mealStr?'<span class="badge-cat">'+mealStr+'</span>':'')+
      '</div>'+
      '<div style="font-size:12px;color:#888;margin-bottom:4px;">📅 '+dateStr+'</div>'+
      (s.content?'<div style="font-size:12px;color:#555;background:#f5f5f3;padding:6px 8px;border-radius:6px;">'+s.content+'</div>':'')+
    '</div>'+
    (ro?'':'<div style="display:flex;gap:4px;flex-shrink:0;">'+
     (isPersonal?'<button class="btn sm" onclick="editPersonal(\''+s.id+'\')"><i class="ti ti-edit"></i></button>':'')+
      (isTeam?'<button class="btn sm" onclick="editTeam(\''+s.id+'\')"><i class="ti ti-edit"></i></button>':'')+
      (!isTeam&&!isPersonal?'<button class="btn sm" onclick="closeCalPopup();editSupport(\''+s.id+'\')"><i class="ti ti-edit"></i></button>':'')+
      '<button class="btn sm danger" onclick="delSupportFromPopup(\''+s.id+'\')"><i class="ti ti-trash"></i></button>'+
    '</div>')+'</div>';
}

window.openCalPopup=function(dateKey){
  
  var items=[],ids={};
  calList().forEach(function(s){
    if(!s.date||ids[s.id]) return;
    var start=s.date.slice(0,10),end=(s.dateEnd&&s.dateEnd.trim())?s.dateEnd.slice(0,10):start;
    if(dateKey>=start&&dateKey<=end){ ids[s.id]=true; items.push(s); }
  });
  if(!items.length){
    if(calOther||viewOnly()) return;
    pushModalState();
    openTypeSelect(dateKey);
    return;
  }
  var popup=getOrCreatePopup();
  document.getElementById('cal-popup-title').textContent=dateKey+' 일정 ('+items.length+'건)';
  document.getElementById('cal-popup-body').innerHTML=
    ((calOther||viewOnly())?'':'<div style="padding:8px 0 12px;">'+
      '<button class="btn primary sm" onclick="closeCalPopup();openTypeSelect(\''+dateKey+'\')">'+
        '<i class="ti ti-plus"></i> 이 날짜에 등록'+
      '</button>'+
    '</div>')+
    items.map(function(s){ return supItemHtml(s,dateKey); }).join('');
  popup.classList.add('open');
  pushModalState();
};

window.openCalPopupSingle=function(supportId){
  var s=calList().find(function(x){ return x.id===supportId; });
  if(!s) return;
  var popup=getOrCreatePopup();
  document.getElementById('cal-popup-title').textContent=s.bizName+' 일정';
  document.getElementById('cal-popup-body').innerHTML=supItemHtml(s,s.date);
  popup.classList.add('open');
  pushModalState();
};

window.closeCalPopup=function(){ var p=document.getElementById('cal-popup'); if(p) p.classList.remove('open'); };
window.editPersonal=function(id){
  var s=findSup(id); if(!s) return;
  if(!canEditSupport(s)){ showToast('본인 일정만 수정할 수 있어요.'); return; }
  closeCalPopup();
  document.getElementById('personal-modal-title').textContent='개인 일정 수정';
  document.getElementById('personal-type-val').value=s.personalType||'';
  document.getElementById('personal-date').value=s.date||'';
  document.getElementById('personal-date-end').value=s.dateEnd||'';
  document.getElementById('personal-content').value=s.content||'';
  document.querySelectorAll('#personal-type-wrap .staff-chip').forEach(function(c){
    c.classList.toggle('selected',c.textContent.trim()===s.personalType);
  });
  setPersonalStaff(s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]));
  document.getElementById('personal-modal').classList.add('open');
  pushModalState();
  // 저장 버튼을 수정으로 교체
  var footer=document.querySelector('#personal-modal .sup-modal-footer');
  footer.innerHTML='<button class="btn" onclick="closePersonalModal()">취소</button>'+
    '<button class="btn primary" onclick="submitPersonalEdit(\''+id+'\')"><i class="ti ti-check"></i> 수정 저장</button>';
};
window.submitPersonalEdit=async function(id){
  var pType=document.getElementById('personal-type-val').value;
  var date=document.getElementById('personal-date').value;
  var dateEnd=document.getElementById('personal-date-end').value;
  var content=document.getElementById('personal-content').value.trim();
  var staffNames=getPersonalStaff();
  if(!pType||!date||!staffNames.length){ showToast('일정 종류, 날짜, 담당자는 꼭 넣어주세요.'); return; }
  try{
    await updateSupport(id,{type:'personal',bizName:pType,personalType:pType,date:date,dateEnd:dateEnd,staffNames:staffNames,staffName:staffNames.join(', '),category:'개인일정',content:content,meals:[]});
    showToast('수정했어요.'); closePersonalModal();
    var footer=document.querySelector('#personal-modal .sup-modal-footer');
    footer.innerHTML='<button class="btn" onclick="closePersonalModal()">취소</button><button class="btn primary" onclick="submitPersonal()"><i class="ti ti-check"></i> 등록</button>';
  } catch(e){ showToast('문제가 생겼어요. 다시 해주세요.'); }
};
window.editTeam=function(id){
  var s=findSup(id); if(!s) return;
  closeCalPopup();
  document.getElementById('team-modal-title').textContent='팀 공지 수정';
  document.getElementById('team-title').value=s.bizName||'';
  document.getElementById('team-date').value=s.date||'';
  document.getElementById('team-date-end').value=s.dateEnd||'';
  document.getElementById('team-content').value=s.content||'';
  document.getElementById('team-modal').classList.add('open');
  pushModalState();
  var footer=document.querySelector('#team-modal .sup-modal-footer');
  footer.innerHTML='<button class="btn" onclick="closeTeamModal()">취소</button>'+
    '<button class="btn primary" onclick="submitTeamEdit(\''+id+'\')"><i class="ti ti-check"></i> 수정 저장</button>';
};
window.submitTeamEdit=async function(id){
  var title=document.getElementById('team-title').value.trim();
  var date=document.getElementById('team-date').value;
  var dateEnd=document.getElementById('team-date-end').value;
  var content=document.getElementById('team-content').value.trim();
  if(!title||!date){ showToast('제목과 날짜는 꼭 넣어주세요.'); return; }
  try{
    await updateSupport(id,{type:'team',bizName:title,date:date,dateEnd:dateEnd,staffNames:[],staffName:'',category:'팀공지',content:content,meals:[]});
    showToast('수정했어요.'); closeTeamModal();
    var footer=document.querySelector('#team-modal .sup-modal-footer');
    footer.innerHTML='<button class="btn" onclick="closeTeamModal()">취소</button><button class="btn primary" onclick="submitTeam()"><i class="ti ti-check"></i> 등록</button>';
  } catch(e){ showToast('문제가 생겼어요. 다시 해주세요.'); }
};
window.editSupportFromPopup=function(id){ closeCalPopup(); window.editSupport(id); };
window.delSupportFromPopup=async function(id){
  if(!window.guardSupportEdit(id)) return;
  if(!confirm('삭제할까요?')) return;
  try{ await deleteSupport(id); showToast('삭제했어요.'); closeCalPopup(); } catch(e){ showToast('문제가 생겼어요.'); }
};

window.openTypeSelectWithStaff=function(date,staffName){
  window._typeSelectDate=date||null;
  window._typeSelectStaff=staffName||null;
  document.getElementById('type-select-modal').classList.add('open');
  pushModalState();
};

// ── 검색 드롭다운 ──────────────────────────
function initSS(){ renderSSOptions(''); }
function renderSSOptions(q){
  var dd=document.getElementById('ss-dropdown'); if(!dd) return;
  var fixed=getTeam()==='cs'?['본사']:['본사','CS'];
  var fixedFiltered=fixed.filter(function(n){ return !q||n.toLowerCase().includes(q.toLowerCase()); });
  var f=ssOptions.filter(function(c){ return !q||c.name.toLowerCase().includes(q.toLowerCase()); });
  var fixedHtml=fixedFiltered.map(function(n){
    return '<div class="ss-option" onmousedown="selectSS(\''+n+'\')">'+n+'</div>';
  }).join('');
  var listHtml=f.length?f.map(function(c){ return '<div class="ss-option" onmousedown="selectSS(\''+c.name.replace(/'/g,"\\'")+'\')">'+c.name+'</div>'; }).join(''):'';
  // 운영본부: 상대 팀 사업장도 아래에 이어서
  var otherHtml='';
  if(isBonbuUser()){
    var of=otherCons.filter(function(c){ return c.name&&(!q||c.name.toLowerCase().includes(q.toLowerCase())); });
    var ot=getTeam()==='cs'?'fs':'cs';
    if(of.length) otherHtml='<div class="ss-group">'+(ot==='cs'?'CS':'FS')+' 사업장</div>'+of.map(function(c){ return '<div class="ss-option" onmousedown="selectSS(\''+c.name.replace(/'/g,"\\'")+'\',\''+ot+'\')">'+c.name+'</div>'; }).join('');
    if(otherHtml&&(fixedHtml+listHtml)) listHtml='<div class="ss-group">'+(getTeam()==='cs'?'CS':'FS')+' 사업장</div>'+listHtml;
  }
  dd.innerHTML=(fixedHtml+listHtml+otherHtml)||'<div class="ss-option" style="color:#aaa;">없음</div>';
}
window.filterSS=function(){ renderSSOptions(document.getElementById('ss-input').value); document.getElementById('sup-biz').value=''; window._ssTeam=''; };
window.openSS=function(){
  document.getElementById('ss-dropdown').classList.add('open');
  var alreadySelected=document.getElementById('sup-biz').value;
  renderSSOptions(alreadySelected?'':document.getElementById('ss-input').value);
};
window.closeSS=function(){ document.getElementById('ss-dropdown').classList.remove('open'); };
window.revealSupStep=function(id){ var el=document.getElementById(id); if(el&&el.style.display==='none'){ el.style.display=''; el.classList.remove('sup-step-anim'); void el.offsetWidth; el.classList.add('sup-step-anim'); setTimeout(function(){ el.scrollIntoView({behavior:'smooth',block:'nearest'}); },100); } };
window.setSupToday=function(){
  var d=new Date();
  var v=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  document.getElementById('sup-date').value=v;
  revealSupStep('sup-step-cat');
};
window.supStepsReset=function(showAll){
  ['sup-step-date','sup-step-cat','sup-step-meal','sup-step-staff','sup-step-content'].forEach(function(id){
    var el=document.getElementById(id); if(el) el.style.display=showAll?'':'none';
  });
};
window.selectSS=function(name,team){
  window._ssTeam=team||'';   // 상대 팀 사업장을 골랐으면 그 팀 ('fs'|'cs')
  document.getElementById('ss-input').value=name;
  document.getElementById('sup-biz').value=name;
  if(name){
    revealSupStep('sup-step-date');
    // 날짜가 이미 채워져 있으면(달력에서 진입) 다음 단계도 자동 공개
    if(document.getElementById('sup-date').value) revealSupStep('sup-step-cat');
  }
  document.getElementById('ss-dropdown').classList.remove('open');
  var c=contracts.find(function(x){ return x.name===name; });
  var drvW=document.getElementById('sup-driver-wrap');
  if(getTeam()==='cs'){
    // CS: 사업장의 배송기사를 기본으로 채움 (그날만 다르면 여기서 고침)
    if(drvW) drvW.style.display='none';   // CS 배송기사 입력은 안 씀
    var dv=document.getElementById('sup-driver');
    if(dv) dv.value=c&&c.nutritionists&&c.nutritionists.length?c.nutritionists.map(function(n){ return n.name+(n.phone?' '+n.phone:''); }).join(', '):'';
    var ne=document.getElementById('sup-nutri-info'); if(ne) ne.style.display='none';
    return;
  }
  if(drvW) drvW.style.display='none';
  var nutriEl=document.getElementById('sup-nutri-info');
  if(nutriEl){
    if(c&&c.nutritionists&&c.nutritionists.length){ nutriEl.textContent='담당영양사: '+c.nutritionists.map(function(n){ return n.name; }).join(', '); nutriEl.style.display='block'; }
    else nutriEl.style.display='none';
  }
};

// ── 운영지원 모달 ──────────────────────────
window.openSupportModal=function(){
  window._ssTeam='';
  editingSupportId=null;
  document.getElementById('sup-modal-title').textContent='운영지원 등록';
  document.getElementById('ss-input').value='';
  document.getElementById('sup-biz').value='';
  document.getElementById('sup-date').value='';
  if(document.getElementById('sup-date-end')) document.getElementById('sup-date-end').value='';
  document.getElementById('sup-cat').value='';
  document.getElementById('sup-content').value='';
  var smWrap=document.getElementById('special-menu-wrap'); if(smWrap) smWrap.style.display='none';
  var smInput=document.getElementById('sup-special-menu'); if(smInput) smInput.value='';
  var nutriEl=document.getElementById('sup-nutri-info'); if(nutriEl) nutriEl.style.display='none';
  var drvW=document.getElementById('sup-driver-wrap'); if(drvW) drvW.style.display='none';
  var drvI=document.getElementById('sup-driver'); if(drvI) drvI.value='';
  resetMealChips(); resetStaffChips();
  supStepsReset(false);
  revealSupStep('sup-step-date');   // 날짜까지는 처음부터 보이게
  document.getElementById('sup-submit-btn').innerHTML='<i class="ti ti-check"></i> 등록';
  document.getElementById('sup-modal').classList.add('open');
  pushModalState();
};
window.closeSupportModal=function(){
  document.getElementById('sup-modal').classList.remove('open');
  editingSupportId=null;
};
window.submitSupport=async function(){
  var biz=document.getElementById('sup-biz').value,date=document.getElementById('sup-date').value;
  var dateEnd=document.getElementById('sup-date-end')?document.getElementById('sup-date-end').value:'';
  var meals=getSelectedMeals(),staffNames=getSelectedStaff();
  var cat=document.getElementById('sup-cat').value,content=document.getElementById('sup-content').value.trim();
  var specialMenu=document.getElementById('sup-special-menu')?document.getElementById('sup-special-menu').value.trim():'';
  if((cat==='특식지원'||cat==='이벤트')&&specialMenu) content=(specialMenu+(content?' / '+content:''));
  if(!biz||!date||!cat){ showToast('사업장, 날짜, 구분은 꼭 넣어주세요.'); return; }
  if(!meals.length){ showToast('끼니를 선택해주세요.'); return; }
  if(!staffNames.length){ showToast('지원자를 선택해주세요.'); return; }
  var data={type:'support',bizName:biz,date:date,dateEnd:dateEnd,timeStart:'',timeEnd:'',meals:meals,staffName:staffNames.join(', '),staffNames:staffNames,category:cat,content:content};
  if(getTeam()==='cs'){ var dv=document.getElementById('sup-driver'); data.driver=dv?dv.value.trim():''; }
  try{
    // 어느 팀에 저장할지: 고른 사업장의 팀 (운영본부가 상대 팀 사업장을 고른 경우)
    var tgt=window._ssTeam||getTeam();
    if(tgt!==getTeam()){ var oc=otherCons.filter(function(x){ return x.name===biz; })[0]; if(oc) data.bizId=oc.id; }
    if(editingSupportId){
      var from=supTeamOf(editingSupportId);
      if(from===tgt) await updateSupport(editingSupportId,data);
      else{ await addSupport(data,tgt); await _delSupport(editingSupportId,'',from!==getTeam()?from:undefined,true); }   // 다른 팀 사업장으로 바꾸면 옮김
      editingSupportId=null; showToast('수정했어요.');
    }
    else{ await addSupport(data,tgt); showToast('등록했어요.'); }
    resetMealChips(); resetStaffChips();
    document.getElementById('sup-submit-btn').innerHTML='<i class="ti ti-check"></i> 등록';
    closeSupportModal();
  } catch(e){ showToast('문제가 생겼어요. 다시 해주세요.'); }
};
window.editSupport=function(id){
  var s=findSup(id); if(!s) return;
  if(!canEditSupport(s)){ showToast('본인 일정만 수정할 수 있어요.'); return; }
  editingSupportId=id;
  supStepsReset(true);
  window.selectSS(s.bizName||'', s._xTeam||'');
  document.getElementById('sup-date').value=s.date||'';
  if(document.getElementById('sup-date-end')) document.getElementById('sup-date-end').value=s.dateEnd||'';
  document.getElementById('sup-cat').value=s.category||'';
  toggleSpecialMenu(s.category||'');
  var smInput=document.getElementById('sup-special-menu');
  if((s.category==='특식지원'||s.category==='이벤트')&&s.content&&smInput){
    var parts=s.content.split(' / ');
    smInput.value=parts[0]||'';
    document.getElementById('sup-content').value=parts.slice(1).join(' / ')||'';
  } else {
    if(smInput) smInput.value='';
    document.getElementById('sup-content').value=s.content||'';
  }
  setSelectedMeals(s.meals||[]);
  setSelectedStaff(s.staffNames&&s.staffNames.length?s.staffNames:(s.staffName?[s.staffName]:[]));
  if(getTeam()==='cs'&&s.driver!=null){ var dv=document.getElementById('sup-driver'); if(dv) dv.value=s.driver; }
  document.getElementById('sup-modal-title').textContent='운영지원 수정';
  document.getElementById('sup-submit-btn').innerHTML='<i class="ti ti-check"></i> 수정 저장';
  document.getElementById('sup-modal').classList.add('open');
  pushModalState();
  showToast('내용 수정 후 저장하세요.');
};
window.delSupport=async function(id){
  if(!window.guardSupportEdit(id)) return;
  if(!confirm('삭제할까요?')) return;
  try{ await deleteSupport(id); showToast('삭제했어요.'); } catch(e){ showToast('문제가 생겼어요.'); }
};
window.delSupportFromDetail=async function(id,contractId){
  if(!window.guardSupportEdit(id)) return;
  if(!confirm('삭제할까요?')) return;
  try{
    await deleteSupport(id);
    showToast('삭제했어요.');
    var c=contracts.find(function(x){ return x.id===contractId; });
    if(c) renderDetail(c);
  } catch(e){ showToast('문제가 생겼어요.'); }
};

// ── FS 사업장 현황 ──────────────────────────
function bizCard(c){
  var s=calcStatus(c),d=dDiff(c.endDate),col=s==='urgent'?'#A32D2D':s==='auto'?'#185FA5':s==='near'?'#854F0B':'#3B6D11';
  if(!c.endDate) col='#aaa';   // 종료일 없음은 회색
  var nutriStr=c.nutritionists&&c.nutritionists.length?c.nutritionists.map(function(nt){ return nt.name; }).join(' / '):'';
  var isUrgent=s==='urgent';
  return '<div class="biz-card'+(isUrgent?' urgent-card':'')+'" onclick="goDetail(\''+c.id+'\')">' +
    '<div class="biz-card-top"><span class="biz-name">'+c.name+'</span>'+statusBadge(c)+'</div>'+
    '<div class="biz-info">'+
      '<div class="biz-info-row"><i class="ti ti-map-pin"></i><span>'+(c.addr||'-')+'</span></div>'+
      (currentBizTab==='team'?(nutriStr?'<div class="biz-info-row"><i class="ti ti-user"></i><span>'+nutriStr+'</span></div>':'')+(c.resp?'<div class="biz-info-row"><i class="ti ti-user-check"></i><span>'+c.resp+'</span></div>':''):'')+
      (currentBizTab==='resp'?(nutriStr?'<div class="biz-info-row"><i class="ti ti-user"></i><span>'+nutriStr+'</span></div>':''):'')+
    '</div>'+
    ((catOf(c)&&!c.endDate)?'':'<div class="biz-bottom"><span>'+fmtDate(c.endDate)+'</span><span style="font-weight:500;color:'+col+'">'+dDayLabel(d)+'</span></div>')+
    '</div>';
}
window.setBizTab=function(tab){
  currentBizTab=tab;
  document.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.remove('active'); });
  var idx={team:0,resp:1,region:2,newterm:3},btns=document.querySelectorAll('.tab-btn');
  if(btns[idx[tab]!==undefined?idx[tab]:0]) btns[idx[tab]!==undefined?idx[tab]:0].classList.add('active');
  if(mapInstance&&tab!=='region'){mapInstance.remove();mapInstance=null;}
  if(tab!=='region') destroyRegionMap();
  document.querySelectorAll('.team-body').forEach(function(b){ b.classList.remove('open'); });
  renderBizTab();
};
window.toggleTeam=function(id){
  var body=document.getElementById(id); if(!body) return;
  body.classList.toggle('open');
  var icon=body.previousElementSibling.querySelector('.toggle-icon');
  if(icon) icon.style.transform=body.classList.contains('open')?'rotate(180deg)':'';
};
// 사업장 현황 정렬: 관리 목록과 같은 순서 (긴급→임박→여유→자동연장→아동센터→고등학교→미입력), 같으면 종료일·이름
function bizRank(c){
  if(c.terminated) return 9;
  if(!c.endDate){ var k=catOf(c); return k==='center'?5:k==='school'?6:7; }
  var o={urgent:0,near:1,ok:2,auto:3}[calcStatus(c)]; return o!==undefined?o:8;
}
function corpKey(n){ return String(n||'').replace(/\(주\)|㈜|주식회사/g,'').trim(); }
function bizSort(a,b){
  var d=bizRank(a)-bizRank(b); if(d) return d;
  if(a.endDate&&b.endDate&&a.endDate!==b.endDate) return new Date(a.endDate)-new Date(b.endDate);
  return corpKey(a.name).localeCompare(corpKey(b.name),'ko');
}
window.bizSort=bizSort;
window.renderBizTab=function(){
  var q=(document.getElementById('biz-search')?document.getElementById('biz-search').value:'').toLowerCase();
  var el=document.getElementById('biz-content'); if(!el) return;
  el.innerHTML='';
  var filtered=contracts.filter(function(c){
    if(currentBizTab!=='newterm'&&currentBizTab!=='region'&&isTerminatedNow(c)) return false;
    if(!q) return true;
    if(c.name.toLowerCase().includes(q)) return true;
    if(c.nutritionists&&c.nutritionists.some(function(nt){ return (nt.name||'').toLowerCase().includes(q); })) return true;
    return false;
  });
  if(getTeam()==='cs'&&(currentBizTab==='team'||currentBizTab==='resp')){
    // CS: 팀 구분 없이 '전체' 한 목록 / '책임별'은 등록된 책임자 이름대로 묶음
    if(currentBizTab==='team'){
      // 구분별로 세 칸: 산업체 / 지역아동센터 / 고등학교
      var cats=[['','산업체','blue'],['center','지역아동센터','purple'],['school','고등학교','teal']];
      el.innerHTML='<div class="resp-layout">'+cats.map(function(k){
        var list=filtered.filter(function(c){ return (CAT_LABEL[c.cat]?c.cat:'')===k[0]; }).sort(bizSort);
        return '<div><div class="team-header '+k[2]+'" onclick="toggleTeam(\'cat'+k[0]+'\')">'+k[1]+' <span>'+list.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&list.length?' open':'')+'" id="cat'+k[0]+'">'+list.map(bizCard).join('')+'</div></div>';
      }).join('')+'</div>';
      return;
    }
    var groups={}; filtered.forEach(function(c){ var r=c.resp||''; (groups[r]=groups[r]||[]).push(c); });
    var keys=Object.keys(groups).filter(function(k){ return k; }).sort(function(a,b){ return a.localeCompare(b,'ko'); });
    if(groups['']) keys.push('');
    var cols=['blue','green','amber'];
    el.innerHTML='<div class="resp-layout">'+keys.map(function(r,i){
      var rid='crb'+i, list=groups[r].sort(bizSort);
      return '<div><div class="team-header '+cols[i%3]+'" onclick="toggleTeam(\''+rid+'\')"><i class="ti ti-user"></i> '+(r||'미지정')+' <span>'+list.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&list.length?' open':'')+'" id="'+rid+'">'+list.map(bizCard).join('')+'</div></div>';
    }).join('')+'</div>';
    return;
  }
  if(currentBizTab==='team'){
    var t1=filtered.filter(function(c){ return c.team===1; }).sort(bizSort);
    var t2=filtered.filter(function(c){ return c.team===2; }).sort(bizSort);
    var t3=filtered.filter(function(c){ return c.team===3; }).sort(bizSort);
    el.innerHTML='<div class="team-layout team-layout-3">'+
      '<div><div class="team-header blue" onclick="toggleTeam(\'t1\')"><i class="ti ti-users"></i> 1팀'+(teamLead(1)?' — '+teamLead(1):'')+' <span>'+t1.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&t1.length?' open':'')+'" id="t1">'+t1.map(bizCard).join('')+'</div></div>'+
     '<div><div class="team-header green" onclick="toggleTeam(\'t2\')"><i class="ti ti-users"></i> 2팀'+(teamLead(2)?' — '+teamLead(2):'')+' <span>'+t2.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&t2.length?' open':'')+'" id="t2">'+t2.map(bizCard).join('')+'</div></div>'+
      '<div><div class="team-header amber" onclick="toggleTeam(\'t3\')"><i class="ti ti-users"></i> 3팀'+(teamLead(3)?' — '+teamLead(3):'')+' <span>'+t3.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&t3.length?' open':'')+'" id="t3">'+t3.map(bizCard).join('')+'</div></div>'+
      '</div>';
    if(q){
      setTimeout(function(){
        ['t1','t2'].forEach(function(id){
          var body=document.getElementById(id),icon=body?body.previousElementSibling.querySelector('.toggle-icon'):null;
          if(body&&body.classList.contains('open')&&icon) icon.style.transform='rotate(180deg)';
        });
      },50);
    }
  } else if(currentBizTab==='resp'){
    // 책임 목록: 직원 관리에서 '책임' 체크한 재직자 (순서대로). 그 외 사람이 책임인 사업장은 맨 끝 '그 외'로
    var ro=staffAll().filter(function(x){ return x.active!==false&&isRespStaff(x); }).sort(function(a,b){ return (a.order||99)-(b.order||99); }).map(fullName);
    if(filtered.some(function(c){ return ro.indexOf(c.resp||'')<0; })) ro.push('그 외');
    var rc=ro.map(function(_,i){ return ['blue','green','amber'][i%3]; });
    var html='<div class="resp-layout">';
    ro.forEach(function(r,i){
      var rid='rb'+i,list=filtered.filter(function(c){ return r==='그 외'?ro.indexOf(c.resp||'')<0:c.resp===r; }).sort(bizSort);
      html+='<div><div class="team-header '+rc[i]+'" onclick="toggleTeam(\''+rid+'\')"><i class="ti ti-user"></i> '+r+' <span>'+list.length+'개소</span><i class="ti ti-chevron-down toggle-icon"></i></div><div class="team-body'+(q&&list.length?' open':'')+'" id="'+rid+'">'+list.map(bizCard).join('')+'</div></div>';
    });
    el.innerHTML=html+'</div>';
    if(q){
      setTimeout(function(){
        ro.forEach(function(_,i){
          var rid='rb'+i;
          var body=document.getElementById(rid),icon=body?body.previousElementSibling.querySelector('.toggle-icon'):null;
          if(body&&body.classList.contains('open')&&icon) icon.style.transform='rotate(180deg)';
        });
      },50);
    }
    } else if(currentBizTab==='newterm'){
    var thisYear=new Date().getFullYear();
    var newBiz=filtered.filter(function(c){
      if(isTerminatedNow(c)) return false;
      var h=historyData.find(function(x){ return x.contractId===c.id; });
      if(!h||!h.records||!h.records.length) return false;
      var first=h.records[0];
      if(!first.startDate) return false;
      return new Date(first.startDate).getFullYear()>=thisYear;
    });
    var termBiz=contracts.filter(function(c){ return isTerminatedNow(c); });
   var html='<div class="team-layout">';
    // 신규
    html+='<div>'+
      '<div class="team-header green" onclick="toggleTeam(\'nt-new\')" style="margin-bottom:0;">'+
        '<i class="ti ti-sparkles"></i> 신규 <span>'+newBiz.length+'개소</span>'+
        '<i class="ti ti-chevron-down toggle-icon"></i>'+
      '</div>'+
      '<div class="team-body" id="nt-new">'+
        (newBiz.length?newBiz.slice().sort(function(a,b){
          var ah=historyData.find(function(x){ return x.contractId===a.id; });
          var bh=historyData.find(function(x){ return x.contractId===b.id; });
          var ad=ah&&ah.records&&ah.records.length?ah.records[0].startDate:'';
          var bd=bh&&bh.records&&bh.records.length?bh.records[0].startDate:'';
          return ad.localeCompare(bd);
        }).map(function(c){
          var h=historyData.find(function(x){ return x.contractId===c.id; });
          var openDate='';
          if(h&&h.records&&h.records.length){
            var first=h.records[0];
            if(first.startDate) openDate=fmtDate(first.startDate)+' 오픈';
          }
          var s=calcStatus(c),d=dDiff(c.endDate),col=s==='urgent'?'#A32D2D':s==='auto'?'#185FA5':s==='near'?'#854F0B':'#3B6D11';
          var nutriStr=c.nutritionists&&c.nutritionists.length?c.nutritionists.map(function(nt){ return nt.name; }).join(' / '):'';
          return '<div class="biz-card" onclick="goDetail(\''+c.id+'\')">'+
            '<div class="biz-card-top"><span class="biz-name">'+c.name+'</span>'+
            '<span class="badge ok">신규</span></div>'+
            '<div class="biz-info">'+
              '<div class="biz-info-row"><i class="ti ti-map-pin"></i><span>'+(c.addr||'-')+'</span></div>'+
              (nutriStr?'<div class="biz-info-row"><i class="ti ti-user"></i><span>'+nutriStr+'</span></div>':'')+
            '</div>'+
            '<div class="biz-bottom"><span style="color:#3B6D11;font-weight:500;">'+openDate+'</span><span style="font-weight:500;color:'+col+'">'+dDayLabel(d)+'</span></div>'+
          '</div>';
        }).join(''):'<div style="color:#aaa;font-size:13px;padding:12px 0;">올해 신규 사업장이 없어요</div>')+
      '</div>'+
    '</div>';
    // 해지
    html+='<div>'+
      '<div class="team-header red" onclick="toggleTeam(\'nt-term\')" style="margin-bottom:0;">'+
        '<i class="ti ti-file-off"></i> 해지 <span>'+termBiz.length+'개소</span>'+
        '<i class="ti ti-chevron-down toggle-icon"></i>'+
      '</div>'+
      '<div class="team-body" id="nt-term">'+
        (termBiz.length?termBiz.slice().sort(function(a,b){
          var ah=historyData.find(function(x){ return x.contractId===a.id; });
          var bh=historyData.find(function(x){ return x.contractId===b.id; });
          var ad=ah&&ah.records&&ah.records.length?ah.records[ah.records.length-1].endDate:'';
          var bd=bh&&bh.records&&bh.records.length?bh.records[bh.records.length-1].endDate:'';
          return ad.localeCompare(bd);
        }).map(function(c){
          var h=historyData.find(function(x){ return x.contractId===c.id; });
          var termDate='';
          if(h&&h.records&&h.records.length){
            var last=h.records[h.records.length-1];
            if(last.addType==='terminate'&&last.endDate) termDate=fmtDate(last.endDate)+' 해지';
          }
          return '<div class="biz-card" style="border-color:#F7C1C1;opacity:0.8;cursor:pointer;" onclick="goDetail(\''+c.id+'\')">'+
            '<div class="biz-card-top"><span class="biz-name" style="color:#888;">'+c.name+'</span>'+
            '<span class="badge urgent">해지</span></div>'+
           '<div class="biz-info">'+
              '<div class="biz-info-row"><i class="ti ti-map-pin"></i><span>'+(c.addr||'-')+'</span></div>'+
              (c.nutritionists&&c.nutritionists.length?'<div class="biz-info-row"><i class="ti ti-user"></i><span>'+c.nutritionists.map(function(nt){ return nt.name; }).join(' / ')+'</span></div>':'')+
            '</div>'+
           '<div class="biz-bottom"><span></span><span style="color:#A32D2D;font-weight:500;">'+termDate+'</span></div>'+
          '</div>';
        }).join(''):'<div style="color:#aaa;font-size:13px;padding:12px 0;">해지 사업장이 없어요</div>')+
      '</div>'+
    '</div>';
    html+='</div>';
   el.innerHTML=html;
    
        } else {
    // 지도 기능은 소재지별 탭을 처음 열 때 불러옴 (첫 화면을 빠르게)
    if(window.L){ renderRegionTab(el, filtered); }
    else {
      el.innerHTML='<div style="color:#aaa;font-size:13px;padding:24px 0;text-align:center;">지도 불러오는 중…</div>';
      loadLeaflet().then(function(){ if(el.isConnected) renderRegionTab(el, filtered); })
        .catch(function(){ el.innerHTML='<div style="color:#A32D2D;font-size:13px;padding:24px 0;text-align:center;">지도를 불러오지 못했어요. 인터넷 연결을 확인해주세요.</div>'; });
    }
  }
};

// ── 관리자 수정 ──────────────────────────
window.renderAdmin=function(){
  var searchEl=document.getElementById('admin-search'),q=searchEl?searchEl.value.toLowerCase():'';
  // 순서: 긴급 → 임박 → 여유 → 자동연장 → (종료일 없음) 지역아동센터 → 고등학교 → 미입력 → 해지
  var statusOrder={urgent:0,near:1,ok:2,auto:3};
  function rank(c){
    if(c.terminated) return 9;
    if(!c.endDate){ var k=catOf(c); return k==='center'?5:k==='school'?6:7; }
    var o=statusOrder[calcStatus(c)]; return o!==undefined?o:8;
  }
  var rows=contracts.filter(function(c){ return !q||c.name.toLowerCase().includes(q); }).sort(function(a,b){
    var d=rank(a)-rank(b); if(d) return d;
    if(a.endDate&&b.endDate&&a.endDate!==b.endDate) return new Date(a.endDate)-new Date(b.endDate);
    return corpKey(a.name).localeCompare(corpKey(b.name),'ko');
  });
  var el=document.getElementById('admin-count'); if(el) el.textContent=rows.length+'건';
  var tbody=document.getElementById('admin-tbody'); if(!tbody) return;
  tbody.innerHTML=rows.map(function(c){
    var s=calcStatus(c),d=dDiff(c.endDate);
    return '<tr onclick="openEditModal(\''+c.id+'\')" style="'+(c.terminated?'opacity:0.5;':'')+'">' +
      '<td>'+statusBadge(c)+'</td>'+
      '<td style="font-weight:500;">'+c.name+'</td>'+
      '<td>'+fmtDate(c.endDate)+'</td>'+
      '<td style="font-size:12px;font-weight:500;color:'+(s==='urgent'?'#A32D2D':s==='auto'?'#185FA5':'#888')+';">'+(c.terminated||!c.endDate?'-':dDayLabel(d))+'</td>'+
      '<td>'+priceLabel(c)+'</td>'+
      '<td onclick="event.stopPropagation()"><button class="ibtn del" aria-label="삭제" onclick="handleDelete(\''+c.id+'\',\''+c.name.replace(/'/g,'')+'\')" ><i class="ti ti-trash"></i></button></td></tr>';
  }).join('')||'<tr><td colspan="6"><div class="empty-state">없음</div></td></tr>';
    if(window.renderStaffAdmin) window.renderStaffAdmin();
  if(window.renderBackupNote) window.renderBackupNote();
};

// ── 계약 모달
// ── 날짜 선택: 숨긴 date 칸 옆에 년·월·일 드롭다운 (class="ymd-src") ──
function ymdPad(n){ return String(n).padStart(2,'0'); }
function ymdPlusYear(v){   // 시작일 → 1년 뒤 하루 전 (기본 종료일)
  var p=v.split('-'), d=new Date(+p[0]+1,+p[1]-1,+p[2]-1);
  return d.getFullYear()+'-'+ymdPad(d.getMonth()+1)+'-'+ymdPad(d.getDate());
}
window.ymdEnhance=function(root){
  (root||document).querySelectorAll('input.ymd-src').forEach(function(inp){
    if(inp._ymd){ inp._ymd(); return; }
    var wrap=document.createElement('div'); wrap.className='ymd';
    var ys=document.createElement('select'), ms=document.createElement('select'), ds=document.createElement('select');
    var cy=new Date().getFullYear(), yo='<option value="">년</option>';
    for(var y=cy+6;y>=cy-15;y--) yo+='<option value="'+y+'">'+y+'년</option>';
    ys.innerHTML=yo;
    var mo='<option value="">월</option>'; for(var m=1;m<=12;m++) mo+='<option value="'+m+'">'+m+'월</option>';
    ms.innerHTML=mo;
    function fillDays(keep){
      var n=ms.value?new Date(+ys.value||2000,+ms.value,0).getDate():31, o='<option value="">일</option>';
      for(var d=1;d<=n;d++) o+='<option value="'+d+'">'+d+'일</option>';
      ds.innerHTML=o; if(keep&&keep<=n) ds.value=String(keep);
    }
    function fromInput(){
      var v=(inp.value||'').slice(0,10).split('-');
      if(v[0]&&!ys.querySelector('option[value="'+v[0]+'"]')){ var op=document.createElement('option'); op.value=v[0]; op.textContent=v[0]+'년'; ys.appendChild(op); }
      ys.value=v[0]||''; ms.value=v[1]?String(+v[1]):''; fillDays(v[2]?+v[2]:0);
      [ys,ms,ds].forEach(function(s){ s.disabled=inp.disabled; s.style.background=inp.disabled?'#f5f5f3':''; s.style.color=inp.disabled?'#aaa':''; });
    }
    function toInput(){
      inp.value=(ys.value&&ms.value&&ds.value)?ys.value+'-'+ymdPad(ms.value)+'-'+ymdPad(ds.value):'';
      var end=inp.dataset.autoEnd&&document.getElementById(inp.dataset.autoEnd);
      if(end&&inp.value&&!end.value&&!end.disabled){ end.value=ymdPlusYear(inp.value); if(end._ymd) end._ymd(); }
      inp.dispatchEvent(new Event('change',{bubbles:true}));
    }
    ys.onchange=ms.onchange=function(){ fillDays(+ds.value); toInput(); };
    ds.onchange=toInput;
    wrap.appendChild(ys); wrap.appendChild(ms); wrap.appendChild(ds);
    inp.style.display='none'; inp.parentNode.insertBefore(wrap,inp.nextSibling);
    inp._ymd=fromInput; fromInput();
  });
};
window.openAddModal=function(){
  if(!canEditContracts()){ showToast('계약 수정 권한이 없어요.'); return; }
  editingId=null;
  document.getElementById('modal-title').textContent='계약 추가';
  ['f-name','f-addr','f-resp','f-startDate','f-endDate','f-price','f-avgMeals','f-note'].forEach(function(fid){
    var el=document.getElementById(fid); if(el) el.value='';
  });
  document.getElementById('f-team').value=1;
  document.getElementById('f-priceType').value='per-meal';
  ['f-startDate','f-endDate','f-price','f-priceType'].forEach(function(fid){
    var el=document.getElementById(fid);
    if(el){ el.readOnly=false; el.disabled=false; el.style.background=''; el.style.color=''; }
  });
  var hint=document.getElementById('hist-readonly-hint'); if(hint) hint.remove();
  setContacts([{name:'',phone:'',tel:''}]);
  setMeals(null); setNutritionists([]);
  document.getElementById('f-vatIncl').checked=false;
  document.getElementById('f-cat').value=''; csCatChanged();
  ymdEnhance(document.getElementById('modal-overlay'));
  switchModalTab('basic');
  document.getElementById('tab-hist-btn').style.display='none';
  document.getElementById('modal-overlay').classList.add('open');
  pushModalState();
};
window.openEditModal=function(id){
  if(!id||id==='undefined') return;
  if(!canEditContracts()){ showToast('계약 수정 권한이 없어요.'); return; }
  var c=contracts.find(function(x){ return x.id===id; }); if(!c) return;
  editingId=id;
  document.getElementById('modal-title').textContent='계약 수정 — '+c.name;
  document.getElementById('f-name').value=c.name||'';
  document.getElementById('f-addr').value=c.addr||'';
  document.getElementById('f-team').value=c.team||1;
  var rsel=document.getElementById('f-resp'); rsel.value=c.resp||'';
  if(c.resp&&rsel.value!==c.resp){ var op=document.createElement('option'); op.textContent=c.resp; rsel.appendChild(op); rsel.value=c.resp; }   // 퇴사 등으로 목록에 없는 사람도 지워지지 않게
  document.getElementById('f-startDate').value=toInputDate(c.startDate);
  document.getElementById('f-endDate').value=toInputDate(c.endDate);
  document.getElementById('f-price').value=c.price||'';
  document.getElementById('f-priceType').value=c.priceType||'per-meal';
  document.getElementById('f-avgMeals').value=c.avgMeals||'';
  document.getElementById('f-note').value=c.note||'';
  if(c.contacts&&c.contacts.length) setContacts(c.contacts);
  else setContacts([{name:c.contactName||'',phone:c.contactPhone||'',tel:c.tel||''}]);
  setMeals(c.meals); setNutritionists(c.nutritionists||[]);
  switchModalTab('basic');
  document.getElementById('tab-hist-btn').style.display='inline-block';
  // 히스토리 있으면 계약기간/단가 readonly
  var hasHist=historyData.find(function(x){ return x.contractId===id&&x.records&&x.records.length; });
  var roFields=['f-startDate','f-endDate','f-price','f-priceType'];
  roFields.forEach(function(fid){
    var el=document.getElementById(fid);
    if(el){ el.readOnly=!!hasHist; el.disabled=!!hasHist; el.style.background=hasHist?'#f5f5f3':''; el.style.color=hasHist?'#aaa':''; }
  });
  var hint=document.getElementById('hist-readonly-hint');
  if(hasHist){
    if(!hint){
      var h=document.createElement('div');
      h.id='hist-readonly-hint';
      h.style.cssText='font-size:11px;color:#854F0B;background:#FAEEDA;padding:6px 10px;border-radius:6px;margin-bottom:8px;grid-column:1/-1;';
      h.textContent='계약기간·단가는 계약 히스토리 탭에서 고쳐요.';
      document.querySelector('.form-grid').prepend(h);
    }
  } else {
    if(hint) hint.remove();
  }
  document.getElementById('f-vatIncl').checked=!!c.vatIncl;
  document.getElementById('f-cat').value=CAT_LABEL[c.cat]?c.cat:''; csCatChanged();
  ymdEnhance(document.getElementById('modal-overlay'));
  document.getElementById('modal-overlay').classList.add('open');
  pushModalState();
};
window.closeModal=function(){ document.getElementById('modal-overlay').classList.remove('open'); };
window.saveContract=async function(){
  var name=normCorp(document.getElementById('f-name').value),endDate=document.getElementById('f-endDate').value;
  var csCat=getTeam()==='cs'?document.getElementById('f-cat').value:'';   // 아동센터·고등학교는 종료일 없어도 됨
  if(!name||(!endDate&&!csCat)){ showToast('사업장명과 종료일은 꼭 넣어주세요.'); return; }
  var contacts=getContacts(),meals=getMeals(),addr=document.getElementById('f-addr').value.trim();
    var prevC=editingId?contracts.find(function(x){ return x.id===editingId; }):null;
  var lat=prevC&&prevC.lat!=null?prevC.lat:null,lng=prevC&&prevC.lng!=null?prevC.lng:null;
    if(addr&&(!prevC||prevC.addr!==addr||lat==null)){
    try{
      await new Promise(function(resolve){
        if(!window.kakaoReady){resolve();return;}
        var geocoder=new kakao.maps.services.Geocoder();
        geocoder.addressSearch(addr,function(result,status){
          if(status===kakao.maps.services.Status.OK){lat=parseFloat(result[0].y);lng=parseFloat(result[0].x);}
          resolve();
        });
      });
    } catch(e){}
  }
  var data={name:name,addr:addr,contacts:contacts,contactName:contacts.length?contacts[0].name:'',contactPhone:contacts.length?contacts[0].phone:'',tel:contacts.length?contacts[0].tel:'',team:parseInt(document.getElementById('f-team').value)||1,resp:document.getElementById('f-resp').value,startDate:document.getElementById('f-startDate').value,endDate:endDate,price:parseInt(document.getElementById('f-price').value)||0,priceType:document.getElementById('f-priceType').value,meals:meals,avgMeals:parseInt(document.getElementById('f-avgMeals').value)||0,autoRenew:true,note:document.getElementById('f-note').value.trim(),lat:lat,lng:lng,nutritionists:getNutritionists()};
  data.vatIncl=!!document.getElementById('f-vatIncl').checked;
  if(getTeam()==='cs') data.cat=csCat;
  // 월평균식수 = 끼니별 식수 합 (끼니별을 안 넣었으면 예전 값 유지)
  var cntSum=Object.keys(meals.counts||{}).reduce(function(t,k){ return t+(meals.counts[k]||0); },0);
  data.avgMeals=cntSum||(prevC&&prevC.avgMeals)||0;
  stampEdit(data);
  try{
    if(editingId){
      var oldContract=contracts.find(function(x){ return x.id===editingId; });
      var oldName=oldContract?oldContract.name:'';
      await updateContract(editingId,data);
      var chg=diffContract(oldContract,data); if(chg.length) logContract(editingId,name,'edit',chg);
      if(oldName&&oldName!==name){
        try{   // 이름이 바뀌면 일정·이력 이름도 같이 (실패해도 계약 수정은 된 것)
          var supsToUpdate=supports.filter(function(s){ return s.bizName===oldName; });
          for(var i=0;i<supsToUpdate.length;i++) await updateSupportBizName(supsToUpdate[i].id,name);
          await updateHistoryName(editingId,name);
        }catch(e2){ console.warn('이름 연동 실패',e2); }
      }
      showToast('수정했어요.');
    } else {
      var ref=await addContract(data);
      editingId=ref.id;
      logContract(ref.id,name,'add',[]);
      await addHistory(ref.id,name,{startDate:data.startDate,endDate:data.endDate,price:data.price,note:data.note,updatedAt:new Date().toISOString()});
      showToast('추가했어요.');
    }
    closeModal(); window.renderAdmin();
    var c=contracts.find(function(x){ return x.id===editingId; });
    if(c&&document.getElementById('detail-screen').style.display==='flex') renderDetail(c);
  } catch(e){ console.error(e); showToast('저장하지 못했어요.'); }
};
// 계약을 고친 사람·시각 기록 (사업장 상세 맨 아래에 표시)
function stampEdit(o){ o.editedBy=window.currentUserName||''; o.editedAt=new Date().toISOString(); return o; }
function fmtEdited(c){
  if(!c.editedAt) return '';
  var d=new Date(c.editedAt), p=function(n){ return String(n).padStart(2,'0'); };
  return '<div style="font-size:11px;color:#999;text-align:right;margin:4px 2px 0;">마지막 수정: '+(c.editedBy||'-')+' · '+d.getFullYear()+'.'+p(d.getMonth()+1)+'.'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())+'</div>';
}
// ── 변경 기록 ──────────────────────────
var LOG_ACT={add:'사업장 등록',edit:'수정',delete:'삭제',restore:'되돌림',renew:'재계약',terminate:'해지',histAdd:'계약 이력 추가',histEdit:'계약 이력 수정',histDel:'계약 이력 삭제'};
function logFields(){ return [['name','사업장명'],['addr','소재지'],['cat','구분'],['team','팀'],['resp',getTeam()==='cs'?'담당 직원':'책임'],['startDate','계약 시작일'],['endDate','계약 종료일'],['price','계약단가'],['vatIncl','VAT'],['priceType','단가 구분'],['avgMeals','식수'],['note','특이사항'],['terminated','해지']]; }
function logVal(k,v){
  if(k==='priceType'&&!v) v='per-meal';
  if(v==null||v===''||((k==='price'||k==='avgMeals')&&!v)) return '-';
  if(k==='startDate'||k==='endDate') return fmtDate(v);
  if(k==='price') return Number(v).toLocaleString()+'원';
  if(k==='vatIncl') return v?'포함':'별도';
  if(k==='priceType') return {'per-meal':'식수 단가','management':'관리비제','fixed':'월 고정금액'}[v]||v;
  if(k==='team') return v+'팀';
  if(k==='cat') return {center:'지역아동센터',school:'고등학교'}[v]||'산업체';
  if(k==='terminated') return v?'해지':'-';
  if(k==='avgMeals') return Number(v).toLocaleString()+'명';
  return String(v).replace(/\n/g,' ');
}
function diffContract(prev,next){
  prev=prev||{}; var ch=[];
  logFields().forEach(function(f){
    var k=f[0]; if(!(k in next)) return;
    if(k==='cat'&&getTeam()!=='cs') return;
    if(k==='team'&&getTeam()==='cs') return;   // CS는 팀 구분 없음
    if(k==='vatIncl'&&!!prev[k]===!!next[k]) return;
    var a=logVal(k,prev[k]), b=logVal(k,next[k]); if(a!==b) ch.push({f:f[1],a:a,b:b});
  });
  [['contacts','담당자'],['nutritionists',getTeam()==='cs'?'배송기사':'담당 영양사']].forEach(function(f){
    if(!(f[0] in next)) return;
    var nm=function(l){ return (l||[]).map(function(x){ return x.name||x.phone||x.tel||''; }).filter(Boolean).join(', ')||'-'; };
    var norm=function(l){ return JSON.stringify((l||[]).map(function(x){ return [x.name||'',(x.phone||'').replace(/[^0-9]/g,''),(x.tel||'').replace(/[^0-9]/g,''),x.email||''].join('|'); }).filter(function(v){ return v.replace(/\|/g,''); })); };
    if(norm(prev[f[0]])!==norm(next[f[0]])){ var a=nm(prev[f[0]]), b=nm(next[f[0]]); ch.push({f:f[1],a:a,b:a===b?b+' (연락처 등)':b}); }
  });
  if('meals' in next){ var ma=mealsDisplay(prev.meals)||'-', mb=mealsDisplay(next.meals)||'-'; if(ma!==mb) ch.push({f:'운영 끼니',a:ma,b:mb}); }
  return ch;
}
function logContract(cid,name,action,changes){
  if(!cid) return;
  delete logCache[cid];
  addLog({cid:cid,name:name||'',action:action,changes:changes||[],by:window.currentUserName||''}).catch(function(e){ console.warn('기록 실패',e); });
}
window.logContract=logContract;
var logCache={};
function fmtLogTime(iso){ var d=new Date(iso), p=function(n){ return String(n).padStart(2,'0'); }; var y=d.getFullYear()===new Date().getFullYear()?'':d.getFullYear()+'.'; return y+p(d.getMonth()+1)+'.'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes()); }
function logRowsHtml(list){
  return list.map(function(l){
    var head=l.action==='edit'&&l.changes&&l.changes.length?'':'<div style="font-weight:600;">'+escHtml(LOG_ACT[l.action]||l.action)+'</div>';
    var body=(l.changes||[]).map(function(c){ return '<div>'+escHtml(c.f)+' <span style="color:#999;">'+escHtml(c.a)+'</span> → <b style="font-weight:600;">'+escHtml(c.b)+'</b></div>'; }).join('');
    return '<div class="log-row">'+head+body+'<div class="log-sub">'+escHtml(l.by||'-')+' · '+fmtLogTime(l.at)+'</div></div>';
  }).join('');
}
function paintDetailLogs(c){
  var el=document.getElementById('detail-logs'); if(!el||el.getAttribute('data-cid')!==c.id) return;
  var list=logCache[c.id];
  if(!list){ getLogs(c.id).then(function(r){ logCache[c.id]=r; paintDetailLogs(c); }).catch(function(e){ console.warn(e); el.innerHTML=fmtEdited(c); }); return; }
  if(!list.length){ el.innerHTML=fmtEdited(c); return; }
  var more=list.length>5&&el.getAttribute('data-all')!=='1';
  el.innerHTML='<div class="detail-section"><div class="detail-section-title" style="display:flex;justify-content:space-between;align-items:center;">변경 기록'+(more?'<button class="btn sm" onclick="this.closest(\'#detail-logs\').setAttribute(\'data-all\',\'1\');showDetailLogsAll()">더보기 ('+list.length+')</button>':'')+'</div>'+logRowsHtml(more?list.slice(0,5):list)+'</div>';
}
window.showDetailLogsAll=function(){ var c=contracts.find(function(x){ return x.id===window.detailId; }); if(c) paintDetailLogs(c); };
window.handleDelete=async function(id,name){
    // 실수 방지: 사업장 이름을 그대로 쳐야 삭제됨 (계약과 이력이 모두 지워지고 되돌릴 수 없음)
  var typed=prompt('정말 삭제하려면 사업장 이름을 그대로 입력하세요.\n삭제한 사업장은 휴지통에 30일 보관돼요 (관리자가 되돌릴 수 있어요).\n(계약이 끝난 곳은 삭제 대신 "해지"로 처리하면 기록이 남아요)\n\n'+name);
  if(typed===null) return;
  if(typed.replace(/\s/g,'')!==name.replace(/\s/g,'')){ showToast('이름이 달라서 삭제하지 않았어요.'); return; }
  try{ await deleteContract(id); logContract(id,name,'delete',[]); showToast(name+' 삭제했어요. (휴지통에 30일 보관)'); window.renderAdmin(); } catch(e){ showToast('삭제하지 못했어요.'); }
};

function addRipple(e){
  var el=e.currentTarget;
  var r=document.createElement('span');
  r.className='ripple-el';
  var rect=el.getBoundingClientRect();
  var size=Math.max(rect.width,rect.height);
  r.style.cssText='width:'+size+'px;height:'+size+'px;left:'+(e.clientX-rect.left-size/2)+'px;top:'+(e.clientY-rect.top-size/2)+'px;';
  el.appendChild(r);
  setTimeout(function(){ r.remove(); },500);
}
document.addEventListener('click',function(e){
  var btn=e.target.closest('.btn,.stat-card,.kpi-cell,.biz-card,.dash-mini-item,.home-btn,.tab-btn');
  if(btn){ btn.classList.add('ripple-wrap'); addRipple({currentTarget:btn,clientX:e.clientX,clientY:e.clientY}); }
});
function showToast(msg){
  var el=document.createElement('div'); el.className='toast'; el.textContent=msg;
  document.body.appendChild(el); setTimeout(function(){ el.remove(); },2800);
}
document.getElementById('modal-overlay').addEventListener('mousedown',function(e){ if(e.target===e.currentTarget) closeModal(); });
document.getElementById('sup-modal').addEventListener('mousedown',function(e){ if(e.target===e.currentTarget) closeSupportModal(); });
document.getElementById('type-select-modal').addEventListener('mousedown',function(e){ if(e.target===e.currentTarget) closeTypeSelect(); });
document.getElementById('personal-modal').addEventListener('mousedown',function(e){ if(e.target===e.currentTarget) closePersonalModal(); });
document.getElementById('team-modal').addEventListener('mousedown',function(e){ if(e.target===e.currentTarget) closeTeamModal(); });
history.replaceState({screen:'home'},'','');
// 당겨서 새로고침 후 페이지 복원
var ptrPage=sessionStorage.getItem('ptr-page');
if(ptrPage){
  sessionStorage.removeItem('ptr-page');
  var s={screen:'page',page:ptrPage};
  history.replaceState(s,'','');
  applyState(s);
}
// 당겨서 새로고침 (모바일)
(function(){
  var startY=0,pulling=false,threshold=70;
  var indicator=document.createElement('div');
  indicator.id='ptr-indicator';
  indicator.style.cssText='position:fixed;top:-50px;left:50%;transform:translateX(-50%);width:36px;height:36px;background:#fff;border-radius:50%;box-shadow:0 2px 8px rgba(0,0,0,.15);display:flex;align-items:center;justify-content:center;z-index:9998;transition:top .2s;';
  indicator.innerHTML='<i class="ti ti-refresh" style="font-size:18px;color:#185FA5;"></i>';
  document.body.appendChild(indicator);
  document.addEventListener('touchstart',function(e){
    if(window.scrollY===0&&!document.querySelector('#modal-overlay.open,#sup-modal.open,#personal-modal.open,#team-modal.open,#cal-popup.open,#dash-modal,#hist-form-popup')){
      startY=e.touches[0].clientY; pulling=true;
    }
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!pulling) return;
    var diff=e.touches[0].clientY-startY;
    if(diff>0&&window.scrollY===0){
      indicator.style.top=Math.min(diff*0.4-50,30)+'px';
      indicator.querySelector('i').style.transform='rotate('+diff*2+'deg)';
    }
  },{passive:true});
  document.addEventListener('touchend',function(e){
    if(!pulling) return;
    pulling=false;
    var diff=e.changedTouches[0].clientY-startY;
    if(diff>threshold*2.5&&window.scrollY===0){
      indicator.style.top='20px';
      indicator.querySelector('i').style.animation='spin .6s linear infinite';
      setTimeout(function(){
        if(currentPage) renderPage(currentPage);
        indicator.style.top='-50px';
        indicator.querySelector('i').style.animation='';
      },600);
    } else {
      indicator.style.top='-50px';
    }
  },{passive:true});
})();
// 홈 화면에 추가 (PWA 설치)
var _installPrompt=null;
var _isStandalone=window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
function showInstallBtns(on){ ['install-home-btn','install-login-btn'].forEach(function(id){ var b=document.getElementById(id); if(b) b.style.display=on?'flex':'none'; }); }
window.addEventListener('beforeinstallprompt',function(e){
  e.preventDefault();
  _installPrompt=e;
  if(!_isStandalone) showInstallBtns(true);
});
window.addEventListener('appinstalled',function(){ showInstallBtns(false); });
var _isIOS=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
if(_isIOS&&!_isStandalone) showInstallBtns(true);
// 카카오톡에서 링크를 열면 카톡 안 브라우저라 설치가 안 됨 → 기본 브라우저(크롬·사파리)로 다시 열기
if(/KAKAOTALK/i.test(navigator.userAgent)&&!_isStandalone){
  try{ if(!sessionStorage.getItem('kakaoOut')){ sessionStorage.setItem('kakaoOut','1'); location.href='kakaotalk://web/openExternal?url='+encodeURIComponent(location.href); } }catch(e){}
}
window.doInstall=async function(){
  if(_installPrompt){
    _installPrompt.prompt();
    var result=await _installPrompt.userChoice;
    if(result.outcome==='accepted'){
      showInstallBtns(false);
      showToast('설치했어요.');
    }
    _installPrompt=null;
    return;
  }
  if(_isIOS){
    var existing=document.getElementById('ios-install-guide'); if(existing){ existing.remove(); return; }
    var g=document.createElement('div');
    g.id='ios-install-guide';
    g.style.cssText='position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#fff;border:.5px solid #e8e8e4;border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.18);padding:18px 20px;z-index:9500;width:300px;font-size:13px;line-height:1.7;color:#333;';
    g.innerHTML='<div style="font-weight:600;margin-bottom:8px;">아이폰 설치 방법</div>'+
      '1. Safari 하단 <b>공유 버튼</b> <span style="font-size:15px;">&#x2B06;&#xFE0F;</span> 탭<br>'+
      '2. <b>홈 화면에 추가</b> 선택<br>'+
      '3. 우측 상단 <b>추가</b> 탭'+
      '<div onclick="this.parentElement.remove()" style="text-align:center;margin-top:12px;color:#185FA5;font-weight:500;cursor:pointer;">확인</div>';
    document.body.appendChild(g);
  }
};
// 스플래시 화면
var splash=document.getElementById('splash-screen');
if(splash){
  setTimeout(function(){
    splash.style.opacity='0';
    setTimeout(function(){ splash.remove(); },400);
  },1000);
}
document.addEventListener('click',function(e){
  var dd=document.getElementById('staff-filter-dd');
  var btn=document.getElementById('staff-filter-btn');
  if(dd&&dd.style.display!=='none'&&!dd.contains(e.target)&&btn&&!btn.contains(e.target)) dd.style.display='none';
});
