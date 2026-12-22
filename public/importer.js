// Reads the weekly wages workbook layout (one sheet, one block per week) into app data.
// rows: array of arrays, as XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true }) gives.
import { DEFAULT_SETTINGS, fmtTime, weekStart, calcDay } from './calc.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WEEK_RE = /(\d{1,2})-([A-Za-z]+)-(\d{4})\s*to\s*(\d{1,2})-([A-Za-z]+)-(\d{4})/;

function isoOf(d, mon, y) {
  const m = MONTHS[mon.slice(0, 3).toLowerCase()];
  if (m === undefined) return null;
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(+d).padStart(2, '0')}`;
}
/** Excel time/duration cell -> minutes (number of days, or "H:MM:SS" text). null if not a time. */
export function cellMinutes(v) {
  if (v === '' || v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? Math.round(v * 1440) : null;
  if (/^\d+(\.\d+)?$/.test(String(v).trim())) return Math.round(parseFloat(v) * 1440);   // a bare number is days
  if (v instanceof Date) return v.getHours() * 60 + v.getMinutes();
  const m = String(v).trim().match(/^(-?\d+):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?$/);
  if (!m) return null;
  return +m[1] * 60 + +m[2] + Math.round((+m[3] || 0) / 60);
}
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
const findIdx = (row, re, from = 0) => { for (let i = from; i < row.length; i++) if (re.test(String(row[i] ?? '').trim())) return i; return -1; };

export function importWorkbook(rows, { withTimes = true, settings = DEFAULT_SETTINGS } = {}) {
  const workers = new Map();   // key -> worker
  const weeks = {};
  const notes = [];
  let weekKey = null, section = 'bank', noExtraGroup = false, col = null, inPos = -1;
  let manualDays = 0, lastWeekKey = null;
  const seenInWeek = new Map();
  const pending = [];

  for (const row of rows) {
    if (!row || !row.length) continue;
    // week title row: "01-Dec-2025 to 06-Dec-2025"
    const titleCell = row.slice(0, 4).map(c => String(c ?? '')).find(c => WEEK_RE.test(c));
    if (titleCell) {
      const m = titleCell.match(WEEK_RE);
      const end = isoOf(m[4], m[5], m[6]);
      if (end) {
        weekKey = weekStart(end);
        if (weeks[weekKey]) notes.push(`Two blocks fall in the week starting ${weekKey}; the later one was used.`);
        weeks[weekKey] = { holidays: [true, false, false, false, false, false, false], dutyOverride: Array(7).fill(null), entries: {} };
        lastWeekKey = weekKey; seenInWeek.set(weekKey, new Set());
        section = 'bank'; noExtraGroup = false; inPos = -1;
      }
      continue;
    }
    // column header row
    const twIdx = findIdx(row, /^Total wages$/i);
    if (twIdx >= 0) {
      const sun = findIdx(row, /^Hr$/i);
      col = {
        wages: findIdx(row, /^WEEKLY WAGES$/i), sun,
        totalHr: findIdx(row, /^Total Hr$/i), totalOT: findIdx(row, /^Total O\.?T$/i),
        total: findIdx(row, /^TOTAL$/), totalWages: twIdx,
        d1: twIdx + 1, d1Name: String(row[twIdx + 1] ?? ''),
        advAdj: findIdx(row, /^Adv\.? ?Adj/i), adjust: findIdx(row, /^Adjustment$/i),
        totalPayable: findIdx(row, /^Total Payable$/i), net: findIdx(row, /^Net wages payable$/i),
        payable: findIdx(row, /^Total Wages Payable$/i),
      };
      const ip = findIdx(row, /^IN$/);
      if (ip >= 0) inPos = ip;
      section = /cash/i.test(String(row[1] ?? '')) ? 'cash' : (/bank/i.test(String(row[1] ?? '')) ? 'bank' : section);
      noExtraGroup = false;
      continue;
    }
    // group row: "A | Company Labour (Extra OT 1.5)", "B | ... No Extra OT"
    if (/^[A-Z]$/.test(String(row[0] ?? '').trim()) && typeof row[1] === 'string' && row[1].trim() && num(row[col ? col.wages : 4]) === null) {
      noExtraGroup = /no extra ot/i.test(row[1]);
      if (/cash/i.test(row[1])) section = 'cash';
      continue;
    }
    if (!weekKey || !col) continue;
    const sl = num(row[0]);
    const name = norm(row[1]);
    const wages = num(row[col.wages]);
    if (sl === null || !name || wages === null || /^TOTAL/.test(name)) continue;

    const key = `${name}`;
    const label = String(row[3] ?? '');
    const hr = cellMinutes(row[col.totalHr]) || 0, ot = cellMinutes(row[col.totalOT]) || 0, tot = cellMinutes(row[col.total]) || 0;
    const tw = num(row[col.totalWages]);
    const prev = workers.get(key);
    let otMode = prev?.otMode ?? (noExtraGroup || /no extra ot/i.test(label) ? '1' : '1.5');
    if (/no extra ot/i.test(label) || (section === 'bank' && noExtraGroup)) otMode = '1';
    else if (/extra ot/i.test(label)) otMode = '1.5';
    if (ot > 0) {
      if (Math.abs(tot - (hr + ot)) <= 2) otMode = '1';
      else if (Math.abs(tot - (hr + settings.otFactor * ot)) <= 2) otMode = '1.5';
    }
    let basisHours = prev?.basisHours ?? null;
    if (tot > 0 && tw > 0) {
      const b = (tot / 60) * wages / tw;
      basisHours = Math.abs(b - settings.weekBasisHours) < 0.5 ? null : Math.round(b);
    }
    let payMode = section;
    if (section === 'cash') {
      const pay = num(row[col.payable]), net = num(row[col.net]);
      if (pay > 0 && net !== null && Math.abs(pay - net) < 0.01 && Math.abs(pay / 100 - Math.round(pay / 100)) > 1e-6) payMode = 'cash-exact';
      else if (prev?.payMode === 'cash-exact' && !(pay > 0)) payMode = 'cash-exact';
    }
    const acct = section === 'bank' ? String(row[2] ?? '').trim() : (prev?.bankAcct || '');
    const ifsc = /^[A-Z]{4}0[A-Z0-9]{6}$/i.test(String(row[3] ?? '').trim()) ? String(row[3]).trim().toUpperCase() : (prev?.ifsc || '');
    let openingDue = prev?.openingDue ?? 0;
    if (!prev && section === 'cash') {
      const tp = num(row[col.totalPayable]), net = num(row[col.net]);
      // due brought forward = Net wages payable - Total Payable (only a small positive carry counts)
      const carry = tp !== null && net !== null ? Math.round((net - tp) * 100) / 100 : 0;
      if (carry > 0 && carry < settings.cashRoundTo) openingDue = carry;
    }
    const rec = { key, sl, name, weeklyWages: wages, otMode, payMode, basisHours, bankAcct: acct, ifsc, openingDue, active: true, fullDayMin: null };
    workers.set(key, rec);
    seenInWeek.get(weekKey).add(key);
    pending.push({ weekKey, key, row, col, inPos, rec: { ...rec } });
  }

  // second pass: duties and daily times
  const byWeek = {};
  for (const p of pending) (byWeek[p.weekKey] ||= []).push(p);
  for (const [wkKey, list] of Object.entries(byWeek)) {
    const wk = weeks[wkKey];
    const dutyOf = (p, i) => (p.inPos >= 0 ? cellMinutes(p.row[p.inPos + 8 * i + 2]) : null);
    // the week's full-day duty per day = the most common Min Duty among its rows
    for (let i = 0; i < 7; i++) {
      const cnt = new Map();
      for (const p of list) { const d = dutyOf(p, i); if (d !== null) cnt.set(d, (cnt.get(d) || 0) + 1); }
      if (!cnt.size) continue;
      const duty = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
      if (duty === settings.holidayDutyMin) wk.holidays[i] = true;
      else if (duty === settings.normalDutyMin) wk.holidays[i] = false;
      else wk.dutyOverride[i] = duty;
    }
    for (const p of list) {
      const { row, col: c, rec } = p;
      // a worker whose own full day differs on normal days (e.g. a 12-hour gang)
      for (let i = 0; i < 7; i++) {
        const d = dutyOf(p, i);
        if (d !== null && !wk.holidays[i] && wk.dutyOverride[i] === null && d !== settings.normalDutyMin) { rec.fullDayMin = d; break; }
      }
      workers.get(p.key).fullDayMin = rec.fullDayMin;   // rows run oldest to newest, so the latest wins
      if (!withTimes) continue;
      const entry = { weeklyWages: rec.weeklyWages, otMode: rec.otMode, payMode: rec.payMode, basisHours: rec.basisHours, fullDayMin: rec.fullDayMin, days: [], pfEsi: 0, advance: 0, adjust: 0 };
      const d1 = num(row[c.d1]) || 0;
      if (/pf|esi/i.test(c.d1Name)) entry.pfEsi = d1; else if (/adv/i.test(c.d1Name)) entry.advance = d1;
      if (c.advAdj >= 0) entry.advance += num(row[c.advAdj]) || 0;
      if (c.adjust >= 0) entry.adjust = num(row[c.adjust]) || 0;
      for (let i = 0; i < 7; i++) {
        const day = { in: '', out: '', brk: null, manualHr: null, manualOT: null };
        let duty = dutyOf(p, i);
        if (p.inPos >= 0) {
          const b = p.inPos + 8 * i;
          const tin = cellMinutes(row[b]), tout = cellMinutes(row[b + 1]);
          const brk = cellMinutes(row[b + 3]);
          if (tin !== null && tout !== null && !(tin === 0 && tout === 0)) {
            day.in = fmtTime(((tin % 1440) + 1440) % 1440); day.out = fmtTime(((tout % 1440) + 1440) % 1440);
          }
          if (brk !== null && brk !== settings.breakMin) day.brk = brk;
        }
        const hrCell = cellMinutes(row[c.sun + 2 * i]) || 0;
        const otCell = cellMinutes(row[c.sun + 2 * i + 1]) || 0;
        if (!day.in && (hrCell > 0 || otCell > 0)) { day.manualHr = hrCell; day.manualOT = otCell; }
        const dutyMin = duty ?? (wk.holidays[i] ? settings.holidayDutyMin : (rec.fullDayMin || settings.normalDutyMin));
        const calc = calcDay(day, dutyMin, 1, settings);
        if (Math.abs(calc.working - hrCell) > 1 || Math.abs(calc.ot - otCell) > 1) manualDays++;
        entry.days.push(day);
      }
      wk.entries[p.key] = entry;
    }
  }

  const last = lastWeekKey ? seenInWeek.get(lastWeekKey) : new Set();
  const list = [...workers.values()];
  for (const w of list) w.active = last.has(w.key);
  const odd = list.filter(w => w.basisHours);
  if (odd.length) notes.push(`${odd.length} worker(s) have weekly wages for other than ${settings.weekBasisHours} hrs (set from the workbook): ${odd.map(w => w.name + ' ' + w.basisHours + ' hrs').join(', ')}.`);
  if (withTimes && manualDays) notes.push(`${manualDays} day(s) had hours in the Hr column that don't match their IN/OUT times (typed by hand). Check those weeks; days with hours but no IN/OUT were kept as manual hours.`);
  if (!pending.some(p => p.inPos >= 0)) notes.push('No IN / OUT columns were found, so only workers and wages were read.');
  return { workers: list, weeks, notes };
}
