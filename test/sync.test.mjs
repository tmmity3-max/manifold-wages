import test from 'node:test';
import assert from 'node:assert/strict';
import { Sync, emptyState, canon, cleanSettings } from '../public/sync.js';

const week = (entries = {}) => ({ holidays: [true, false, false, false, false, false, false], dutyOverride: Array(7).fill(null), entries });
const W = '2026-12-20';
function loaded() {
  const state = emptyState(); const s = new Sync(() => state);
  s.receive('w/a', { id: 'a', name: 'A' }); s.receive('w/b', { id: 'b', name: 'B' });
  s.receiveWeek(W, week({ a: { adjust: 1 }, b: { adjust: 2 } }));
  return { state, s };
}

test('loading leaves nothing to send', () => { const { s } = loaded(); assert.equal(s.dirty, false); });
test('key order does not matter', () => assert.equal(canon({ b: 1, a: [null, { d: 1, c: 2 }] }), canon({ a: [null, { c: 2, d: 1 }], b: 1 })));
test('only the changed entry is sent', () => {
  const { state, s } = loaded();
  state.weeks[W].entries.a.adjust = 9;
  assert.deepEqual(s.take(), { set: [[`e/${W}/a`, { adjust: 9 }]], del: [] });
  assert.equal(s.dirty, false);
});
test('two people, different workers: both changes stay', () => {
  const { state, s } = loaded();
  state.weeks[W].entries.a.adjust = 9;
  const r = s.receiveWeek(W, week({ a: { adjust: 1 }, b: { adjust: 7 } }));
  assert.deepEqual(r.filter(x => x[1] !== 'same'), [[`e/${W}/b`, 'applied']]);
  assert.equal(state.weeks[W].entries.b.adjust, 7);
  assert.deepEqual(s.take().set, [[`e/${W}/a`, { adjust: 9 }]]);
});
test('same worker: my unsaved edit is kept, Cancel takes theirs', () => {
  const { state, s } = loaded();
  state.weeks[W].entries.a.adjust = 9;
  assert.equal(s.receive(`e/${W}/a`, { adjust: 5 }), 'kept');
  assert.equal(state.weeks[W].entries.a.adjust, 9);
  s.discard();
  assert.equal(state.weeks[W].entries.a.adjust, 5);
  assert.equal(s.dirty, false);
});
test('Cancel in a new week removes the week again', () => {
  const { state, s } = loaded();
  state.weeks['2026-12-27'] = week({ a: { adjust: 3 } });
  s.discard();
  assert.equal(state.weeks['2026-12-27'], undefined);
  assert.equal(s.dirty, false);
});
test('Cancel puts a removed week and its entries back', () => {
  const { state, s } = loaded();
  delete state.weeks[W]; s.discard();
  assert.deepEqual(Object.keys(state.weeks[W].entries).sort(), ['a', 'b']);
  assert.equal(s.dirty, false);
});
test('deletes: worker here, entry and week from another user', () => {
  const { state, s } = loaded();
  state.workers = state.workers.filter(w => w.id !== 'a'); delete state.weeks[W].entries.a;
  assert.deepEqual(s.take().del.sort(), [`e/${W}/a`, 'w/a']);
  s.receiveWeek(W, week({}));
  assert.deepEqual(state.weeks[W].entries, {});
  s.receiveWeek(W, undefined);
  assert.equal(state.weeks[W], undefined);
  assert.equal(s.dirty, false);
});
test('settings that are not numbers fall back to the defaults', () => {
  const c = cleanSettings({ otFactor: '"><img>', breakMin: 0, timeFormat: 'x' });
  assert.equal(c.otFactor, 1.5); assert.equal(c.breakMin, 0); assert.equal(c.timeFormat, '24');
});
