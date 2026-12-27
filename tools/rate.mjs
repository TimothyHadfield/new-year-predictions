// Claude rates a group's general predictions. Signs in as the rater account, which is an ordinary member:
// the rules stop it reading sealed ones before Dec 31. Needs private/rater.json {email, password} (never committed).
//   node tools/rate.mjs CODE list              join if needed, print the unrated ones as JSON
//   node tools/rate.mjs CODE save ratings.json   [{id, pct 1-99, tip up to 200 chars or ''}]
import fs from 'node:fs';
const [code, what, file] = process.argv.slice(2);
if (!/^[A-Z2-9]{6}$/.test(code || '') || !['list', 'save'].includes(what)) { console.error('usage: rate.mjs CODE list | save FILE'); process.exit(1); }
const EMU = process.env.EMU === '1';
const PROJECT = EMU ? 'demo-nyp' : 'family-predictions-th', KEY = 'AIzaSyCpxF26zaNe62YxuC7u9d0ambnmuKQfyhI';
const AUTH = `${EMU ? 'http://127.0.0.1:9193/' : 'https://'}identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${KEY}`;
const NAME = `projects/${PROJECT}/databases/(default)/documents`;
const DOCS = `${EMU ? 'http://127.0.0.1:8093' : 'https://firestore.googleapis.com'}/v1/${NAME}`;

const login = JSON.parse(fs.readFileSync(process.env.RATER || new URL('../private/rater.json', import.meta.url), 'utf8'));
async function call(url, body, token) {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${j.error?.message || ''}`), { status: r.status });
  return j;
}
const { idToken: token, localId: uid } = await call(AUTH, { email: login.email, password: login.password, returnSecureToken: true });
const plain = (d) => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, Object.values(v)[0]])) });
async function all(col) {
  const out = []; let page = '';
  do { const j = await call(`${DOCS}/groups/${code}/${col}?pageSize=300${page && `&pageToken=${page}`}`, null, token); out.push(...(j.documents || []).map(plain)); page = j.nextPageToken || ''; } while (page);
  return out;
}
const now = (f) => ({ fieldPath: f, setToServerValue: 'REQUEST_TIME' });

const group = plain(await call(`${DOCS}/groups/${code}`, null, token));
try { await call(`${DOCS}/groups/${code}/members/${uid}`, null, token); } catch (e) {
  if (e.status !== 404) throw e;
  await call(`${DOCS}:commit`, { writes: [{
    update: { name: `${NAME}/groups/${code}/members/${uid}`, fields: { name: { stringValue: 'Claude' }, sealed: { integerValue: '0' }, removed: { booleanValue: false } } },
    updateTransforms: [now('joinedAt')], currentDocument: { exists: false },
  }] }, token);
  console.error(`Joined ${group.name}.`);
}
const [open, ratings] = [await all('open'), await all('ratings')];
const done = new Set(ratings.map((r) => `${r.id} ${r.text}`)); // an edited one comes up again

if (what === 'list') {
  console.log(JSON.stringify(open.filter((p) => !done.has(`${p.id} ${p.text}`)).map(({ id, text, cat }) => ({ id, cat, text })), null, 1));
} else {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const writes = rows.map(({ id, pct, tip = '' }) => {
    const p = open.find((x) => x.id === id);
    if (!p) throw new Error(`no such prediction: ${id}`);
    if (!Number.isInteger(pct) || pct < 1 || pct > 99 || tip.length > 200) throw new Error(`bad rating for ${id}`);
    return { update: { name: `${NAME}/groups/${code}/ratings/${id}`, fields: { pct: { integerValue: String(pct) }, tip: { stringValue: tip }, text: { stringValue: p.text } } }, updateTransforms: [now('updatedAt')] };
  });
  // One at a time: a batch would run into the rules' limit on lookups.
  for (const w of writes) await call(`${DOCS}:commit`, { writes: [w] }, token);
  console.log(`Saved ${writes.length}.`);
}
