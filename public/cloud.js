// Firebase: company logins (company name + user ID + password) and saving to Firestore.
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, initializeAuth, inMemoryPersistence, connectAuthEmulator, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, deleteUser, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, onSnapshot, writeBatch,
  updateDoc, deleteField, serverTimestamp, FieldPath,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import { Sync, canon, cleanSettings, parseKey } from './sync.js';
import { DEFAULT_SETTINGS } from './calc.js';

// http://localhost:<port>/?emulator=1 uses the local Firebase emulators instead of the real project
const EMU = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emulator');
const config = EMU ? { apiKey: 'demo', projectId: 'demo-wages' } : firebaseConfig;
export const configured = !!(config.apiKey && config.projectId);

const SESSION = 'wages-session';
let auth, db;
if (configured) {
  const app = initializeApp(config);
  auth = getAuth(app); db = getFirestore(app);
  if (EMU) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
}

export let session = null;   // { company, uid, userId, name, role }

export const cleanCode = s => String(s ?? '').trim().toLowerCase();
/** Company name as typed -> its key in Firestore: "Manifold Impex" and "MANIFOLD  IMPEX" are both manifold-impex. */
export const companyKey = s => cleanCode(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const validCode = s => /^[a-z0-9-]{2,60}$/.test(s);
export const validUserId = s => /^[a-z0-9._-]{2,30}$/.test(s);
export const MIN_PASSWORD = 8;

const at = (c, ...rest) => doc(db, 'companies', c, ...rest);
// Firebase needs an email-shaped sign-in name. This random one is internal: nobody sees it and no mail is sent.
const newEmail = () => `u-${crypto.randomUUID()}@wages.invalid`;

export class LoginError extends Error {}
function friendly(e) {
  const m = {
    'auth/network-request-failed': 'No internet connection.',
    'unavailable': 'No internet connection.',
    'auth/too-many-requests': 'Too many wrong tries. Wait a few minutes and try again.',
    'auth/operation-not-allowed': 'Email/Password sign-in is not turned on in the Firebase console.',
    'auth/weak-password': `The password must have at least ${MIN_PASSWORD} characters.`,
  }[e.code];
  return m ? new LoginError(m) : e;
}

async function enter(company) {
  const snap = await getDoc(at(company, 'members', auth.currentUser.uid));
  if (!snap.exists()) return null;
  const { userId, name, role } = snap.data();
  localStorage.setItem(SESSION, company);
  return (session = { company, uid: auth.currentUser.uid, userId, name, role });
}

/** Still logged in from last time? Returns the session or null. */
export async function resume() {
  await auth.authStateReady();
  const company = localStorage.getItem(SESSION);
  if (!auth.currentUser || !company) return null;
  try {
    const s = await enter(company);
    if (!s) await signOut(auth);
    return s;
  } catch (e) { throw friendly(e); }
}

export async function login(company, userId, password) {
  const wrong = new LoginError('Wrong company name, user ID or password.');
  if (!validCode(company) || !validUserId(userId)) throw wrong;
  try {
    const l = await getDoc(at(company, 'logins', userId));
    if (!l.exists()) throw wrong;
    await signInWithEmailAndPassword(auth, l.data().email, password);
    const s = await enter(company);
    if (!s) { await signOut(auth); throw wrong; }
    return s;
  } catch (e) {
    if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(e.code)) throw wrong;
    throw friendly(e);
  }
}

export async function registerCompany({ company, companyName, userId, name, password }) {
  let cred;
  try {
    const email = newEmail();
    cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;
    const b = writeBatch(db);
    b.set(at(company), { name: companyName, settings: { ...DEFAULT_SETTINGS }, createdBy: uid, createdAt: serverTimestamp() });
    b.set(at(company, 'members', uid), { userId, name, role: 'admin', createdAt: serverTimestamp() });
    b.set(at(company, 'logins', userId), { email, uid });
    await b.commit();
  } catch (e) {
    if (cred) await deleteUser(cred.user).catch(() => signOut(auth));
    if (e.code === 'permission-denied') throw new LoginError(`A company named "${companyName}" is already registered. Log in to it, or use a different name.`);
    throw friendly(e);
  }
  return enter(company);
}

export async function logout() {
  localStorage.removeItem(SESSION);
  await signOut(auth);
}

export async function changeMyPassword(oldPw, newPw) {
  const u = auth.currentUser;
  try {
    await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, oldPw));
    await updatePassword(u, newPw);
  } catch (e) {
    if (['auth/invalid-credential', 'auth/wrong-password'].includes(e.code)) throw new LoginError('The current password is wrong.');
    throw friendly(e);
  }
}

// ---------- users of this company (admins only; firestore.rules enforces it) ----------
export async function listUsers() {
  const s = await getDocs(collection(db, 'companies', session.company, 'members'));
  return s.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => a.userId.localeCompare(b.userId));
}

/** Makes a sign-in account without logging the admin out, then runs save(uid, email). */
async function withNewAccount(password, save) {
  const app = initializeApp(config, 'new-user-' + Date.now());
  try {
    const a = initializeAuth(app, { persistence: inMemoryPersistence });
    if (EMU) connectAuthEmulator(a, 'http://127.0.0.1:9099', { disableWarnings: true });
    const email = newEmail();
    const cred = await createUserWithEmailAndPassword(a, email, password);
    try { await save(cred.user.uid, email); } catch (e) { await deleteUser(cred.user).catch(() => {}); throw e; }
  } catch (e) { throw friendly(e); } finally { await deleteApp(app); }
}

export async function addUser({ userId, name, role, password }) {
  const c = session.company;
  if ((await getDoc(at(c, 'logins', userId))).exists()) throw new LoginError(`User ID "${userId}" already exists in this company.`);
  await withNewAccount(password, (uid, email) => {
    const b = writeBatch(db);
    b.set(at(c, 'members', uid), { userId, name, role, createdAt: serverTimestamp() });
    b.set(at(c, 'logins', userId), { email, uid });
    return b.commit();
  });
}

/** New password for someone else: the user ID moves to a fresh account and the old one loses access at once. */
export async function resetPassword(user, password) {
  const c = session.company;
  await withNewAccount(password, (uid, email) => {
    const b = writeBatch(db);
    b.delete(at(c, 'members', user.uid));
    b.set(at(c, 'members', uid), { userId: user.userId, name: user.name, role: user.role, createdAt: serverTimestamp() });
    b.set(at(c, 'logins', user.userId), { email, uid });
    return b.commit();
  });
}

export const setRole = (user, role) => updateDoc(at(session.company, 'members', user.uid), { role });

export function removeUser(user) {
  const b = writeBatch(db);
  b.delete(at(session.company, 'members', user.uid));
  b.delete(at(session.company, 'logins', user.userId));
  return b.commit();
}

// ---------- data ----------
let sync, sending = 0, failed = false, hooks;

/**
 * Loads the company's data into the app and keeps it live. Resolves once everything has arrived.
 * hooks: getState(), onRemote(applied[], kept[]), onStatus(text key), onLostAccess()
 */
export function openData(h) {
  hooks = h; sync = new Sync(h.getState);
  const c = session.company;
  let ready = false;
  const report = res => {
    if (!ready) return;
    const pick = t => res.filter(x => x[1] === t).map(x => x[0]);
    const applied = pick('applied'), kept = pick('kept');
    if (applied.length || kept.length) hooks.onRemote(applied, kept);
  };
  const listen = (ref, fn) => new Promise((ok, bad) => onSnapshot(ref, s => { report(fn(s)); ok(); }, e => {
    bad(e);
    if (e.code === 'permission-denied') hooks.onLostAccess(); else { failed = true; status(); }
  }));
  const each = (s, fn) => s.docChanges().flatMap(ch => fn(ch.doc.id, ch.type === 'removed' ? undefined : ch.doc.data()));
  onSnapshot(at(c, 'members', session.uid), s => {
    if (!s.exists()) { if (!s.metadata.fromCache) hooks.onLostAccess(); }
    else if (s.data().role !== session.role) { session.role = s.data().role; hooks.onRole(); }
  }, () => {});
  return Promise.all([
    listen(at(c), s => (s.exists() ? [['c', sync.receive('c', { name: s.data().name, settings: cleanSettings(s.data().settings) })]] : [])),
    listen(collection(db, 'companies', c, 'workers'), s => each(s, (id, d) => [['w/' + id, sync.receive('w/' + id, d && { ...d, id })]])),
    listen(collection(db, 'companies', c, 'weeks'), s => each(s, (id, d) => sync.receiveWeek(id, d))),
  ]).then(() => { ready = true; status(); });
}

const status = () => hooks.onStatus(failed ? 'failed' : sending ? (navigator.onLine ? 'saving' : 'offline') : sync.dirty ? 'unsaved' : 'saved');
export const refreshStatus = () => sync && status();
export const hasUnsaved = () => !!sync && (sending > 0 || sync.dirty);
export const discardUnsent = () => { sync.discard(); status(); };

/** Send everything that changed. The promise settles when the server has it (stays open while offline). */
export function flush() {
  if (!sync) return Promise.resolve();
  const { set, del } = sync.take();
  const c = session.company;
  const docs = new Map();   // path -> { data, fields } or { gone: true }
  const weekDoc = k => { if (!docs.has('weeks/' + k)) docs.set('weeks/' + k, { data: {}, fields: [] }); return docs.get('weeks/' + k); };
  for (const [key, v] of set) {
    const p = parseKey(key);
    if (p.type === 'c') docs.set('', { data: v, fields: ['name', 'settings'] });
    else if (p.type === 'w') docs.set('workers/' + p.id, { data: v });
    else {
      const d = weekDoc(p.week);
      if (p.type === 'm') { Object.assign(d.data, v); d.fields.push('holidays', 'dutyOverride'); }
      else { (d.data.entries ||= {})[p.id] = v; d.fields.push(new FieldPath('entries', p.id)); }
    }
  }
  const goneWeeks = new Set(del.filter(k => k[0] === 'm').map(k => parseKey(k).week));
  for (const key of del) {
    const p = parseKey(key);
    if (p.type === 'w') docs.set('workers/' + p.id, { gone: true });
    else if (p.type === 'm') docs.set('weeks/' + p.week, { gone: true });
    else if (!goneWeeks.has(p.week)) {
      const d = weekDoc(p.week);
      (d.data.entries ||= {})[p.id] = deleteField(); d.fields.push(new FieldPath('entries', p.id));
    }
  }
  if (!docs.size) { status(); return Promise.resolve(); }

  // Firestore takes at most 500 documents / 10 MB in one go
  const batches = []; let b = null, n = 0, size = 0;
  for (const [path, d] of docs) {
    const bytes = d.gone ? 100 : canon(d.data).length * 2;
    if (!b || n >= 400 || size + bytes > 4e6) { b = writeBatch(db); batches.push(b); n = size = 0; }
    const ref = path ? at(c, ...path.split('/')) : at(c);
    if (d.gone) b.delete(ref); else if (d.fields) b.set(ref, d.data, { mergeFields: d.fields }); else b.set(ref, d.data);
    n++; size += bytes;
  }
  sending++; failed = false; status();
  return Promise.all(batches.map(x => x.commit()))
    .catch(e => { failed = true; throw e; })
    .finally(() => { sending--; status(); });
}
