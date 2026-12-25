// Wage calculation rules, decoded from the Manifold Impex weekly wages workbook.
// All times are handled in whole minutes. Shared by the browser app and the tests.

export const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export const DEFAULT_SETTINGS = {
  normalDutyMin: 8 * 60,   // full-day duty on a working day
  holidayDutyMin: 6 * 60,  // full-day duty on Sunday or a holiday
  breakMin: 30,            // break deducted from every worked day
  weekBasisHours: 48,      // weekly wages are for this many hours (6 days x 8 hr)
  otFactor: 1.5,           // overtime weight for "Extra OT 1.5" workers
  cashRoundTo: 100,        // cash pay is rounded down to this; the rest is carried as Due
  timeFormat: '24',        // how times are shown: '24' (17:30) or '12' (5:30 PM); always stored as 24-hour
  // monthly PF and ESI (rates in %, checked December 2026)
  monthBy: 'days',         // 'days': each day in its own month; 'weeks': whole weeks, by the month the week ends in
  pfCeiling: 25000,        // PF wage limit a month, from 17-Sep-2026
  pfRate: 12, pfEmployerRate: 12, epsRate: 8.33, edliRate: 0.5, pfAdminRate: 0.5,
  pfOnOT: 'no',            // count overtime as PF wages
  esiRate: 0.75, esiEmployerRate: 3.25,
  esiLimit: 21000,         // ESI wage limit a month
  esiFreeDaily: 176,       // no worker share up to this average daily wage
  esiOnOT: 'yes',          // count overtime as ESI wages
  otLeaveOutMax: 50,       // overtime left out of wages, at most this % of the gross
};

/** Settings that are a choice, with their allowed values. */
export const SETTING_CHOICES = { timeFormat: ['24', '12'], monthBy: ['days', 'weeks'], pfOnOT: ['no', 'yes'], esiOnOT: ['yes', 'no'] };

/** Parse "7", "730", "0730", "7:30", "7.30", "19:05", "6pm", "6:30 PM", "630a" into minutes after midnight. null if blank/invalid. */
export function parseTime(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') {
    if (!isFinite(v)) return null;
    // Excel time value (fraction of a day)
    if (v >= 0 && v < 1) return Math.round(v * 1440) % 1440;
    return null;
  }
  let s = String(v).trim();
  if (!s) return null;
  let ap = null;   // 'a' or 'p' when AM/PM was typed
  const apm = s.match(/^(.*?)\s*([ap])\.?\s*(m\.?)?$/i);
  if (apm) { s = apm[1].trim(); ap = apm[2].toLowerCase(); if (!s) return null; }
  let h, m;
  let mt = s.match(/^(\d{1,2})[:.](\d{1,2})(?::\d{1,2})?$/);
  if (mt) { h = +mt[1]; m = +mt[2]; }
  else if ((mt = s.match(/^(\d{1,4})$/))) {
    const d = mt[1];
    if (d.length <= 2) { h = +d; m = 0; }
    else { h = +d.slice(0, d.length - 2); m = +d.slice(-2); }
  } else return null;
  if (ap) {
    if (h < 1 || h > 12 || m > 59) return null;
    h = (h % 12) + (ap === 'p' ? 12 : 0);   // 12 AM = 00:xx, 12 PM = 12:xx
  }
  if (h === 24 && m === 0) return 0;
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

const num = v => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);

export function fmtTime(min) {
  if (min === null || min === undefined) return '';
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/** Minutes after midnight -> "5:30 PM" */
export function fmtTime12(min) {
  if (min === null || min === undefined) return '';
  const h = Math.floor(min / 60), m = min % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Duration in minutes -> "H:MM" (hours can exceed 24). */
export function fmtDur(min) {
  if (!min) return '0:00';
  const neg = min < 0; min = Math.abs(Math.round(min));
  return `${neg ? '-' : ''}${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}

/**
 * One day.
 * day: { in, out, brk (minutes or null = default), manualHr, manualOT (minutes, used only when IN/OUT are blank),
 *        leave (true = on leave: no hours, no wages for the day) }
 * dutyMin: full-day duty for that day (8 h normally, 6 h Sunday/holiday)
 * otFactor: 1.5 or 1
 */
export function calcDay(day, dutyMin, otFactor, settings = DEFAULT_SETTINGS) {
  const tin = parseTime(day?.in);
  const tout = parseTime(day?.out);
  const brk = day?.brk === null || day?.brk === undefined || day?.brk === '' ? settings.breakMin : Number(day.brk) || 0;
  if (day?.leave) return { inMin: null, outMin: null, brk, dutyMin, hourWork: 0, working: 0, ot: 0, manual: false, leave: true, totalWorking: 0 };
  let hourWork = 0;
  if (tin !== null && tout !== null && tin !== tout) {
    const span = (tout - tin + 1440) % 1440;   // handles night shift past midnight
    hourWork = Math.max(span - brk, 0);
  }
  let working = Math.min(hourWork, dutyMin);
  let ot = hourWork - working;
  let manual = false;
  if (tin === null && tout === null && (num(day?.manualHr) || num(day?.manualOT))) {
    // hours given straight (paid holiday, leave, hours with no IN/OUT record)
    working = num(day.manualHr); ot = num(day.manualOT); manual = true;
  }
  return {
    inMin: tin, outMin: tout, brk, dutyMin,
    hourWork, working, ot, manual, leave: false,
    totalWorking: working + ot * otFactor,
  };
}

/**
 * One worker, one week.
 * worker: { weeklyWages, otMode: '1.5' | '1', payMode: 'bank' | 'cash', basisHours? }
 * entry:  { days: [7 day objects], pfEsi, advance, adjust }
 * dutyMins: [7] full-day duty for each day of this week
 * prevDue: amount carried from earlier weeks (cash workers)
 */
export function calcWeek(worker, entry, dutyMins, settings = DEFAULT_SETTINGS, prevDue = 0) {
  const f = otFactorOf(worker, settings);
  const days = DAYS.map((_, i) => calcDay(entry?.days?.[i], dutyMins[i], f, settings));
  return summarizeWeek(worker, days, entry, settings, prevDue);
}

export function otFactorOf(worker, settings = DEFAULT_SETTINGS) {
  return worker.otMode === '1' ? 1 : settings.otFactor;
}

/** Weekly totals and pay from the day results ({working, ot} in minutes). */
export function summarizeWeek(worker, days, entry, settings = DEFAULT_SETTINGS, prevDue = 0) {
  const f = otFactorOf(worker, settings);
  const totalHr = days.reduce((a, d) => a + d.working, 0);      // minutes
  const totalOT = days.reduce((a, d) => a + d.ot, 0);            // minutes
  const total = totalHr + f * totalOT;                           // weighted minutes
  const basis = Number(worker.basisHours) || settings.weekBasisHours;
  const rate = (Number(worker.weeklyWages) || 0) / basis;        // per hour
  const wages = (total / 60) * rate;
  const pfEsi = Number(entry?.pfEsi) || 0;
  const advance = Number(entry?.advance) || 0;
  const adjust = Number(entry?.adjust) || 0;
  const totalPayable = wages - pfEsi - advance + adjust;
  let net = totalPayable, payable = totalPayable, due = 0;
  if (worker.payMode === 'cash') {
    net = totalPayable + (Number(prevDue) || 0);
    const r = settings.cashRoundTo || 1;
    const netPaise = Math.round(net * 100) / 100;   // avoid 3699.9999 rounding down to 3600
    payable = netPaise > 0 ? Math.floor(netPaise / r) * r : net;
    due = net - payable;
  }
  return { days, otFactor: f, totalHr, totalOT, total, rate, wages, pfEsi, advance, adjust, totalPayable, net, payable, due };
}

/** Sunday on or before the given ISO date (YYYY-MM-DD). */
export function weekStart(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function fmtDate(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];
  return `${String(d.getUTCDate()).padStart(2, '0')}-${mon}-${d.getUTCFullYear()}`;
}

/**
 * Full-day duty for each day of a week record. A worker may have their own full day
 * (worker.fullDayMin, e.g. 12 h for a contract gang) which replaces the normal-day duty.
 */
export function weekDuties(week, settings = DEFAULT_SETTINGS, worker = null) {
  return DAYS.map((_, i) => {
    const o = week?.dutyOverride?.[i];
    if (o !== null && o !== undefined && o !== '') return Number(o);
    const hol = week?.holidays?.[i] ?? (i === 0);
    if (hol) return settings.holidayDutyMin;
    return Number(worker?.fullDayMin) || settings.normalDutyMin;
  });
}

/** Fields a week entry can hold for itself, so past weeks keep the terms they were paid on. */
export const SNAPSHOT_FIELDS = ['weeklyWages', 'otMode', 'payMode', 'basisHours', 'fullDayMin'];

export function effectiveWorker(worker, entry) {
  if (!entry) return worker;
  const w = { ...worker };
  for (const f of SNAPSHOT_FIELDS) if (entry[f] !== undefined && entry[f] !== '') w[f] = entry[f];
  return w;
}

/** Everything for one worker in one stored week (week = state.weeks[key]). */
export function calcWorkerWeek(worker, week, settings = DEFAULT_SETTINGS, prevDue = 0) {
  const entry = week?.entries?.[worker.id];
  const w = effectiveWorker(worker, entry);
  return calcWeek(w, entry, weekDuties(week, settings, w), settings, prevDue);
}

/**
 * Due carried into `weekKey` for a cash worker: runs every earlier stored week in order.
 * openingDue is the worker's due before the first week in the app (e.g. imported).
 */
export function dueBefore(worker, weeks, weekKey, settings = DEFAULT_SETTINGS) {
  let due = Number(worker.openingDue) || 0;
  const keys = Object.keys(weeks).filter(k => k < weekKey).sort();
  for (const k of keys) {
    const wk = weeks[k];
    if (!wk.entries?.[worker.id]) continue;
    due = calcWorkerWeek(worker, wk, settings, due).due;   // bank weeks give due 0
  }
  return due;
}
