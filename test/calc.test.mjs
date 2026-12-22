// Figures below come from real rows of the original wages workbook (names removed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { calcDay, calcWeek, summarizeWeek, parseTime, dueBefore, weekStart, DEFAULT_SETTINGS as S } from '../public/calc.js';

const h = (hh, mm = 0) => hh * 60 + mm;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} vs ${b}`);

test('time parsing', () => {
  assert.equal(parseTime('7'), h(7));
  assert.equal(parseTime('730'), h(7, 30));
  assert.equal(parseTime('17.30'), h(17, 30));
  assert.equal(parseTime('07:05'), h(7, 5));
  assert.equal(parseTime(0.75), h(18));
  assert.equal(parseTime('25:00'), null);
  assert.equal(parseTime(''), null);
});

test('Sunday: 07:00-15:30, 6 h full day, break 30 min', () => {
  const d = calcDay({ in: '07:00', out: '15:30' }, S.holidayDutyMin, 1.5);
  assert.equal(d.hourWork, h(8));
  assert.equal(d.working, h(6));
  assert.equal(d.ot, h(2));
  assert.equal(d.totalWorking, h(9));
});

test('Monday: 07:00-17:00, 8 h full day', () => {
  const d = calcDay({ in: '07:00', out: '17:00' }, S.normalDutyMin, 1.5);
  assert.equal(d.hourWork, h(9, 30));
  assert.equal(d.working, h(8));
  assert.equal(d.ot, h(1, 30));
  assert.equal(d.totalWorking, h(10, 15));
});

test('short day has no overtime; night shift past midnight', () => {
  const s = calcDay({ in: '08:00', out: '15:10' }, S.normalDutyMin, 1.5);
  assert.equal(s.working, h(6, 40)); assert.equal(s.ot, 0);
  const n = calcDay({ in: '20:00', out: '06:00' }, S.normalDutyMin, 1.5);
  assert.equal(n.hourWork, h(9, 30)); assert.equal(n.ot, h(1, 30));
});

test('manual hours when there is no IN/OUT', () => {
  const d = calcDay({ manualHr: h(8), manualOT: h(2) }, S.normalDutyMin, 1.5);
  assert.equal(d.working, h(8)); assert.equal(d.ot, h(2)); assert.equal(d.totalWorking, h(11));
});

const fromTotals = (worker, hr, ot, entry = {}, prevDue = 0) => summarizeWeek(worker, [{ working: hr, ot }], entry, S, prevDue);

test('Extra OT 1.5: 2400/week, Hr 36:40, OT 15:30 -> 2995.83', () => {
  const r = fromTotals({ weeklyWages: 2400, otMode: '1.5', payMode: 'bank' }, h(36, 40), h(15, 30));
  assert.equal(r.total, h(59, 55));
  near(r.wages, 2995.8333, 'wages');
  near(r.payable, 2995.8333, 'payable');
});

test('Extra OT 1.5: 2100/week, Hr 40, OT 29:30 -> 3685.94', () => {
  near(fromTotals({ weeklyWages: 2100, otMode: '1.5', payMode: 'bank' }, h(40), h(29, 30)).wages, 3685.9375, 'wages');
});

test('No extra OT: 5400/week, Hr 54, OT 23 -> TOTAL 77 h, 8662.50', () => {
  const r = fromTotals({ weeklyWages: 5400, otMode: '1', payMode: 'bank' }, h(54), h(23));
  assert.equal(r.total, h(77));
  near(r.wages, 8662.5, 'wages');
});

test('12-hour gang: weekly wages for 72 h', () => {
  near(fromTotals({ weeklyWages: 7200, otMode: '1', payMode: 'cash', basisHours: 72 }, h(54, 15), 0).wages, 5425, 'wages');
});

test('cash: rounded down to 100, rest carried as due', () => {
  const w = { weeklyWages: 2100, otMode: '1.5', payMode: 'cash' };
  const a = fromTotals(w, h(40), h(22));               // 3193.75
  near(a.payable, 3100, 'week 1 payable'); near(a.due, 93.75, 'week 1 due');
  const b = fromTotals(w, h(48), h(27), {}, a.due);    // 3871.875 + 93.75 = 3965.625
  near(b.net, 3965.625, 'week 2 net'); near(b.payable, 3900, 'week 2 payable'); near(b.due, 65.625, 'week 2 due');
});

test('deductions and adjustment', () => {
  const r = fromTotals({ weeklyWages: 2400, otMode: '1.5', payMode: 'bank' }, h(48), h(20), { pfEsi: 1081, advance: 500, adjust: 101 });
  near(r.wages, 3900, 'wages');
  near(r.totalPayable, 3900 - 1081 - 500 + 101, 'payable');
});

test('due carries across stored weeks', () => {
  const worker = { id: 'w1', weeklyWages: 2100, otMode: '1.5', payMode: 'cash' };
  const day = (i, o) => ({ in: i, out: o });
  const week = { holidays: [true, false, false, false, false, false, false], entries: { w1: { days: [null, day('08:00', '18:00'), null, null, null, null, null] } } };
  const weeks = { '2026-01-04': week };
  const r1 = calcWeek(worker, week.entries.w1, [360, 480, 480, 480, 480, 480, 480], S, 0);
  near(dueBefore(worker, weeks, '2026-01-11', S), r1.due, 'due b/f');
  assert.equal(weekStart('2026-01-08'), '2026-01-04');
});

test('leave: no hours and no wages for the day, even if times were typed', () => {
  const d = calcDay({ in: '08:00', out: '18:00', leave: true }, 480, 1.5, S);
  assert.equal(d.working, 0); assert.equal(d.ot, 0); assert.equal(d.totalWorking, 0); assert.equal(d.leave, true);
  const days = Array.from({ length: 7 }, (_, i) => ({ in: '08:00', out: '16:30', leave: i === 3 }));
  const r = calcWeek({ weeklyWages: 4800, otMode: '1.5', payMode: 'bank' }, { days }, [480, 480, 480, 480, 480, 480, 480], S);
  assert.equal(r.totalHr, 6 * 480);
  assert.equal(Math.round(r.wages), 4800);   // 6 days x 8 h at 100/hr; the leave day pays nothing
});

test('AM / PM times', () => {
  assert.equal(parseTime('6pm'), 18 * 60);
  assert.equal(parseTime('6:30 PM'), 18 * 60 + 30);
  assert.equal(parseTime('630p'), 18 * 60 + 30);
  assert.equal(parseTime('7.15 a.m.'), 7 * 60 + 15);
  assert.equal(parseTime('12am'), 0);
  assert.equal(parseTime('12:30pm'), 12 * 60 + 30);
  assert.equal(parseTime('13pm'), null);
  assert.equal(parseTime('17:30'), 17 * 60 + 30);   // 24-hour still works
});
