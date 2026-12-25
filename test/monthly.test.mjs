import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS as S } from '../public/calc.js';
import { cleanSettings } from '../public/sync.js';
import { monthTotals, pfEsi, monthReport, addMonths, pfCeiling } from '../public/monthly.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} vs ${b}`);
const w = { id: 'a', name: 'A', weeklyWages: 2400, otMode: '1.5', payMode: 'bank' };   // Rs 50 an hour
const day = (tin, tout) => ({ in: tin, out: tout });
// 27-Dec-2026 to 02-Jan-2027: every day 08:00-17:30 = 9 hrs (Sunday 6 + 3 OT, other days 8 + 1 OT)
const weeks = { '2026-12-27': { holidays: [true, false, false, false, false, false, false], dutyOverride: Array(7).fill(null),
  entries: { a: { days: Array(7).fill(day('08:00', '17:30')), pfEsi: 60 } } } };
const totals = (normal, overtime, days = 26, cut = 0) => ({ normal, overtime, gross: normal + overtime, days, cut });

test('a week across two months is split by day; its deduction goes to the month it ends in', () => {
  const dec = monthTotals(w, weeks, '2026-12'), jan = monthTotals(w, weeks, '2027-01');
  assert.equal(dec.days, 5); assert.equal(jan.days, 2);
  near(dec.normal, (6 + 4 * 8) * 50, 'Dec normal'); near(dec.overtime, (3 + 4) * 1.5 * 50, 'Dec overtime');
  near(jan.gross, 2 * (8 + 1.5) * 50, 'Jan gross');
  assert.equal(dec.cut, 0); assert.equal(jan.cut, 60);
});
test('counted by whole weeks, everything goes to the month the week ends in', () => {
  const s = { ...S, monthBy: 'weeks' };
  assert.equal(monthTotals(w, weeks, '2026-12', s).days, 0); assert.equal(monthTotals(w, weeks, '2027-01', s).days, 7);
});
test('PF without overtime, ESI with overtime, rounding', () => {
  const r = pfEsi(totals(10000, 2003), w, '2026-12');
  assert.deepEqual([r.pfWages, r.pf, r.eps, r.epf, r.edli, r.admin], [10000, 1200, 833, 367, 50, 50]);
  assert.deepEqual([r.esiWages, r.esi, r.esiEmployer], [12003, 91, 391]);   // 90.02 and 390.10, both rounded up
  assert.equal(r.due, 1291); assert.equal(r.employer, 1691);
});
test('ESI that is already a whole rupee is not raised', () => assert.equal(pfEsi(totals(12000, 0), w, '2026-12').esi, 90));
test('PF limit: 25,000 now, 15,000 before October 2026', () => {
  const r = pfEsi(totals(30000, 0), w, '2026-12');
  assert.deepEqual([r.pfWages, r.pf, r.eps, r.epf], [25000, 3000, 2083, 917]);
  assert.equal(r.overEsiLimit, true);
  assert.equal(pfEsi(totals(30000, 0), w, '2026-03').pfWages, 15000);
  assert.equal(pfCeiling('2026-09'), 15000); assert.equal(pfCeiling('2026-10'), 25000);
});
test('overtime above half of the gross counts as PF wages', () => assert.equal(pfEsi(totals(4000, 6000), w, '2026-12').pfWages, 5000));
test('low daily average: no worker ESI, employer still pays', () => {
  const r = pfEsi(totals(1760, 0, 10), w, '2026-12');
  assert.equal(r.esi, 0); assert.equal(r.esiEmployer, 58);
});
test('worker not covered, and pension off', () => {
  const t = totals(10000, 0);
  const off = pfEsi(t, { ...w, pf: false, esi: false }, '2026-12');
  assert.equal(off.due, 0); assert.equal(off.employer, 0);
  const old = pfEsi(t, { ...w, eps: false }, '2026-12');
  assert.equal(old.eps, 0); assert.equal(old.epf, 1200);
});
test('balance = due - already cut; report totals', () => {
  const { rows, total } = monthReport([w, { ...w, id: 'b' }], weeks, '2027-01');
  assert.equal(rows.length, 1); assert.equal(rows[0].balance, rows[0].due - 60); assert.equal(total.due, rows[0].due);
});
test('months and settings saved before this version', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01'); assert.equal(addMonths('2027-01', -1), '2026-12');
  const s = cleanSettings({ breakMin: 45, timeFormat: '12' });
  assert.equal(s.breakMin, 45); assert.equal(s.timeFormat, '12'); assert.equal(s.pfRate, 12); assert.equal(s.esiOnOT, 'yes');
  assert.equal(cleanSettings({ esiOnOT: 'no', epsRate: 0 }).epsRate, 0); assert.equal(cleanSettings({ esiOnOT: 'maybe' }).esiOnOT, 'yes');
});
