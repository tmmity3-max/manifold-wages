import {
  DAYS, parseTime, fmtTime, fmtTime12, fmtDur, weekStart, addDays,
  fmtDate, dueBefore, calcWorkerWeek, effectiveWorker, SNAPSHOT_FIELDS, weekDuties, SETTING_CHOICES,
} from './calc.js';
import { monthReport, addMonths, monthName, pfCeiling } from './monthly.js';
import { importWorkbook } from './importer.js';
import { emptyState, cleanSettings } from './sync.js';
import * as cloud from './cloud.js';
import { showLogin, openUsers, openMyPassword } from './login.js';

const OLD_KEY = 'wages-app-v1';   // where versions without logins kept the data, in this browser
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => (Math.round((Number(v) || 0) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const PAY_LABEL = { bank: 'By Bank', cash: 'By Cash', 'cash-exact': 'By Cash (exact, no rounding)' };

// ---------- state ----------
let state = emptyState();   // filled from Firestore after login
let curWeek = weekStart(todayISO());

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
let saveTimer;
/** Something changed: send it shortly. Edits in the duty pop-up wait for its Save button. */
function save() {
  clearTimeout(saveTimer);
  if (!$('#dlgWeek').open) saveTimer = setTimeout(saveNow, 600);
  cloud.refreshStatus();
}
function saveNow() {
  clearTimeout(saveTimer);
  return cloud.flush().then(() => true, e => { console.error(e); alert('The last change could not be saved online: ' + (e.code || e.message)); return false; });
}
window.addEventListener('beforeunload', ev => {
  if (!cloud.hasUnsaved()) return;
  if (!$('#dlgWeek').open) saveNow();
  ev.preventDefault();   // the browser asks before closing while something is not saved yet
});

const S = () => state.settings;
// workers shown for a week: active ones, plus anyone who has entries in that week
function sortedWorkers(all = false) {
  const wk = state.weeks[curWeek];
  return state.workers.filter(w => all || w.active !== false || wk?.entries?.[w.id])
    .sort((a, b) => (Number(a.sl) || 0) - (Number(b.sl) || 0) || a.name.localeCompare(b.name));
}
function getWeek(key, create = false) {
  let w = state.weeks[key];
  if (!w && create) w = state.weeks[key] = { holidays: [true, false, false, false, false, false, false], dutyOverride: Array(7).fill(null), entries: {} };
  return w;
}
function getEntry(key, worker, create = false) {
  const wk = getWeek(key, create);
  if (!wk) return null;
  let e = wk.entries[worker.id];
  if (!e && create) {
    e = wk.entries[worker.id] = {
      ...Object.fromEntries(SNAPSHOT_FIELDS.map(f => [f, worker[f] ?? null])),
      days: Array.from({ length: 7 }, () => ({ in: '', out: '', brk: null, manualHr: null, manualOT: null, leave: false })),
      pfEsi: 0, advance: 0, adjust: 0,
    };
  }
  return e;
}
function computeRow(worker, key = curWeek) {
  return calcWorkerWeek(worker, getWeek(key), S(), dueBefore(worker, state.weeks, key, S()));
}
/** Worker settings changed: apply to this week and later weeks that already have entries. */
function pushWorkerToEntries(worker, field) {
  if (!SNAPSHOT_FIELDS.includes(field)) return;
  for (const k of Object.keys(state.weeks)) if (k >= curWeek) {
    const e = state.weeks[k].entries?.[worker.id]; if (e) e[field] = worker[field] ?? null;
  }
}

// ---------- main list: one row per worker, duty is entered in the pop-up ----------
const COLS = 13;
function render() {
  $('#companyName').textContent = state.companyName || 'Weekly Wages';
  document.title = (state.companyName || 'Weekly Wages') + ' – ' + fmtDate(curWeek);
  $('#weekDate').value = curWeek;
  const label = `${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))}`;
  $('#weekLabel').textContent = label;
  $('#printTitle').textContent = `${state.companyName || 'Weekly Wages'} — Wages for ${label}`;
  const workers = sortedWorkers();
  $('#empty').classList.toggle('hidden', workers.length > 0);
  const f = S().otFactor;

  let h = `<thead><tr><th>Sl</th><th class="l">Worker name</th><th>Weekly<br>wages ₹</th><th>Extra OT<br>${f}x</th><th>Paid by</th>
    <th>Days<br>worked</th><th>Total<br>Hr</th><th>Total<br>O.T</th><th>TOTAL<br>(OT weighted)</th><th>Total<br>wages</th><th>Deduct /<br>Adjust</th><th>Payable</th><th class="no-print">Duty</th></tr></thead><tbody>`;

  const grand = { hr: 0, ot: 0, tot: 0, wages: 0, pay: 0 };
  for (const g of ['bank', 'cash', 'cash-exact']) {
    const list = workers.filter(w => (effectiveWorker(w, getEntry(curWeek, w)).payMode || 'bank') === g);
    if (!list.length) continue;
    h += `<tr class="sec"><td colspan="${COLS}">${PAY_LABEL[g]}</td></tr>`;
    const sub = { hr: 0, ot: 0, tot: 0, wages: 0, pay: 0 };
    for (const w of list) {
      const r = computeRow(w);
      const e = getEntry(curWeek, w);
      const ew = effectiveWorker(w, e);
      const days = daysWorked(r);
      sub.hr += r.totalHr; sub.ot += r.totalOT; sub.tot += r.total; sub.wages += r.wages; sub.pay += r.payable;
      h += `<tr data-w="${w.id}"><td>${esc(w.sl)}</td>
        <td class="l"><b>${esc(w.name)}</b></td>
        <td><input class="wage" data-wage="${w.id}" value="${esc(ew.weeklyWages ?? '')}" inputmode="decimal"></td>
        <td><select data-ot="${w.id}"><option value="1.5" ${ew.otMode !== '1' ? 'selected' : ''}>Yes</option><option value="1" ${ew.otMode === '1' ? 'selected' : ''}>No</option></select></td>
        <td><select data-pay="${w.id}">${Object.entries(PAY_LABEL).map(([k, v]) => `<option value="${k}" ${(ew.payMode || 'bank') === k ? 'selected' : ''}>${k === 'cash-exact' ? 'Cash (exact)' : v.replace('By ', '')}</option>`).join('')}</select></td>
        <td class="num" data-c="days-${w.id}">${daysHtml(r)}</td>`;
      h += rowTotalsHtml(r, w.id);
      h += `<td class="no-print"><button class="dutybtn ${days ? '' : 'primary'}" data-open="${w.id}">${days ? 'Edit duty' : '+ Add duty'}</button></td></tr>`;
    }
    h += `<tr class="subtot"><td></td><td class="l">Total (${PAY_LABEL[g]})</td><td colspan="4"></td>
      <td class="num">${fmtDur(sub.hr)}</td><td class="num">${fmtDur(sub.ot)}</td><td class="num">${fmtDur(sub.tot)}</td><td class="num">${money(sub.wages)}</td><td></td><td class="num">${money(sub.pay)}</td><td class="no-print"></td></tr>`;
    for (const k in grand) grand[k] += sub[k];
  }
  if (workers.length) {
    h += `<tr class="grand"><td></td><td class="l">Grand total</td><td colspan="4"></td>
      <td class="num">${fmtDur(grand.hr)}</td><td class="num">${fmtDur(grand.ot)}</td><td class="num">${fmtDur(grand.tot)}</td><td class="num">${money(grand.wages)}</td><td></td><td class="num">${money(grand.pay)}</td><td class="no-print"></td></tr>`;
  }
  h += '</tbody>';
  $('#grid').innerHTML = h;
}
const daysWorked = r => r.days.filter(d => d.working || d.ot).length;
const leaveDays = r => r.days.filter(d => d.leave).length;
const daysHtml = r => `${daysWorked(r) || ''}${leaveDays(r) ? `<br><span class="tag leave">${leaveDays(r)} leave</span>` : ''}`;
function rowTotalsHtml(r, id) {
  const adj = -r.pfEsi - r.advance + r.adjust;
  return `<td class="num" data-c="hr-${id}">${fmtDur(r.totalHr)}</td><td class="num" data-c="ot-${id}">${fmtDur(r.totalOT)}</td>
    <td class="num" data-c="tot-${id}">${fmtDur(r.total)}</td><td class="num" data-c="wg-${id}">${money(r.wages)}</td>
    <td class="num" data-c="adj-${id}">${adj ? money(adj) : ''}</td><td class="num" data-c="pay-${id}"><b>${money(r.payable)}</b>${r.due ? `<br><span class="tag">due ${money(r.due)}</span>` : ''}</td>`;
}
// refresh computed cells of one row without rebuilding the table (keeps the cursor where it is)
function refreshRowSoft(id) {
  const w = state.workers.find(x => x.id === id); if (!w) return;
  const r = computeRow(w);
  const tmp = document.createElement('tr'); tmp.innerHTML = rowTotalsHtml(r, id) + `<td data-c="days-${id}">${daysHtml(r)}</td>`;
  for (const c of tmp.children) { const el = document.querySelector(`#grid [data-c="${c.dataset.c}"]`); if (el) el.innerHTML = c.innerHTML; }
}

const is12 = () => S().timeFormat === '12';
/** stored "HH:MM" -> what is shown in the box (24-hour, or 12-hour with AM/PM) */
function showTime(v) {
  const t = parseTime(v);
  return t === null ? (v || '') : is12() ? fmtTime12(t) : fmtTime(t);
}
/** What was typed in an IN/OUT box -> minutes. In 12-hour mode an OUT typed without AM/PM
 *  that would come before IN is read as PM (IN 8 AM, OUT "5" -> 5 PM). */
function typedTime(v, pt, day) {
  let t = parseTime(v);
  if (t === null || !is12() || pt !== 'out' || /[ap]/i.test(v)) return t;
  const tin = parseTime(day?.in);
  if (tin !== null && t < 720 && t <= tin && t + 720 > tin) t += 720;
  return t;
}
function normalizeTimeInput(el, day) {
  const v = el.value.trim();
  if (!v) { el.classList.remove('bad'); return ''; }
  const t = typedTime(v, el.dataset.pt, day);
  if (t === null) { el.classList.add('bad'); return null; }
  el.classList.remove('bad');
  el.value = showTime(fmtTime(t));
  return fmtTime(t);
}

$('#grid').addEventListener('input', ev => {
  const el = ev.target;
  if (!el.dataset.wage) return;
  const w = state.workers.find(x => x.id === el.dataset.wage);
  const e = getEntry(curWeek, w, true);
  const n = parseFloat(el.value);
  e.weeklyWages = isNaN(n) ? 0 : n;
  if (!isNaN(n)) w.weeklyWages = n;   // also the default for new weeks
  save(); refreshRowSoft(w.id);
});
$('#grid').addEventListener('change', ev => {
  const el = ev.target;
  const id = el.dataset.ot || el.dataset.pay; if (!id) return;
  const w = state.workers.find(x => x.id === id);
  const field = el.dataset.ot ? 'otMode' : 'payMode';
  w[field] = el.value;
  getEntry(curWeek, w, true)[field] = el.value;
  pushWorkerToEntries(w, field);   // this week and later weeks
  save(); render();
});
$('#grid').addEventListener('keydown', ev => {
  const el = ev.target;
  if (ev.key === 'Enter' && el.matches('input.wage')) {
    ev.preventDefault();
    const all = [...document.querySelectorAll('#grid input.wage')];
    const next = all[all.indexOf(el) + 1];
    if (next) next.focus(), next.select();
  }
});
$('#grid').addEventListener('click', ev => {
  const b = ev.target.closest('[data-open]');
  if (b) openWeekDialog(b.dataset.open);
});

/** "8", "8:00", "7.5", "7:30" -> minutes; blank -> null (use default) */
function parseDuration(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d+):(\d{1,2})$/);
  if (m) return +m[1] * 60 + +m[2];
  const n = parseFloat(s);
  return isNaN(n) ? null : Math.round(n * 60);
}

// ---------- week navigation ----------
$('#prevWeek').onclick = () => { curWeek = addDays(curWeek, -7); render(); };
$('#nextWeek').onclick = () => { curWeek = addDays(curWeek, 7); render(); };
$('#weekDate').onchange = e => { if (e.target.value) { curWeek = weekStart(e.target.value); render(); } };

// ---------- duty pop-up: one worker, full week ----------
let dlgWorkerId = null;
function openWeekDialog(id) {
  saveNow();   // from here on, unsent changes are the ones made in this pop-up (for Cancel)
  dlgWorkerId = id;
  renderWeekDialog();
  const d = $('#dlgWeek'); if (!d.open) d.showModal();
  // start on the first day without an IN time
  const ins = [...d.querySelectorAll('[data-pt="in"]')];
  const first = ins.find(x => !x.value) || ins[0];
  if (first) first.focus();
}
function weekDialogHtml() {
  const w = state.workers.find(x => x.id === dlgWorkerId); if (!w) return '';
  const wk = getWeek(curWeek); const e = getEntry(curWeek, w);
  const r = computeRow(w); const ew = effectiveWorker(w, e);
  const hol = DAYS.map((_, i) => wk?.holidays?.[i] ?? (i === 0));
  const list = sortedWorkers(); const idx = list.findIndex(x => x.id === w.id);
  const k = (key, html) => `<span data-k="${key}">${html}</span>`;
  let h = `<div class="dh2"><h2>Duty: ${esc(w.name)} <small>(${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))})</small></h2>
    <span class="noprint">
    <button data-nav="-1" ${idx <= 0 ? 'disabled' : ''}>◀ Prev worker</button>
    <button data-nav="1" ${idx >= list.length - 1 ? 'disabled' : ''}>Next worker ▶</button>
    <button data-act="print">Print</button></span></div><div class="body">
    <div class="winfo"><span>Sl <b>${esc(w.sl)}</b></span><span>Weekly wages <b>₹${money(ew.weeklyWages)}</b></span>
      <span>Extra OT ${S().otFactor}x: <b>${ew.otMode === '1' ? 'No' : 'Yes'}</b></span><span>${PAY_LABEL[ew.payMode || 'bank']}</span>
      <span>Rate ${k('rate', '₹' + money(r.rate))}/hr</span>${w.bankAcct ? `<span>A/c ${esc(w.bankAcct)}${w.ifsc ? ' · ' + esc(w.ifsc) : ''}</span>` : ''}</div>
    <table class="duty"><thead><tr><th>Day</th><th>Date</th><th title="Applies to all workers this week">Holiday</th><th title="This worker is on leave: no hours, no wages for the day">Leave</th><th title="Full-day hours for this day (all workers)">Full day</th><th>IN</th><th>OUT</th><th>Break</th><th>Hours worked</th><th>Working hr</th><th>Over time</th><th>Total hr<br>(OT x${r.otFactor})</th><th title="For a paid holiday, leave or a day with no IN/OUT: type the hours here">Manual Hr / O.T<br><small>(only if no IN/OUT)</small></th></tr></thead><tbody>`;
  DAYS.forEach((dn, i) => {
    const d = e?.days?.[i] || {}; const dr = r.days[i];
    const lv = !!d.leave; const dis = lv ? 'disabled' : '';
    h += `<tr class="${lv ? 'leave' : hol[i] ? 'hol' : ''}"><td><b>${dn}</b></td><td>${fmtDate(addDays(curWeek, i))}</td>
      <td><input type="checkbox" data-hol="${i}" ${hol[i] ? 'checked' : ''}></td>
      <td><input type="checkbox" data-leave="${i}" ${lv ? 'checked' : ''}></td>
      <td><input class="tin" data-wd="${i}" value="${fmtDur(dr.dutyMin)}"></td>
      <td><input class="tin big" data-pt="in" data-d="${i}" value="${esc(showTime(d.in))}" placeholder="${lv ? 'Leave' : 'IN'}" inputmode="${is12() ? 'text' : 'decimal'}" ${dis}></td>
      <td><input class="tin big" data-pt="out" data-d="${i}" value="${esc(showTime(d.out))}" placeholder="${lv ? 'Leave' : 'OUT'}" inputmode="${is12() ? 'text' : 'decimal'}" ${dis}></td>
      <td><input class="tin" data-pt="brk" data-d="${i}" value="${d.brk === null || d.brk === undefined || d.brk === '' ? '' : fmtDur(d.brk)}" placeholder="${fmtDur(S().breakMin)}" title="Blank = default break" ${dis}></td>
      <td class="num">${k('hw' + i, dr.hourWork ? fmtDur(dr.hourWork) : '')}</td><td class="num">${k('wh' + i, dr.working ? fmtDur(dr.working) : '')}</td>
      <td class="num otc">${k('ot' + i, dr.ot ? fmtDur(dr.ot) : '')}</td><td class="num">${k('tw' + i, dr.totalWorking ? fmtDur(dr.totalWorking) : '')}</td>
      <td><input class="tin" data-pt="manualHr" data-d="${i}" value="${d.manualHr ? fmtDur(d.manualHr) : ''}" placeholder="Hr" ${dis}> <input class="tin" data-pt="manualOT" data-d="${i}" value="${d.manualOT ? fmtDur(d.manualOT) : ''}" placeholder="OT" ${dis}></td></tr>`;
  });
  h += `</tbody><tfoot><tr><td colspan="8">Total (${k('days', daysWorked(r) + ' days' + (leaveDays(r) ? ', ' + leaveDays(r) + ' leave' : ''))})</td><td class="num">${k('thw', fmtDur(r.days.reduce((a, d) => a + d.hourWork, 0)))}</td><td class="num">${k('thr', fmtDur(r.totalHr))}</td><td class="num">${k('tot', fmtDur(r.totalOT))}</td><td class="num">${k('ttl', fmtDur(r.total))}</td><td></td></tr></tfoot></table>
    <p class="hint noprint">Type times as ${is12() ? '7, 7:30, 5:30 pm or 530p (an OUT without am/pm after a morning IN is taken as PM)' : '7, 730, 7:30 or 17.30 (24-hour); 5:30 pm also works'}. Enter moves to the next box. Hours worked = OUT − IN − break. Up to the full day counts as working hours, the rest is overtime. Holiday and Full day apply to every worker this week. Tick Leave for a day this worker was on leave: no hours and no wages for that day.</p>
    <div class="paygrid">
      <div><span>Weekly wages (₹)</span><input data-pf="weeklyWages" value="${esc(ew.weeklyWages ?? '')}"></div>
      <div><span>Total Hr + O.T × ${r.otFactor}</span><b>${k('p-total', fmtDur(r.total) + ' hr')}</b></div>
      <div><span>Rate per hour (weekly ÷ ${Number(ew.basisHours) || S().weekBasisHours})</span><b>${k('p-rate', money(r.rate))}</b></div>
      <div class="big"><span>Total wages</span>${k('p-wages', money(r.wages))}</div>
      <div><span>Deduction PF/ESI (−)</span><input data-pf="pfEsi" value="${esc(e?.pfEsi || '')}"></div>
      <div><span>Advance recovered (−)</span><input data-pf="advance" value="${esc(e?.advance || '')}"></div>
      <div><span>Other adjustment (+/−)</span><input data-pf="adjust" value="${esc(e?.adjust || '')}"></div>
      <div><span>Total payable</span><b>${k('p-tp', money(r.totalPayable))}</b></div>
      ${ew.payMode === 'cash' ? `<div><span>Due brought forward</span><b>${k('p-bf', money(r.net - r.totalPayable))}</b></div><div><span>Net wages payable</span><b>${k('p-net', money(r.net))}</b></div><div><span>Due carried forward</span><b>${k('p-due', money(r.due))}</b></div>` : ''}
      <div class="big"><span>Wages payable</span>${k('p-pay', '₹ ' + money(r.payable))}</div>
    </div></div>
    <div class="foot noprint"><button data-act="cancel">Cancel</button><button data-act="save" class="primary">Save</button></div>`;
  return h;
}
function renderWeekDialog() { $('#dlgWeek').innerHTML = weekDialogHtml(); }
// recalculate the numbers while typing, without touching the input boxes
function updateDialogNumbers() {
  const tmp = document.createElement('div'); tmp.innerHTML = weekDialogHtml();
  for (const el of $('#dlgWeek').querySelectorAll('[data-k]')) {
    const n = tmp.querySelector(`[data-k="${el.dataset.k}"]`); if (n) el.innerHTML = n.innerHTML;
  }
}
$('#dlgWeek').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'save') { saveNow(); $('#dlgWeek').close(); }
  else if (b.dataset.act === 'cancel') cancelWeekDialog();
  else if (b.dataset.act === 'print') { document.body.classList.add('print-dialog'); window.print(); document.body.classList.remove('print-dialog'); }
  else if (b.dataset.nav) {
    const list = sortedWorkers(); const i = list.findIndex(x => x.id === dlgWorkerId) + Number(b.dataset.nav);
    if (list[i]) openWeekDialog(list[i].id);
  }
});
function cancelWeekDialog() {
  cloud.discardUnsent();
  $('#dlgWeek').close(); render();   // redraw at once: the close event can come a moment later
}
$('#dlgWeek').addEventListener('cancel', ev => { ev.preventDefault(); cancelWeekDialog(); });   // Esc key = Cancel
$('#dlgWeek').addEventListener('close', () => render());
// live: store what is typed and recalculate
$('#dlgWeek').addEventListener('input', ev => {
  const el = ev.target; const w = state.workers.find(x => x.id === dlgWorkerId); if (!w) return;
  if (!el.dataset.pt && !el.dataset.pf) return;
  const e = getEntry(curWeek, w, true); const v = el.value.trim();
  if (el.dataset.pt) {
    const d = e.days[+el.dataset.d]; const pt = el.dataset.pt;
    if (pt === 'in' || pt === 'out') {
      const t = v ? typedTime(v, pt, d) : null;
      if (v && t === null) return;           // half-typed: wait
      d[pt] = v ? fmtTime(t) : '';
    } else d[pt] = parseDuration(v);
  } else {
    const n = parseFloat(v); e[el.dataset.pf] = isNaN(n) ? 0 : n;
    if (el.dataset.pf === 'weeklyWages' && !isNaN(n)) w.weeklyWages = n;
  }
  save(); updateDialogNumbers();
});
$('#dlgWeek').addEventListener('change', ev => {
  const el = ev.target;
  if (el.dataset.pt === 'in' || el.dataset.pt === 'out') {
    const w = state.workers.find(x => x.id === dlgWorkerId);
    const d = getEntry(curWeek, w, true).days[+el.dataset.d];
    const v = normalizeTimeInput(el, d);
    if (v !== null && d[el.dataset.pt] !== v) { d[el.dataset.pt] = v; save(); updateDialogNumbers(); }
  }
  else if (el.dataset.leave !== undefined) {
    const w = state.workers.find(x => x.id === dlgWorkerId);
    const d = getEntry(curWeek, w, true).days[+el.dataset.leave];
    d.leave = el.checked;
    if (el.checked) Object.assign(d, { in: '', out: '', brk: null, manualHr: null, manualOT: null });   // leave = no wages
    save(); renderWeekDialog();
    $('#dlgWeek').querySelector(`[data-leave="${el.dataset.leave}"]`)?.focus();
  }
  else if (el.dataset.hol !== undefined) {
    const wk = getWeek(curWeek, true); const i = +el.dataset.hol;
    wk.holidays[i] = el.checked; wk.dutyOverride[i] = null; save(); renderWeekDialog();
  } else if (el.dataset.wd !== undefined) {
    const wk = getWeek(curWeek, true); wk.dutyOverride[+el.dataset.wd] = parseDuration(el.value); save(); renderWeekDialog();
  }
});
$('#dlgWeek').addEventListener('keydown', ev => {
  const el = ev.target;
  if (ev.key !== 'Enter' || !el.matches('input:not([type=checkbox])')) return;
  ev.preventDefault();
  el.dispatchEvent(new Event('change', { bubbles: true }));
  // IN → OUT → next day's IN; other boxes: the next box
  const sel = el.dataset.pt === 'in' ? `[data-pt="out"][data-d="${el.dataset.d}"]`
    : el.dataset.pt === 'out' ? `[data-pt="in"][data-d="${+el.dataset.d + 1}"]` : null;
  const fields = [...$('#dlgWeek').querySelectorAll('input:not([type=checkbox])')];
  const next = (sel && $('#dlgWeek').querySelector(sel)) || fields[fields.indexOf(el) + 1];
  if (next) { next.focus(); next.select?.(); }
});

// ---------- monthly earnings, PF and ESI ----------
let curMonth = null;
function openMonth() {
  // the month of today when this week is on screen, else the month the week on screen ends in
  curMonth = (weekStart(todayISO()) === curWeek ? todayISO() : addDays(curWeek, 6)).slice(0, 7);
  renderMonth();
  $('#dlgMonth').showModal();
}
const rupees = v => (Math.round(v) || 0).toLocaleString('en-IN');
const MONTH_COLS = [   // [heading, field, kind, group]
  ['Days', 'days', 'n', 0], ['Leave', 'leave', 'n', 0], ['Working<br>Hr', 'hr', 'h', 0], ['Over<br>time', 'ot', 'h', 0],
  ['Normal<br>earnings', 'normal', 'm', 1], ['Overtime<br>earnings', 'overtime', 'm', 1], ['Gross<br>earnings', 'gross', 'm b', 1],
  ['PF<br>wages', 'pfWages', 'r', 2], ['PF', 'pf', 'r', 2], ['ESI<br>wages', 'esiWages', 'r', 2], ['ESI', 'esi', 'r', 2], ['PF + ESI<br>due', 'due', 'r b', 2], ['Already cut<br>in weekly pay', 'cut', 'm', 2], ['Balance<br>to cut', 'balance', 'm b', 2],
  ['Pension<br>EPS', 'eps', 'r', 3], ['PF', 'epf', 'r', 3], ['EDLI', 'edli', 'r', 3], ['PF<br>admin', 'admin', 'r', 3], ['ESI', 'esiEmployer', 'r', 3], ['Employer<br>total', 'employer', 'r b', 3],
];
const MONTH_GROUPS = ['Attendance', 'Earnings ₹', "From the worker's pay ₹", 'Paid by the employer ₹'];
const monthRows = () => monthReport(sortedWorkers(true), state.weeks, curMonth, S());
function renderMonth() {
  const { rows, total } = monthRows();
  const cells = r => MONTH_COLS.map(([, f, kind]) => {
    const v = r[f], k = kind[0];
    return `<td class="num ${kind.slice(2)}">${k === 'h' ? fmtDur(v) : k === 'm' ? money(v) : k === 'n' ? v || '' : rupees(v)}</td>`;
  }).join('');
  let h = `<div class="dh2"><h2>${esc(state.companyName || 'Weekly Wages')}: earnings, PF and ESI <small>${monthName(curMonth)}${S().monthBy === 'weeks' ? ' (weeks ending in this month)' : ''}</small></h2>
    <span class="noprint"><button data-m="-1" title="Previous month">◀</button> <input type="month" id="monthPick" value="${curMonth}" aria-label="Month"> <button data-m="1" title="Next month">▶</button>
    <button data-act="xlsx">Export Excel</button> <button data-act="print">Print</button> <button class="primary" data-act="close">Close</button></span></div><div class="body">`;
  if (!rows.length) h += `<p>No duty entered in ${monthName(curMonth)}.</p>`;
  else {
    h += `<table><thead><tr><th colspan="2"></th>${MONTH_GROUPS.map((g, i) => `<th colspan="${MONTH_COLS.filter(c => c[3] === i).length}">${g}</th>`).join('')}</tr>
      <tr><th>Sl</th><th>Worker name</th>${MONTH_COLS.map(c => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>`;
    for (const r of rows) h += `<tr><td>${esc(r.worker.sl)}</td><td class="l">${esc(r.worker.name)}${r.overEsiLimit ? '<br><span class="tag warn" style="margin:0">above ESI limit</span>' : ''}</td>${cells(r)}</tr>`;
    h += `</tbody><tfoot><tr><td></td><td class="l">Total</td>${cells(total)}</tr></tfoot></table>`;
  }
  h += `<p class="hint">Gross earnings are wages for hours worked, without advances and adjustments. ${S().monthBy === 'weeks' ? 'Weeks count whole, in the month they end in.' : 'A week that falls in two months is split day by day.'}
    <b>Balance to cut</b> = PF + ESI due − the PF/ESI already cut in weeks ending in this month; enter it as PF/ESI deduction in the last of those weeks.
    PF limit used: ₹${rupees(pfCeiling(curMonth, S()))} a month.${curMonth === '2026-09' ? ' The limit rose to ₹25,000 on 17-Sep-2026, so check September by hand for anyone above ₹15,000.' : ''}
    “Above ESI limit”: someone already covered stays covered until the half-year ends (30 Sep / 31 Mar); after that untick ESI in Workers.
    Rates are in Settings; who is covered is in Workers. A company-wide minimum PF admin charge may apply and is not added. Have your PF/ESI consultant confirm the figures before filing.</p></div>`;
  $('#dlgMonth').innerHTML = h;
}
$('#dlgMonth').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'close') $('#dlgMonth').close();
  else if (b.dataset.act === 'print') { document.body.classList.add('print-month'); window.print(); document.body.classList.remove('print-month'); }
  else if (b.dataset.act === 'xlsx') exportMonth();
  else if (b.dataset.m) { curMonth = addMonths(curMonth, +b.dataset.m); renderMonth(); $('#dlgMonth').querySelector(`[data-m="${b.dataset.m}"]`).focus(); }
});
$('#dlgMonth').addEventListener('change', ev => { if (ev.target.id === 'monthPick' && ev.target.value) { curMonth = ev.target.value; renderMonth(); } });
async function exportMonth() {
  const { rows, total } = monthRows();
  if (!rows.length) { alert('Nothing to export for this month.'); return; }
  let XLSX;
  try { XLSX = await loadXLSX(); } catch (e) { alert('Could not load the Excel library (needs internet).\n' + e.message); return; }
  const side = ['', '', ' (worker)', ' (employer)'];
  const val = r => MONTH_COLS.map(([, f, kind]) => kind[0] === 'h' ? fmtDur(r[f]) : r2(r[f]));
  const out = [[`${state.companyName || 'Weekly Wages'} — Earnings, PF and ESI, ${monthName(curMonth)}`], [],
    ['Sl', 'Worker name', 'UAN', 'ESI number', ...MONTH_COLS.map(([t, f, , g]) => t.replace(/<br>/g, ' ') + (['pf', 'esi', 'epf', 'esiEmployer'].includes(f) ? side[g] : '')), 'Note'],
    ...rows.map(r => [r.worker.sl, r.worker.name, r.worker.uan || '', r.worker.esiNo || '', ...val(r), r.overEsiLimit ? 'Above ESI limit' : '']),
    ['', 'Total', '', '', ...val(total)]];
  const ws = XLSX.utils.aoa_to_sheet(out); ws['!cols'] = [5, 28, 15, 15, ...MONTH_COLS.map(() => 12), 16].map(wch => ({ wch }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, monthName(curMonth));
  XLSX.writeFile(wb, `pf_esi_${curMonth}.xlsx`);
}

// ---------- workers ----------
function openWorkers() {
  const list = sortedWorkers(true);
  let h = `<div class="dh2"><h2>Workers</h2><button data-act="add">+ Add worker</button><button data-act="close" class="primary">Done</button></div><div class="body">
    <table class="wk"><thead><tr><th>Sl</th><th>Name</th><th>Weekly wages ₹</th><th>OT</th><th>Paid</th><th title="Hours the weekly wages are for. Blank = ${S().weekBasisHours}">Wages for hrs</th><th title="This worker's full day on normal days. Blank = ${fmtDur(S().normalDutyMin)}">Full day hrs</th><th>Bank A/c</th><th>IFSC</th><th title="Cash due carried before the first week in this app">Opening due</th><th>Active</th><th title="Covered by PF">PF</th><th title="Covered by ESI">ESI</th><th title="Employer's pension share (EPS). Untick for a worker aged 58 or more">Pension</th><th>UAN</th><th>ESI number</th><th></th></tr></thead><tbody>`;
  for (const w of list) {
    h += `<tr data-id="${w.id}">
      <td style="width:50px"><input type="number" data-f="sl" value="${esc(w.sl)}"></td>
      <td class="nm"><input type="text" data-f="name" value="${esc(w.name)}"></td>
      <td style="width:90px"><input type="number" data-f="weeklyWages" value="${esc(w.weeklyWages)}"></td>
      <td><select data-f="otMode"><option value="1.5" ${w.otMode !== '1' ? 'selected' : ''}>Extra OT ${S().otFactor}x</option><option value="1" ${w.otMode === '1' ? 'selected' : ''}>No extra OT (1x)</option></select></td>
      <td><select data-f="payMode">${Object.entries(PAY_LABEL).map(([k, v]) => `<option value="${k}" ${(w.payMode || 'bank') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
      <td style="width:70px"><input type="number" data-f="basisHours" value="${esc(w.basisHours ?? '')}" placeholder="${S().weekBasisHours}"></td>
      <td style="width:70px"><input type="text" data-f="fullDayMin" value="${w.fullDayMin ? fmtDur(w.fullDayMin) : ''}" placeholder="${fmtDur(S().normalDutyMin)}"></td>
      <td><input type="text" data-f="bankAcct" value="${esc(w.bankAcct ?? '')}"></td>
      <td><input type="text" data-f="ifsc" value="${esc(w.ifsc ?? '')}"></td>
      <td style="width:80px"><input type="number" data-f="openingDue" value="${esc(w.openingDue ?? '')}"></td>
      <td><input type="checkbox" data-f="active" ${w.active !== false ? 'checked' : ''}></td>
      ${['pf', 'esi', 'eps'].map(f => `<td><input type="checkbox" data-f="${f}" ${w[f] !== false ? 'checked' : ''}></td>`).join('')}
      <td><input type="text" data-f="uan" value="${esc(w.uan ?? '')}"></td>
      <td><input type="text" data-f="esiNo" value="${esc(w.esiNo ?? '')}"></td>
      <td><button class="danger" data-del="${w.id}">Remove</button></td></tr>`;
  }
  h += `</tbody></table><p class="hint">Changes here apply from the week on screen (${fmtDate(curWeek)}) onwards; earlier weeks keep the wages and rules they were paid on. Untick Active for someone who has left: their past weeks stay. Untick PF or ESI for someone not covered, and Pension for someone aged 58 or more. Remove deletes the worker and all their entries.</p></div>`;
  const d = $('#dlgWorkers'); d.innerHTML = h; if (!d.open) d.showModal();
}
$('#dlgWorkers').addEventListener('change', ev => {
  const el = ev.target; const tr = el.closest('tr[data-id]'); if (!tr) return;
  const w = state.workers.find(x => x.id === tr.dataset.id); const f = el.dataset.f;
  if (!w) { openWorkers(); return; }   // removed meanwhile by another user
  if (['active', 'pf', 'esi', 'eps'].includes(f)) w[f] = el.checked;
  else if (f === 'fullDayMin') { w.fullDayMin = parseDuration(el.value); el.value = w.fullDayMin ? fmtDur(w.fullDayMin) : ''; }
  else if (['sl', 'weeklyWages', 'basisHours', 'openingDue'].includes(f)) { const n = parseFloat(el.value); w[f] = isNaN(n) ? (f === 'basisHours' ? null : 0) : n; }
  else w[f] = f === 'name' ? el.value.toUpperCase().trim() || w.name : el.value.trim();
  if (f === 'name') el.value = w.name;
  pushWorkerToEntries(w, f);
  save();
});
$('#dlgWorkers').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'close') { $('#dlgWorkers').close(); render(); }
  else if (b.dataset.act === 'add') { addWorker(); openWorkers(); const rows = $('#dlgWorkers').querySelectorAll('tr[data-id]'); const last = [...rows].find(r => r.dataset.id === lastAdded); last?.querySelector('[data-f=name]')?.focus(); }
  else if (b.dataset.del) {
    const w = state.workers.find(x => x.id === b.dataset.del); if (!w) { openWorkers(); return; }
    if (!confirm(`Remove ${w.name} and all their entries? This can't be undone (unless you have a backup).`)) return;
    state.workers = state.workers.filter(x => x.id !== w.id);
    for (const k in state.weeks) delete state.weeks[k].entries[w.id];
    save(); openWorkers();
  }
});
let lastAdded = null;
function addWorker(data = {}) {
  const maxSl = state.workers.reduce((m, w) => Math.max(m, Number(w.sl) || 0), 0);
  const w = { id: uid(), sl: maxSl + 1, name: 'NEW WORKER', weeklyWages: 2100, otMode: '1.5', payMode: 'bank', basisHours: null, bankAcct: '', ifsc: '', openingDue: 0, active: true, ...data };
  state.workers.push(w); lastAdded = w.id; save(); return w;
}

// ---------- settings ----------
const MAY_BE_ZERO = ['pfRate', 'pfEmployerRate', 'epsRate', 'edliRate', 'pfAdminRate', 'esiRate', 'esiEmployerRate', 'esiFreeDaily', 'otLeaveOutMax'];
function openSettings() {
  const s = S();
  const rate = (label, k) => `<label>${label}</label><input data-s="${k}" value="${s[k]}" inputmode="decimal" aria-label="${label}">`;
  const choice = (label, k, o) => `<label>${label}</label><select data-s="${k}" aria-label="${label}">${Object.entries(o).map(([v, t]) => `<option value="${v}" ${s[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  $('#dlgSettings').innerHTML = `<div class="dh2"><h2>Settings</h2></div><div class="body"><div class="form">
    <label>Sheet title (login name stays the same)</label><input data-s="companyName" value="${esc(state.companyName || '')}">
    <label>Time format</label><select data-s="timeFormat"><option value="24" ${s.timeFormat !== '12' ? 'selected' : ''}>24-hour (17:30)</option><option value="12" ${s.timeFormat === '12' ? 'selected' : ''}>12-hour AM / PM (5:30 PM)</option></select>
    <label>Full day on working days (hrs)</label><input data-s="normalDutyMin" value="${fmtDur(s.normalDutyMin)}">
    <label>Full day on Sunday / holiday (hrs)</label><input data-s="holidayDutyMin" value="${fmtDur(s.holidayDutyMin)}">
    <label>Break deducted each day (hrs)</label><input data-s="breakMin" value="${fmtDur(s.breakMin)}">
    <label>Weekly wages are for (hrs)</label><input data-s="weekBasisHours" value="${s.weekBasisHours}">
    <label>Extra OT factor</label><input data-s="otFactor" value="${s.otFactor}">
    <label>Round cash pay down to (₹)</label><input data-s="cashRoundTo" value="${s.cashRoundTo}">
    <h3>Monthly PF and ESI</h3>
    ${choice('Month counts by', 'monthBy', { days: 'Days (each day in its own month)', weeks: 'Whole weeks (month the week ends in)' })}
    ${rate('PF wage limit a month (₹), from 17-Sep-2026', 'pfCeiling')}
    ${rate('PF: worker share (%)', 'pfRate')}
    ${rate('PF: employer share, pension included (%)', 'pfEmployerRate')}
    ${rate('PF: of which pension, EPS (%)', 'epsRate')}
    ${rate('EDLI (%)', 'edliRate')}
    ${rate('PF admin charge (%)', 'pfAdminRate')}
    ${choice('PF: count overtime as wages', 'pfOnOT', { no: 'No', yes: 'Yes' })}
    ${rate('ESI: worker share (%)', 'esiRate')}
    ${rate('ESI: employer share (%)', 'esiEmployerRate')}
    ${rate('ESI wage limit a month (₹)', 'esiLimit')}
    ${rate('ESI: no worker share up to daily average (₹)', 'esiFreeDaily')}
    ${choice('ESI: count overtime as wages', 'esiOnOT', { yes: 'Yes', no: 'No' })}
    ${rate('Most overtime left out of wages (% of gross)', 'otLeaveOutMax')}
    </div><p class="hint">PF and ESI rates were checked in December 2026 from published payroll guides. Months before October 2026 use the earlier PF limit of ₹15,000. Guides differ on overtime for ESI under the new labour code: ask your consultant.</p><p class="hint">Hours can be typed as 8, 7.5 or 7:30. Changing these recalculates every week.</p></div>
    <div class="foot"><button class="primary" data-act="close">Done</button></div>`;
  $('#dlgSettings').showModal();
}
$('#dlgSettings').addEventListener('change', ev => {
  const el = ev.target; const k = el.dataset.s; if (!k) return;
  if (k === 'companyName') state.companyName = el.value.trim();
  else if (SETTING_CHOICES[k]) state.settings[k] = el.value;
  else if (k.endsWith('Min')) { const m = parseDuration(el.value); if (m !== null) state.settings[k] = m; }
  else { const n = parseFloat(el.value); if (n > 0 || (n === 0 && MAY_BE_ZERO.includes(k))) state.settings[k] = n; el.value = state.settings[k]; }
  save();
});
$('#dlgSettings').addEventListener('click', ev => { if (ev.target.dataset.act === 'close') { $('#dlgSettings').close(); render(); } });

// ---------- export ----------
function weekRows() {
  const header = ['Sl', 'Name', 'Paid', 'Account Number', 'IFSC Code', 'Weekly wages'];
  DAYS.forEach(d => header.push(`${d} IN`, `${d} OUT`, `${d} Hr`, `${d} O.T`));
  header.push('Total Hr', 'Total O.T', 'TOTAL', 'Total wages', 'PF/ESI deduction', 'Advance recovered', 'Adjustment', 'Total payable', 'Due b/f', 'Net wages payable', 'Due c/f', 'Wages payable');
  const rows = [header];
  for (const g of ['bank', 'cash', 'cash-exact']) for (const w of sortedWorkers().filter(x => (effectiveWorker(x, getEntry(curWeek, x)).payMode || 'bank') === g)) {
    const r = computeRow(w); const e = getEntry(curWeek, w);
    const row = [w.sl, w.name, PAY_LABEL[g], w.bankAcct || '', w.ifsc || '', Number(effectiveWorker(w, e).weeklyWages) || 0];
    DAYS.forEach((_, i) => { const d = e?.days?.[i] || {}; row.push(d.leave ? 'LEAVE' : showTime(d.in), d.leave ? 'LEAVE' : showTime(d.out), fmtDur(r.days[i].working), fmtDur(r.days[i].ot)); });
    const r2 = v => Math.round(v * 100) / 100;
    row.push(fmtDur(r.totalHr), fmtDur(r.totalOT), fmtDur(r.total), r2(r.wages), r.pfEsi, r.advance, r.adjust, r2(r.totalPayable), r2(r.net - r.totalPayable), r2(r.net), r2(r.due), r2(r.payable));
    rows.push(row);
  }
  return rows;
}
function download(name, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
$('#btnExportCsv').onclick = () => {
  const csv = weekRows().map(r => r.map(c => { const s = String(c ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
  download(`wages_${curWeek}.csv`, new Blob(['\ufeff' + csv], { type: 'text/csv' }));
};
// Excel: one workbook with every worker — Summary, All duty (day by day), and one sheet per worker
const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
function workersInOrder() {
  const out = [];
  for (const g of ['bank', 'cash', 'cash-exact']) for (const w of sortedWorkers().filter(x => (effectiveWorker(x, getEntry(curWeek, x)).payMode || 'bank') === g)) out.push(w);
  return out;
}
function summaryRows() {
  const rows = [['Sl', 'Worker name', 'Weekly wages', `Extra OT ${S().otFactor}x`, 'Paid by', 'Account Number', 'IFSC Code', 'Days worked', 'Leave days', 'Total Hr', 'Total O.T', 'TOTAL (OT weighted)', 'Rate per hour', 'Total wages', 'PF/ESI deduction', 'Advance recovered', 'Adjustment', 'Total payable', 'Due b/f', 'Due c/f', 'Wages payable']];
  const tot = { wages: 0, pay: 0 };
  for (const w of workersInOrder()) {
    const r = computeRow(w); const ew = effectiveWorker(w, getEntry(curWeek, w)); const cash = ew.payMode === 'cash';
    rows.push([w.sl, w.name, Number(ew.weeklyWages) || 0, ew.otMode === '1' ? 'No' : 'Yes', PAY_LABEL[ew.payMode || 'bank'], w.bankAcct || '', w.ifsc || '',
      daysWorked(r), leaveDays(r), fmtDur(r.totalHr), fmtDur(r.totalOT), fmtDur(r.total), r2(r.rate), r2(r.wages), r.pfEsi, r.advance, r.adjust, r2(r.totalPayable),
      cash ? r2(r.net - r.totalPayable) : '', cash ? r2(r.due) : '', r2(r.payable)]);
    tot.wages += r.wages; tot.pay += r.payable;
  }
  rows.push([], ['', 'Grand total', '', '', '', '', '', '', '', '', '', '', '', r2(tot.wages), '', '', '', '', '', '', r2(tot.pay)]);
  return rows;
}
/** one worker's week, laid out like the duty pop-up */
function dutyBlock(w) {
  const r = computeRow(w); const e = getEntry(curWeek, w); const ew = effectiveWorker(w, e);
  const wk = getWeek(curWeek); const hol = DAYS.map((_, i) => wk?.holidays?.[i] ?? (i === 0));
  const rows = [
    [`${w.sl}. ${w.name}`, '', `Weekly wages ${r2(ew.weeklyWages)}`, '', `Extra OT ${S().otFactor}x: ${ew.otMode === '1' ? 'No' : 'Yes'}`, '', PAY_LABEL[ew.payMode || 'bank'], '', `Rate ${r2(r.rate)}/hr`],
    ['Day', 'Date', 'Holiday', 'Leave', 'Full day', 'IN', 'OUT', 'Break', 'Hours worked', 'Working hr', 'Over time', `Total hr (OT x${r.otFactor})`],
  ];
  DAYS.forEach((dn, i) => {
    const d = e?.days?.[i] || {}; const dr = r.days[i];
    rows.push([dn, fmtDate(addDays(curWeek, i)), hol[i] ? 'Yes' : '', d.leave ? 'LEAVE' : '', fmtDur(dr.dutyMin),
      d.leave ? '' : showTime(d.in), d.leave ? '' : showTime(d.out), (d.in || d.out) && !d.leave ? fmtDur(dr.brk) : '',
      dr.hourWork ? fmtDur(dr.hourWork) : '', dr.working ? fmtDur(dr.working) + (dr.manual ? ' (manual)' : '') : '', dr.ot ? fmtDur(dr.ot) : '', dr.totalWorking ? fmtDur(dr.totalWorking) : '']);
  });
  rows.push(['Total', `${daysWorked(r)} days${leaveDays(r) ? ', ' + leaveDays(r) + ' leave' : ''}`, '', '', '', '', '', '',
    fmtDur(r.days.reduce((a, d) => a + d.hourWork, 0)), fmtDur(r.totalHr), fmtDur(r.totalOT), fmtDur(r.total)]);
  rows.push(['Total wages', r2(r.wages), '', 'PF/ESI', r.pfEsi, 'Advance', r.advance, 'Adjustment', r.adjust, 'Wages payable', r2(r.payable)]);
  return rows;
}
function sheetName(w, used) {
  let n = `${w.sl} ${w.name}`.replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31) || 'Worker';
  let base = n, k = 2;
  while (used.has(n.toUpperCase())) n = `${base.slice(0, 27)} (${k++})`;
  used.add(n.toUpperCase()); return n;
}
$('#btnExportXlsx').onclick = async () => {
  const workers = workersInOrder();
  if (!workers.length) { alert('No workers to export.'); return; }
  let XLSX;
  try { XLSX = await loadXLSX(); } catch (e) { alert('Could not load the Excel library (needs internet). Use Export CSV instead.\n' + e.message); return; }
  const title = `${state.companyName || 'Weekly Wages'} — ${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))}`;
  const wb = XLSX.utils.book_new();
  const add = (rows, name, widths) => { const ws = XLSX.utils.aoa_to_sheet([[title], [], ...rows]); ws['!cols'] = widths.map(wch => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, name); };
  const dutyWidths = [12, 13, 9, 8, 9, 10, 10, 8, 13, 12, 10, 16];
  add(summaryRows(), 'Summary', [5, 28, 12, 10, 16, 18, 13, 8, 8, 9, 9, 12, 10, 12, 10, 10, 10, 12, 9, 9, 13]);
  const all = [];
  for (const w of workers) all.push(...dutyBlock(w), []);
  add(all, 'All duty', dutyWidths);
  const used = new Set(['SUMMARY', 'ALL DUTY']);
  for (const w of workers) add(dutyBlock(w), sheetName(w, used), dutyWidths);
  XLSX.writeFile(wb, `wages_all_workers_${curWeek}.xlsx`);
};
$('#btnBackup').onclick = () => { saveNow(); download(`wages_backup_${todayISO()}.json`, new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' })); };
$('#btnRestore').onclick = () => $('#fileRestore').click();
$('#fileRestore').onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try {
    const s = JSON.parse(await f.text());
    if (!Array.isArray(s.workers)) throw new Error('Not a wages backup file');
    if (!confirm('Replace ALL online data of this company, for every user, with this backup?')) return;
    state = { companyName: s.companyName, settings: cleanSettings(s.settings), workers: s.workers, weeks: s.weeks || {} };
    saveNow(); render();
  } catch (e) { alert('Restore failed: ' + e.message); }
};
$('#btnPrint').onclick = () => window.print();

// ---------- import from the Excel workbook ----------
let xlsxPromise;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxPromise ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = () => res(window.XLSX); s.onerror = () => { xlsxPromise = null; rej(new Error('download failed')); };
    document.head.appendChild(s);
  });
  return xlsxPromise;
}
function openImport() {
  $('#dlgImport').innerHTML = `<div class="dh2"><h2>Import from your wages workbook</h2></div><div class="body">
    <p>Pick your weekly wages Excel file (the sheet laid out with SUN…SAT Hr / O.T columns and the IN / OUT blocks on the right).</p>
    <p><label><input type="checkbox" id="impTimes" checked> Also bring in every week's IN / OUT times, holidays and deductions</label></p>
    ${isAdmin() ? '<p><label><input type="checkbox" id="impReplace"> Replace all data already in this company</label></p>' : ''}
    <p class="hint">Workers are matched by name. The workers and weeks read from the file are saved to your company's online data.</p>
    <div id="impMsg"></div></div>
    <div class="foot"><button data-act="close">Cancel</button><button class="primary" data-act="pick">Choose file…</button></div>`;
  $('#dlgImport').showModal();
}
$('#dlgImport').addEventListener('click', ev => {
  const a = ev.target.dataset.act;
  if (a === 'close') $('#dlgImport').close();
  if (a === 'pick') $('#fileImport').click();
});
$('#fileImport').onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  const msg = $('#impMsg'); msg.textContent = 'Reading…';
  try {
    const XLSX = await loadXLSX();
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    const sheetName = wb.SheetNames.find(n => /wage/i.test(n)) || wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: '' });
    const res = importWorkbook(rows, { withTimes: $('#impTimes').checked });
    if (!res.workers.length) throw new Error('No worker rows found in sheet "' + sheetName + '"');
    if ($('#impReplace')?.checked) { state.workers = []; state.weeks = {}; }
    mergeImport(res);
    saveNow();
    const lastWeek = Object.keys(res.weeks).sort().pop();
    if (lastWeek) curWeek = lastWeek;
    render();
    msg.innerHTML = `<p><b>Done.</b> ${res.workers.length} workers and ${Object.keys(res.weeks).length} weeks read from “${esc(sheetName)}”.</p>${res.notes.length ? '<ul>' + res.notes.map(n => `<li>${esc(n)}</li>`).join('') + '</ul>' : ''}`;
    $('#dlgImport .foot').innerHTML = '<button class="primary" data-act="close">Close</button>';
  } catch (e) { msg.textContent = 'Import failed: ' + e.message; }
};
function mergeImport(res) {
  const byName = new Map(state.workers.map(w => [w.name.trim().toUpperCase(), w]));
  const idMap = {};
  for (const iw of res.workers) {
    let w = byName.get(iw.name.trim().toUpperCase());
    if (w) Object.assign(w, { ...iw, id: w.id });
    else { w = { ...iw, id: uid() }; state.workers.push(w); byName.set(w.name.toUpperCase(), w); }
    idMap[iw.key] = w.id;
  }
  for (const [k, wk] of Object.entries(res.weeks)) {
    const target = state.weeks[k] || (state.weeks[k] = { holidays: wk.holidays, dutyOverride: wk.dutyOverride, entries: {} });
    target.holidays = wk.holidays; target.dutyOverride = wk.dutyOverride;
    for (const [key, e] of Object.entries(wk.entries)) target.entries[idMap[key]] = e;
  }
}

// ---------- sample ----------
function loadSample() {
  const names = ['SAMPLE WORKER ONE', 'SAMPLE WORKER TWO', 'SAMPLE WORKER THREE', 'SAMPLE HELPER FOUR'];
  const made = [
    addWorker({ sl: 1, name: names[0], weeklyWages: 2400, payMode: 'bank', bankAcct: '000000000001', ifsc: 'TEST0000001' }),
    addWorker({ sl: 2, name: names[1], weeklyWages: 2100, payMode: 'bank', bankAcct: '000000000002', ifsc: 'TEST0000001' }),
    addWorker({ sl: 3, name: names[2], weeklyWages: 5400, payMode: 'bank', otMode: '1', bankAcct: '000000000003', ifsc: 'TEST0000002' }),
    addWorker({ sl: 4, name: names[3], weeklyWages: 2100, payMode: 'cash' }),
  ];
  const times = [['07:00', '15:30'], ['07:00', '17:00'], ['08:00', '20:00'], ['08:00', '19:30'], ['08:00', '16:10'], ['08:00', '18:00'], ['', '']];
  made.forEach((w, n) => {
    const e = getEntry(curWeek, w, true);
    e.days.forEach((d, i) => { const t = times[(i + n) % 7]; d.in = t[0]; d.out = t[1]; });
  });
  saveNow(); render();
}

// ---------- wiring ----------
$('#btnMonth').onclick = openMonth;
$('#btnWorkers').onclick = openWorkers;
$('#btnSettings').onclick = openSettings;
$('#btnImport').onclick = openImport;
$('#btnImportFirst').onclick = openImport;
$('#btnAddFirst').onclick = () => { addWorker(); openWorkers(); };
$('#btnSample').onclick = loadSample;
$('#btnUsers').onclick = openUsers;
$('#btnPassword').onclick = openMyPassword;
$('#btnLogout').onclick = async () => {
  if (!$('#dlgWeek').open) saveNow();
  if (cloud.hasUnsaved()) {
    await Promise.race([saveNow(), new Promise(r => setTimeout(r, 5000))]);
    if (cloud.hasUnsaved() && !confirm('Some changes are not saved online yet. Log out and lose them?')) return;
  }
  leave();
};

// ---------- login and live data ----------
const isAdmin = () => cloud.session?.role === 'admin';
let leaving = false;
async function leave(note = '') {
  if (leaving) return; leaving = true;
  if (note) sessionStorage.setItem('login-note', note);
  cloud.discardUnsent();
  await cloud.logout();
  location.reload();   // clears every trace of the company's data from the page
}
function showUser() {
  const s = cloud.session;
  $('#who').textContent = `${s.company} · ${s.userId}`;
  for (const id of ['#btnUsers', '#btnRestore']) $(id).classList.toggle('hidden', !isAdmin());
}
const STATUS = { saved: 'Saved online', saving: 'Saving…', unsaved: 'Not saved yet', offline: 'Offline: not saved yet', failed: 'Connection problem: reload the page' };
function showStatus(k) { const el = $('#saveState'); el.textContent = STATUS[k]; el.dataset.s = k; }
window.addEventListener('online', cloud.refreshStatus);
window.addEventListener('offline', cloud.refreshStatus);

/** Another user (or device) changed something. applied = now shown here; kept = being edited here, so left alone. */
function onRemote(applied, kept) {
  const d = $('#dlgWeek');
  if (d.open) {
    if (!state.workers.some(w => w.id === dlgWorkerId)) {
      cloud.discardUnsent(); d.close(); alert('This worker was removed by another user.');
      return;
    }
    const mine = [`e/${curWeek}/${dlgWorkerId}`, `m/${curWeek}`, `w/${dlgWorkerId}`, 'c'];
    if (applied.some(k => mine.includes(k))) keepFocus(d, renderWeekDialog); else updateDialogNumbers();
    if (kept.some(k => mine.includes(k))) alert('Another user has just changed this worker or week too. Save replaces their change with yours; Cancel keeps theirs.');
  }
  keepFocus($('#grid'), render);
  if ($('#dlgMonth').open) keepFocus($('#dlgMonth'), renderMonth);
}
/** Redraw without losing the box being typed in. */
function keepFocus(root, draw) {
  const el = document.activeElement;
  if (!root.contains(el) || !el.matches('input, select')) { draw(); return; }
  const sel = el.tagName.toLowerCase() + Object.entries(el.dataset).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join('');
  const typed = el.type === 'checkbox' ? null : el.value;
  draw();
  const now = root.querySelector(sel); if (!now) return;
  if (typed !== null) now.value = typed;
  now.focus();
}

/** Data entered before there were logins: offer to move it online. */
async function offerOldData() {
  let old; try { old = JSON.parse(localStorage.getItem(OLD_KEY)); } catch { return; }
  if (!isAdmin() || state.workers.length || !old?.workers?.length) return;
  const n = Object.keys(old.weeks || {}).length;
  if (!confirm(`This browser has wages data from before logins: "${old.companyName || 'Weekly Wages'}", ${old.workers.length} workers and ${n} weeks.\n\nMove it online into company "${cloud.session.company}"?`)) return;
  state.workers = old.workers; state.weeks = old.weeks || {}; state.settings = cleanSettings(old.settings);
  render();
  if (!await saveNow()) return;
  // kept under another name as a spare copy; the app does not offer or show it again
  localStorage.setItem(OLD_KEY + '-moved', localStorage.getItem(OLD_KEY)); localStorage.removeItem(OLD_KEY);
  alert(`Moved online: ${old.workers.length} workers and ${n} weeks.`);
}

async function start() {
  let note = sessionStorage.getItem('login-note') || ''; sessionStorage.removeItem('login-note');
  if (cloud.configured && !note) {
    try { await cloud.resume(); } catch (e) { note = e.message; }
  }
  if (!cloud.session) await showLogin(note);
  showUser();
  $('#loading').classList.remove('hidden');
  try {
    await cloud.openData({
      getState: () => state, onRemote, onStatus: showStatus, onRole: showUser,
      onLostAccess: () => leave('You no longer have access to this company, or your password was reset. Log in again.'),
    });
  } catch (e) { console.error(e); $('#loading').textContent = 'Could not load the data: ' + (e.code || e.message); return; }
  $('#loading').classList.add('hidden');
  document.body.classList.remove('locked');
  render();
  offerOldData();
}
start();
