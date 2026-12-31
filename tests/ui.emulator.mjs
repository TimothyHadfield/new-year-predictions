// Whole-app browser test, headless, against the emulators only:
//   firebase emulators:exec --only firestore,auth --project demo-nyp "node tests/ui.emulator.mjs"
// Mom = iPhone (WebKit), Dad = laptop (Chromium), Kid = a second Chromium profile.
// Every browser goes through a small logging proxy, so "never in their traffic" is read off the wire,
// and any host that isn't this machine or the Firebase script CDN is refused and reported.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { webkit, chromium } = createRequire('C:/Users/timha/.claude/tools/node_modules/')('playwright');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SHOTS || 'C:/Users/timha/AppData/Local/Temp/claude/wt/nyp-shots';
const DOCS = 'http://127.0.0.1:8093/v1/projects/demo-nyp/databases/(default)/documents';
const T = 10000;
fs.mkdirSync(SHOTS, { recursive: true });

let passed = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) { passed++; return; }
  failures.push(name); console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`);
}
const started = Date.now();
const section = (s) => console.log(`-- ${s} (${((Date.now() - started) / 1000).toFixed(0)}s)`);

/* ---- page server ---- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const site = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]), f = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => { site.listen(0, r); });
const HOME = `http://localhost:${site.address().port}/?emu`;

/* ---- logging proxy, one per person ---- */
const LOCAL = ['localhost', '127.0.0.1'], CDN = ['www.gstatic.com'];
async function proxy() {
  const log = { got: '', refused: [], hosts: new Set(), cut: false, live: new Set() };
  const srv = http.createServer((req, res) => {
    let u; try { u = new URL(req.url); } catch { res.writeHead(400); res.end(); return; }
    log.hosts.add(u.hostname);
    if (!LOCAL.includes(u.hostname)) { log.refused.push(u.hostname); res.writeHead(502); res.end(); return; }
    if (log.cut && u.port === '8093') { req.socket.destroy(); return; }
    if (u.port === '8093') { log.live.add(req.socket); res.on('close', () => log.live.delete(req.socket)); }
    const headers = { ...req.headers }; delete headers['accept-encoding']; delete headers['proxy-connection'];
    const up = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname + u.search, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers); res.flushHeaders();
      r.on('data', (d) => { if (u.port === '8093') log.got += d.toString('utf8'); res.write(d); });
      r.on('end', () => res.end()); r.on('error', () => res.destroy());
    });
    up.on('error', () => res.destroy()); res.on('close', () => up.destroy()); req.pipe(up);
  });
  srv.on('connect', (req, sock, head) => {
    const [host, port] = req.url.split(':'); log.hosts.add(host);
    sock.on('error', () => {});
    if (!CDN.includes(host)) { log.refused.push(host); sock.end('HTTP/1.1 502 Refused\r\n\r\n'); return; }
    const up = net.connect(Number(port), host, () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on('error', () => sock.destroy());
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  return { log, server: `http://127.0.0.1:${srv.address().port}` };
}

/* ---- people ---- */
const wk = await webkit.launch(), cr = await chromium.launch();
async function person(label, browser, opts) {
  const { log, server } = await proxy();
  const ctx = await browser.newContext({ ...opts, proxy: { server, bypass: '<-loopback>' } });
  ctx.setDefaultTimeout(T);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !log.cut) errors.push(m.text()); });
  // Loses the database only, like a phone with no signal, but the page itself can still reload.
  // The browser's own "online" event ends it, as on a real phone.
  const cut = async (on) => { log.cut = on; if (on) log.live.forEach((s) => s.destroy()); else await page.evaluate(() => window.dispatchEvent(new Event('online'))); };
  return { label, page, ctx, log, errors, cut };
}
const phone = { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const mom = await person('mom', wk, phone);
const dad = await person('dad', cr, { viewport: { width: 1440, height: 900 } });
const kid = await person('kid', cr, { viewport: { width: 1440, height: 900 } });

/* ---- what a person does ---- */
const act = (p, name) => p.page.locator(`[data-act=${name}]:visible`).first().click();
const tab = async (p, name) => { const b = p.page.locator(`nav [data-tab=${name}]`); if (await b.isVisible()) await b.click(); };
const see = async (p, text, name, where = '#group', timeout = T) => {
  try { await p.page.waitForFunction(([w, t]) => document.querySelector(w).textContent.includes(t), [where, text], { timeout }); ok(true, name); }
  catch { ok(false, name, `"${text}" never reached ${p.label}`); }
};
const gone = async (p, text, name, where = '#group') => {
  try { await p.page.waitForFunction(([w, t]) => !document.querySelector(w).textContent.includes(t), [where, text], { timeout: T }); ok(true, name); }
  catch { ok(false, name, `"${text}" still there for ${p.label}`); }
};
const screen = async (p, id, name) => {
  try { await p.page.locator(`#${id}`).waitFor({ state: 'visible', timeout: T }); ok(true, name); return true; }
  catch {
    console.log(p.label, p.errors, p.log.got.length);
    const s = await p.page.evaluate(() => ['loading', 'welcome', 'start', 'group'].filter((i) => !document.getElementById(i).hidden).join() + ' / toast: ' + document.getElementById('toast').textContent);
    ok(false, name, `${p.label} is on: ${s}`); return false;
  }
};
const toast = async (p, text, name) => {
  try { await p.page.waitForFunction((t) => { const e = document.getElementById('toast'); return !e.hidden && e.textContent.includes(t); }, text, { timeout: T }); ok(true, name); }
  catch { ok(false, name, `toast was "${await p.page.locator('#toast').textContent()}"`); }
};
async function signUp(p, name, email) {
  await act(p, 'email'); await act(p, 'emailCreate');
  await p.page.fill('#sheet [name=name]', name); await p.page.fill('#sheet [name=email]', email); await p.page.fill('#sheet [name=pw]', 'secret-1');
  await p.page.click('#sheet .btn.main');
}
async function signIn(p, email, pw = 'secret-1') {
  await act(p, 'email');
  await p.page.fill('#sheet [name=email]', email); await p.page.fill('#sheet [name=pw]', pw);
  await p.page.click('#sheet .btn.main');
}
const signOut = async (p) => { await act(p, 'account'); await act(p, 'signOut'); await screen(p, 'welcome', `${p.label} signs out`); };
async function startGroup(p, name) {
  await p.page.fill('#groupName', name); await p.page.click('#createForm .btn');
  await screen(p, 'group', `${p.label} lands in the new group "${name.slice(0, 20)}"`);
  await p.page.waitForFunction((n) => document.getElementById('groupTitle').textContent === n, name, { timeout: T });
  return p.page.locator('#code').textContent();
}
const switchTo = async (p, name) => { await act(p, 'groups'); await p.page.locator('#sheet [data-act=enter]', { hasText: name }).click(); await p.page.waitForFunction((n) => document.getElementById('groupTitle').textContent === n && !document.getElementById('group').hidden, name, { timeout: T }); };
const addOpen = async (p, text) => { await tab(p, 'open'); await p.page.fill('#openText', text); await p.page.click('#openForm .btn'); };
async function seal(p, about, text) {
  await tab(p, 'sealed'); await p.page.locator('.chip', { hasText: about }).first().click();
  await p.page.fill('#sealedText', text); await p.page.click('#sealedForm .btn.main');
  await see(p, text, `${p.label} sees their own sealed one`, '#sealedList');
  // Wait for the server: the emulator refuses two people sealing about each other in the same instant (it locks both member docs).
  for (let i = 0; i < 50 && await unsentLeft(p); i++) await p.page.waitForTimeout(100);
}
const domText = (p) => p.page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea')].map((e) => e.value).join('\n'));
const idb = (p) => p.page.evaluate(async () => {
  let out = '';
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((r, j) => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
    for (const s of db.objectStoreNames) out += JSON.stringify(await new Promise((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); q.onerror = () => r([]); }));
    db.close();
  }
  return out;
});
const unsentLeft = (p) => p.page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':unsent:')).length);
async function noLeak(p, secret, name) {
  const store = await p.page.evaluate(() => JSON.stringify(localStorage));
  ok(!(await domText(p)).includes(secret), `${name}: not in the page`);
  ok(!store.includes(secret), `${name}: not in storage`);
  ok(!p.log.got.includes(secret), `${name}: not in network traffic`);
}

/* ---- emulator back door (seeding only) ---- */
const enc = (v) => (v instanceof Date ? { timestampValue: v.toISOString() } : typeof v === 'number' ? { integerValue: String(v) } : typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v });
async function patch(doc, fields) {
  const q = Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  const r = await fetch(`${DOCS}/${doc}?${q}`, { method: 'PATCH', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, enc(v)])) }) });
  if (!r.ok) throw new Error(`seed ${doc}: ${r.status} ${await r.text()}`);
}
async function list(col) {
  const r = await fetch(`${DOCS}/${col}?pageSize=200`, { headers: { authorization: 'Bearer owner' } });
  return ((await r.json()).documents || []).map((d) => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, Object.values(v)[0]])) }));
}

/* ---- looks: nothing scrolls sideways, is cut off, or overlaps ---- */
const audit = (p) => p.page.evaluate(() => {
  const bad = [], W = innerWidth, H = innerHeight, d = document.scrollingElement;
  if (d.scrollWidth > W || d.scrollHeight > H + 1 || scrollY) bad.push(`page scrolls ${d.scrollWidth}x${d.scrollHeight}`);
  const sheetOpen = !document.getElementById('backdrop').hidden, root = sheetOpen ? document.getElementById('sheet') : document.body;
  const label = (e) => `${e.tagName}${e.id ? '#' + e.id : ''}.${e.className?.baseVal ?? e.className} "${(e.textContent || e.placeholder || '').trim().slice(0, 25)}"`;
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width && r.height && getComputedStyle(e).visibility !== 'hidden'; };
  for (const e of root.querySelectorAll('*')) {
    if (!vis(e) || e.closest('svg')) continue;
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e), inChips = e.closest('.chips');
    if (!inChips && (r.left < -1 || r.right > W + 1)) bad.push(`off the side: ${label(e)}`);
    if (!inChips && cs.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 1 && cs.display !== 'inline' && e.clientWidth) bad.push(`wider than its box: ${label(e)} ${e.scrollWidth}>${e.clientWidth}`);
    if (!e.closest('.list, #sheet') && (r.top < -1 || r.bottom > H + 1)) bad.push(`off the screen: ${label(e)}`);
  }
  for (const e of root.querySelectorAll('.center')) if (vis(e) && e.scrollHeight > e.clientHeight + 1) bad.push(`screen scrolls: #${e.id} ${e.scrollHeight}>${e.clientHeight}`);
  if (sheetOpen && root.scrollHeight > root.clientHeight + 1) bad.push(`sheet scrolls ${root.scrollHeight}>${root.clientHeight}`);
  const ctl = [...root.querySelectorAll('button, input, textarea, h2, #code')].filter((e) => vis(e) && !e.closest('.list') && !e.closest('.chips'));
  for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
    if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i])) continue;
    const a = ctl[i].getBoundingClientRect(), b = ctl[j].getBoundingClientRect();
    if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(`overlap: ${label(ctl[i])} / ${label(ctl[j])}`);
  }
  return bad;
});
async function shot(p, name) {
  await p.page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const bad = await audit(p), size = p.page.viewportSize();
  ok(!bad.length, `layout of ${name} at ${size.width}`, bad.join('\n      '));
  await p.page.screenshot({ path: `${SHOTS}/${name}-${size.width}.png` });
}
async function phoneShots(p, name) {
  await shot(p, name);
  await p.page.setViewportSize({ width: 320, height: 568 }); await shot(p, name);
  await p.page.setViewportSize(phone.viewport);
}
const rects = (p) => p.page.evaluate(() => [...document.querySelectorAll('header *, nav button, .pane.on h2, .pane.on textarea, .pane.on .btn, .chip, .pane.on .list')].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [e.id || e.textContent.trim().slice(0, 20), r.x, r.y, r.width, r.height].map((v) => (typeof v === 'number' ? Math.round(v * 2) / 2 : v)).join(' '); }));

const LONG = 'Grandmother-Margaret-Elizabeth'; // 30, nothing to break on
const NASTY = `<b>&'"x </textarea><img src=x onerror=alert(1)>`;

try {
  section('Mom starts a group');
  await mom.page.goto(HOME);
  await screen(mom, 'welcome', 'mom sees welcome');
  await phoneShots(mom, '1-welcome');
  await act(mom, 'guest'); await see(mom, 'Federal Reserve', 'public ones show signed out', '#guest'); await phoneShots(mom, '1d-public');
  await mom.page.locator('#guest [data-act=publicCat]', { hasText: 'Politics' }).click(); ok(await mom.page.locator('#publicList h3').count() === 1, 'one category'); await mom.page.locator('#guest [data-act=publicCat]').first().click();
  await act(mom, 'guestBack'); await screen(mom, 'welcome', 'and back');
  await act(mom, 'email'); await phoneShots(mom, '1b-signin'); await act(mom, 'emailCreate'); await phoneShots(mom, '1c-create');
  await mom.page.keyboard.press('Escape');
  await signUp(mom, 'Mom', 'mom@test.dev');
  await screen(mom, 'start', 'mom sees start');
  ok(await mom.page.inputValue('#myName') === 'Mom', 'her name is filled in');
  await phoneShots(mom, '2-start');
  const code = await startGroup(mom, 'Hadley Family');
  ok(/^[A-Z2-9]{6}$/.test(code), 'invite code shown', code);
  await act(mom, 'share');
  await mom.page.waitForFunction((c) => !document.getElementById('toast').hidden || (document.querySelector('#sheet input')?.value || '').includes(`?join=${c}`), code, { timeout: T });
  if (await mom.page.locator('#backdrop').isVisible()) await act(mom, 'close');

  section('Dad joins from the link, signed out');
  await dad.page.goto(`${HOME}&join=${code}`);
  await screen(dad, 'welcome', 'dad sees welcome');
  await shot(dad, '1-welcome');
  await signUp(dad, 'Dad', 'dad@test.dev');
  await screen(dad, 'start', 'dad sees start');
  await dad.page.waitForFunction(() => document.getElementById('myName').value, null, { timeout: T });
  ok(await dad.page.inputValue('#joinCode') === code, 'invite code is filled in');
  ok(await dad.page.inputValue('#myName') === 'Dad', 'dad’s name is filled in');
  await shot(dad, '2-start');
  await dad.page.click('#joinForm .btn');
  await screen(dad, 'group', 'dad lands in the group');
  await see(mom, 'Dad', 'mom sees dad arrive live', '#peopleList');

  section('general predictions, live both ways');
  await addOpen(mom, 'We finally go to Yellowstone'); await see(dad, 'We finally go to Yellowstone', 'dad sees mom’s live', '#openList');
  await addOpen(dad, 'Utah wins the Holy War by 10'); await see(mom, 'Utah wins the Holy War by 10', 'mom sees dad’s live', '#openList');
  ok(await mom.page.inputValue('#openText') === '', 'the box empties after adding');
  await addOpen(dad, NASTY); await see(mom, NASTY, 'odd characters show as typed', '#openList');
  ok(await mom.page.locator('#openList b, #openList img').count() === 0, 'odd characters are not HTML');
  await dad.page.locator('#openList button.say', { hasText: '<b>' }).click();
  ok(await dad.page.inputValue('#sheet textarea') === NASTY, 'odd characters survive the edit box');
  await dad.page.keyboard.press('Escape');
  const W500 = 'W'.repeat(520); await addOpen(dad, W500); await see(mom, 'W'.repeat(500), '500 characters arrive', '#openList');
  ok(!(await domText(mom)).includes('W'.repeat(501)), 'and no more than 500');

  section('sealed ones stay sealed');
  await seal(mom, 'Dad', 'MOMSECRET dad buys a boat'); await seal(dad, 'Mom', 'DADSECRET mom gets promoted');
  const arrived = async (when) => { const s = (await list(`groups/${code}/sealed`)).map((x) => x.text), n = (await list(`groups/${code}/members`)).map((x) => `${x.name} ${x.sealed}`); ok(s.some((x) => x.startsWith('MOMSECRET')) && s.some((x) => x.startsWith('DADSECRET')) && n.every((x) => x.endsWith(' 1')), `both sealed ones are on the server ${when}`, JSON.stringify([s, n, await mom.page.locator('#toast').textContent(), await mom.page.evaluate(() => JSON.stringify(localStorage))])); };
  await see(mom, '1 sealed', 'counts are shared', '#peopleList');
  await addOpen(mom, 'MARKER-A'); await see(dad, 'MARKER-A', 'dad’s feed is live after the sealing', '#openList');
  await addOpen(dad, 'MARKER-B'); await see(mom, 'MARKER-B', 'mom’s feed is live after the sealing', '#openList');
  ok(dad.log.got.includes('MARKER-A') && mom.log.got.includes('MARKER-B'), 'the traffic log really sees predictions');
  await arrived('at once');
  await noLeak(dad, 'MOMSECRET', 'mom’s sealed one, dad’s side'); await noLeak(mom, 'DADSECRET', 'dad’s sealed one, mom’s side');

  section('edit, judge, delete, rename');
  const openRow = (p, text) => p.page.locator('#openList button.say', { hasText: text });
  await openRow(dad, 'MARKER-B').click(); await dad.page.fill('#sheet textarea', 'Gas drops under $3'); await dad.page.click('#sheet .btn.main');
  await see(mom, 'Gas drops under $3', 'an edit arrives live', '#openList');
  await openRow(dad, 'Utah wins').click(); ok(await dad.page.locator('#sheet [data-act=judge]').count() === 0, 'no came-true vote before the year starts');
  await dad.page.fill('#sheet textarea', 'Utah wins by 14'); await dad.page.selectOption('#sheet [name=cat]', 'other'); await dad.page.click('#sheet .btn.main');
  await see(mom, 'Utah wins by 14', 'the new words arrive', '#openList'); await see(mom, '· Other', 'a changed category arrives', '#openList');
const inRow = (p, text) => p.page.locator('#openList .row', { hasText: text });
  ok(await inRow(dad, 'Utah wins').locator('[data-act=agree]').count() === 0, 'you can’t agree with yourself');
  await tab(mom, 'open'); await inRow(mom, 'Utah wins').locator('[data-v=yes]').click(); await see(dad, '1 agree', 'an Agree arrives live', '#openList');
  await inRow(mom, 'Utah wins').locator('[data-v=no]').click(); await see(dad, '1 no way', 'and can be switched', '#openList');
  const utah = (await list(`groups/${code}/open`)).find((x) => x.text === 'Utah wins by 14').id, stamp = (hours) => patch(`groups/${code}/open/${utah}`, { updatedAt: new Date(Date.now() + hours * 3600e3) });
  await stamp(2); await gone(dad, '1 no way', 'an edit after the vote drops it', '#openList'); await stamp(-1); await see(dad, '1 no way', 'an edit before the vote doesn’t', '#openList');
  await inRow(mom, 'Utah wins').locator('[data-v=no]').click(); await gone(dad, '1 no way', 'and taken back', '#openList');
  await patch(`groups/${code}/ratings/${utah}`, { pct: 20, tip: 'TIP-ONE', text: 'Utah wins by 14', updatedAt: new Date() });
  await see(mom, '20% likely', 'a rating shows to everyone', '#openList'); await see(dad, 'TIP-ONE', 'the tip shows to its writer', '#openList');
  ok(!(await mom.page.locator('#openList').textContent()).includes('TIP-ONE'), 'and not to the others');

  section('ideas, categories, sorting, a pasted list');
  await mom.page.fill('#openText', 'The Jazz win the NBA championship'); ok(await mom.page.inputValue('#openCat') === 'sports', 'the category is guessed');
  await mom.page.selectOption('#openCat', 'family'); await mom.page.fill('#openText', 'The Jazz win a lot more'); ok(await mom.page.inputValue('#openCat') === 'family', 'and your pick sticks');
  await mom.page.click('#openForm .btn'); await toast(mom, 'How will you know?', 'a vague one gets a nudge'); ok(await mom.page.inputValue('#openCat') === '', 'the category resets');
  await openRow(mom, 'a lot more').click(); await act(mom, 'delete'); await act(mom, 'delete');
  await mom.page.locator('#openForm [data-act=ideas]').click(); await phoneShots(mom, '3b-ideas', true); await mom.page.locator('#sheet [data-act=idea]').first().click();
  ok(await mom.page.inputValue('#openText') === 'The Super Bowl winner will be ', 'an idea goes in the box'); await mom.page.fill('#openText', '');
  await act(mom, 'paste'); await phoneShots(mom, '3c-paste'); await mom.page.fill('#sheet textarea', 'SPORTS\n• PASTE-A wins it all\n• PASTE-B loses\nMoney:\n• PASTE-C hits 9000'); await mom.page.click('#sheet .btn.main');
  await see(mom, '3 predictions', 'the list is read', '#sheet'); await phoneShots(mom, '3d-pasted'); await mom.page.click('#sheet .btn.main');
  await see(dad, 'PASTE-C hits 9000', 'pasted ones arrive', '#openList'); await see(dad, 'PASTE-A wins', 'all of them', '#openList');
  const paste = (await list(`groups/${code}/open`)).filter((x) => x.text.startsWith('PASTE')); ok(paste.length === 3 && paste.find((x) => x.text.startsWith('PASTE-C')).cat === 'money', 'all three, with categories');
  await dad.page.selectOption('#sort', 'category'); ok((await dad.page.locator('#openList h3').allTextContents()).join().includes('Sports,'), 'sorted by category');
  await dad.page.selectOption('#sort', 'boldest'); ok((await dad.page.locator('#openList .row').first().textContent()).includes('20% likely'), 'boldest first');
  await dad.page.selectOption('#sort', 'newest');
  for (const x of ['PASTE-A', 'PASTE-B', 'PASTE-C']) { await openRow(mom, x).click(); await act(mom, 'delete'); await act(mom, 'delete'); }
  await gone(dad, 'PASTE', 'and can be deleted', '#openList');
  await openRow(dad, 'Gas drops').click(); await act(dad, 'delete');
  ok(await dad.page.locator('#sheet [data-act=delete]').textContent() === 'Really delete?', 'delete asks once');
  await act(dad, 'delete'); await gone(mom, 'Gas drops', 'a delete arrives live', '#openList');
  await dad.page.locator('#sealedList button.say', { hasText: 'DADSECRET' }).click();
  ok(await dad.page.locator('#sheet [data-act=judge]').count() === 0, 'a sealed one can’t be judged yet'); await dad.page.keyboard.press('Escape');
  await act(dad, 'account'); await dad.page.fill('#sheet [name=name]', LONG); await dad.page.click('#sheet .btn.main');
  await see(mom, LONG, 'a new name arrives live', '#peopleList').catch(() => {});

  section('two groups don’t mix');
  await tab(mom, 'open'); await mom.page.fill('#openText', 'DRAFT-FAMILY'); await tab(mom, 'sealed'); await mom.page.fill('#sealedText', 'DRAFTSECRET dad gets a tattoo');
  await act(mom, 'groups'); await act(mom, 'another'); await screen(mom, 'start', 'join or start another');
  const LONGGROUP = 'The-Extremely-Long-Named-Cousins-Reunion'; // 40
  const code2 = await startGroup(mom, LONGGROUP);
  ok(await mom.page.inputValue('#openText') === '' && await mom.page.inputValue('#sealedText') === '', 'drafts stay with their group');
  await mom.page.waitForFunction(() => document.getElementById('openList').textContent.includes('No predictions yet'), null, { timeout: T }).then(() => ok(true, 'new group is empty'), () => ok(false, 'new group is empty'));
  await act(mom, 'account'); await mom.page.fill('#sheet [name=name]', 'Auntie'); await mom.page.click('#sheet .btn.main');
  await addOpen(mom, 'COUSINS-ONLY'); await see(mom, 'COUSINS-ONLY', 'adds in the second group', '#openList');
  await act(mom, 'groups'); await phoneShots(mom, '7-groups');
  const stale = await mom.page.evaluate((c) => { document.querySelector(`#sheet [data-code="${c}"]`).click(); return document.getElementById('group').textContent; }, code);
  ok(!stale.includes('COUSINS-ONLY'), 'the old group’s list is gone the moment you switch');
  await see(mom, 'We finally go to Yellowstone', 'back in the family group', '#openList');
  ok(await mom.page.inputValue('#openText') === 'DRAFT-FAMILY' && (await mom.page.inputValue('#sealedText')).startsWith('DRAFTSECRET'), 'drafts are back');
  ok(!(await mom.page.locator('#group').textContent()).includes('Auntie'), 'a name is per group');
  await gone(dad, 'COUSINS-ONLY', 'dad never sees the other group'); ok(!dad.log.got.includes('COUSINS-ONLY') && !dad.log.got.includes('Auntie'), 'nor does his traffic');

  const box = await mom.page.locator('#meBtn').boundingBox();
  await mom.page.mouse.move(box.x + 20, box.y + 20); await mom.page.mouse.down();
  await patch(`groups/${code}/members/${(await list(`groups/${code}/members`)).find((m) => m.name === LONG).id}`, { sealed: 7 }); await see(mom, '7 sealed', 'an update lands mid-tap', '#peopleList');
  await mom.page.mouse.up(); ok(await mom.page.locator('#sheet [data-act=signOut]').isVisible(), 'a live update mid-tap doesn’t swallow the tap'); await mom.page.keyboard.press('Escape');
  await patch(`groups/${code}/members/${(await list(`groups/${code}/members`)).find((m) => m.name === LONG).id}`, { sealed: 1 });

  section('Dad signs in on Mom’s phone');
  await arrived('before signing out'); const dump = await idb(mom);
  ok(dump.includes('MOMSECRET'), 'her device does keep a copy while she’s signed in');
  await mom.cut(true); await addOpen(mom, 'SENT-LATER'); await act(mom, 'account'); await act(mom, 'signOut');
  await see(mom, 'Not everything is saved', 'signing out with unsent words warns first', '#sheet'); await phoneShots(mom, '6d-unsent');
  await act(mom, 'close'); await mom.cut(false); await see(dad, 'SENT-LATER', 'and they send once she’s back online', '#openList', 40000);
  await tab(mom, 'sealed'); await mom.page.fill('#sealedText', 'DRAFTSECRET dad gets a tattoo'); await tab(mom, 'open'); await mom.page.fill('#openText', 'DRAFT-FAMILY');
  await signOut(mom);
  ok(!(await idb(mom)).includes('MOMSECRET'), 'signed out: the copy on the device is gone');
  let left = await domText(mom);
  ok(!left.includes('MOMSECRET'), 'signed out: her sealed ones are off the page'); ok(!left.includes('DRAFTSECRET'), 'signed out: her draft is off the page');
  await signIn(mom, 'dad@test.dev', 'wrong-password');
  await mom.page.waitForFunction(() => document.querySelector('#sheet .err')?.textContent === 'Wrong email or password.', null, { timeout: T }).then(() => ok(true, 'wrong password'), async () => ok(false, 'wrong password message', await mom.page.locator('#sheet .err').textContent()));
  await mom.page.fill('#sheet [name=pw]', 'secret-1'); await mom.page.click('#sheet .btn.main');
  await screen(mom, 'group', 'dad gets in on her phone');
  await see(mom, 'DADSECRET', 'he sees his own', '#sealedList').catch(() => {});
  await mom.page.waitForFunction(() => document.getElementById('sealedList').textContent.includes('DADSECRET'), null, { timeout: T });
  left = await domText(mom);
  ok(!left.includes('MOMSECRET'), 'her sealed ones don’t show for him'); ok(!left.includes('DRAFTSECRET'), 'her sealed draft doesn’t show for him'); ok(!left.includes('DRAFT-FAMILY'), 'her general draft doesn’t show for him');
  await signOut(mom); await signIn(mom, 'mom@test.dev'); await screen(mom, 'group', 'mom is back');
  if (await mom.page.locator('#groupTitle').textContent() !== 'Hadley Family') await switchTo(mom, 'Hadley Family');
  ok((await mom.page.inputValue('#sealedText')).startsWith('DRAFTSECRET'), 'and so is her draft');
  await tab(mom, 'sealed'); await mom.page.fill('#sealedText', ''); await tab(mom, 'open'); await mom.page.fill('#openText', '');

  section('wrong code, removed member');
  await kid.page.goto(`${HOME}&join=ZZZZZZ`); await screen(kid, 'welcome', 'kid sees welcome');
  await signUp(kid, 'Kid', 'dad@test.dev');
  await kid.page.waitForFunction(() => document.querySelector('#sheet .err')?.textContent.includes('already has an account'), null, { timeout: T }).then(() => ok(true, 'email taken'), () => ok(false, 'email taken message'));
  await kid.page.fill('#sheet [name=email]', 'kid@test.dev'); await kid.page.click('#sheet .btn.main');
  await screen(kid, 'start', 'kid sees start');
  await kid.page.waitForFunction(() => document.getElementById('myName').value, null, { timeout: T });
  await kid.page.click('#joinForm .btn'); await toast(kid, 'No group has that code.', 'a wrong code says so');
  await kid.page.fill('#joinCode', 'abc'); await kid.page.click('#joinForm .btn'); await toast(kid, 'Codes are 6 letters', 'a short code says so');
  await kid.page.fill('#joinCode', `https://example.com/?join=${code.toLowerCase()}`); await kid.page.click('#joinForm .btn'); await screen(kid, 'group', 'a pasted link works');
  await see(kid, 'We finally go to Yellowstone', 'kid sees the general ones', '#openList');
  await act(kid, 'groups'); await act(kid, 'another'); await startGroup(kid, 'Kid Friends'); await switchTo(kid, 'Hadley Family');
  await tab(mom, 'people'); await see(mom, 'Kid', 'kid is listed', '#peopleList');
  await mom.page.locator('#peopleList .person', { hasText: 'Kid' }).locator('.btn').click(); await phoneShots(mom, '8-remove'); await act(mom, 'removeMember');
  await gone(mom, 'Kid', 'kid leaves the list', '#peopleList');
  await see(kid, 'Kid Friends', 'a removed member moves to their other group', '#groupTitle');
  await act(kid, 'groups'); ok(!(await kid.page.locator('#sheet').textContent()).includes('Hadley'), 'and the old one isn’t offered'); await kid.page.keyboard.press('Escape');
  await addOpen(mom, 'AFTER-REMOVAL'); await see(dad, 'AFTER-REMOVAL', 'the others carry on', '#openList');
  ok(!(await domText(kid)).includes('AFTER-REMOVAL'), 'kid doesn’t see new ones');
  await kid.page.goto(HOME);
  await kid.page.waitForFunction(() => !document.getElementById('start').hidden || !document.getElementById('group').hidden, null, { timeout: T });
  await kid.page.waitForTimeout(1200);
  if (await kid.page.locator('#start').isVisible()) await act(kid, 'startBack');
  await kid.page.waitForFunction(() => document.getElementById('groupTitle').textContent === 'Kid Friends' && !document.getElementById('group').hidden, null, { timeout: 4000 }).then(() => ok(true, 'kid’s own group'), () => ok(false, 'a removed member still reaches their other group'));
  await kid.page.goto(`${HOME}&join=${code}`); await toast(kid, 'You can’t open that group.', 'the old link says no'); await see(kid, 'Kid Friends', 'and leaves kid in their own group', '#groupTitle');
  await act(kid, 'groups'); await act(kid, 'another');
  await kid.page.fill('#myName', 'Kid'); await kid.page.fill('#joinCode', code); await kid.page.click('#joinForm .btn'); await toast(kid, 'You were removed', 'a removed member can’t rejoin');
  await kid.ctx.close();

  section('a full family');
  const members = await list(`groups/${code}/members`), uid = (n) => members.find((m) => m.name === n).uid || members.find((m) => m.name === n).id;
  const MOM = uid('Mom'), DAD = uid(LONG), at = (min) => new Date(Date.now() - min * 60000);
  const crowd = [['g1', 'Grandpa Bob'], ['g2', 'Emma'], ['g3', 'Jake'], ['g4', 'Sophie'], ['g5', 'Uncle Rob'], ['g6', 'Lily']];
  for (const [i, [id, name]] of crowd.entries()) await patch(`groups/${code}/members/${id}`, { name, sealed: 1, removed: false, joinedAt: new Date(Date.now() + i) });
  const say = ['Taylor Swift announces a new album', 'We get at least three feet of snow in one storm before February is over', 'Emma makes the varsity soccer team', 'The Jazz make the playoffs', 'Someone in this family gets engaged', 'A person walks on the moon again'];
  for (const [i, text] of say.entries()) await patch(`groups/${code}/open/s${i}`, { by: crowd[i][0], text, result: ['yes', 'no', '', '', '', ''][i], createdAt: at(i + 5), updatedAt: at(i) });
  const about = ['Emma', 'Jake', 'Mom'].map((n) => crowd.find((c) => c[1] === n)?.[0] || MOM);
  for (const [i, [id]] of crowd.entries()) await patch(`groups/${code}/sealed/x${i}`, { by: id, about: about[i % 3] === id ? DAD : about[i % 3], text: `CROWDSECRET${i} learns to cook something that is not ramen`, result: '', createdAt: at(i), updatedAt: at(i) });
  await patch(`groups/${code}/members/${DAD}`, { name: 'Dad' });
  await see(mom, 'A person walks on the moon again', 'seeded ones arrive', '#openList');
  await seal(mom, 'Emma', 'Gets her license on the first try'); await seal(mom, 'Grandpa', 'Beats everybody at cribbage again');

  await tab(mom, 'sealed');
  await mom.page.evaluate(() => { document.getElementById('aboutChips').scrollLeft = 0; });
  let before = await rects(mom); await mom.page.locator('.chip', { hasText: 'Dad' }).click(); let after = await rects(mom);
  ok(before.join('|') === after.join('|'), 'picking a person moves nothing', before.map((b, i) => (b === after[i] ? '' : `${b} -> ${after[i]}`)).filter(Boolean).join('\n      '));
  ok(await dad.page.evaluate(() => { const b = document.getElementById('aboutChips'); return b.children.length === 7 && b.scrollWidth <= b.clientWidth; }), 'a mouse can reach everyone’s name on a laptop');
  await dad.page.locator('.chip', { hasText: 'Jake' }).click();
  ok(await dad.page.evaluate(() => document.activeElement.textContent) === 'Jake', 'a picked person keeps the focus');
  await act(dad, 'why');
  ok(await dad.page.evaluate(() => document.activeElement.id === 'sheet' && document.getElementById('group').inert && document.activeElement.getAttribute('aria-label') === 'Who can see these?'), 'a sheet takes the focus and the page behind is off');
  await dad.page.keyboard.press('Escape');
  ok(await dad.page.evaluate(() => !document.getElementById('group').inert && document.activeElement.dataset.act === 'why'), 'and gives it back');
  await mom.page.evaluate(() => { document.getElementById('aboutChips').scrollLeft = 9999; });
  const x1 = await mom.page.evaluate(() => document.getElementById('aboutChips').scrollLeft);
  await mom.page.locator('.chip', { hasText: 'Lily' }).click();
  const x2 = await mom.page.evaluate(() => document.getElementById('aboutChips').scrollLeft);
  ok(x1 > 0 && x1 === x2, 'the row of people stays where you scrolled it', `${x1} -> ${x2}`);
  before = (await rects(mom)).filter((r) => !/list/i.test(r)); await tab(mom, 'open'); await tab(mom, 'people'); await tab(mom, 'sealed'); after = (await rects(mom)).filter((r) => !/list/i.test(r));
  ok(before.join('|') === after.join('|'), 'changing tabs and back moves nothing');
  await act(mom, 'why'); await phoneShots(mom, '6b-why'); await act(mom, 'close');
  await tab(mom, 'public'); await see(mom, 'Federal Reserve', 'public ones load', '#publicList'); await phoneShots(mom, '12-public');
  await dad.page.click('#views [data-tab=public]'); await see(dad, 'Federal Reserve', 'on a laptop too', '#publicList'); await shot(dad, '12-public'); await dad.page.click('#views [data-tab=open]');
  await tab(mom, 'open'); await phoneShots(mom, '3-general'); await tab(mom, 'sealed'); await phoneShots(mom, '4-about-us'); await tab(mom, 'people'); await phoneShots(mom, '5-group');
  await act(mom, 'account'); await phoneShots(mom, '6c-account'); await mom.page.keyboard.press('Escape');
  await tab(mom, 'open'); await openRow(mom, 'Yellowstone').click(); await phoneShots(mom, '6-edit'); await mom.page.keyboard.press('Escape');
  await dad.page.locator('.chip', { hasText: 'Lily' }).click();
  await shot(dad, '3-tabs'); await openRow(dad, 'WWW').click(); await shot(dad, '6-edit'); await dad.page.keyboard.press('Escape');
  for (const n of ['MOMSECRET', 'CROWDSECRET', 'cribbage again']) await noLeak(dad, n, `${n}, dad’s side`);
  await patch(`groups/${code}/members/${DAD}`, { name: LONG }); await patch(`groups/${code}`, { name: LONGGROUP });
  await see(mom, LONGGROUP, 'long group name arrives'); await tab(mom, 'sealed'); await mom.page.locator('.chip', { hasText: LONG }).click(); await phoneShots(mom, '9-long-about-us');
  await tab(mom, 'people'); await phoneShots(mom, '9-long-group'); await mom.page.locator('#peopleList .person', { hasText: LONG }).locator('.btn').click(); await phoneShots(mom, '9-long-remove'); await act(mom, 'close');
  await patch(`groups/${code}/members/${DAD}`, { name: 'Dad' }); await patch(`groups/${code}`, { name: 'Hadley Family' });

  section('lost connections');
  ok(await unsentLeft(dad) === 0 && await unsentLeft(mom) === 0, 'nothing is listed as unsent once it’s sent');
  await dad.cut(true); await addOpen(dad, 'QUEUED-ONCE'); await dad.page.waitForTimeout(400); await dad.page.reload();
  await see(dad, 'QUEUED-ONCE', 'reopening with no signal still shows the group', '#openList');
  await dad.cut(false); await see(mom, 'QUEUED-ONCE', 'a queued one sends after a reload', '#openList', 40000);
  await dad.page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.includes(':unsent:')), null, { timeout: T }).then(() => ok(true, 'settled'), () => ok(false, 'a sent one leaves the unsent list'));
  ok((await list(`groups/${code}/open`)).filter((x) => x.text === 'QUEUED-ONCE').length === 1 && !(await dad.page.inputValue('#openText')), 'exactly once, and not handed back');
  await dad.page.evaluate(([u, c, g]) => localStorage.setItem('nyp:v1:unsent:' + u, JSON.stringify([{ id: 'neverarrived1', code: c, kind: 'sealed', about: g, text: 'LOST-QUEUE' }])), [DAD, code, 'g2']);
  await dad.page.reload();
  await dad.page.waitForFunction(() => document.getElementById('sealedText').value === 'LOST-QUEUE', null, { timeout: T }).then(() => ok(true, 'handed back'), () => ok(false, 'one that never arrived goes back in its box'));
  ok(await dad.page.locator('.chip[aria-pressed=true]').textContent() === 'Emma', 'with its person picked'); await dad.page.fill('#sealedText', '');
  const mine = (await list(`groups/${code}/open`)).find((x) => x.text === 'QUEUED-ONCE').id;
  await openRow(dad, 'QUEUED-ONCE').click(); await dad.cut(true); await dad.page.fill('#sheet textarea', 'TYPED-EDIT'); await dad.page.click('#sheet .btn.main');
  await patch(`groups/${code}/open/${mine}`, { by: 'g1' }); await dad.cut(false);
  await dad.page.waitForFunction(() => document.querySelector('#sheet textarea')?.value === 'TYPED-EDIT', null, { timeout: 40000 }).then(() => ok(true, 'edit back'), () => ok(false, 'a refused edit comes back with the typed words'));
  await dad.page.keyboard.press('Escape');

  section('writing closes');
  await dad.cut(true); await addOpen(dad, 'TOO-LATE'); await dad.page.reload(); await dad.page.waitForTimeout(1500);
  await patch(`groups/${code}`, { lockAt: at(60) });
  await dad.cut(false);
  await dad.page.waitForFunction(() => document.querySelector('#sheet textarea')?.value === 'TOO-LATE', null, { timeout: 40000 }).then(() => ok(true, 'too late'), () => ok(false, 'one refused after closing is shown, not lost'));
  await shot(dad, '6e-not-saved'); await dad.page.keyboard.press('Escape');
  await see(dad, 'Opens Dec 31', 'the header says when it opens');
  ok(!(await dad.page.locator('#openForm').isVisible()) && !(await dad.page.locator('#sealedForm').isVisible()), 'the writing boxes are gone');
  await dad.page.locator('#sealedList button.say', { hasText: 'DADSECRET' }).click(); await toast(dad, 'Sealed until Dec 31.', 'a sealed one can’t be changed');
  await openRow(dad, 'WWW').click(); ok(await dad.page.locator('#sheet textarea').count() === 0, 'general ones can’t be reworded'); await toast(dad, 'Writing closed', 'and it says why');
  await tab(mom, 'sealed'); await phoneShots(mom, '10-closed');
  await noLeak(dad, 'MOMSECRET', 'closed but not opened');

  section('wrong clocks');
  const clocked = async (label, minutes) => {
    const p = await person(label, cr, { viewport: { width: 1440, height: 900 } });
    await p.page.clock.install({ time: Date.now() + minutes * 60000 });
    await p.page.goto(HOME); await screen(p, 'welcome', `${label} opens`); await signIn(p, 'dad@test.dev'); await screen(p, 'group', `${label} gets into the group`);
    await see(p, 'DADSECRET', `${label} sees his own`, '#sealedList');
    return p;
  };
  await patch(`groups/${code}`, { revealAt: at(-20) });
  const fast = await clocked('fast clock', 25), slow = await clocked('slow clock', -60);
  await fast.page.waitForTimeout(500);
  ok(await fast.page.locator('#group').isVisible() && (await fast.page.locator('#sealedList').textContent()).includes('DADSECRET'), 'a fast clock doesn’t throw you out');
  await noLeak(fast, 'MOMSECRET', 'a fast clock opens nothing early');

  section('December 31');
  await patch(`groups/${code}`, { year: 2026, revealAt: at(30) }); // the rules open came-true votes on Jan 1 of the group’s year
  await see(dad, 'MOMSECRET', 'dad sees mom’s', '#sealedList'); await see(dad, 'CROWDSECRET', 'and everyone else’s', '#sealedList');
  await see(mom, 'DADSECRET', 'mom sees dad’s', '#sealedList');
  await see(mom, '2026 · Opened', 'the header says opened');
  await fast.page.clock.fastForward(65000); await see(fast, 'MOMSECRET', 'the fast clock catches up by itself', '#sealedList');
  await slow.page.waitForTimeout(300); ok(!(await slow.page.locator('#sealedList').textContent()).includes('MOMSECRET'), 'the slow clock hasn’t asked yet');
  await slow.page.clock.setSystemTime(Date.now()); await slow.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await see(slow, 'MOMSECRET', 'coming back to the page opens them', '#sealedList');
  await fast.ctx.close(); await slow.ctx.close();
  await mom.page.locator('#sealedList button.say', { hasText: 'MOMSECRET' }).click(); await phoneShots(mom, '11-opened-judge'); await mom.page.locator('#sheet [data-r=yes]').click();
  await see(dad, 'Came true', 'dad sees the verdict', '#sealedList');
  await dad.page.locator('#sealedList button.say', { hasText: 'MOMSECRET' }).click(); await see(dad, '1 yes', 'the count so far shows', '#sheet'); await dad.page.locator('#sheet [data-r=no]').click();
  await gone(mom, 'Came true', 'a tie settles nothing', '#sealedList');
  await dad.page.locator('#sealedList button.say', { hasText: 'MOMSECRET' }).click(); await dad.page.locator('#sheet [data-r=yes]').click(); await see(mom, 'Came true', 'changing a vote settles it', '#sealedList');
  await mom.page.locator('#sealedList button.say', { hasText: 'license' }).click(); await mom.page.locator('#sheet [data-r=no]').click();
  await tab(mom, 'open'); await openRow(mom, 'Utah wins').click(); await mom.page.locator('#sheet [data-r=yes]').click();
  const line = (p, who, text, name) => p.page.waitForFunction(([w, t]) => [...document.querySelectorAll('.person')].some((e) => e.textContent.includes(w) && e.textContent.includes(t)), [who, text], { timeout: T }).then(() => ok(true, name), async () => ok(false, name, await p.page.locator('#peopleList').textContent()));
  await line(dad, 'Mom', '501/2 right', 'mom: 50 points, 1 of 2'); await line(dad, 'Dad', '801/1 right', 'dad: 80 points for a 20% call');
  await see(dad, 'Boldest right call', 'the recap shows', '#peopleList'); await see(dad, 'Knows the family best', 'with who knows the family', '#peopleList');
  await tab(mom, 'people');
  await phoneShots(mom, '11-opened-group'); await tab(mom, 'sealed'); await phoneShots(mom, '11-opened-about-us'); await tab(mom, 'open'); await phoneShots(mom, '11-opened-general');
  await shot(dad, '11-opened');

  section('nothing else was touched');
  for (const p of [mom, dad, kid]) {
    // Firebase sign-in preloads Google's script on phones. It's refused here, which WebKit logs.
    // www.google.com is Firestore's own "is there internet?" check after a lost connection.
    const outside = [...new Set(p.log.refused)].filter((h) => !['apis.google.com', 'www.google.com'].includes(h));
    ok(!outside.length, `${p.label}: no calls outside the emulator`, outside.join(', '));
    // a refused sign-in is a 400 the browser always logs
    const real = p.errors.filter((e) => !/status of 400|Failure when receiving data from the peer|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_TUNNEL_CONNECTION_FAILED|Could not reach Cloud Firestore/.test(e));
    ok(!real.length, `${p.label}: no console errors`, [...new Set(real)].join('\n      ').slice(0, 1500));
  }
  console.log('hosts:', [...new Set([mom, dad, kid].flatMap((p) => [...p.log.hosts]))].join(', '));
} catch (e) {
  ok(false, 'the run stopped early', e.stack.split('\n').filter((l) => !/node_modules/.test(l)).slice(0, 12).join('\n      '));
  for (const p of [mom, dad, kid]) { console.log(p.label, p.errors.slice(0, 6), p.page.isClosed() ? '' : (await p.page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 600)); await p.page.screenshot({ path: `${SHOTS}/stopped-${p.label}.png` }).catch(() => {}); }
}
await Promise.all([wk.close(), cr.close()]);
console.log(`${passed} passed, ${failures.length} failed, ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failures.length ? 1 : 0);
