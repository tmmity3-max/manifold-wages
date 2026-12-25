// Runs against the local Firestore emulator: npm run test:rules
import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, collectionGroup } from 'firebase/firestore';

let env;
const db = uid => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
const p = (d, ...x) => doc(d, 'companies', ...x);
function register(uid, code, over = {}) {
  const d = db(uid), b = writeBatch(d);
  b.set(p(d, code), { name: code, settings: {}, createdBy: uid });
  b.set(p(d, code, 'members', uid), { userId: 'admin', name: 'X', role: 'admin', ...over });
  b.set(p(d, code, 'logins', 'admin'), { email: 'e', uid });
  return b.commit();
}
before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } }); });
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await register('boss1', 'one'); await register('boss2', 'two');
  const d = db('boss1');
  await setDoc(p(d, 'one', 'members', 'u1'), { userId: 'ravi', name: 'Ravi', role: 'user' });
  await setDoc(p(d, 'one', 'logins', 'ravi'), { email: 'r', uid: 'u1' });
  await setDoc(p(d, 'one', 'workers', 'w1'), { name: 'WORKER' });
  await setDoc(p(d, 'one', 'weeks', '2026-12-20'), { entries: {} });
});

test('another company, and nobody logged in, can reach nothing', async () => {
  for (const uid of ['boss2', 'stranger', null]) {
    const d = db(uid);
    await assertFails(getDoc(p(d, 'one')));
    for (const c of ['workers', 'weeks', 'members', 'logins']) await assertFails(getDocs(collection(d, 'companies', 'one', c)));
    await assertFails(getDoc(p(d, 'one', 'workers', 'w1')));
    await assertFails(setDoc(p(d, 'one', 'workers', 'w1'), { name: 'HACK' }));
    await assertFails(deleteDoc(p(d, 'one', 'weeks', '2026-12-20')));
    await assertFails(updateDoc(p(d, 'one'), { name: 'x' }));
    await assertFails(getDocs(collectionGroup(d, 'workers')));
    await assertFails(getDocs(collection(d, 'companies')));
  }
});
test('nobody can let themselves into a company or take over its code', async () => {
  const d = db('stranger');
  await assertFails(setDoc(p(d, 'one', 'members', 'stranger'), { userId: 'evil', name: 'E', role: 'admin' }));
  await assertFails(setDoc(p(d, 'one', 'logins', 'admin'), { email: 'x', uid: 'stranger' }));
  await assertFails(register('stranger', 'one'));
  await assertFails(register('stranger', 'three', { role: 'user' }));
  await assertFails(setDoc(p(d, 'three'), { name: 'x', settings: {}, createdBy: 'stranger' }));
  await assertSucceeds(register('stranger', 'three'));
});
test('a user does wages work but cannot manage users', async () => {
  const d = db('u1');
  await assertSucceeds(getDocs(collection(d, 'companies', 'one', 'workers')));
  await assertSucceeds(setDoc(p(d, 'one', 'workers', 'w2'), { name: 'NEW' }));
  await assertSucceeds(updateDoc(p(d, 'one'), { name: 'New title' }));
  await assertFails(updateDoc(p(d, 'one'), { createdBy: 'u1' }));
  await assertFails(getDocs(collection(d, 'companies', 'one', 'members')));
  await assertFails(updateDoc(p(d, 'one', 'members', 'u1'), { role: 'admin' }));
  await assertFails(setDoc(p(d, 'one', 'members', 'pal'), { userId: 'pal', name: 'P', role: 'user' }));
  await assertFails(setDoc(p(d, 'one', 'logins', 'admin'), { email: 'x', uid: 'u1' }));
  await assertFails(deleteDoc(p(d, 'one', 'members', 'boss1')));
  await assertFails(setDoc(p(d, 'one', 'workers', 'a"b'), { name: 'X' }));
});
test('admin: reset moves the user ID to a new account; removed users lose access', async () => {
  const d = db('boss1'), b = writeBatch(d);
  b.delete(p(d, 'one', 'members', 'u1'));
  b.set(p(d, 'one', 'members', 'u1b'), { userId: 'ravi', name: 'Ravi', role: 'user' });
  b.set(p(d, 'one', 'logins', 'ravi'), { email: 'r2', uid: 'u1b' });
  await assertSucceeds(b.commit());
  await assertFails(getDocs(collection(db('u1'), 'companies', 'one', 'workers')));
  await assertSucceeds(getDocs(collection(db('u1b'), 'companies', 'one', 'workers')));
  await assertSucceeds(getDoc(p(db('u1'), 'one', 'members', 'u1')));   // the app sees it is gone and logs out
});
test('user IDs: 2 letters are enough, 1 is not', async () => {
  const d = db('boss1');
  await assertSucceeds(setDoc(p(d, 'one', 'members', 'u2'), { userId: 'tm', name: 'TM', role: 'user' }));
  await assertSucceeds(setDoc(p(d, 'one', 'logins', 'tm'), { email: 't', uid: 'u2' }));
  await assertFails(setDoc(p(d, 'one', 'members', 'u3'), { userId: 't', name: 'T', role: 'user' }));
});
test('an admin cannot remove or demote themselves', async () => {
  const d = db('boss1');
  await assertFails(deleteDoc(p(d, 'one', 'members', 'boss1')));
  await assertFails(updateDoc(p(d, 'one', 'members', 'boss1'), { role: 'user' }));
  await assertFails(deleteDoc(p(d, 'one', 'logins', 'admin')));
});
test('a big save (300 documents at once) is allowed', async () => {
  const d = db('u1'), b = writeBatch(d);
  for (let i = 0; i < 300; i++) b.set(p(d, 'one', 'workers', 'x' + i), { name: 'N' + i });
  await assertSucceeds(b.commit());
});
