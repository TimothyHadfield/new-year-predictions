// Screens and events. Lists re-render; the writing boxes never do (so the keyboard and typed text stay put).
import { BUILD } from './version.js?v=2026-12-31.2';
import {
  esc, cleanCode, cleanText, phase, dayLabel, lastDayLabel, daysLeft, groupByAbout, CATS, catOf, guessCat, parseList, liveVotes, tally, outcome, ratingOf, standings, recap, arrange,
  STARTERS, RATER, agreeOpen, truthOpen, nextChangeAt, vague,
} from './logic.js?v=2026-12-31.2';

const $ = (id) => document.getElementById(id);
let store; // js/store.js, loaded at the bottom: if Google's files can't load, this page still runs and says so
const ls = {
  get(k) { try { return localStorage.getItem('nyp:v1:' + k) || ''; } catch { return ''; } },
  set(k, v) { try { v ? localStorage.setItem('nyp:v1:' + k, v) : localStorage.removeItem('nyp:v1:' + k); } catch { /* storage blocked */ } },
};
const NONE = { group: null, members: null, open: null, sealed: null, votes: null, ratings: [], live: [] }; // votes: null until they arrive; live = the ones that still count
const S = { user: null, leaving: false, guest: false, denied: new Set(), codes: null, code: '', starting: false, tab: 'open', about: '', catPicked: false, pub: null, pubCat: '', ...NONE };
let stopGroups = null, watching = null;
const SCREENS = ['loading', 'welcome', 'guest', 'start', 'group'];
const draftKey = (kind, code) => `draft:${S.user.uid}:${kind}:${code}`; // per person: families share devices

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
const behind = (off) => { for (const s of SCREENS) $(s).inert = off; };
function sheet(html, label) {
  const el = $('sheet');
  $('toast').hidden = true; // it would cover the sheet
  if ($('backdrop').hidden) sheetFrom = document.activeElement;
  el.innerHTML = html; el.scrollTop = 0; el.setAttribute('aria-label', label || el.querySelector('h2')?.textContent || '');
  $('backdrop').hidden = false; behind(true); el.focus({ preventScroll: true });
  opened();
}
function closeSheet() {
  $('backdrop').hidden = true; $('sheet').innerHTML = ''; behind(false);
  if (sheetFrom?.isConnected) sheetFrom.focus({ preventScroll: true });
  sheetFrom = null;
  showLost();
}
/* Back closes what's open instead of leaving the site: one history entry per open layer.
   Closing with a button leaves its entry behind, and Back skips those. */
const LAYERS = [ // top first
  [() => !$('backdrop').hidden, () => closeSheet()],
  [() => S.guest && !S.user, () => ACT.guestBack()],
  [() => S.starting && S.codes?.length, () => ACT.startBack()],
];
const layers = () => LAYERS.filter(([on]) => on()).length;
let depth = history.state?.depth || 0;
function opened() { if (layers() > depth) history.pushState({ depth: ++depth }, ''); }
addEventListener('popstate', (e) => {
  const to = e.state?.depth || 0, back = to < depth;
  depth = to;
  if (!back) return;
  const n = layers() - to;
  if (n <= 0) { history.back(); return; }
  for (let i = 0; i < n; i++) LAYERS.find(([on]) => on())?.[1]();
});
// Words that couldn't be saved and have no box to go back into.
let lost = [];
function showLost() {
  if (!lost.length || !$('backdrop').hidden) return;
  const text = lost.join('\n\n'); lost = [];
  sheet(`<h2>Not saved</h2><textarea readonly rows="6" aria-label="Not saved">${esc(text)}</textarea><button class="btn" data-act="close">Close</button>`);
}
const person = (uid) => S.members?.find((m) => m.uid === uid);
const nameOf = (uid) => (uid === S.user.uid ? 'You' : person(uid)?.name || 'Someone');
const active = () => (S.members || []).filter((m) => !m.removed);
const others = () => active().filter((m) => m.uid !== S.user.uid && m.uid !== RATER);
const now = () => phase(S.group, Date.now());
const firstName = () => cleanText((S.user?.displayName || '').split(' ')[0], 30);

const ERR = {
  'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
  'auth/invalid-email': 'Check the email address.',
  'auth/weak-password': 'Use at least 6 characters.',
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-not-found': 'Wrong email or password.',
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
let turn;
function show() {
  const id = S.leaving || (S.user === null && !S.guest) ? 'loading' : !S.user ? (S.guest ? 'guest' : 'welcome') : !S.codes ? 'loading'
    : (S.starting || !S.codes.length) ? 'start' : (S.group && S.members ? 'group' : 'loading');
  for (const s of SCREENS) $(s).hidden = s !== id;
  const home = id === 'guest' ? $('guest') : $('panes'); // one public list, shown in either place
  if ($('publicPane').parentNode !== home) home.append($('publicPane'));
  if (id === 'start') {
    if (!$('myName').value) $('myName').value = firstName();
    if (!$('joinCode').value && ls.get('invite')) $('joinCode').value = ls.get('invite');
    $('startBack').textContent = S.codes.length ? 'Back' : 'Sign out';
  }
  clearTimeout(turn);
  if (id !== 'group') return;
  render();
  // Left open past a date: redraw then. At most a day ahead: a longer timer overflows and fires at once.
  turn = setTimeout(show, Math.min(nextChangeAt(S.group, Date.now()) - Date.now(), 864e5));
}

function clearLists() { for (const id of ['openList', 'sealedList', 'peopleList', 'aboutChips']) { $(id).innerHTML = ''; delete $(id).dataset.html; } }
function reset() {
  stopGroups?.(); watching?.stop(); stopGroups = watching = null;
  clearLists(); lost = []; pasted = []; pastedRaw = '';
  for (const id of ['openText', 'sealedText', 'myName', 'groupName', 'joinCode']) $(id).value = '';
  Object.assign(S, { denied: new Set(), codes: null, code: '', starting: false, about: '', catPicked: false, guest: false, ...NONE });
}

const start = () => store.onUser((u) => {
  const guest = S.guest && !u; // already reading the public list when a slow connection came through
  reset(); closeSheet();
  S.guest = guest;
  S.user = u || false;
  if (u) {
    checkUnsent(u.uid);
    stopGroups = store.watchMyGroups(u.uid, (all) => {
      const codes = all.filter((c) => !S.denied.has(c));
      const first = !S.codes;
      S.codes = codes;
      const invite = ls.get('invite');
      if (invite && codes.includes(invite)) { ls.set('invite', ''); enter(invite); return; }
      if (first && invite) S.starting = true;
      if (codes.length && !codes.includes(S.code)) enterAny();
      else show();
    }, (e) => { console.warn(e); toast('Couldn’t load. Check your connection.'); });
  }
  show();
});

/* No connection to Google: say so, and still offer the public list. */
function noStore() {
  if (S.user !== null || $('loading').querySelector('p')) return;
  $('loading').innerHTML = '<p class="soft">Couldn’t load. Check your connection.</p><div class="stack"><button class="btn main" data-act="reload">Try again</button><button class="link" data-act="guest">See public predictions</button></div>';
}

const enterAny = () => enter(S.codes.includes(ls.get('last')) ? ls.get('last') : S.codes[S.codes.length - 1]);
// This group won't open for you (you were removed): leave it and carry on with the others.
function drop(code) {
  if (S.code !== code || !S.user || S.leaving) return;
  watching?.stop(); watching = null;
  S.denied.add(code); S.codes = (S.codes || []).filter((c) => c !== code);
  if (ls.get('last') === code) ls.set('last', '');
  Object.assign(S, { code: '', about: '', ...NONE });
  clearLists(); closeSheet();
  if (S.codes.length) enterAny(); else { S.starting = true; show(); }
  toast('You can’t open that group.');
}

function enter(code) {
  watching?.stop();
  clearLists();
  Object.assign(S, { code, about: '', catPicked: false, ...NONE });
  ls.set('last', code);
  $('openText').value = ls.get(draftKey('open', code)); showCat();
  $('sealedText').value = ls.get(draftKey('sealed', code));
  watching = store.watchGroup(S.user.uid, code, (part, value) => {
    if (S.code !== code) return;
    if (part === 'members' && value.find((m) => m.uid === S.user.uid)?.removed) { drop(code); return; }
    const first = part === 'votes' && !S.votes;
    S[part] = value;
    S.live = liveVotes(S.votes || [], [...(S.open || []), ...(S.sealed || [])], S.ratings);
    if (first) for (const b of $('sheet').querySelectorAll('[data-act=judge]')) { b.disabled = false; b.setAttribute('aria-pressed', myVote(b.dataset.id).truth === b.dataset.r); }
    if (part === 'group') ls.set('name:' + code, value.name);
    show();
  }, (e) => {
    console.warn(e);
    if (e.code === 'permission-denied') drop(code);
  });
  show();
}

/* ---- the group ---- */
function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
  $('panes').classList.toggle('public', tab === 'public');
  document.querySelectorAll('nav button, #views button').forEach((b) => (b.dataset.tab === tab || (b.dataset.tab === 'open' && tab !== 'public' && b.parentNode.id === 'views') ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  if (tab === 'public') loadPublic();
}

const RESULT = { yes: '<span class="yes">Came true</span>', no: '<span class="no">Didn’t</span>', '': '' };
const said = (t, yes, no) => [t.yes && `${t.yes} ${yes}`, t.no && `${t.no} ${no}`].filter(Boolean).join(' · ');
const NO_VOTE = { agree: '', truth: '' };
const waiting = () => (S.votes ? '' : ' disabled'); // a vote sent before yours have arrived would wipe the other half of it
const myVote = (id, from = S.live) => from.find((v) => v.pred === id && v.by === S.user.uid) || NO_VOTE;
function row(p, kind) {
  const mine = p.by === S.user.uid, at = Date.now(), r = ratingOf(S.ratings, p), t = tally(S.live, p.id, 'agree');
  const right = [r && `<span>${r.pct}% likely</span>`, RESULT[outcome(S.live, p.id)]].filter(Boolean).join(' · ');
  const body = `<span class="who"><span>${esc(nameOf(p.by))}${kind === 'open' ? ` · ${CATS[catOf(p)]}` : ''}</span><span>${right}</span></span>${esc(p.text)}`
    + (mine && r?.tip && now() === 'writing' ? `<span class="tip">Claude: ${esc(r.tip)}</span>` : '');
  const tap = mine || truthOpen(S.group, at, kind);
  const pick = (v, label) => `<button data-act="agree" data-id="${esc(p.id)}" data-v="${v}" aria-pressed="${myVote(p.id).agree === v}"${waiting()}>${label}${t[v] ? ` <b>${t[v]}</b>` : ''}</button>`;
  const votes = kind !== 'open' ? '' : !mine && agreeOpen(S.group, at) ? `<div class="votes">${pick('yes', 'Agree')}${pick('no', 'No way')}</div>`
    : t.yes + t.no ? `<div class="votes">${said(t, 'agree', 'no way')}</div>` : '';
  return `<div class="row">${tap ? `<button class="say" data-act="edit" data-kind="${kind}" data-id="${esc(p.id)}">${body}</button>` : `<div class="say">${body}</div>`}${votes}</div>`;
}
// Only the rows that changed are replaced: Safari drops a tap if what's under the finger is swapped mid-tap.
function fill(id, html) {
  const box = $(id);
  if (box.dataset.html === html) return;
  box.dataset.html = html;
  const t = document.createElement('template'), old = new Map(), had = box.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
  t.innerHTML = html;
  const fresh = [...t.content.children].map((e) => [e.outerHTML, e]);
  for (const e of box.children) old.set(e.was, [...(old.get(e.was) || []), e]);
  const next = fresh.map(([was, e]) => { const keep = old.get(was)?.shift(); if (!keep) e.was = was; return keep || e; });
  old.forEach((left) => left.forEach((e) => e.remove()));
  next.forEach((e, i) => { if (box.children[i] !== e) box.insertBefore(e, box.children[i] || null); });
  if (had?.act && !box.contains(document.activeElement)) [...box.querySelectorAll(`[data-act="${had.act}"]`)].find((b) => b.dataset.id === had.id && b.dataset.v === had.v)?.focus({ preventScroll: true });
}

// Updated in place, so a tapped name keeps the focus.
function chips(list) {
  const box = $('aboutChips'), old = new Map([...box.children].map((b) => [b.dataset.about, b]));
  list.forEach((m, i) => {
    let b = old.get(m.uid); old.delete(m.uid);
    if (!b) { b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.dataset.about = m.uid; }
    if (b.textContent !== m.name) b.textContent = m.name;
    b.setAttribute('aria-pressed', m.uid === S.about);
    if (box.children[i] !== b) box.insertBefore(b, box.children[i] || null);
  });
  old.forEach((b) => b.remove());
}

// Only when it changed: Safari drops a tap if the text under the finger is replaced mid-tap.
function put(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
function render() {
  const g = S.group, ph = now(), opens = dayLabel(g.revealAt), left = daysLeft(Date.now(), g.lockAt);
  put('groupTitle', g.name);
  put('groupSub', ph === 'opened' ? `${g.year} · Opened` : ph === 'closed' ? `${g.year} · Opens ${opens}`
    : `${g.year} · Write until ${lastDayLabel(g.lockAt)} (${left} day${left === 1 ? '' : 's'})`);
  put('meBtn', [...(person(S.user.uid)?.name || '?')][0].toUpperCase());
  put('sealTag', ph === 'opened' ? 'Opened' : `Sealed until ${opens}`);
  put('code', g.code);
  $('openText').placeholder = `In ${g.year}…`;
  $('openForm').hidden = ph !== 'writing';

  const list = others();
  if (!list.some((m) => m.uid === S.about)) S.about = list.length === 1 ? list[0].uid : '';
  $('sealedForm').hidden = ph !== 'writing' || !list.length;
  $('sealedText').placeholder = S.about ? `In ${g.year}, ${nameOf(S.about)} will…` : 'Pick a person first';
  chips(list);

  if (S.open) {
    fill('openList', arrange(S.open, $('sort').value, { nameOf, ratings: S.ratings }).map((x) => (x.head ? `<h3>${esc(x.head)}</h3>` : '') + x.items.map((p) => row(p, 'open')).join('')).join('')
      || '<p class="empty">No predictions yet.</p>');
  }
  if (S.sealed) {
    fill('sealedList', groupByAbout(S.sealed, S.members).map((x) => `<h3>${esc(nameOf(x.uid))}</h3>${x.items.map((p) => row(p, 'sealed')).join('')}`).join('')
      || `<p class="empty">${ph === 'writing' && !list.length ? 'Share the invite link first. Then you can write about them.' : ph === 'opened' ? 'Nobody wrote any.' : 'You haven’t written any yet.'}</p>`);
  }
  const open = S.open || [], sealed = ph === 'opened' ? S.sealed || [] : [], got = standings([...open, ...sealed], S.live, S.ratings);
  const pts = (m) => got.get(m.uid)?.points || 0;
  fill('peopleList', (ph === 'opened' ? recapRows(recap(open, sealed, S.live, S.ratings)) : '') + active().sort((a, b) => (a.uid === RATER) - (b.uid === RATER) || pts(b) - pts(a)).map((m) => {
    const n = open.filter((p) => p.by === m.uid).length, s = got.get(m.uid);
    return `<div class="row person"><span>${esc(m.name)}${m.uid === S.user.uid ? ' (you)' : ''}<small>${m.uid === RATER ? 'Rates the general ones' : `${n} general · ${m.sealed} sealed`}</small></span>`
      + (s?.judged ? `<span class="pts"><b>${s.points}</b><small>${s.right}/${s.judged} right</small></span>` : '')
      + (g.owner === S.user.uid && m.uid !== g.owner ? `<button class="btn" data-act="askRemove" data-uid="${esc(m.uid)}">Remove</button>` : '') + '</div>';
  }).join(''));
}
function recapRows({ bold, miss, knows }) {
  const one = (label, who, what) => `<div class="row"><span class="who"><b>${label}</b><span>${esc(who)}</span></span>${esc(what)}</div>`;
  const list = (bold ? one('Boldest right call', `${nameOf(bold.by)} · ${bold.pct}% likely`, bold.text) : '')
    + (miss ? one('Biggest miss', `${nameOf(miss.by)} · ${miss.pct}% likely`, miss.text) : '')
    + (knows ? one('Knows the family best', `${knows.count} right about us`, knows.who.map(nameOf).join(', ')) : '');
  return list && `<h3>The year in review</h3>${list}<h3>Points</h3>`;
}

/* ---- public figures: a file in the site, no sign-in needed ---- */
const PUBLIC_YEAR = 2027;
async function loadPublic() {
  if (S.pub) { renderPublic(); return; }
  try {
    const res = await fetch(`data/public-${PUBLIC_YEAR}.json?v=${BUILD}`);
    if (!res.ok) throw new Error(res.status);
    S.pub = await res.json(); renderPublic();
  } catch (e) { console.warn(e); fill('publicList', '<p class="empty">Couldn’t load these.</p><button class="btn" data-act="publicAgain">Try again</button>'); }
}
const saidOn = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', ...(d.length > 7 ? { day: 'numeric' } : {}) }).format(new Date(d.length > 7 ? d : d + '-01'));
function renderPublic() {
  const cats = Object.keys(CATS).filter((c) => S.pub.some((p) => p.cat === c)), done = S.pub.filter((p) => p.result);
  put('publicTag', done.length ? `${done.filter((p) => p.result === 'yes').length} of ${done.length} right so far` : `Famous people on ${PUBLIC_YEAR}`);
  fill('publicCats', ['', ...cats].map((c) => `<button type="button" class="chip" data-act="publicCat" data-id="${c}" aria-pressed="${S.pubCat === c}">${c ? CATS[c] : 'All'}</button>`).join(''));
  fill('publicList', cats.filter((c) => !S.pubCat || c === S.pubCat).map((c) => `<h3>${CATS[c]}</h3>` + S.pub.filter((p) => p.cat === c).map((p) => `<div class="row"><span class="who"><span><b>${esc(p.who)}</b> · ${esc(p.role)}</span><span>${RESULT[p.result || '']}</span></span>${esc(p.text)}`
    + `${p.quote ? `<span class="quote">“${esc(p.quote.replace(/[,.]$/, ''))}”</span>` : ''}<a class="src" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.source)}, ${saidOn(p.said)}</a></div>`).join('')).join(''));
}

/* ---- writing ---- */
// Predictions on their way to the server, kept on the device so a refusal after a reload isn't silent.
const unsent = {
  all(uid) { try { return JSON.parse(ls.get('unsent:' + uid) || '[]'); } catch { return []; } },
  add(uid, e) { ls.set('unsent:' + uid, JSON.stringify([...unsent.all(uid), e])); },
  drop(uid, id) { const rest = unsent.all(uid).filter((e) => e.id !== id); ls.set('unsent:' + uid, rest.length ? JSON.stringify(rest) : ''); },
};
// Refused: put the words back in their box, or show them if there's no box for them.
async function giveBack(uid, e) {
  const room = await store.canWrite(uid, e.code);
  if (S.user?.uid !== uid || S.leaving) return; // still listed as unsent: they get it next time
  unsent.drop(uid, e.id);
  if (!room || ls.get(draftKey(e.kind, e.code))) { lost.push(e.text); showLost(); return; }
  ls.set(draftKey(e.kind, e.code), e.text);
  if (S.code === e.code) { $(e.kind + 'Text').value = e.text; if (e.kind === 'open') showCat(); if (e.about) S.about = e.about; show(); }
  toast('Not saved. Try again.');
}
const sending = new Set(); // sent since this page opened: send() deals with these itself
async function checkUnsent(uid) {
  for (const e of unsent.all(uid)) {
    if (sending.has(e.id)) continue;
    try { if (await store.arrived(e)) unsent.drop(uid, e.id); else await giveBack(uid, e); }
    catch (x) { // no connection, so it can't tell yet
      console.warn(x);
      if (S.user?.uid === uid) setTimeout(() => { if (S.user?.uid === uid) checkUnsent(uid); }, 10e3);
      return;
    }
  }
}

function send(kind) {
  const box = $(kind + 'Text'), text = cleanText(box.value, 500), code = S.code, about = S.about;
  if (kind === 'sealed' && !about) { toast('Pick who it’s about.'); return; }
  if (!text) { box.focus(); return; }
  const cat = $('openCat').value || guessCat(text);
  box.value = ''; ls.set(draftKey(kind, code), '');
  if (kind === 'open') { S.catPicked = false; showCat(); }
  post(kind, text, kind === 'sealed' ? about : '', cat);
  if (!navigator.onLine) toast('Offline. It will send when you’re back.');
  else if (kind === 'open' && vague(text)) toast('How will you know? Tap it to add a number or date.');
}
function post(kind, text, about, cat) {
  const { code } = S, { uid } = S.user, id = store.newId(), entry = { id, code, kind, about, text };
  unsent.add(uid, entry); sending.add(id);
  const job = kind === 'open' ? store.addOpen(uid, code, id, text, cat) : store.addSealed(uid, code, id, about, text);
  job.then(() => unsent.drop(uid, id), (e) => { console.warn(e); giveBack(uid, entry); });
}
// The category follows the words until you pick one yourself.
function showCat() { if (!S.catPicked) $('openCat').value = $('openText').value.trim() ? guessCat($('openText').value) : ''; }
const catOptions = (picked) => Object.entries(CATS).map(([k, l]) => `<option value="${k}"${k === picked ? ' selected' : ''}>${l}</option>`).join('');
$('openCat').innerHTML = `<option value="">Category</option>${catOptions()}`;
$('openCat').addEventListener('change', (e) => { S.catPicked = !!e.target.value; showCat(); });
$('openText').addEventListener('input', showCat);
if (ls.get('sort')) $('sort').value = ls.get('sort');
$('sort').addEventListener('change', (e) => { ls.set('sort', e.target.value); $('openList').scrollTop = 0; render(); });
for (const kind of ['open', 'sealed']) {
  $(kind + 'Form').addEventListener('submit', (e) => { e.preventDefault(); send(kind); });
  $(kind + 'Text').addEventListener('input', (e) => ls.set(draftKey(kind, S.code), e.target.value));
}
const failed = (e) => { console.warn(e); toast('Not saved. Try again.'); };

// A refused edit comes back with the typed words. Nothing changed = nothing sent: an edit drops the votes cast before it.
function saveText(kind, id, text, cat) {
  const { code } = S, { uid } = S.user, p = S[kind]?.find((x) => x.id === id);
  if (p && text === p.text && (!cat || cat === catOf(p))) return;
  store.change(code, kind, id, cat ? { text, cat } : { text }).catch((e) => {
    failed(e);
    if (S.user?.uid !== uid) return;
    if (S.code === code && $('backdrop').hidden && S.group && now() === 'writing' && S[kind]?.some((x) => x.id === id)) editSheet(kind, id, text);
    else { lost.push(text); showLost(); }
  });
}

function editSheet(kind, id, typed) {
  const p = S[kind]?.find((x) => x.id === id);
  if (!p) return;
  const mine = p.by === S.user.uid, canText = mine && now() === 'writing', canJudge = truthOpen(S.group, Date.now(), kind);
  if (!canText && !canJudge) { toast(kind === 'sealed' ? `Sealed until ${dayLabel(S.group.revealAt)}.` : `Writing closed ${lastDayLabel(S.group.lockAt)}.`); return; }
  const my = myVote(id).truth, t = said(tally(S.live, id, 'truth'), 'yes', 'no');
  const pick = (r, label) => `<button type="button" class="btn" data-act="judge" data-kind="${kind}" data-id="${esc(id)}" data-r="${r}" aria-pressed="${my === r}"${waiting()}>${label}</button>`;
  sheet(`<form data-form="edit" data-kind="${kind}" data-id="${esc(id)}">
    ${kind === 'sealed' ? `<h2>About ${esc(nameOf(p.about))}</h2>` : ''}
    ${canText ? `<textarea name="text" rows="4" maxlength="500" aria-label="Prediction">${esc(typed ?? p.text)}</textarea>` : `<p>${esc(p.text)}</p>`}
    ${canText && kind === 'open' ? `<select name="cat" aria-label="Category">${catOptions(catOf(p))}</select>` : ''}
    ${canJudge ? `<p class="soft">Did it come true?${t ? ` Votes: ${t}` : ''}</p><div class="two seg">${pick('yes', 'Yes')}${pick('no', 'No')}</div>` : ''}
    ${canText ? `<div class="two"><button type="button" class="btn bad" data-act="delete" data-kind="${kind}" data-id="${esc(id)}">Delete</button><button class="btn main">Save</button></div>`
    : '<button type="button" class="btn" data-act="close">Close</button>'}</form>`, 'Prediction');
}

/* ---- ideas and pasted lists ---- */
const MOST = 100;
let pasted = [], pastedRaw = '';
function pasteSheet() {
  sheet(`<form data-form="paste"><h2>Paste a list</h2><textarea name="raw" rows="9" required aria-label="Your predictions" placeholder="One prediction per line">${esc(pastedRaw)}</textarea><button class="btn main">Next</button></form>`);
}
function pastedSheet() {
  sheet(`<form data-form="pasted"><h2>${pasted.length} prediction${pasted.length === 1 ? '' : 's'}</h2><div class="lines">${pasted.map((p, i) => `<div><span>${esc(p.text)}</span><select name="c${i}" aria-label="Category">${catOptions(p.cat)}</select></div>`).join('')}</div>
    <div class="two"><button type="button" class="btn" data-act="paste">Back</button><button class="btn main">Add all</button></div></form>`);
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

async function leave() { S.leaving = true; closeSheet(); show(); await store.signOut(); }

const ACT = {
  // Firebase takes about 9 s to notice a closed Google window, so the button works again as soon as you're back here.
  google: (b) => {
    const back = () => { if (document.visibilityState === 'visible') b.disabled = false; };
    addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return busy(b, () => store.google().catch((e) => {
      if (!/popup-closed|cancelled-popup/.test(e.code)) toast(errText(e));
    })).finally(() => { removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); });
  },
  email: () => emailSheet('signin'),
  emailCreate: () => emailSheet('create'),
  forgot: (b) => {
    const email = $('sheet').querySelector('[name=email]').value.trim(), err = $('sheet').querySelector('.err');
    if (!email) { err.textContent = 'Type your email first.'; return; }
    busy(b, () => store.resetPassword(email).then(() => toast('Reset email sent. Check spam too.'), (e) => { err.textContent = errText(e); }));
  },
  startBack: (b) => { if (S.codes.length) { S.starting = false; ls.set('invite', ''); $('joinCode').value = ''; if (S.codes.includes(S.code)) enter(S.code); else enterAny(); } else return ACT.signOut(b); },
  account: () => sheet(`<form data-form="rename"><h2>Account</h2><label>Your name in this group<input name="name" maxlength="30" required value="${esc(person(S.user.uid)?.name)}"></label>
    <button class="btn main">Save</button></form><button class="btn" data-act="signOut">Sign out</button>
    <p class="soft" style="font-size:13px">${esc(S.user.email || '')}<br>Version ${BUILD}</p>`),
  signOut: (b) => busy(b, async () => {
    if (await store.allSent()) { await leave(); return; }
    sheet('<h2>Not everything is saved</h2><p>Some predictions haven’t been sent yet. Sign out now and they may be lost.</p><div class="two"><button class="btn" data-act="close">Cancel</button><button class="btn bad" data-act="leave">Sign out</button></div>');
  }),
  leave: (b) => busy(b, leave),
  groups: () => sheet(`<h2>Groups</h2>${S.codes.map((c) => `<button class="btn" data-act="enter" data-code="${esc(c)}">${c === S.code ? esc(S.group.name) + ' ✓' : esc(ls.get('name:' + c) || c)}</button>`).join('')}
    <button class="link" data-act="another">Join or start another</button>`),
  enter: (b) => { closeSheet(); if (b.dataset.code !== S.code) enter(b.dataset.code); },
  another: () => { closeSheet(); S.starting = true; show(); opened(); },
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
  points: () => sheet('<h2>How points work</h2><p>Long shots pay more. If Claude calls it 10% likely and it comes true, you get 90 points.</p><p class="soft">Wrong ones cost nothing. The group votes on what came true.</p><button class="btn" data-act="close">OK</button>'),
  agree: (b) => {
    const { id, v } = b.dataset, my = myVote(id);
    store.vote(S.user.uid, S.code, id, my.agree === v ? '' : v, my.truth).catch(failed);
  },
  ideas: (b) => sheet(`<h2>Ideas</h2><div class="ideas">${STARTERS[b.dataset.kind].map((t) => `<button class="btn" data-act="idea" data-kind="${b.dataset.kind}">${esc(t.trim())}…</button>`).join('')}</div>`),
  idea: (b) => {
    const { kind } = b.dataset, box = $(kind + 'Text');
    box.value = b.textContent.replace('…', ' ') + box.value;
    closeSheet(); box.dispatchEvent(new Event('input')); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  },
  paste: pasteSheet,
  guest: () => { S.guest = true; show(); loadPublic(); opened(); },
  guestBack: () => { S.guest = false; show(); },
  publicAgain: loadPublic,
  reload: () => location.reload(),
  publicCat: (b) => { S.pubCat = b.dataset.id; $('publicBox').scrollTop = 0; renderPublic(); },
  judge: (b) => {
    const { kind, id, r } = b.dataset, p = S[kind].find((x) => x.id === id);
    const text = cleanText(b.form.elements.text?.value, 500);
    const reworded = p && text && text !== p.text; // in the same sheet
    if (p && text) saveText(kind, id, text, b.form.elements.cat?.value);
    const my = reworded ? NO_VOTE : myVote(id); // your vote on the old words is no vote on the new ones
    // Once Agree has closed the server only takes the one it already has.
    const agree = agreeOpen(S.group, Date.now()) ? my.agree : myVote(id, S.votes).agree;
    if (p) store.vote(S.user.uid, S.code, id, agree, my.truth === r ? '' : r).catch(failed);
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
    if (text) { const cat = v('cat'); closeSheet(); saveText(f.dataset.kind, f.dataset.id, text, cat); }
  } else if (kind === 'paste') {
    pastedRaw = v('raw'); pasted = parseList(pastedRaw);
    if (!pasted.length) { toast('No predictions found.'); return; }
    const over = pasted.length > MOST;
    pasted = pasted.slice(0, MOST); pastedSheet();
    if (over) toast(`Only the first ${MOST} fit in one go.`);
  } else if (kind === 'pasted') {
    if (now() !== 'writing') { toast('Writing has closed.'); return; }
    const all = pasted.map((p, i) => ({ ...p, cat: v('c' + i) }));
    pasted = []; pastedRaw = ''; closeSheet();
    all.reverse().forEach((p) => post('open', p.text, '', p.cat)); // newest on top, so the list reads in order
    toast(`Added ${all.length}.`);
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
  S.starting = false; setTab(tab); S.denied.delete(code);
  if (!S.codes.includes(code)) S.codes = [...S.codes, code];
  enter(code);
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
  if (S.group && S.user) { show(); watching?.recheck(); } // the day may have changed
  checkBuild();
});
setTab('open');
checkBuild();
const slow = setTimeout(noStore, 12e3); // some networks drop the files without ever refusing them
import('./store.js?v=2026-12-31.2').then((m) => { clearTimeout(slow); $('loading').innerHTML = '<div class="spin"></div>'; store = m; start(); }).catch((e) => { console.warn(e); noStore(); });
