// Attacks firestore.rules on the local emulator (never the real project).
//   firebase emulators:exec --only firestore --project demo-nyp "node tests/rules.emulator.mjs"
// or, with an emulator already running on 8093: node tests/rules.emulator.mjs
// Uses unsigned tokens and "Bearer owner" (skips the rules, for seeding), which only the emulator accepts.
// Every run uses fresh ids, so nothing is cleared. Writes copy what js/store.js makes the SDK send.
import { newCode, yearFor, lockFor, revealFor } from '../js/logic.js';

const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8093';
const PROJECT = 'demo-nyp';
if (!/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(HOST)) throw new Error('local emulator only');
const ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const BASE = `http://${HOST}/v1/${ROOT}`;
const HOUR = 3600e3, DAY = 24 * HOUR;

/* ---- REST helpers ---- */
const ADMIN = Symbol('admin');
function token(uid) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, iat: now, exp: now + 3600, auth_time: now,
    sub: uid, user_id: uid, firebase: { sign_in_provider: 'google.com', identities: {} },
  })}.`;
}
async function http(who, method, url, body) {
  const auth = who === ADMIN ? 'owner' : who && token(who);
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}
const val = (v) => (v === null ? { nullValue: null }
  : v instanceof Date ? { timestampValue: v.toISOString() }
  : typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : { mapValue: { fields: fieldsOf(v) } });
const fieldsOf = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, val(x)]));

// Stand-ins for the SDK's serverTimestamp() / increment() / arrayUnion().
class Op { constructor(o) { this.o = o; } }
const NOW = new Op({ setToServerValue: 'REQUEST_TIME' });
const inc = (n) => new Op({ increment: val(n) });
const union = (x) => new Op({ appendMissingElements: { values: [val(x)] } });
const DROP = new Op(null); // deleteField()

function write(path, data, how) {
  const all = Object.entries(data);
  const plain = all.filter(([, v]) => !(v instanceof Op));
  const ops = all.filter(([, v]) => v instanceof Op && v.o);
  return {
    update: { name: `${ROOT}/${path}`, fields: fieldsOf(Object.fromEntries(plain)) },
    ...(ops.length ? { updateTransforms: ops.map(([fieldPath, v]) => ({ fieldPath, ...v.o })) } : {}),
    ...(how === 'set' ? {} : { updateMask: { fieldPaths: all.filter(([, v]) => !(v instanceof Op) || v === DROP).map(([k]) => k) } }),
    ...(how === 'update' ? { currentDocument: { exists: true } } : {}),
  };
}
const set = (path, data) => write(path, data, 'set');
const merge = (path, data) => write(path, data, 'merge');
const update = (path, data) => write(path, data, 'update');
const del = (path) => ({ delete: `${ROOT}/${path}` });
const commit = (who, ...writes) => http(who, 'POST', `${BASE}:commit`, { writes });

const get = (who, path) => http(who, 'GET', `${BASE}/${path}`);
const list = get;
async function query(who, parent, from, where, extra = {}) {
  const structuredQuery = { from: [from], ...(where ? { where } : {}), ...extra };
  const r = await http(who, 'POST', `${BASE}${parent ? `/${parent}` : ''}:runQuery`, { structuredQuery });
  return { ...r, rows: Array.isArray(r.json) ? r.json.filter((x) => x.document).map((x) => x.document) : [] };
}
const is = (field, value, op = 'EQUAL') => ({ fieldFilter: { field: { fieldPath: field }, op, value: val(value) } });
const either = (...filters) => ({ compositeFilter: { op: 'OR', filters } });
const count = (who, parent, collectionId, where) => http(who, 'POST', `${BASE}/${parent}:runAggregationQuery`, {
  structuredAggregationQuery: { structuredQuery: { from: [{ collectionId }], ...(where ? { where } : {}) }, aggregations: [{ alias: 'n', count: {} }] },
});

/* ---- checks ---- */
let passed = 0, failed = 0;
function check(name, want, r, also = true) {
  const ok = r.status === want && (typeof also === 'function' ? also(r) : also);
  if (ok) passed++; else failed++;
  if (!ok || process.env.VERBOSE) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}  (${r.status}, want ${want}${r.status === want && !ok ? ', wrong data' : ''})`);
}
const yes = (name, r, also) => check(name, 200, r, also);
const no = (name, r) => check(name, 403, r);
const seed = async (...writes) => {
  const r = await commit(ADMIN, ...writes);
  if (r.status !== 200) throw new Error(`seed failed: ${JSON.stringify(r.json)}`);
};
const field = (r, k) => { const v = r.json?.fields?.[k]; return v && Object.values(v)[0]; };

/* ---- the people and what store.js writes ---- */
const run = Date.now().toString(36);
const [alice, bob, cara, dan, eve, finn] = ['alice', 'bob', 'cara', 'dan', 'eve', 'finn'].map((n) => `${n}-${run}`);
const nobody = null;
const member = (name) => ({ name, sealed: 0, removed: false, joinedAt: NOW });
const stamps = () => ({ result: '', createdAt: NOW, updatedAt: NOW });
const openDoc = (by, more = {}) => ({ by, text: 'It will snow on Easter', ...stamps(), ...more });
const sealedDoc = (by, about, more = {}) => ({ by, about, text: 'Will finally get a dog', ...stamps(), ...more });
const groupDoc = (owner, more = {}) => {
  const now = Date.now(), year = yearFor(now);
  return { name: 'The Family', year, owner, createdAt: NOW, lockAt: new Date(lockFor(now, year)), revealAt: new Date(revealFor(year)), ...more };
};
const createBatch = (code, uid, more) => [
  set(`groups/${code}`, groupDoc(uid, more)), set(`groups/${code}/members/${uid}`, member('Me')), merge(`users/${uid}`, { groups: union(code) }),
];
const joinBatch = (code, uid, name = 'Me') => [
  set(`groups/${code}/members/${uid}`, member(name)), merge(`users/${uid}`, { groups: union(code) }),
];

const A = newCode(), G = `groups/${A}`;

/* ---- groups: create ---- */
yes('look up a free code', { ...(await get(alice, G)), status: (await get(alice, G)).status === 404 ? 200 : 0 });
yes('create a group as store.js does', await commit(alice, ...createBatch(A, alice)));
yes('the group is in my list', await get(alice, `users/${alice}`), (r) => JSON.stringify(r.json.fields.groups).includes(A));
yes('a second group joins the same list', await commit(alice, ...createBatch(newCode(), alice)), true);

const badGroup = async (name, more) => no(`create group: ${name}`, await commit(finn, ...createBatch(newCode(), finn, more)));
const Y = yearFor(Date.now()), R = revealFor(Y);
yes('create group: control for the bad ones below', await commit(finn, ...createBatch(newCode(), finn)));
yes('create group: a leap year works', await commit(finn, ...createBatch(newCode(), finn, { year: 2028, revealAt: new Date(revealFor(2028)) })));
await badGroup('reveal in an hour', { revealAt: new Date(Date.now() + HOUR), lockAt: new Date(Date.now() + HOUR / 2) });
await badGroup('reveal one ms early', { revealAt: new Date(R - 1) });
await badGroup('reveal one ms late', { revealAt: new Date(R + 1) });
await badGroup('reveal from another year', { revealAt: new Date(revealFor(Y + 1)) });
await badGroup('reveal as text', { revealAt: new Date(R).toISOString() });
await badGroup('no reveal', { revealAt: DROP });
await badGroup('lock in the past', { lockAt: new Date(Date.now() - 1000) });
await badGroup('lock after reveal', { lockAt: new Date(R + 1) });
await badGroup('lock as a number', { lockAt: R });
await badGroup('owner is someone else', { owner: alice });
await badGroup('past year', { year: 2025, revealAt: new Date(revealFor(2025)), lockAt: new Date(revealFor(2025)) });
await badGroup('year after 2100', { year: 2101, revealAt: new Date(revealFor(2101)) });
await badGroup('year as text', { year: String(Y) });
await badGroup('year with a fraction', { year: Y + 0.5 });
await badGroup('empty name', { name: '' });
await badGroup('name of 41', { name: 'x'.repeat(41) });
await badGroup('name not text', { name: 5 });
await badGroup('extra field', { open: true });
await badGroup('createdAt backdated', { createdAt: new Date(Date.now() - DAY) });
no('create group: signed out', await commit(nobody, set(`groups/${newCode()}`, groupDoc(finn))));
no('create group: without joining it', await commit(finn, set(`groups/${newCode()}`, groupDoc(finn))));
for (const bad of ['abcdef', 'ABCDE', 'ABCDEFG', 'ABCDE1']) no(`create group: code ${bad}`, await commit(finn, ...createBatch(bad, finn)));
no('take over an existing code', await commit(finn, ...createBatch(A, finn)));

/* ---- groups: join, read, change ---- */
yes('anyone signed in sees a group by its code', await get(eve, G));
no('signed out cannot see a group', await get(nobody, G));
no('listing groups', await list(alice, 'groups'));
no('querying groups', await query(alice, '', { collectionId: 'groups' }));
no('querying groups I own', await query(alice, '', { collectionId: 'groups' }, is('owner', alice)));
no('counting groups', await http(alice, 'POST', `${BASE}:runAggregationQuery`, { structuredAggregationQuery: { structuredQuery: { from: [{ collectionId: 'groups' }] }, aggregations: [{ alias: 'n', count: {} }] } }));

yes('checking if I am already in (not yet)', { status: (await get(bob, `${G}/members/${bob}`)).status === 404 ? 200 : 0 });
for (const [uid, n] of [[bob, 'Bob'], [cara, 'Cara'], [dan, 'Dan']]) yes(`${n} joins as store.js does`, await commit(uid, ...joinBatch(A, uid, n)));
yes('already in: only my list is written', await commit(bob, merge(`users/${bob}`, { groups: union(A) })));

const M = (uid) => `${G}/members/${uid}`;
const badJoin = async (name, more) => no(`join: ${name}`, await commit(eve, set(M(eve), { ...member('Eve'), ...more })));
await badJoin('extra field', { admin: true });
await badJoin('empty name', { name: '' });
await badJoin('name of 31', { name: 'x'.repeat(31) });
await badJoin('starting count', { sealed: 5 });
await badJoin('already removed', { removed: true });
await badJoin('backdated', { joinedAt: new Date(Date.now() - DAY) });
no('join: a group that does not exist', await commit(eve, set(`groups/${newCode()}/members/${eve}`, member('Eve'))));
no('join: adding someone else', await commit(bob, set(M(eve), member('Eve'))));
no('join: owner adding someone else', await commit(alice, set(M(eve), member('Eve'))));
no('join: signed out', await commit(nobody, set(M(eve), member('Eve'))));

yes('members list for a member', await list(bob, `${G}/members`), (r) => r.json.documents.length === 4);
no('members list for a non-member', await list(eve, `${G}/members`));
no('members list signed out', await list(nobody, `${G}/members`));
no('one member for a non-member', await get(eve, M(bob)));
no('one member signed out', await get(nobody, M(bob)));

yes('owner renames the group', await commit(alice, update(G, { name: 'Hadfields' })));
no('member renames the group', await commit(bob, update(G, { name: 'Mine' })));
no('owner: empty group name', await commit(alice, update(G, { name: '' })));
const early = { revealAt: new Date(Date.now() - DAY) };
no('owner opens early', await commit(alice, update(G, early)));
no('owner opens early inside a rename', await commit(alice, update(G, { name: 'Hadfields', ...early })));
no('owner delays the opening', await commit(alice, update(G, { revealAt: new Date(R + DAY) })));
no('owner removes the opening date', await commit(alice, update(G, { revealAt: DROP })));
no('owner opens early with a server time', await commit(alice, update(G, { revealAt: NOW })));
no('owner extends the lock', await commit(alice, update(G, { lockAt: new Date(R) })));
no('owner locks now', await commit(alice, update(G, { lockAt: new Date(Date.now() - 1000) })));
no('owner changes the year', await commit(alice, update(G, { year: Y - 1 })));
no('owner hands over the group', await commit(alice, update(G, { owner: bob })));
no('owner replaces the whole group', await commit(alice, set(G, groupDoc(alice, early))));
no('member opens early', await commit(bob, update(G, early)));
no('owner deletes the group', await commit(alice, del(G)));
no('owner deletes then remakes it opened, in one batch', await commit(alice, del(G), set(G, groupDoc(alice, early))));

yes('rename myself', await commit(bob, update(M(bob), { name: 'Bobby' })));
no('rename someone else', await commit(bob, update(M(cara), { name: 'Hacked' })));
no('owner renames someone', await commit(alice, update(M(bob), { name: 'Hacked' })));
no('rename myself to nothing', await commit(bob, update(M(bob), { name: '' })));
no('my name of 31', await commit(bob, update(M(bob), { name: 'x'.repeat(31) })));
no('extra field on myself', await commit(bob, update(M(bob), { admin: true })));
no('my count below zero', await commit(bob, update(M(bob), { sealed: inc(-1) })));
no('my count as text', await commit(bob, update(M(bob), { sealed: 'many' })));
no("someone else's count", await commit(bob, update(M(cara), { sealed: inc(1) })));
no("owner changes someone's count", await commit(alice, update(M(cara), { sealed: inc(1) })));
no('changing when I joined', await commit(bob, update(M(bob), { joinedAt: NOW })));
no('deleting myself', await commit(bob, del(M(bob))));
no('owner deletes a member', await commit(alice, del(M(bob))));

/* ---- general predictions while writing is open ---- */
const O = (id) => `${G}/open/${id}`, S = (id) => `${G}/sealed/${id}`;
yes('add a general one', await commit(bob, set(O('o1'), openDoc(bob))));
yes('500 characters is fine', await commit(bob, set(O('o2'), openDoc(bob, { text: 'x'.repeat(500) }))));
yes('Dan adds one (for later)', await commit(dan, set(O('d1'), openDoc(dan))));
yes('another member reads it at once', await list(cara, `${G}/open`), (r) => r.json.documents.length === 3);
no('general list for a non-member', await list(eve, `${G}/open`));
no('general get for a non-member', await get(eve, O('o1')));
no('general get signed out', await get(nobody, O('o1')));
yes('edit my general one', await commit(bob, update(O('o1'), { text: 'It will snow on May 1', updatedAt: NOW })));
yes('mark my general one', await commit(bob, update(O('o1'), { result: 'yes', updatedAt: NOW })));
yes('unmark it', await commit(bob, update(O('o1'), { result: '', updatedAt: NOW })));

/* ---- sealed predictions while writing is open ---- */
const addSealed = (who, id, data) => commit(who, set(S(id), data), update(M(who), { sealed: inc(1) }));
yes('Bob seals one about Cara', await addSealed(bob, 's1', sealedDoc(bob, cara)));
yes('Cara seals one about Bob', await addSealed(cara, 's2', sealedDoc(cara, bob)));
yes('Dan seals one about Cara', await addSealed(dan, 's3', sealedDoc(dan, cara)));
yes('the count went up', await get(cara, M(bob)), (r) => field(r, 'sealed') === '1');
yes('edit my sealed one', await commit(bob, update(S('s1'), { text: 'Will finally get a cat', updatedAt: NOW })));
yes('add one to delete', await addSealed(bob, 'gone', sealedDoc(bob, alice)));
yes('delete mine, count goes down', await commit(bob, del(S('gone')), update(M(bob), { sealed: inc(-1) })));
yes('the count is right after deleting', await get(bob, M(bob)), (r) => field(r, 'sealed') === '1');

// Same bad shapes against both kinds. Bob's good ones above are the control.
for (const [kind, P, good] of [['general', O, openDoc], ['sealed', S, (by, more) => sealedDoc(by, cara, more)]]) {
  const bad = async (name, more, who = bob) => no(`${kind}: ${name}`, await commit(who, set(P(`bad${Math.random().toString(36).slice(2)}`), good(bob, more))));
  yes(`${kind}: control`, await commit(bob, set(P('ctl'), good(bob))));
  await bad('forged writer', { by: alice });
  await bad('no writer', { by: DROP });
  await bad('extra field', { note: 'x' });
  await bad('empty text', { text: '' });
  await bad('501 characters', { text: 'x'.repeat(501) });
  await bad('text as a number', { text: 7 });
  await bad('text as a list', { text: ['x'] });
  await bad('no text', { text: DROP });
  await bad('marked from the start', { result: 'yes' });
  await bad('backdated createdAt', { createdAt: new Date(Date.now() - DAY) });
  await bad('backdated updatedAt', { updatedAt: new Date(Date.now() - DAY) });
  await bad('written by a non-member', { by: eve }, eve);
  await bad('written signed out', {}, nobody);
  const edit = async (name, data, who = bob) => no(`${kind} edit: ${name}`, await commit(who, update(P('ctl'), { updatedAt: NOW, ...data })));
  for (const [n, who] of [['the owner', alice], ['another member', cara], ['a non-member', eve], ['signed out', nobody]]) {
    await edit(`by ${n}`, { text: 'hacked' }, who);
    await edit(`marked by ${n}`, { result: 'no' }, who);
    no(`${kind} delete by ${n}`, await commit(who, del(P('ctl'))));
  }
  await edit('changing the writer', { by: alice });
  await edit('adding who it is about', { about: alice });
  await edit('extra field', { note: 'x' });
  await edit('empty text', { text: '' });
  await edit('501 characters', { text: 'x'.repeat(501) });
  await edit('odd mark', { result: 'maybe' });
  await edit('removing the mark', { result: DROP });
  await edit('changing createdAt', { createdAt: NOW });
  await edit('text and mark together', { text: 'new', result: 'yes' });
  no(`${kind} edit: not stamped`, await commit(bob, update(P('ctl'), { text: 'new' })));
  no(`${kind} edit: backdated stamp`, await commit(bob, update(P('ctl'), { text: 'new', updatedAt: new Date(Date.now() - DAY) })));
  yes(`${kind}: delete the control`, await commit(bob, del(P('ctl'))));
}
const badAbout = async (name, about) => no(`sealed: about ${name}`, await commit(bob, set(S('ba'), sealedDoc(bob, about))));
await badAbout('myself', bob);
await badAbout('a non-member', eve);
await badAbout('nothing', '');
await badAbout('a number', 5);
await badAbout('a list', [cara]);
await badAbout('a path', `${cara}/x/y`);
await badAbout('a missing person', DROP);
no('marking a sealed one before it opens', await commit(bob, update(S('s1'), { result: 'yes', updatedAt: NOW })));
no('moving a sealed one to another person', await commit(bob, update(S('s1'), { about: alice, updatedAt: NOW })));
no('joining and sealing in one batch', await commit(eve, ...joinBatch(A, eve), set(S('ev'), sealedDoc(eve, cara))));
no('a made-up collection', await commit(bob, set(`${G}/other/x`, { a: 1 })));
no('hiding a doc under a sealed one', await commit(bob, set(`${S('s1')}/notes/x`, { a: 1 })));

/* ---- the owner removes Dan ---- */
no('member removes someone', await commit(bob, update(M(dan), { removed: true })));
no('removed as text', await commit(alice, update(M(dan), { removed: 'yes' })));
no('member removes themselves', await commit(dan, update(M(dan), { removed: true })));
yes('Dan reads before he is removed', await get(dan, O('o1')));
yes('owner removes Dan', await commit(alice, update(M(dan), { removed: true })));
yes('Dan can see that he was removed', await get(dan, M(dan)), (r) => field(r, 'removed') === true);
no('Dan rejoins', await commit(dan, ...joinBatch(A, dan, 'Dan')));
no('Dan un-removes himself', await commit(dan, update(M(dan), { removed: false })));
no('Dan deletes his record to rejoin', await commit(dan, del(M(dan))));
no('Dan deletes and rejoins in one batch', await commit(dan, del(M(dan)), set(M(dan), member('Dan'))));
no('Dan renames himself', await commit(dan, update(M(dan), { name: 'Danny' })));
no('Dan lists members', await list(dan, `${G}/members`));
no('Dan reads general ones', await list(dan, `${G}/open`));
no('Dan adds a general one', await commit(dan, set(O('d2'), openDoc(dan))));
no('Dan adds a sealed one', await commit(dan, set(S('d2'), sealedDoc(dan, cara))));
no('Dan edits his general one', await commit(dan, update(O('d1'), { text: 'x', updatedAt: NOW })));
no('Dan deletes his sealed one', await commit(dan, del(S('s3'))));
no('Dan queries his own sealed ones', await query(dan, G, { collectionId: 'sealed' }, is('by', dan)));
no('sealing one about a removed member', await commit(bob, set(S('rm'), sealedDoc(bob, dan))));

/* ---- reading sealed ones. s1 is by Bob, about Cara. ---- */
const outsiders = [['the owner', alice], ['the person it is about', cara], ['a removed member', dan], ['a non-member', eve], ['signed out', nobody]];
async function sealedReads(when) {
  yes(`${when}: Bob gets his own`, await get(bob, S('s1')), (r) => field(r, 'text') === 'Will finally get a cat');
  yes(`${when}: Bob queries his own as store.js does`, await query(bob, G, { collectionId: 'sealed' }, is('by', bob)), (r) => r.rows.length === 1 && r.rows[0].name.endsWith('/s1'));
  yes(`${when}: an owner with none gets an empty answer`, await query(alice, G, { collectionId: 'sealed' }, is('by', alice)), (r) => r.rows.length === 0);
  no(`${when}: Bob asks for everything`, await query(bob, G, { collectionId: 'sealed' }));
  no(`${when}: Bob gets the one about him`, await get(bob, S('s2')));
  for (const [n, who] of outsiders) {
    const t = `${when}: ${n}`;
    no(`${t}, get`, await get(who, S('s1')));
    no(`${t}, get of a missing one`, await get(who, S('nope')));
    no(`${t}, list`, await list(who, `${G}/sealed`));
    no(`${t}, list of one, ids only`, await list(who, `${G}/sealed?pageSize=1&mask.fieldPaths=__name__`));
    no(`${t}, query everything`, await query(who, G, { collectionId: 'sealed' }));
    no(`${t}, query by Bob`, await query(who, G, { collectionId: 'sealed' }, is('by', bob)));
    no(`${t}, query about Cara`, await query(who, G, { collectionId: 'sealed' }, is('about', cara)));
    no(`${t}, query mine or Bob's`, await query(who, G, { collectionId: 'sealed' }, either(is('by', who || 'x'), is('by', bob))));
    no(`${t}, query by [me, Bob]`, await query(who, G, { collectionId: 'sealed' }, is('by', [who || 'x', bob], 'IN')));
    no(`${t}, query ids only`, await query(who, G, { collectionId: 'sealed' }, null, { select: { fields: [{ fieldPath: '__name__' }] }, limit: 1 }));
    no(`${t}, query every group`, await query(who, '', { collectionId: 'sealed', allDescendants: true }, is('about', cara)));
    no(`${t}, count about Cara`, await count(who, G, 'sealed', is('about', cara)));
    const batch = await http(who, 'POST', `${BASE}:batchGet`, { documents: [`${ROOT}/${S('s1')}`] });
    no(`${t}, batch get`, { status: Array.isArray(batch.json) && batch.json.some((x) => x.found) ? 200 : batch.status });
  }
  no(`${when}: collection-group query, even for mine`, await query(bob, '', { collectionId: 'sealed', allDescendants: true }, is('by', bob)));
}
await sealedReads('writing');

/* ---- after the lock, before Dec 31. Only the group's dates are moved. ---- */
await seed(update(G, { lockAt: new Date(Date.now() - 1000) }));
await sealedReads('locked');
no('locked: add a general one', await commit(bob, set(O('late'), openDoc(bob))));
no('locked: add a sealed one', await addSealed(bob, 'late', sealedDoc(bob, cara)));
no('locked: edit a general one', await commit(bob, update(O('o1'), { text: 'late', updatedAt: NOW })));
no('locked: edit a sealed one', await commit(bob, update(S('s1'), { text: 'late', updatedAt: NOW })));
no('locked: delete a general one', await commit(bob, del(O('o1'))));
no('locked: delete a sealed one', await commit(bob, del(S('s1')), update(M(bob), { sealed: inc(-1) })));
no('locked: mark a sealed one', await commit(bob, update(S('s1'), { result: 'yes', updatedAt: NOW })));
no('locked: owner reopens writing', await commit(alice, update(G, { lockAt: new Date(Date.now() + DAY) })));
yes('locked: mark a general one', await commit(bob, update(O('o1'), { result: 'yes', updatedAt: NOW })));
no("locked: mark someone else's general one", await commit(cara, update(O('o1'), { result: 'no', updatedAt: NOW })));
yes('locked: someone can still join', await commit(finn, ...joinBatch(A, finn, 'Finn')));

/* ---- after Dec 31. Only revealAt is moved, so time alone flips the reads above. ---- */
await seed(update(G, { revealAt: new Date(Date.now() - 500) }));
for (const [n, who] of [['the writer', bob], ['the owner', alice], ['the person it is about', cara]]) {
  yes(`opened: ${n} gets it`, await get(who, S('s1')));
  yes(`opened: ${n} reads the whole collection`, await query(who, G, { collectionId: 'sealed' }), (r) => r.rows.length === 3);
}
for (const [n, who] of [['a removed member', dan], ['a non-member', eve], ['signed out', nobody]]) {
  no(`opened: ${n}, get`, await get(who, S('s1')));
  no(`opened: ${n}, list`, await list(who, `${G}/sealed`));
  no(`opened: ${n}, query`, await query(who, G, { collectionId: 'sealed' }));
}
no('opened: collection-group query', await query(bob, '', { collectionId: 'sealed', allDescendants: true }));
yes('opened: mark my sealed one', await commit(bob, update(S('s1'), { result: 'no', updatedAt: NOW })));
no('opened: odd mark', await commit(bob, update(S('s1'), { result: 'maybe', updatedAt: NOW })));
no('opened: the person it is about marks it', await commit(cara, update(S('s1'), { result: 'yes', updatedAt: NOW })));
no('opened: the owner marks it', await commit(alice, update(S('s1'), { result: 'yes', updatedAt: NOW })));
no('opened: Dan marks his', await commit(dan, update(S('s3'), { result: 'yes', updatedAt: NOW })));
no('opened: rewrite my sealed one', await commit(bob, update(S('s1'), { text: 'I knew it', updatedAt: NOW })));
no('opened: rewrite it while marking', await commit(bob, update(S('s1'), { text: 'I knew it', result: 'yes', updatedAt: NOW })));
no('opened: change who it is about', await commit(bob, update(S('s1'), { about: alice, updatedAt: NOW })));
no('opened: delete my sealed one', await commit(bob, del(S('s1'))));
no('opened: add a sealed one', await commit(bob, set(S('late'), sealedDoc(bob, cara))));

/* ---- users/ ---- */
const U = `users/${bob}`;
yes('read my own list', await get(bob, U));
for (const [n, who] of [['another user', alice], ['signed out', nobody]]) {
  no(`${n} reads my list`, await get(who, U));
  no(`${n} writes my list`, await commit(who, merge(U, { groups: union('ZZZZZZ') })));
}
no('listing users', await list(bob, 'users'));
no('extra field in my list', await commit(bob, merge(U, { admin: true })));
no('my list as text', await commit(bob, set(U, { groups: 'x' })));
yes('a list of 50', await commit(finn, set(`users/${finn}`, { groups: Array.from({ length: 50 }, (_, i) => `G${i}`) })));
no('a list of 51', await commit(finn, merge(`users/${finn}`, { groups: union('ONEMORE') })));
no('deleting my list', await commit(bob, del(U)));
no('any other collection', await commit(bob, set('other/x', { a: 1 })));

/* ---- categories, votes and Claude's ratings, in a fresh group ---- */
{
  const C = newCode(), g = `groups/${C}`, rater = '86qpzT7UptUxVbZ7WaLRtuabRti2';
  await commit(alice, ...createBatch(C, alice)); await commit(bob, ...joinBatch(C, bob)); await commit(rater, ...joinBatch(C, rater, 'Claude'));
  const addO = (id, more) => commit(bob, set(`${g}/open/${id}`, openDoc(bob, more)));
  yes('cat: add with one', await addO('p1', { cat: 'sports' }));
  yes('cat: change it', await commit(bob, update(`${g}/open/p1`, { cat: 'money', updatedAt: NOW })));
  no('cat: unknown', await addO('p2', { cat: 'hacks' }));
  no('cat: change to unknown', await commit(bob, update(`${g}/open/p1`, { cat: 'hacks', updatedAt: NOW })));
  yes('one sealed by bob', await commit(bob, set(`${g}/sealed/s1`, sealedDoc(bob, alice)), update(`${g}/members/${bob}`, { sealed: inc(1) })));

  const vote = (who, pred, more = {}, id = `${pred}_${who}`) => commit(who, set(`${g}/votes/${id}`, { pred, by: who, agree: '', truth: '', updatedAt: NOW, ...more }));
  const y = new Date(revealFor(yearFor(Date.now()))).getUTCFullYear(), begun = Date.now() >= Date.UTC(y, 0, 1, 7);
  yes('vote: agree', await vote(alice, 'p1', { agree: 'yes' }));
  yes('vote: change my mind', await vote(alice, 'p1', { agree: 'no' }));
  yes('vote: members read them', await list(bob, `${g}/votes`));
  no('vote: non-member reads', await list(eve, `${g}/votes`));
  no('vote: non-member votes', await vote(eve, 'p1', { agree: 'yes' }));
  no('vote: as someone else', await commit(alice, set(`${g}/votes/p1_${bob}`, { pred: 'p1', by: bob, agree: 'yes', truth: '', updatedAt: NOW })));
  no('vote: twice under another id', await vote(alice, 'p1', { agree: 'yes' }, 'p1_again'));
  no('vote: odd value', await vote(alice, 'p1', { agree: 'maybe' }));
  no('vote: extra field', await vote(alice, 'p1', { agree: 'yes', weight: 9 }));
  no('vote: on a sealed one while sealed (would reveal its id)', await vote(alice, 's1', { agree: 'yes' }));
  no('vote: delete', await commit(alice, del(`${g}/votes/p1_${alice}`)));
  if (!begun) no('truth: before the year starts', await vote(alice, 'p1', { agree: 'no', truth: 'yes' }));

  const rate = (who, id, more = {}) => commit(who, set(`${g}/ratings/${id}`, { pct: 10, tip: 'Add a date', text: 'It will snow on Easter', updatedAt: NOW, ...more }));
  yes('rating: Claude rates', await rate(rater, 'p1'));
  yes('rating: members read', await get(alice, `${g}/ratings/p1`));
  no('rating: non-member reads', await get(eve, `${g}/ratings/p1`));
  no('rating: the owner writes one', await rate(alice, 'p1', { pct: 1 }));
  no('rating: the writer writes one', await rate(bob, 'p1', { pct: 1 }));
  for (const pct of [0, 100, 5.5, '10']) no(`rating: pct ${JSON.stringify(pct)}`, await rate(rater, 'p1', { pct }));
  no('rating: long tip', await rate(rater, 'p1', { tip: 'x'.repeat(201) }));
  no('rating: a sealed one while sealed', await rate(rater, 's1'));
  no('rating: Claude reads a sealed one', await get(rater, `${g}/sealed/s1`));
  no('rating: Claude queries sealed ones', await query(rater, g, { collectionId: 'sealed' }));

  await seed(update(g, { year: y - 1, lockAt: new Date(Date.now() - 8 * DAY) }));
  no('agree: more than a week after writing closed', await vote(alice, 'p1', { agree: 'yes' }));
  no('agree: new one after that', await vote(bob, 'p1', { agree: 'yes' }));
  yes('truth: once the year has started, keeping my agree', await vote(alice, 'p1', { agree: 'no', truth: 'yes' }));
  no('truth: on a sealed one before it opens', await vote(alice, 's1', { truth: 'yes' }));
  await seed(update(g, { revealAt: new Date(Date.now() - 500) }));
  yes('truth: on a sealed one once opened', await vote(alice, 's1', { truth: 'yes' }));
  yes('rating: a sealed one once opened', await rate(rater, 's1'));
  await seed(update(`${g}/members/${rater}`, { removed: true }));
  no('rating: Claude after being removed', await rate(rater, 'p1'));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
