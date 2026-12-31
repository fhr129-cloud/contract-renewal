// ── 복구: 휴지통 · 자동 백업 · 이름→ID 옮기기 ──────────────────────────
import { listenTrash, restoreTrash, purgeOld, listBackups, loadBackupCol, restoreContractFrom, restoreTeamFrom, runAutoBackup, fetchSupports, batchUpdate, getMeta, setMeta, sanitize, getTeam } from './db.js';

var ctx=null;
var TRASH_DAYS=30, LOG_DAYS=365, BACKUP_DAYS=14;
var KIND={contract:'사업장', support:'일정', histRec:'계약 이력', staff:'직원'};
var trashList=[], trashUnsub=null, trashTeam='', backups=null, purged={};

function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function p2(n){ return String(n).padStart(2,'0'); }
function ymd(d){ return d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate()); }
function fmtAt(iso){ var d=new Date(iso); return p2(d.getMonth()+1)+'.'+p2(d.getDate())+' '+p2(d.getHours())+':'+p2(d.getMinutes()); }
function fmtDay(s){ var d=new Date(s+'T00:00:00'); return (d.getMonth()+1)+'월 '+d.getDate()+'일 ('+'일월화수목금토'[d.getDay()]+')'; }
function daysLeft(iso){ return Math.max(0, TRASH_DAYS-Math.floor((Date.now()-new Date(iso).getTime())/86400000)); }

export function initRecover(c){
  ctx=c;
  window.renderRecover=renderRecover;
  window.restoreTrashItem=restoreTrashItem;
  window.openBackupDay=openBackupDay;
  window.closeBackupDay=function(){ var m=document.getElementById('bk-modal'); if(m) m.remove(); };
  window.restoreOneFromBackup=restoreOneFromBackup;
  window.restoreAllFromBackup=restoreAllFromBackup;
  window.backupNow=backupNow;
}

// ── 앱을 열 때 (관리자·팀장): 하루 한 번 자동 백업 ──
export function autoBackupMaybe(){
  if(!(ctx.isAdmin()||ctx.hasEdit())) return;
  var t=ymd(new Date());
  try{ if(localStorage.getItem('bkDone')===t) return; }catch(e){}
  setTimeout(function(){
    runAutoBackup(window.currentUserName||'', BACKUP_DAYS)
      .then(function(){ try{ localStorage.setItem('bkDone',t); }catch(e){} backups=null; })
      .catch(function(e){ console.warn('자동 백업 실패',e); });
  },6000);
}
function backupNow(){
  ctx.showToast('백업하는 중이에요…');
  runAutoBackup(window.currentUserName||'', BACKUP_DAYS).then(function(made){
    ctx.showToast(made?'오늘 백업을 저장했어요.':'오늘 백업은 이미 있어요.'); backups=null; renderRecover();
  }).catch(function(e){ console.error(e); ctx.showToast('백업하지 못했어요.'); });
}

// ── 이름으로 연결된 예전 데이터에 ID 붙이기 (관리자, 팀마다 한 번) ──
var migrating=false;
export async function migrateIdsMaybe(){
  if(migrating||!ctx.isAdmin()||!ctx.ready()) return;
  migrating=true;
  try{
    var flag=await getMeta('idMigr'); if(flag&&flag.done) return;
    var cons=ctx.rawContracts(), byName={}; cons.forEach(function(c){ byName[c.name]=c; });
    var all=await fetchSupports({}), ups=[];
    all.forEach(function(sp){
      var d={};
      if((!sp.type||sp.type==='support')&&!sp.bizId&&sp.bizName&&byName[sp.bizName]) d.bizId=byName[sp.bizName].id;
      if(sp.staffNames&&sp.staffNames.length&&!sp.staffIds) d.staffIds=sp.staffNames.map(function(n){ var st=ctx.staffByName(n); return st&&st.id?st.id:null; });
      if(Object.keys(d).length) ups.push({id:sp.id,data:d});
    });
    var cups=[];
    cons.forEach(function(c){ if(c.resp&&!c.respId){ var st=ctx.staffByName(c.resp); if(st&&st.id) cups.push({id:c.id,data:{respId:st.id}}); } });
    await batchUpdate('supports',ups); await batchUpdate('contracts',cups);
    await setMeta('idMigr',{done:true, at:new Date().toISOString(), supports:ups.length, contracts:cups.length});
    console.info('ID 연결 완료', getTeam(), ups.length, cups.length);
  }catch(e){ console.warn('ID 연결 옮기기 실패 (다음에 다시)',e); }
  finally{ migrating=false; }
}

// ── 관리 → 복구 탭 ──
function renderRecover(){
  var el=document.getElementById('admin-recover'); if(!el) return;
  var team=getTeam();
  if(!purged[team]){ purged[team]=1; purgeOld(TRASH_DAYS,LOG_DAYS).catch(function(){}); }
  if(trashTeam!==team||!trashUnsub){
    if(trashUnsub) trashUnsub();
    trashTeam=team; trashList=null;
    trashUnsub=listenTrash(function(l){ trashList=l; paint(); }, function(e){ console.warn('휴지통',e); trashList=[]; paint(); });
  }
  if(!backups){ backups='loading'; listBackups().then(function(l){ backups=l; paint(); }).catch(function(e){ console.warn(e); backups=[]; paint(); }); }
  paint();
}
function paint(){
  var el=document.getElementById('admin-recover'); if(!el||el.style.display==='none') return;
  var team=getTeam(), today=ymd(new Date());
  var tl=(trashList||[]).slice().sort(function(a,b){ return String(b.at).localeCompare(String(a.at)); });
  var th=trashList===null?'<div class="rc-empty">불러오는 중…</div>':!tl.length?'<div class="rc-empty">비어 있어요.</div>':tl.map(function(t){
    return '<div class="rc-row"><span class="rc-tag">'+esc(KIND[t.kind]||t.kind)+'</span>'+
      '<div class="rc-main"><div class="rc-name">'+esc(t.name||'-')+'</div><div class="rc-sub">'+esc(t.by||'-')+' · '+fmtAt(t.at)+' · '+daysLeft(t.at)+'일 남음</div></div>'+
      '<button class="btn sm" onclick="restoreTrashItem(\''+t.col+'\',\''+t.id+'\')">되돌리기</button></div>';
  }).join('');
  var bl=backups==='loading'||!backups?null:backups;
  var hasToday=bl&&bl.some(function(b){ return b.date===today; });
  var cKey=team==='cs'?'cs_contracts':'contracts', sKey=team==='cs'?'cs_supports':'supports';
  var bh=!bl?'<div class="rc-empty">불러오는 중…</div>':(!bl.length?'<div class="rc-empty">아직 백업이 없어요.</div>':bl.map(function(b){
    var cn=b.counts||{};
    return '<div class="rc-row"><div class="rc-main"><div class="rc-name">'+fmtDay(b.date)+'</div><div class="rc-sub">사업장 '+(cn[cKey]||0)+' · 일정 '+(cn[sKey]||0).toLocaleString()+(b.by?' · '+esc(b.by):'')+'</div></div>'+
      '<button class="btn sm" onclick="openBackupDay(\''+b.date+'\')">살펴보기</button></div>';
  }).join(''));
  el.innerHTML=
    '<div class="card staff-card rc-card"><div class="rc-head"><span>휴지통</span><span class="rc-hint">'+TRASH_DAYS+'일 지나면 자동으로 비워져요</span></div>'+th+'</div>'+
    '<div class="card staff-card rc-card"><div class="rc-head"><span>자동 백업</span><span class="rc-hint">매일 한 번 · '+BACKUP_DAYS+'일치</span></div>'+bh+
      '<div class="rc-row rc-foot">'+(bl&&!hasToday?'<span>오늘 백업 아직 없음</span><button class="btn sm" onclick="backupNow()">지금 저장</button>':'<span>파일로 받아두기 (한 달에 한 번)</span><button class="btn sm" onclick="downloadBackup()">파일 받기</button>')+'</div>'+
    '</div>';
}
async function restoreTrashItem(col,id){
  var t=(trashList||[]).filter(function(x){ return x.col===col&&x.id===id; })[0]; if(!t) return;
  if(!confirm((KIND[t.kind]||'')+' "'+t.name+'"을(를) 되돌릴까요?')) return;
  try{
    await restoreTrash(t);
    if(t.kind==='contract'&&window.logContract) window.logContract(t.docId,t.name,'restore',[]);
    if(t.kind==='histRec'&&window.logContract) window.logContract(t.docId,t.name,'restore',[{f:'계약 이력',a:'-',b:'되돌림'}]);
    ctx.showToast(t.kind==='staff'?'직원을 되돌렸어요. 로그인은 직원 관리에서 한 번 저장해야 열려요.':'되돌렸어요.');
  }catch(e){ console.error(e); ctx.showToast('되돌리지 못했어요.'); }
}

// ── 백업 하루 살펴보기: 지금과 다른 사업장만 보여주고 하나씩/전체 되돌리기 ──
var bkView=null;
function strip(d){ var o={}; Object.keys(d||{}).sort().forEach(function(k){ if(['id','updatedAt','createdAt','editedAt','editedBy','respId'].indexOf(k)<0) o[k]=d[k]; }); return JSON.stringify(sanitize(o)); }
async function openBackupDay(date){
  window.closeBackupDay();
  var m=document.createElement('div'); m.id='bk-modal'; m.className='modal-overlay open';
  m.innerHTML='<div class="modal" style="width:520px;"><div class="modal-header"><h3>'+fmtDay(date)+' 백업</h3><button class="btn sm" onclick="closeBackupDay()"><i class="ti ti-x"></i></button></div><div class="modal-body" id="bk-body"><div class="rc-empty">불러오는 중…</div></div></div>';
  m.addEventListener('click',function(e){ if(e.target===m) window.closeBackupDay(); });
  document.body.appendChild(m);
  try{
    var list=await loadBackupCol(date,'contracts',true);
    var cur={}; ctx.rawContracts().forEach(function(c){ cur[c.id]=c; });
    var rows=[], same=0, bkIds={};
    (list||[]).forEach(function(x){
      bkIds[x.id]=1;
      var now=cur[x.id], st=!now?'gone':(strip(now)!==strip(x.d)?'diff':'same');
      if(st==='same') same++; else rows.push({id:x.id,name:sanitize(x.d.name||''),st:st});
    });
    var added=Object.keys(cur).filter(function(id){ return !bkIds[id]; }).length;
    rows.sort(function(a,b){ return a.st===b.st?a.name.localeCompare(b.name,'ko'):(a.st==='gone'?-1:1); });
    bkView={date:date};
    var body=document.getElementById('bk-body'); if(!body) return;
    body.innerHTML=
      '<div class="rc-sub" style="margin-bottom:10px;">'+(rows.length?'그날과 지금이 다른 사업장이에요. 같은 곳 '+same+'곳':'사업장 '+same+'곳 모두 지금과 같아요.')+(added?' · 그 뒤에 새로 생긴 곳 '+added+'곳':'')+'</div>'+
      (rows.length?rows.map(function(r){
        return '<div class="rc-row"><span class="rc-tag '+(r.st==='gone'?'rc-red':'')+'">'+(r.st==='gone'?'지금 없음':'달라짐')+'</span><div class="rc-main"><div class="rc-name">'+esc(r.name)+'</div></div>'+
          '<button class="btn sm" onclick="restoreOneFromBackup(\''+r.id+'\')">이 날로 되돌리기</button></div>';
      }).join(''):'')+
      '<div class="rc-all"><button class="btn danger" onclick="restoreAllFromBackup()">'+(getTeam()==='cs'?'CS':'FS')+' 전체를 이 날로 되돌리기</button></div>';
  }catch(e){ console.error(e); var b2=document.getElementById('bk-body'); if(b2) b2.innerHTML='<div class="rc-empty">불러오지 못했어요.</div>'; }
}
async function restoreOneFromBackup(id){
  if(!bkView) return;
  if(!confirm('이 사업장의 계약 정보와 계약 이력을 '+fmtDay(bkView.date)+' 상태로 되돌릴까요?')) return;
  try{
    var d=await restoreContractFrom(bkView.date,id);
    if(window.logContract) window.logContract(id,d.name||'','restore',[{f:'백업',a:'-',b:fmtDay(bkView.date)+' 상태'}]);
    ctx.showToast('되돌렸어요.'); openBackupDay(bkView.date);
  }catch(e){ console.error(e); ctx.showToast('되돌리지 못했어요.'); }
}
async function restoreAllFromBackup(){
  if(!bkView) return;
  var T=getTeam()==='cs'?'CS':'FS';
  var typed=prompt(T+' 사업장·계약 이력·운영지원 일정 전체를 '+fmtDay(bkView.date)+' 상태로 되돌려요.\n그 뒤에 생긴 사업장과 일정은 휴지통으로 가요.\n\n진행하려면 "되돌리기"라고 입력하세요.');
  if(typed===null) return;
  if(typed.trim()!=='되돌리기'){ ctx.showToast('입력이 달라서 그만뒀어요.'); return; }
  try{
    ctx.showToast('되돌리는 중이에요…');
    await restoreTeamFrom(bkView.date, window.currentUserName||'');
    ctx.showToast(T+' 전체를 되돌렸어요.'); window.closeBackupDay();
  }catch(e){ console.error(e); ctx.showToast('되돌리지 못했어요.'); }
}
