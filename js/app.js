// Screens and events. Lists re-render; the writing boxes never do (so the keyboard and typed text stay put).
import { BUILD } from './version.js';
import * as store from './store.js';
import { esc, cleanCode, cleanText, phase, dayLabel, lastDayLabel, daysLeft, newestFirst, groupByAbout, score } from './logic.js';

const $ = (id) => document.getElementById(id);
const ls = {
  get(k) { try { return localStorage.getItem('nyp:v1:' + k) || ''; } catch { return ''; } },
  set(k, v) { try { v ? localStorage.setItem('nyp:v1:' + k, v) : localStorage.removeItem('nyp:v1:' + k); } catch { /* storage blocked */ } },
};
const S = { user: null, codes: null, code: '', starting: false, tab: 'open', about: '', group: null, members: null, open: null, sealed: null };
let stopGroups = null, stopGroup = null;

/* An invite link (?join=CODE) survives signing in. */
{
  const u = new URL(location.href), code = cleanCode(u.searchParams.get('join'));
  if (code) ls.set('invite', code);
  if (u.searchParams.has('join')) { u.searchParams.delete('join'); history.replaceState(null, '', u); }
}

/* ---- small helpers ---- */
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500); }
let sheetFrom = null;
function sheet(html) { if ($('backdrop').hidden) sheetFrom = document.activeElement; $('sheet').innerHTML = html; $('sheet').scrollTop = 0; $('backdrop').hidden = false; }
function closeSheet() { $('backdrop').hidden = true; $('sheet').innerHTML = ''; if (sheetFrom?.isConnected) sheetFrom.focus({ preventScroll: true }); sheetFrom = null; }
const person = (uid) => S.members?.find((m) => m.uid === uid);
const nameOf = (uid) => (uid === S.user.uid ? 'You' : person(uid)?.name || 'Someone');
const active = () => (S.members || []).filter((m) => !m.removed);
const others = () => active().filter((m) => m.uid !== S.user.uid);
const now = () => phase(S.group, Date.now());
const firstName = () => cleanText((S.user?.displayName || '').split(' ')[0], 30);

const ERR = {
  'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
  'auth/invalid-email': 'Check the email address.',
  'auth/weak-password': 'Use at least 6 characters.',
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/too-many-requests': 'Too many tries. Wait a few minutes.',
  'auth/network-request-failed': 'No connection.',
  'auth/popup-blocked': 'Google was blocked here. Open this page in Safari, or use email.',
  unavailable: 'No connection.',
  'no-group': 'No group has that code.',
  removed: 'You were removed from that group.',
};
const errText = (e) => ERR[e?.code] || ERR[e?.message] || 'That didn’t work. Try again.';
// Disable a button while its request runs, so a double tap can't send twice.
async function busy(btn, job) { if (btn.disabled) return; btn.disabled = true; try { await job(); } finally { btn.disabled = false; } }

/* ---- which screen ---- */
function show() {
  const id = S.user === null ? 'loading' : !S.user ? 'welcome' : !S.codes ? 'loading'
    : (S.starting || !S.codes.length) ? 'start' : (S.group && S.members ? 'group' : 'loading');
  for (const s of ['loading', 'welcome', 'start', 'group']) $(s).hidden = s !== id;
  if (id === 'start') {
    if (!$('myName').value) $('myName').value = firstName();
    if (!$('joinCode').value && ls.get('invite')) $('joinCode').value = ls.get('invite');
    $('startBack').textContent = S.codes.length ? 'Back' : 'Sign out';
  }
  if (id === 'group') render();
}

function reset() {
  stopGroups?.(); stopGroup?.(); stopGroups = stopGroup = null;
  Object.assign(S, { codes: null, code: '', starting: false, about: '', group: null, members: null, open: null, sealed: null });
}

store.onUser((u) => {
  reset(); closeSheet();
  S.user = u || false;
  $('myName').value = '';
  if (u) {
    stopGroups = store.watchMyGroups(u.uid, (codes) => {
      const first = !S.codes;
      S.codes = codes;
      const invite = ls.get('invite');
      if (invite && codes.includes(invite)) { ls.set('invite', ''); enter(invite); return; }
      if (first && invite) S.starting = true;
      if (codes.length && !codes.includes(S.code)) enter(codes.includes(ls.get('last')) ? ls.get('last') : codes[codes.length - 1]);
      else show();
    }, (e) => { console.warn(e); toast('Couldn’t load. Check your connection.'); });
  }
  show();
});

function enter(code) {
  stopGroup?.();
  Object.assign(S, { code, about: '', group: null, members: null, open: null, sealed: null });
  ls.set('last', code);
  $('openText').value = ls.get('draft:open:' + code);
  $('sealedText').value = ls.get('draft:sealed:' + code);
  stopGroup = store.watchGroup(S.user.uid, code, (part, value) => {
    if (S.code !== code) return;
    S[part] = value;
    if (part === 'group') ls.set('name:' + code, value.name);
    show();
  }, (e) => {
    console.warn(e);
    if (S.code !== code || !S.user) return;
    if (e.code === 'permission-denied') { S.starting = true; show(); toast('You can’t open that group.'); }
  });
  show();
}

/* ---- the group ---- */
function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
  document.querySelectorAll('nav button').forEach((b) => (b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
}

const mark = (p) => (p.result ? `<span class="${p.result === 'yes' ? 'yes' : 'no'}">${p.result === 'yes' ? 'Came true' : 'Didn’t'}</span>` : '');
function row(p, kind) {
  const body = `<span class="who"><span>${esc(nameOf(p.by))}</span>${mark(p)}</span>${esc(p.text)}`;
  return p.by === S.user.uid ? `<button class="row" data-act="edit" data-kind="${kind}" data-id="${esc(p.id)}">${body}</button>` : `<div class="row">${body}</div>`;
}
function fill(id, html) { const el = $(id); if (el.dataset.html === html) return; const y = el.scrollTop; el.innerHTML = html; el.dataset.html = html; el.scrollTop = y; }

function render() {
  const g = S.group, ph = now(), opens = dayLabel(g.revealAt), left = daysLeft(Date.now(), g.lockAt);
  $('groupTitle').textContent = g.name;
  $('groupSub').textContent = ph === 'opened' ? `${g.year} · Opened` : ph === 'closed' ? `${g.year} · Opens ${opens}`
    : `${g.year} · Write until ${lastDayLabel(g.lockAt)} (${left} day${left === 1 ? '' : 's'})`;
  $('meBtn').textContent = (person(S.user.uid)?.name || '?')[0].toUpperCase();
  $('sealTag').textContent = ph === 'opened' ? 'Opened' : `Sealed until ${opens}`;
  $('code').textContent = g.code;
  $('openText').placeholder = `In ${g.year}…`;
  $('openForm').hidden = ph !== 'writing';

  const list = others();
  if (!list.some((m) => m.uid === S.about)) S.about = list.length === 1 ? list[0].uid : '';
  $('sealedForm').hidden = ph !== 'writing' || !list.length;
  $('sealedText').placeholder = S.about ? `In ${g.year}, ${nameOf(S.about)} will…` : 'Pick a person first';
  fill('aboutChips', list.map((m) => `<button type="button" class="chip" data-about="${esc(m.uid)}" aria-pressed="${m.uid === S.about}">${esc(m.name)}</button>`).join(''));

  if (S.open) fill('openList', newestFirst(S.open).map((p) => row(p, 'open')).join('') || '<p class="empty">No predictions yet.</p>');
  if (S.sealed) {
    fill('sealedList', groupByAbout(S.sealed, S.members).map((x) => `<h3>${esc(nameOf(x.uid))}</h3>${x.items.map((p) => row(p, 'sealed')).join('')}`).join('')
      || `<p class="empty">${ph === 'writing' && !list.length ? 'Share the invite link first. Then you can write about them.' : ph === 'opened' ? 'Nobody wrote any.' : 'You haven’t written any yet.'}</p>`);
  }
  const all = [...(S.open || []), ...(ph === 'opened' ? S.sealed || [] : [])];
  fill('peopleList', active().map((m) => {
    const n = (S.open || []).filter((p) => p.by === m.uid).length, s = score(all, m.uid);
    return `<div class="row person"><span>${esc(m.name)}${m.uid === S.user.uid ? ' (you)' : ''}<small>${n} general · ${m.sealed} sealed</small></span>`
      + (s.total ? `<b>${s.right}/${s.total} right</b>` : '')
      + (g.owner === S.user.uid && m.uid !== g.owner ? `<button class="btn" data-act="askRemove" data-uid="${esc(m.uid)}">Remove</button>` : '') + '</div>';
  }).join(''));
}

/* ---- writing ---- */
function send(kind) {
  const box = $(kind + 'Text'), text = cleanText(box.value, 500), code = S.code, about = S.about;
  if (kind === 'sealed' && !about) { toast('Pick who it’s about.'); return; }
  if (!text) { box.focus(); return; }
  box.value = ''; ls.set(`draft:${kind}:${code}`, '');
  const job = kind === 'open' ? store.addOpen(S.user.uid, code, text) : store.addSealed(S.user.uid, code, about, text);
  if (!navigator.onLine) toast('Offline. It will send when you’re back.');
  job.catch((e) => { // refused: give the words back
    console.warn(e);
    if (S.code === code && !box.value) { box.value = text; ls.set(`draft:${kind}:${code}`, text); }
    toast('Not saved. Try again.');
  });
}
for (const kind of ['open', 'sealed']) {
  $(kind + 'Form').addEventListener('submit', (e) => { e.preventDefault(); send(kind); });
  $(kind + 'Text').addEventListener('input', (e) => ls.set(`draft:${kind}:${S.code}`, e.target.value));
}
const failed = (e) => { console.warn(e); toast('Not saved. Try again.'); };

function editSheet(kind, id) {
  const p = S[kind]?.find((x) => x.id === id);
  if (!p) return;
  const ph = now(), canText = ph === 'writing', canJudge = kind === 'open' || ph === 'opened';
  if (!canText && !canJudge) { toast(`Sealed until ${dayLabel(S.group.revealAt)}.`); return; }
  const pick = (r, label) => `<button type="button" class="btn" data-act="judge" data-kind="${kind}" data-id="${esc(id)}" data-r="${r}" aria-pressed="${p.result === r}">${label}</button>`;
  sheet(`<form data-form="edit" data-kind="${kind}" data-id="${esc(id)}">
    ${kind === 'sealed' ? `<h2>About ${esc(nameOf(p.about))}</h2>` : ''}
    ${canText ? `<textarea name="text" rows="4" maxlength="500" aria-label="Prediction">${esc(p.text)}</textarea>` : `<p>${esc(p.text)}</p>`}
    ${canJudge ? `<div class="two seg">${pick('yes', 'Came true')}${pick('no', 'Didn’t')}</div>` : ''}
    ${canText ? `<div class="two"><button type="button" class="btn bad" data-act="delete" data-kind="${kind}" data-id="${esc(id)}">Delete</button><button class="btn main">Save</button></div>`
    : '<button type="button" class="btn" data-act="close">Close</button>'}</form>`);
}

/* ---- sign-in and account ---- */
function emailSheet(mode) {
  const make = mode === 'create';
  sheet(`<form data-form="${mode}"><h2>${make ? 'Create account' : 'Sign in'}</h2>
    ${make ? '<label>Name<input name="name" maxlength="30" required autocomplete="given-name"></label>' : ''}
    <label>Email<input name="email" type="email" required autocomplete="email"></label>
    <label>Password<input name="pw" type="password" required minlength="6" autocomplete="${make ? 'new' : 'current'}-password"></label>
    <p class="err" role="alert"></p>
    <button class="btn main">${make ? 'Create account' : 'Sign in'}</button></form>
    <div class="two"><button class="link" data-act="${make ? 'email' : 'emailCreate'}">${make ? 'Sign in instead' : 'Create account'}</button>${make ? '' : '<button class="link" data-act="forgot">Forgot password</button>'}</div>`);
}

const ACT = {
  google: (b) => busy(b, () => store.google().catch((e) => {
    if (!/popup-closed|cancelled-popup/.test(e.code)) toast(errText(e));
  })),
  email: () => emailSheet('signin'),
  emailCreate: () => emailSheet('create'),
  forgot: (b) => {
    const email = $('sheet').querySelector('[name=email]').value.trim(), err = $('sheet').querySelector('.err');
    if (!email) { err.textContent = 'Type your email first.'; return; }
    busy(b, () => store.resetPassword(email).then(() => toast('Reset email sent. Check spam too.'), (e) => { err.textContent = errText(e); }));
  },
  startBack: () => { if (S.codes.length) { S.starting = false; ls.set('invite', ''); $('joinCode').value = ''; enter(S.codes.includes(S.code) ? S.code : S.codes[0]); } else store.signOut(); },
  account: () => sheet(`<form data-form="rename"><h2>Account</h2><label>Your name in this group<input name="name" maxlength="30" required value="${esc(person(S.user.uid)?.name)}"></label>
    <button class="btn main">Save</button></form><button class="btn" data-act="signOut">Sign out</button>
    <p class="soft" style="font-size:13px">${esc(S.user.email || '')}<br>Version ${BUILD}</p>`),
  signOut: () => { closeSheet(); store.signOut(); },
  groups: () => sheet(`<h2>Groups</h2>${S.codes.map((c) => `<button class="btn" data-act="enter" data-code="${esc(c)}">${c === S.code ? esc(S.group.name) + ' ✓' : esc(ls.get('name:' + c) || c)}</button>`).join('')}
    <button class="link" data-act="another">Join or start another</button>`),
  enter: (b) => { closeSheet(); if (b.dataset.code !== S.code) enter(b.dataset.code); },
  another: () => { closeSheet(); S.starting = true; show(); },
  why: () => sheet(`<h2>Who can see these?</h2><p>Only you, until ${dayLabel(S.group.revealAt)}. Then the whole group sees them all.</p><p class="soft">The group can see how many you sealed, not who they’re about.</p><button class="btn" data-act="close">OK</button>`),
  share: async () => {
    const url = `${location.origin}${location.pathname}?join=${S.code}`;
    if (navigator.share && matchMedia('(pointer:coarse)').matches) {
      try { await navigator.share({ title: S.group.name, text: `Join ${S.group.name} and make your ${S.group.year} predictions`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); toast('Link copied.'); }
    catch { sheet(`<h2>Invite link</h2><input readonly aria-label="Invite link" value="${esc(url)}"><button class="btn" data-act="close">Close</button>`); }
  },
  edit: (b) => editSheet(b.dataset.kind, b.dataset.id),
  judge: (b) => {
    const { kind, id, r } = b.dataset, p = S[kind].find((x) => x.id === id);
    if (p) store.change(S.code, kind, id, { result: p.result === r ? '' : r }).catch(failed);
    closeSheet();
  },
  delete: (b) => {
    const { kind, id } = b.dataset;
    if (b.dataset.sure) { store.remove(S.user.uid, S.code, kind, id).catch(failed); closeSheet(); } else { b.dataset.sure = '1'; b.textContent = 'Really delete?'; }
  },
  askRemove: (b) => sheet(`<h2>Remove ${esc(nameOf(b.dataset.uid))}?</h2><p>They can’t open this group any more. Their predictions stay.</p>
    <div class="two"><button class="btn" data-act="close">Cancel</button><button class="btn bad" data-act="removeMember" data-uid="${esc(b.dataset.uid)}">Remove</button></div>`),
  removeMember: (b) => { store.removeMember(S.code, b.dataset.uid).catch(failed); closeSheet(); },
  close: closeSheet,
};

document.addEventListener('click', (e) => {
  if (e.target === $('backdrop')) { closeSheet(); return; }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.act) ACT[b.dataset.act](b);
  else if (b.dataset.tab) setTab(b.dataset.tab);
  else if (b.dataset.about) { S.about = b.dataset.about; render(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('backdrop').hidden) closeSheet(); });

$('sheet').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target, v = (n) => f.elements[n]?.value ?? '', btn = f.querySelector('.btn.main'), kind = f.dataset.form;
  if (kind === 'signin' || kind === 'create') {
    const err = f.querySelector('.err'); err.textContent = '';
    const name = cleanText(v('name'), 30);
    if (kind === 'create') $('myName').value = name;
    busy(btn, () => (kind === 'create' ? store.emailCreate(name, v('email').trim(), v('pw')).then(() => { if (!$('myName').value) $('myName').value = name; })
      : store.emailSignIn(v('email').trim(), v('pw'))).catch((x) => { err.textContent = errText(x); }));
  } else if (kind === 'rename') {
    const name = cleanText(v('name'), 30);
    if (name) { store.rename(S.user.uid, S.code, name).catch(failed); closeSheet(); }
  } else if (kind === 'edit') {
    const text = cleanText(v('text'), 500);
    if (text) { store.change(S.code, f.dataset.kind, f.dataset.id, { text }).catch(failed); closeSheet(); }
  }
});

function startForm(id, job) {
  $(id).addEventListener('submit', (e) => {
    e.preventDefault();
    const name = cleanText($('myName').value, 30);
    if (!name) { toast('Add your name first.'); $('myName').focus(); return; }
    busy(e.target.querySelector('.btn'), async () => {
      try { await job(name); } catch (x) { console.warn(x); toast(errText(x)); }
    });
  });
}
function landed(code, tab) {
  ls.set('invite', ''); $('joinCode').value = ''; $('groupName').value = '';
  S.starting = false; setTab(tab);
  if (S.code !== code || !S.group) enter(code); else show();
}
startForm('joinForm', async (name) => {
  const code = cleanCode($('joinCode').value);
  if (!code) { toast('Codes are 6 letters and numbers.'); return; }
  await store.joinGroup(S.user.uid, code, name); landed(code, 'open');
});
startForm('createForm', async (name) => {
  const group = cleanText($('groupName').value, 40);
  if (!group) { toast('Name the group first.'); $('groupName').focus(); return; }
  landed(await store.createGroup(S.user.uid, group, name), 'people');
});

/* ---- keep phones on the newest build: reload on return, only if nothing can be lost ---- */
let touched = false;
for (const t of ['pointerdown', 'keydown']) document.addEventListener(t, () => { touched = true; }, true);
async function checkBuild() {
  try {
    const res = await fetch('js/version.js', { cache: 'no-store' });
    const live = res.ok && (await res.text()).match(/BUILD = '([^']+)'/)?.[1];
    if (!live || live === BUILD || touched || !$('backdrop').hidden || sessionStorage.getItem('nyp-tried') === live) return;
    sessionStorage.setItem('nyp-tried', live);
    location.reload();
  } catch { /* offline or blocked: keep this build */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { touched = false; return; }
  if (S.group && S.user) show(); // the day may have changed
  checkBuild();
});
setTab('open');
checkBuild();
