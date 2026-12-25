// Keeps the app's in-memory data and Firestore in step. No Firebase code here, so it can be tested in Node.
//
// The data is cut into small units that are saved separately, so two people working on
// different workers in the same week never overwrite each other:
//   c                 company name + settings
//   w/<worker>        one worker
//   m/<week>          holidays and full-day hours of a week
//   e/<week>/<worker> one worker's duty entry in a week
import { DEFAULT_SETTINGS, SETTING_CHOICES } from './calc.js';

/** JSON text with sorted keys, so the same data always gives the same text. */
export function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(x => canon(x === undefined ? null : x)).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  return JSON.stringify(v ?? null);
}

export function cleanSettings(s = {}) {
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (SETTING_CHOICES[k]) out[k] = SETTING_CHOICES[k].includes(s[k]) ? s[k] : def;
    else { const n = Number(s[k]); out[k] = s[k] === undefined || s[k] === null || !isFinite(n) ? def : n; }
  }
  return out;
}

export const emptyState = () => ({ companyName: '', settings: { ...DEFAULT_SETTINGS }, workers: [], weeks: {} });
const newWeek = () => ({ holidays: [true, false, false, false, false, false, false], dutyOverride: Array(7).fill(null), entries: {} });

/** 'e/2026-12-20/abc' -> { type: 'e', week: '2026-12-20', id: 'abc' } */
export function parseKey(key) {
  const [type, a, b] = key.split('/');
  return type === 'e' ? { type, week: a, id: b } : type === 'm' ? { type, week: a } : { type, id: a };
}

export function units(state) {
  const m = new Map();
  m.set('c', { name: state.companyName || '', settings: state.settings });
  for (const w of state.workers) m.set('w/' + w.id, w);
  for (const [k, wk] of Object.entries(state.weeks)) {
    m.set('m/' + k, { holidays: wk.holidays, dutyOverride: wk.dutyOverride });
    for (const [id, e] of Object.entries(wk.entries || {})) m.set(`e/${k}/${id}`, e);
  }
  return m;
}

function getUnit(state, key) {
  const p = parseKey(key);
  if (p.type === 'c') return { name: state.companyName || '', settings: state.settings };
  if (p.type === 'w') return state.workers.find(w => w.id === p.id);
  const wk = state.weeks[p.week];
  if (!wk) return undefined;
  return p.type === 'm' ? { holidays: wk.holidays, dutyOverride: wk.dutyOverride } : wk.entries[p.id];
}

function setUnit(state, key, v) {
  const p = parseKey(key);
  if (p.type === 'c') {
    if (v) { state.companyName = v.name; state.settings = cleanSettings(v.settings); }
  } else if (p.type === 'w') {
    const i = state.workers.findIndex(w => w.id === p.id);
    if (v === undefined) { if (i >= 0) state.workers.splice(i, 1); }
    else if (i >= 0) state.workers[i] = v; else state.workers.push(v);
  } else if (p.type === 'm') {
    if (v === undefined) delete state.weeks[p.week];
    else Object.assign(state.weeks[p.week] ||= newWeek(), v);
  } else if (v === undefined) {
    if (state.weeks[p.week]) delete state.weeks[p.week].entries[p.id];
  } else (state.weeks[p.week] ||= newWeek()).entries[p.id] = v;
}

export class Sync {
  /** getState: returns the live state object (the app may replace it, e.g. on Restore). */
  constructor(getState) {
    this.getState = getState;
    this.base = new Map();   // key -> canon text last sent to or received from Firestore
    for (const [k, v] of units(getState())) this.base.set(k, canon(v));
  }

  /** What changed here since the last send / receive: { set: [[key, value]], del: [key] } */
  diff() {
    const now = units(this.getState());
    const set = [], del = [];
    for (const [k, v] of now) if (this.base.get(k) !== canon(v)) set.push([k, JSON.parse(canon(v))]);
    for (const k of this.base.keys()) if (!now.has(k)) del.push(k);
    return { set, del };
  }
  get dirty() { const d = this.diff(); return d.set.length + d.del.length > 0; }

  /** Take the changes to send, and treat them as sent. */
  take() {
    const d = this.diff();
    for (const [k, v] of d.set) this.base.set(k, canon(v));
    for (const k of d.del) this.base.delete(k);
    return d;
  }

  /** Throw away changes not sent yet (Cancel in the duty pop-up). */
  discard() {
    const { set, del } = this.diff();
    const s = this.getState();
    const back = k => setUnit(s, k, this.base.has(k) ? JSON.parse(this.base.get(k)) : undefined);
    // weeks come before entries, so an entry is never put back into a week that is then removed
    for (const k of [...set.map(x => x[0]), ...del].sort((a, b) => (a[0] === 'm' ? 0 : 1) - (b[0] === 'm' ? 0 : 1))) back(k);
  }

  /**
   * A value arrived from Firestore (undefined = deleted there).
   * 'same': nothing new. 'applied': the app now has it. 'kept': it is being edited here, so the edit stays
   * and will replace the arrived value when it is saved.
   */
  receive(key, value) {
    const text = value === undefined ? undefined : canon(value);
    const base = this.base.get(key);
    if (text === base) return 'same';
    const s = this.getState();
    const local = getUnit(s, key);
    const localText = local === undefined ? undefined : canon(local);
    if (text === undefined) this.base.delete(key); else this.base.set(key, text);
    if (localText === text) return 'same';
    if (localText !== base) return 'kept';
    setUnit(s, key, text === undefined ? undefined : JSON.parse(text));
    return 'applied';
  }

  /** A whole week document arrived (data undefined = deleted). Returns [[key, result]]. */
  receiveWeek(week, data) {
    const out = [], pre = `e/${week}/`;
    const entries = data?.entries || {};
    const run = (k, v) => out.push([k, this.receive(k, v)]);
    if (data) run('m/' + week, { holidays: data.holidays ?? newWeek().holidays, dutyOverride: data.dutyOverride ?? newWeek().dutyOverride });
    for (const [id, e] of Object.entries(entries)) run(pre + id, e);
    for (const k of [...this.base.keys()]) if (k.startsWith(pre) && !(k.slice(pre.length) in entries)) run(k, undefined);
    if (!data) run('m/' + week, undefined);
    return out;
  }
}
