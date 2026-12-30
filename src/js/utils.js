// utils.js
export function today() {
  var d = new Date();
  d.setHours(0,0,0,0);
  return d;
}

export function dDiff(endDate) {
  if (!endDate) return NaN;
  var t = today();
  var parts = String(endDate).slice(0,10).split('-');
  var e = new Date(parseInt(parts[0]),parseInt(parts[1])-1,parseInt(parts[2]));
  e.setHours(0,0,0,0);
  return Math.round((e - t) / 86400000);
}

// 자동연장: 종료일 다음 날부터 원래 계약기간(년)만큼 연장된 것으로 보고 다음 종료일까지 셈
function addYearsStr(s, n) {
  var p = String(s).slice(0,10).split('-');
  var d = new Date(parseInt(p[0]) + n, parseInt(p[1]) - 1, parseInt(p[2]));
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}
function termYears(c) {
  if (!c.startDate) return 1;
  var y = Math.round((new Date(c.endDate) - new Date(c.startDate)) / 86400000 / 365.25);
  return y >= 1 ? y : 1;
}
export function nextEnd(c) {
  if (!c.endDate) return '';
  var e = String(c.endDate).slice(0,10);
  if (c.terminated || dDiff(e) >= 0) return e;
  var n = termYears(c), guard = 0;
  while (dDiff(e) < 0 && guard++ < 100) e = addYearsStr(e, n);
  return e;
}
export function lastRenewed(c) {   // 자동연장된 계약의 가장 최근에 지난 종료일 (아니면 '')
  if (!c.endDate || c.terminated || dDiff(c.endDate) >= 0) return '';
  return addYearsStr(nextEnd(c), -termYears(c));
}
export function dLeft(c) { return dDiff(nextEnd(c) || c.endDate); }

export function calcStatus(contract) {
  var d = dDiff(contract.endDate);
  if (isNaN(d)) return 'ok';
  if (d < 0) {
    if (contract.terminated) return 'auto';
    d = dLeft(contract);
    if (d <= 30) return 'urgent';
    if (d <= 90) return 'near';
    return 'auto';
  }
  if (d <= 30) return 'urgent';
  if (d <= 90) return 'near';
  return 'ok';
}

export var STATUS_META = {
  auto:   { label:'자동연장', color:'#185FA5', bg:'#E6F1FB', border:'#B5D4F4' },
  urgent: { label:'긴급',     color:'#A32D2D', bg:'#FCEBEB', border:'#F7C1C1' },
  near:   { label:'임박',     color:'#854F0B', bg:'#FAEEDA', border:'#FAC775' },
  ok:     { label:'여유',     color:'#3B6D11', bg:'#EAF3DE', border:'#C0DD97' },
};

export function fmtDate(dateStr) {
  if (!dateStr) return '-';
  var parts = String(dateStr).slice(0,10).split('-');
  return parts[0] + '.' + parts[1] + '.' + parts[2];
}

export function toInputDate(dateStr) {
  if (!dateStr) return '';
  return String(dateStr).slice(0,10);
}

export function monthKey(dateStr) {
  var d = new Date(dateStr);
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
}

export function monthLabel(key) {
  var parts = key.split('-');
  return parts[0] + '년 ' + parseInt(parts[1]) + '월';
}

export function dDayLabel(d) {
  if (isNaN(d)) return '종료일 미입력';
  if (d < 0) return 'D+' + Math.abs(d) + ' (자동연장)';
  if (d === 0) return 'D-day';
  return 'D-' + d;
}

export function priceLabel(contract) {
  if (contract.priceType === 'management') return '관리비제';
  if (contract.priceType === 'fixed') return '월 고정금액';
  return contract.price ? Number(contract.price).toLocaleString() + '원/식' : '-';
}
