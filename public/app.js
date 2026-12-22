import {
  DAYS, DEFAULT_SETTINGS, parseTime, fmtTime, fmtDur, weekStart, addDays,
  fmtDate, dueBefore, calcWorkerWeek, effectiveWorker, SNAPSHOT_FIELDS, weekDuties,
} from './calc.js';
import { importWorkbook } from './importer.js';

const KEY = 'wages-app-v1';
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = v => (Math.round((Number(v) || 0) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const PAY_LABEL = { bank: 'By Bank', cash: 'By Cash', 'cash-exact': 'By Cash (exact, no rounding)' };

// ---------- state ----------
let state = load();
let curWeek = weekStart(todayISO());

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.workers) {
      s.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
      s.weeks = s.weeks || {};
      return s;
    }
  } catch (e) { console.warn(e); }
  return { companyName: 'Weekly Wages', settings: { ...DEFAULT_SETTINGS }, workers: [], weeks: {} };
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(state)), 150);
}
function saveNow() { clearTimeout(saveTimer); localStorage.setItem(KEY, JSON.stringify(state)); }
window.addEventListener('beforeunload', saveNow);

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
      days: Array.from({ length: 7 }, () => ({ in: '', out: '', brk: null, manualHr: null, manualOT: null })),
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

// ---------- main grid ----------
function render() {
  $('#companyName').textContent = state.companyName || 'Weekly Wages';
  document.title = (state.companyName || 'Weekly Wages') + ' – ' + fmtDate(curWeek);
  $('#weekDate').value = curWeek;
  const label = `${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))}`;
  $('#weekLabel').textContent = label;
  $('#printTitle').textContent = `${state.companyName || 'Weekly Wages'} — Wages for ${label}`;
  const workers = sortedWorkers();
  $('#empty').classList.toggle('hidden', workers.length > 0);
  const wk = getWeek(curWeek);
  const duties = weekDuties(wk, S());
  const hol = DAYS.map((_, i) => wk?.holidays?.[i] ?? (i === 0));

  let h = '<thead><tr>';
  h += '<th class="sticky" rowspan="1">Sl</th><th class="sticky2">Name</th><th>Weekly<br>wages</th>';
  DAYS.forEach((d, i) => {
    h += `<th class="${hol[i] ? 'hol' : ''}"><div class="dayhead"><span>${d} ${fmtDate(addDays(curWeek, i)).slice(0, 6)}</span>
      <label><input type="checkbox" data-hol="${i}" ${hol[i] ? 'checked' : ''}> Holiday</label>
      <label>Full day <input class="duty" data-duty="${i}" value="${fmtDur(duties[i])}" title="Full-day duty hours for this day"></label></div></th>`;
  });
  h += '<th>Total<br>Hr</th><th>Total<br>O.T</th><th>TOTAL<br>(OT weighted)</th><th>Total<br>wages</th><th>Deduct /<br>Adjust</th><th>Payable</th></tr></thead><tbody>';

  const groups = ['bank', 'cash', 'cash-exact'];
  const grand = { hr: 0, ot: 0, tot: 0, wages: 0, pay: 0 };
  for (const g of groups) {
    const list = workers.filter(w => (effectiveWorker(w, getEntry(curWeek, w)).payMode || 'bank') === g);
    if (!list.length) continue;
    h += `<tr class="sec"><td class="sticky"></td><td class="sticky2" colspan="1">${PAY_LABEL[g]}</td><td colspan="${7 + 7}"></td></tr>`;
    const sub = { hr: 0, ot: 0, tot: 0, wages: 0, pay: 0 };
    for (const w of list) {
      const r = computeRow(w);
      const e = getEntry(curWeek, w);
      const ew = effectiveWorker(w, e);
      sub.hr += r.totalHr; sub.ot += r.totalOT; sub.tot += r.total; sub.wages += r.wages; sub.pay += r.payable;
      h += `<tr data-w="${w.id}"><td class="sticky">${esc(w.sl)}</td>
        <td class="sticky2"><button class="namebtn" data-open="${w.id}">${esc(w.name)}</button><span class="tag">${ew.otMode === '1' ? 'OT 1x' : 'OT ' + S().otFactor + 'x'}${ew.fullDayMin ? ' · day ' + fmtDur(ew.fullDayMin) : ''}</span></td>
        <td><input class="wage" data-wage="${w.id}" value="${esc(e?.weeklyWages ?? w.weeklyWages ?? '')}" inputmode="decimal"></td>`;
      DAYS.forEach((_, i) => {
        const d = e?.days?.[i] || {};
        h += `<td class="${hol[i] ? 'hol' : ''}"><div class="daycell"><div class="io">
          <input class="tin" data-t="in" data-w="${w.id}" data-d="${i}" value="${esc(d.in || '')}" placeholder="IN" inputmode="decimal">
          <input class="tin" data-t="out" data-w="${w.id}" data-d="${i}" value="${esc(d.out || '')}" placeholder="OUT" inputmode="decimal">
          </div><div class="dh" data-dh="${w.id}-${i}">${dayHtml(r.days[i], d)}</div></div></td>`;
      });
      h += rowTotalsHtml(r, w.id);
      h += '</tr>';
    }
    h += `<tr class="subtot"><td class="sticky"></td><td class="sticky2">Total (${PAY_LABEL[g]})</td><td colspan="8"></td>
      <td class="num">${fmtDur(sub.hr)}</td><td class="num">${fmtDur(sub.ot)}</td><td class="num">${fmtDur(sub.tot)}</td><td class="num">${money(sub.wages)}</td><td></td><td class="num">${money(sub.pay)}</td></tr>`;
    for (const k in grand) grand[k] += sub[k];
  }
  if (workers.length) {
    h += `<tr class="grand"><td class="sticky"></td><td class="sticky2">Grand total</td><td colspan="8"></td>
      <td class="num">${fmtDur(grand.hr)}</td><td class="num">${fmtDur(grand.ot)}</td><td class="num">${fmtDur(grand.tot)}</td><td class="num">${money(grand.wages)}</td><td></td><td class="num">${money(grand.pay)}</td></tr>`;
  }
  h += '</tbody>';
  $('#grid').innerHTML = h;
}
function dayHtml(dr, d) {
  if (!dr.working && !dr.ot) return '<span style="color:#9ca3af">–</span>';
  return `${fmtDur(dr.working)}${dr.ot ? ` + <span class="ot">${fmtDur(dr.ot)} OT</span>` : ''}${dr.manual ? ' <b title="Hours entered by hand in the pop-up">M</b>' : ''}`;
}
function rowTotalsHtml(r, id) {
  const adj = -r.pfEsi - r.advance + r.adjust;
  return `<td class="num" data-c="hr-${id}">${fmtDur(r.totalHr)}</td><td class="num" data-c="ot-${id}">${fmtDur(r.totalOT)}</td>
    <td class="num" data-c="tot-${id}">${fmtDur(r.total)}</td><td class="num" data-c="wg-${id}">${money(r.wages)}</td>
    <td class="num" data-c="adj-${id}">${adj ? money(adj) : ''}</td><td class="num" data-c="pay-${id}"><b>${money(r.payable)}</b>${r.due ? `<br><span class="tag">due ${money(r.due)}</span>` : ''}</td>`;
}
let totalsTimer;
function refreshTotals() { clearTimeout(totalsTimer); totalsTimer = setTimeout(() => { const a = document.activeElement; const sel = a && a.dataset ? { ...a.dataset } : null; render(); restoreFocus(sel); }, 900); }
function restoreFocus(ds) {
  if (!ds) return;
  let q = null;
  if (ds.t) q = `input[data-t="${ds.t}"][data-w="${ds.w}"][data-d="${ds.d}"]`;
  else if (ds.wage) q = `input[data-wage="${ds.wage}"]`;
  const el = q && document.querySelector(q);
  if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} }
}

function normalizeTimeInput(el) {
  const v = el.value.trim();
  if (!v) { el.classList.remove('bad'); return ''; }
  const t = parseTime(v);
  if (t === null) { el.classList.add('bad'); return null; }
  el.classList.remove('bad');
  el.value = fmtTime(t);
  return el.value;
}

$('#grid').addEventListener('input', ev => {
  const el = ev.target;
  if (el.dataset.t) {
    const w = state.workers.find(x => x.id === el.dataset.w);
    const e = getEntry(curWeek, w, true);
    const v = el.value.trim();
    const t = v ? parseTime(v) : null;
    el.classList.toggle('bad', !!v && t === null);
    e.days[+el.dataset.d][el.dataset.t] = v && t !== null ? fmtTime(t) : (v ? v : '');
    save(); refreshRowSoft(w.id);
  } else if (el.dataset.wage) {
    const w = state.workers.find(x => x.id === el.dataset.wage);
    const e = getEntry(curWeek, w, true);
    const n = parseFloat(el.value);
    e.weeklyWages = isNaN(n) ? 0 : n;
    if (!isNaN(n)) w.weeklyWages = n;   // also the default for new weeks
    save(); refreshRowSoft(w.id);
  }
});
// refresh computed cells without rebuilding the table (keeps the cursor where it is)
function refreshRowSoft(id) {
  const w = state.workers.find(x => x.id === id); if (!w) return;
  const r = computeRow(w); const e = getEntry(curWeek, w);
  DAYS.forEach((_, i) => { const el = document.querySelector(`[data-dh="${id}-${i}"]`); if (el) el.innerHTML = dayHtml(r.days[i], e?.days?.[i] || {}); });
  const tr = document.querySelector(`tr[data-w="${id}"]`);
  if (tr) {
    const cells = [...tr.children].slice(-6); const tmp = document.createElement('tr'); tmp.innerHTML = rowTotalsHtml(r, id);
    [...tmp.children].forEach((c, k) => { cells[k].innerHTML = c.innerHTML; });
  }
}
$('#grid').addEventListener('change', ev => {
  const el = ev.target;
  if (el.dataset.t) { normalizeTimeInput(el); refreshTotals(); }
  else if (el.dataset.wage) refreshTotals();
  else if (el.dataset.hol !== undefined) {
    const wk = getWeek(curWeek, true); const i = +el.dataset.hol;
    wk.holidays[i] = el.checked; wk.dutyOverride[i] = null; save(); render();
  } else if (el.dataset.duty !== undefined) {
    const wk = getWeek(curWeek, true); const i = +el.dataset.duty;
    const m = parseDuration(el.value);
    wk.dutyOverride[i] = m; save(); render();
  }
});
$('#grid').addEventListener('keydown', ev => {
  const el = ev.target;
  if (ev.key === 'Enter' && el.matches('input.tin, input.wage, input.duty')) {
    ev.preventDefault();
    const all = [...document.querySelectorAll('#grid input.tin, #grid input.wage')];
    const i = all.indexOf(el);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    const next = all[i + 1];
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

// ---------- one worker, full week pop-up ----------
let dlgWorkerId = null;
function openWeekDialog(id) {
  dlgWorkerId = id;
  renderWeekDialog();
  const d = $('#dlgWeek'); if (!d.open) d.showModal();
}
function renderWeekDialog(focusSel) {
  const w = state.workers.find(x => x.id === dlgWorkerId); if (!w) return;
  const wk = getWeek(curWeek); const e = getEntry(curWeek, w);
  const r = computeRow(w); const ew = effectiveWorker(w, e);
  const hol = DAYS.map((_, i) => wk?.holidays?.[i] ?? (i === 0));
  const list = sortedWorkers(); const idx = list.findIndex(x => x.id === id0());
  function id0() { return w.id; }
  let h = `<div class="dh2"><h2>${esc(w.sl)}. ${esc(w.name)} — ${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))}</h2>
    <span class="noprint">
    <button data-nav="-1" ${idx <= 0 ? 'disabled' : ''}>◀ Prev</button>
    <button data-nav="1" ${idx >= list.length - 1 ? 'disabled' : ''}>Next ▶</button>
    <button data-act="print">Print</button>
    <button data-act="close" class="primary">Close</button></span></div><div class="body">
    <div style="margin-bottom:8px;color:#374151">${PAY_LABEL[ew.payMode || 'bank']}${w.bankAcct ? ' · A/c ' + esc(w.bankAcct) : ''}${w.ifsc ? ' · IFSC ' + esc(w.ifsc) : ''} · OT ${r.otFactor}x · rate ₹${money(r.rate)}/hr</div>
    <table><thead><tr><th>Day</th><th>Date</th><th>Full day</th><th>IN</th><th>OUT</th><th>Break</th><th>Hours worked</th><th>Working hr</th><th>Over time</th><th>Total working hr<br>(OT x${r.otFactor})</th><th title="For a paid holiday, leave or a day with no IN/OUT: type the hours here">Manual Hr / O.T<br><small>(only if no IN/OUT)</small></th></tr></thead><tbody>`;
  DAYS.forEach((dn, i) => {
    const d = e?.days?.[i] || {}; const dr = r.days[i];
    h += `<tr class="${hol[i] ? 'hol' : ''}" style="${hol[i] ? 'background:#fef3c7' : ''}"><td><b>${dn}</b></td><td>${fmtDate(addDays(curWeek, i))}</td><td>${fmtDur(dr.dutyMin)}</td>
      <td><input class="tin" data-pt="in" data-d="${i}" value="${esc(d.in || '')}"></td>
      <td><input class="tin" data-pt="out" data-d="${i}" value="${esc(d.out || '')}"></td>
      <td><input class="tin" data-pt="brk" data-d="${i}" value="${d.brk === null || d.brk === undefined || d.brk === '' ? '' : fmtDur(d.brk)}" placeholder="${fmtDur(S().breakMin)}" title="Blank = default break"></td>
      <td class="num">${fmtDur(dr.hourWork)}</td><td class="num">${fmtDur(dr.working)}</td><td class="num" style="color:#b45309">${dr.ot ? fmtDur(dr.ot) : ''}</td><td class="num">${fmtDur(dr.totalWorking)}</td>
      <td><input class="tin" data-pt="manualHr" data-d="${i}" value="${d.manualHr ? fmtDur(d.manualHr) : ''}" placeholder="Hr"> <input class="tin" data-pt="manualOT" data-d="${i}" value="${d.manualOT ? fmtDur(d.manualOT) : ''}" placeholder="OT"></td></tr>`;
  });
  h += `</tbody><tfoot><tr><td colspan="6">Total</td><td class="num">${fmtDur(r.days.reduce((a, d) => a + d.hourWork, 0))}</td><td class="num">${fmtDur(r.totalHr)}</td><td class="num">${fmtDur(r.totalOT)}</td><td class="num">${fmtDur(r.total)}</td><td></td></tr></tfoot></table>
    <p class="hint noprint">Hours worked = OUT − IN − break. Up to the full day counts as working hours; the rest is overtime. Weekly TOTAL = working hours + overtime × ${r.otFactor}.</p>
    <div class="paygrid">
      <div><span>Weekly wages (₹)</span><input data-pf="weeklyWages" value="${esc(e?.weeklyWages ?? w.weeklyWages ?? '')}"></div>
      <div><span>Total Hr + O.T × ${r.otFactor}</span><b>${fmtDur(r.total)} hr</b></div>
      <div><span>Rate per hour (weekly ÷ ${Number(ew.basisHours) || S().weekBasisHours})</span><b>${money(r.rate)}</b></div>
      <div class="big"><span>Total wages</span><span>${money(r.wages)}</span></div>
      <div><span>Deduction PF/ESI (−)</span><input data-pf="pfEsi" value="${esc(e?.pfEsi || '')}"></div>
      <div><span>Advance recovered (−)</span><input data-pf="advance" value="${esc(e?.advance || '')}"></div>
      <div><span>Other adjustment (+/−)</span><input data-pf="adjust" value="${esc(e?.adjust || '')}"></div>
      <div><span>Total payable</span><b>${money(r.totalPayable)}</b></div>
      ${ew.payMode === 'cash' ? `<div><span>Due brought forward</span><b>${money(r.net - r.totalPayable)}</b></div><div><span>Net wages payable</span><b>${money(r.net)}</b></div><div><span>Due carried forward</span><b>${money(r.due)}</b></div>` : ''}
      <div class="big"><span>Wages payable</span><span>₹ ${money(r.payable)}</span></div>
    </div></div>`;
  const dlg = $('#dlgWeek'); dlg.innerHTML = h;
  if (focusSel) { const el = dlg.querySelector(focusSel); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } }
}
$('#dlgWeek').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.act === 'close') { $('#dlgWeek').close(); render(); }
  else if (b.dataset.act === 'print') { document.body.classList.add('print-dialog'); window.print(); document.body.classList.remove('print-dialog'); }
  else if (b.dataset.nav) {
    const list = sortedWorkers(); const i = list.findIndex(x => x.id === dlgWorkerId) + Number(b.dataset.nav);
    if (list[i]) { dlgWorkerId = list[i].id; renderWeekDialog(); }
  }
});
$('#dlgWeek').addEventListener('close', () => render());
$('#dlgWeek').addEventListener('change', ev => {
  const el = ev.target; const w = state.workers.find(x => x.id === dlgWorkerId); if (!w) return;
  const e = getEntry(curWeek, w, true);
  let sel = null;
  if (el.dataset.pt) {
    const d = e.days[+el.dataset.d];
    if (el.dataset.pt === 'manualHr' || el.dataset.pt === 'manualOT' || el.dataset.pt === 'brk') d[el.dataset.pt] = parseDuration(el.value);
    else { const v = normalizeTimeInput(el); if (v === null) return; d[el.dataset.pt] = v; }
    sel = `[data-pt="${el.dataset.pt}"][data-d="${el.dataset.d}"]`;
  } else if (el.dataset.pf) {
    const n = parseFloat(el.value); e[el.dataset.pf] = isNaN(n) ? 0 : n;
    if (el.dataset.pf === 'weeklyWages' && !isNaN(n)) w.weeklyWages = n;
    sel = `[data-pf="${el.dataset.pf}"]`;
  }
  save(); renderWeekDialog();
  // move focus to the next field after re-render
  const fields = [...$('#dlgWeek').querySelectorAll('input')];
  const cur = sel && $('#dlgWeek').querySelector(sel);
  const i = fields.indexOf(cur); if (i >= 0 && fields[i + 1] && pendingNext) { fields[i + 1].focus(); fields[i + 1].select?.(); }
  pendingNext = false;
});
let pendingNext = false;
$('#dlgWeek').addEventListener('keydown', ev => {
  if (ev.key === 'Enter' && ev.target.matches('input')) { ev.preventDefault(); pendingNext = true; ev.target.dispatchEvent(new Event('change', { bubbles: true })); }
});

// ---------- workers ----------
function openWorkers() {
  const list = sortedWorkers(true);
  let h = `<div class="dh2"><h2>Workers</h2><button data-act="add">+ Add worker</button><button data-act="close" class="primary">Done</button></div><div class="body">
    <table class="wk"><thead><tr><th>Sl</th><th>Name</th><th>Weekly wages ₹</th><th>OT</th><th>Paid</th><th title="Hours the weekly wages are for. Blank = ${S().weekBasisHours}">Wages for hrs</th><th title="This worker's full day on normal days. Blank = ${fmtDur(S().normalDutyMin)}">Full day hrs</th><th>Bank A/c</th><th>IFSC</th><th title="Cash due carried before the first week in this app">Opening due</th><th>Active</th><th></th></tr></thead><tbody>`;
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
      <td><button class="danger" data-del="${w.id}">Remove</button></td></tr>`;
  }
  h += `</tbody></table><p class="hint">Changes here apply from the week on screen (${fmtDate(curWeek)}) onwards; earlier weeks keep the wages and rules they were paid on. Untick Active for someone who has left: their past weeks stay. Remove deletes the worker and all their entries.</p></div>`;
  const d = $('#dlgWorkers'); d.innerHTML = h; if (!d.open) d.showModal();
}
$('#dlgWorkers').addEventListener('change', ev => {
  const el = ev.target; const tr = el.closest('tr[data-id]'); if (!tr) return;
  const w = state.workers.find(x => x.id === tr.dataset.id); const f = el.dataset.f;
  if (f === 'active') w.active = el.checked;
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
    const w = state.workers.find(x => x.id === b.dataset.del);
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
function openSettings() {
  const s = S();
  $('#dlgSettings').innerHTML = `<div class="dh2"><h2>Settings</h2></div><div class="body"><div class="form">
    <label>Company / sheet title</label><input data-s="companyName" value="${esc(state.companyName || '')}">
    <label>Full day on working days (hrs)</label><input data-s="normalDutyMin" value="${fmtDur(s.normalDutyMin)}">
    <label>Full day on Sunday / holiday (hrs)</label><input data-s="holidayDutyMin" value="${fmtDur(s.holidayDutyMin)}">
    <label>Break deducted each day (hrs)</label><input data-s="breakMin" value="${fmtDur(s.breakMin)}">
    <label>Weekly wages are for (hrs)</label><input data-s="weekBasisHours" value="${s.weekBasisHours}">
    <label>Extra OT factor</label><input data-s="otFactor" value="${s.otFactor}">
    <label>Round cash pay down to (₹)</label><input data-s="cashRoundTo" value="${s.cashRoundTo}">
    </div><p class="hint">Hours can be typed as 8, 7.5 or 7:30. Changing these recalculates every week.</p></div>
    <div class="foot"><button class="primary" data-act="close">Done</button></div>`;
  $('#dlgSettings').showModal();
}
$('#dlgSettings').addEventListener('change', ev => {
  const el = ev.target; const k = el.dataset.s; if (!k) return;
  if (k === 'companyName') state.companyName = el.value.trim();
  else if (k.endsWith('Min')) { const m = parseDuration(el.value); if (m !== null) state.settings[k] = m; }
  else { const n = parseFloat(el.value); if (!isNaN(n) && n > 0) state.settings[k] = n; }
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
    DAYS.forEach((_, i) => { const d = e?.days?.[i] || {}; row.push(d.in || '', d.out || '', fmtDur(r.days[i].working), fmtDur(r.days[i].ot)); });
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
$('#btnExportXlsx').onclick = async () => {
  try {
    const XLSX = await loadXLSX();
    const ws = XLSX.utils.aoa_to_sheet([[`${state.companyName || 'Wages'} — ${fmtDate(curWeek)} to ${fmtDate(addDays(curWeek, 6))}`], [], ...weekRows()]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Wages');
    XLSX.writeFile(wb, `wages_${curWeek}.xlsx`);
  } catch (e) { alert('Could not load the Excel library (needs internet). Use Export CSV instead.\n' + e.message); }
};
$('#btnBackup').onclick = () => { saveNow(); download(`wages_backup_${todayISO()}.json`, new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' })); };
$('#btnRestore').onclick = () => $('#fileRestore').click();
$('#fileRestore').onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try {
    const s = JSON.parse(await f.text());
    if (!Array.isArray(s.workers)) throw new Error('Not a wages backup file');
    if (!confirm('Replace everything in this browser with the backup?')) return;
    state = { companyName: s.companyName, settings: { ...DEFAULT_SETTINGS, ...s.settings }, workers: s.workers, weeks: s.weeks || {} };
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
    <p><label><input type="checkbox" id="impReplace"> Replace everything already in this browser</label></p>
    <p class="hint">Workers are matched by name. The file is read in this browser only; nothing is uploaded.</p>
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
    if ($('#impReplace').checked) { state.workers = []; state.weeks = {}; }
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
$('#btnWorkers').onclick = openWorkers;
$('#btnSettings').onclick = openSettings;
$('#btnImport').onclick = openImport;
$('#btnImportFirst').onclick = openImport;
$('#btnAddFirst').onclick = () => { addWorker(); openWorkers(); };
$('#btnSample').onclick = loadSample;

render();
