// Monthly earnings of a worker, with PF and ESI. Shared by the browser app and the tests.
// Wages are paid by the week; each day's earnings are put in the month that day falls in.
import { addDays, calcWorkerWeek, DEFAULT_SETTINGS } from './calc.js';

export const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
export const monthName = month => new Date(month + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Days, minutes and earnings of one worker in one month ("2026-12"). */
export function monthTotals(worker, weeks, month, settings = DEFAULT_SETTINGS) {
  const t = { days: 0, leave: 0, hr: 0, ot: 0, normal: 0, overtime: 0, gross: 0, cut: 0 };
  for (const [key, wk] of Object.entries(weeks)) {
    const entry = wk.entries?.[worker.id];
    const end = addDays(key, 6).slice(0, 7);
    if (!entry || (key.slice(0, 7) !== month && end !== month)) continue;
    const r = calcWorkerWeek(worker, wk, settings);
    r.days.forEach((d, i) => {
      if ((settings.monthBy === 'weeks' ? end : addDays(key, i).slice(0, 7)) !== month) return;
      if (d.working || d.ot) t.days++;
      if (d.leave) t.leave++;
      t.hr += d.working; t.ot += d.ot;
      t.normal += d.working / 60 * r.rate;
      t.overtime += d.ot * r.otFactor / 60 * r.rate;
    });
    if (end === month) t.cut += r.pfEsi;   // a week's deduction belongs to the month the week ends in
  }
  t.gross = t.normal + t.overtime;
  return t;
}

const nearest = v => Math.floor(v + 0.5 + 1e-6);                 // to the nearest rupee
const up = v => Math.ceil(Math.round(v * 1e4) / 1e4);            // to the next rupee
const share = (wages, percent) => wages * percent / 100;

/** The ₹25,000 limit started on 17-Sep-2026; months before October 2026 use the earlier ₹15,000. */
export const pfCeiling = (month, settings = DEFAULT_SETTINGS) => month < '2026-10' ? Math.min(15000, settings.pfCeiling) : settings.pfCeiling;

/** PF and ESI on the totals of a month. worker.pf / esi / eps === false: not covered. */
export function pfEsi(t, worker, month, settings = DEFAULT_SETTINGS) {
  const s = settings;
  // overtime can be left out of wages only up to this part of the gross (labour code 50% rule)
  const withoutOT = Math.max(t.normal, t.gross * (1 - s.otLeaveOutMax / 100));
  const pfWages = worker.pf === false ? 0 : nearest(Math.min(s.pfOnOT === 'yes' ? t.gross : withoutOT, pfCeiling(month, s)));
  const pf = nearest(share(pfWages, s.pfRate));
  const esiWages = worker.esi === false ? 0 : nearest(s.esiOnOT === 'yes' ? t.gross : withoutOT);
  const esi = esiWages <= s.esiFreeDaily * t.days ? 0 : up(share(esiWages, s.esiRate));
  const eps = worker.eps === false ? 0 : nearest(share(pfWages, s.epsRate));
  const epf = nearest(share(pfWages, s.pfEmployerRate)) - eps;
  const edli = nearest(share(pfWages, s.edliRate));
  const admin = nearest(share(pfWages, s.pfAdminRate));
  const esiEmployer = up(share(esiWages, s.esiEmployerRate));
  return {
    pfWages, pf, esiWages, esi, due: pf + esi, balance: pf + esi - t.cut,
    eps, epf, edli, admin, esiEmployer, employer: eps + epf + edli + admin + esiEmployer,
    overEsiLimit: worker.esi !== false && withoutOT > s.esiLimit,
  };
}

/** One row per worker with something in the month, and the column totals. */
export function monthReport(workers, weeks, month, settings = DEFAULT_SETTINGS) {
  const rows = [], total = {};
  for (const w of workers) {
    const t = monthTotals(w, weeks, month, settings);
    if (!t.days && !t.leave && !t.cut) continue;
    const r = { ...t, ...pfEsi(t, w, month, settings) };
    rows.push({ worker: w, ...r });
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number') total[k] = (total[k] || 0) + v;
  }
  return { rows, total };
}
