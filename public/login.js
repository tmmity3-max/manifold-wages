// Login / register screen, users window and "my password" window.
import * as cloud from './cloud.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const say = (e, fallback) => (e instanceof cloud.LoginError ? e.message : `${fallback} (${e.code || e.message})`);
const need = (ok, text) => { if (!ok) throw new cloud.LoginError(text); };
const checkUserId = v => need(cloud.validUserId(v), 'User ID: 2 to 30 letters or numbers, no spaces (. _ - are allowed).');
const checkPassword = v => need(v.length >= cloud.MIN_PASSWORD, `The password must have at least ${cloud.MIN_PASSWORD} characters.`);

/** Runs an async action from a form: disables its buttons, shows the error under it. */
async function busy(form, fn, fallback) {
  const msg = $('.msg', form), btns = form.querySelectorAll('button');
  msg.textContent = ''; msg.className = 'msg'; btns.forEach(b => { b.disabled = true; });
  try { await fn(); return true; } catch (e) {
    if (!(e instanceof cloud.LoginError)) console.error(e);
    msg.textContent = say(e, fallback); msg.classList.add('err'); return false;
  } finally { btns.forEach(b => { b.disabled = false; }); }
}

/** Shows the login screen until someone is logged in. */
export function showLogin(note = '') {
  const box = $('#login');
  box.classList.remove('hidden');
  if (!cloud.configured) {
    box.innerHTML = '<div class="card"><h1>Weekly Wages</h1><p>The online database is not connected yet. Follow “Set up Firebase” in the README, then fill in <code>public/firebase-config.js</code>.</p></div>';
    return new Promise(() => {});
  }
  return new Promise(done => {
    const finish = s => { box.classList.add('hidden'); box.innerHTML = ''; done(s); };
    const draw = reg => {
      box.innerHTML = `<form class="card" autocomplete="on"><h1>Weekly Wages</h1>
        <p class="hint">${reg ? 'Register a company. You become its admin and can then add a user ID for each person.' : 'Log in to your company.'}</p>
        <label>Company name<input name="companyName" maxlength="60" spellcheck="false" autocomplete="organization" required></label>
        ${reg ? '<p class="hint">Everyone in the company types this name to log in. Capital or small letters do not matter.</p><label>Your name<input name="name" maxlength="100" autocomplete="name" required></label>' : ''}
        <label>User ID<input name="userId" autocapitalize="none" spellcheck="false" autocomplete="username" required></label>
        <label>Password<input name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required></label>
        ${reg ? '<label>Password again<input name="password2" type="password" autocomplete="new-password" required></label>' : ''}
        <p class="msg ${note ? 'err' : ''}" role="alert">${esc(note)}</p>
        <button class="primary">${reg ? 'Register company' : 'Log in'}</button>
        <button type="button" class="link" data-swap>${reg ? 'Already registered? Log in' : 'New company? Register'}</button>
        ${reg ? '' : '<p class="hint">Forgot your password? Ask your company admin to set a new one.</p>'}</form>`;
      note = '';
      const f = $('form', box);
      $('[data-swap]', f).onclick = () => draw(!reg);
      f.onsubmit = async ev => {
        ev.preventDefault();
        const v = Object.fromEntries(new FormData(f));
        v.companyName = v.companyName.trim(); v.company = cloud.companyKey(v.companyName); v.userId = cloud.cleanCode(v.userId);
        let s;
        const ok = await busy(f, async () => {
          if (!reg) { s = await cloud.login(v.company, v.userId, v.password); return; }
          need(v.name.trim(), 'Fill in your name.');
          need(cloud.validCode(v.company), 'Company name: use at least 2 English letters or numbers.');
          checkUserId(v.userId); checkPassword(v.password);
          need(v.password === v.password2, 'The two passwords are not the same.');
          s = await cloud.registerCompany({ ...v, name: v.name.trim() });
        }, reg ? 'Could not register' : 'Could not log in');
        if (ok) finish(s);
      };
      $('input', f).focus();
    };
    draw(false);
  });
}

// ---------- users (admin) ----------
let users = [];
export async function openUsers() {
  const d = $('#dlgUsers');
  d.innerHTML = `<div class="dh2"><h2>Users of ${esc(cloud.session.company)}</h2><button data-act="close" class="primary">Done</button></div>
    <div class="body"><div id="userList">Loading…</div>
    <h3>Add a user</h3>
    <form id="addUser" class="userform" autocomplete="off">
      <label>User ID<input name="userId" autocapitalize="none" spellcheck="false" autocomplete="off" required></label>
      <label>Name<input name="name" maxlength="100" autocomplete="off" required></label>
      <label>Password<input name="password" type="password" autocomplete="new-password" required></label>
      <label>Role<select name="role"><option value="user">User</option><option value="admin">Admin</option></select></label>
      <button class="primary">Add user</button><p class="msg" role="alert"></p></form>
    <p class="hint">Users can do all the wages work. Admins can also manage users, restore a backup and replace all data. Each person logs in with company name <b>${esc(cloud.session.company)}</b>, their own user ID and password. Keep two admins: if the only admin forgets the password, nobody in the company can reset it.</p></div>`;
  if (!d.open) d.showModal();
  await drawUsers();
}
async function drawUsers() {
  const box = $('#userList');
  try { users = await cloud.listUsers(); } catch (e) { box.textContent = say(e, 'Could not load the users'); return; }
  box.innerHTML = `<table><thead><tr><th>User ID</th><th>Name</th><th>Role</th><th></th></tr></thead><tbody>${users.map(u => {
    const me = u.uid === cloud.session.uid;
    return `<tr data-uid="${esc(u.uid)}"><td><b>${esc(u.userId)}</b>${me ? ' (you)' : ''}</td><td>${esc(u.name)}</td>
      <td><select data-role ${me ? 'disabled' : ''}><option value="user" ${u.role === 'user' ? 'selected' : ''}>User</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></td>
      <td>${me ? '' : '<button data-act="reset">New password</button> <button data-act="remove" class="danger">Remove</button>'}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function passwordDialog(title, fields, action) {
  const d = $('#dlgPassword');
  d.innerHTML = `<form class="pwform" autocomplete="off"><div class="dh2"><h2>${esc(title)}</h2></div><div class="body">
    ${fields.map(([n, l]) => `<label>${l}<input name="${n}" type="password" autocomplete="${n === 'old' ? 'current-password' : 'new-password'}" required></label>`).join('')}
    <p class="msg" role="alert"></p></div><div class="foot"><button type="button" data-act="close">Cancel</button><button class="primary">Save password</button></div></form>`;
  const f = $('form', d);
  $('[data-act=close]', f).onclick = () => d.close();
  f.onsubmit = async ev => {
    ev.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const ok = await busy(f, async () => {
      checkPassword(v.pw); need(v.pw === v.pw2, 'The two passwords are not the same.');
      await action(v);
    }, 'Could not change the password');
    if (ok) { d.close(); alert('Password changed.'); }
  };
  d.showModal();
}
export const openMyPassword = () => passwordDialog('Change my password', [['old', 'Current password'], ['pw', 'New password'], ['pw2', 'New password again']],
  v => cloud.changeMyPassword(v.old, v.pw));

$('#dlgUsers').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, v = Object.fromEntries(new FormData(f));
  v.userId = cloud.cleanCode(v.userId); v.name = v.name.trim();
  const ok = await busy(f, async () => {
    checkUserId(v.userId); need(v.name, 'Fill in the name.'); checkPassword(v.password);
    await cloud.addUser(v);
  }, 'Could not add the user');
  if (ok) { f.reset(); $('.msg', f).textContent = `User "${v.userId}" added.`; await drawUsers(); }
});
$('#dlgUsers').addEventListener('click', async ev => {
  const act = ev.target.dataset.act; if (!act) return;
  if (act === 'close') { $('#dlgUsers').close(); return; }
  const u = users.find(x => x.uid === ev.target.closest('tr')?.dataset.uid); if (!u) return;
  if (act === 'reset') passwordDialog(`New password for ${u.userId}`, [['pw', 'New password'], ['pw2', 'New password again']], async v => { await cloud.resetPassword(u, v.pw); await drawUsers(); });
  if (act === 'remove' && confirm(`Remove user "${u.userId}"? They can no longer log in. The wages data stays.`)) {
    try { await cloud.removeUser(u); } catch (e) { alert(say(e, 'Could not remove the user')); }
    await drawUsers();
  }
});
$('#dlgUsers').addEventListener('change', async ev => {
  if (ev.target.dataset.role === undefined) return;
  const u = users.find(x => x.uid === ev.target.closest('tr').dataset.uid);
  try { await cloud.setRole(u, ev.target.value); } catch (e) { alert(say(e, 'Could not change the role')); }
  await drawUsers();
});
