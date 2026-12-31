// Votes, edits and midnight on the page itself, headless: node tests/votes.mjs
// js/store.js is swapped for a stand-in that keeps everything in the page, so nothing reaches Firebase.
// ROOT=<another checkout> runs it on that code; ENGINE=webkit|chromium runs one of the two.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { webkit, chromium } = createRequire('C:/Users/timha/.claude/tools/node_modules/')('playwright');
const ROOT = path.resolve(process.env.ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const SHOTS = process.env.SHOTS || 'C:/Users/timha/AppData/Local/Temp/claude/wt/nyp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
let passed = 0, failed = 0;
const ok = (c, name, detail = '') => { if (c) passed++; else { failed++; console.log(`FAIL  ${name} ${detail}`); } };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const site = http.createServer((q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0]), f = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'text/plain', 'cache-control': 'no-store' }); r.end(fs.readFileSync(f));
});
await new Promise((r) => { site.listen(0, r); });

const utah = (month, d, h = 0, m = 0, s = 0) => Date.UTC(month === 12 ? 2026 : 2027, month - 1, d, h + 7, m, s);
const pred = (id, by, text, edited, cat = 'other') => ({ id, by, text, cat, result: '', createdAt: utah(12, 30), updatedAt: edited });
const vote = (p, by, agree, truth, at) => ({ id: `${p}_${by}`, pred: p, by, agree, truth, updatedAt: at });
// The dates of a real 2027 group.
const GROUP = { code: 'AAAAAA', name: 'Test Family', year: 2027, owner: 'mom', lockAt: utah(1, 8), revealAt: Date.UTC(2027, 11, 31, 7) };
const STORE = `
const W = window.world, calls = window.calls = [];
let on;
window.emit = (part) => on(part, part === 'group' ? W.group : [...W[part]]);
const member = (uid, name) => ({ uid, name, sealed: 0, removed: false, joinedAt: 1 });
W.members = [member('me', 'Casey'), member('mom', 'Mom'), member('kid', 'Kid')]; W.sealed = [];
export const onUser = (f) => { setTimeout(f, 20, { uid: 'me', displayName: 'Casey', email: 'c@example.com' }); };
export const watchMyGroups = (u, f) => { setTimeout(f, 20, ['AAAAAA']); return () => {}; };
export const watchGroup = (u, c, f) => { on = f; setTimeout(() => { for (const p of ['group', 'members', 'open', 'sealed', ...(W.slowVotes ? [] : ['votes']), 'ratings']) window.emit(p); }, 20); return { stop() {}, recheck() {} }; };
export const vote = async (uid, code, pred, agree, truth) => { calls.push({ what: 'vote', pred, agree, truth }); W.votes = [...W.votes.filter((v) => v.id !== pred + '_' + uid), { id: pred + '_' + uid, pred, by: uid, agree, truth, updatedAt: Date.now() }]; if (!W.slowVotes) window.emit('votes'); };
export const change = async (code, kind, id, fields) => { calls.push({ what: 'change', id, ...fields }); W[kind] = W[kind].map((p) => (p.id === id ? { ...p, ...fields, updatedAt: Date.now() } : p)); window.emit(kind); };
export const allSent = async () => true, signOut = async () => {}, canWrite = async () => true, arrived = async () => true;`;

const people = [['phone', webkit, 'webkit', { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }], ['laptop', chromium, 'chromium', { viewport: { width: 1440, height: 900 } }]];
try {
  for (const [who, engine, name, opts] of people) {
    if (process.env.ENGINE && process.env.ENGINE !== name) continue;
    const browser = await engine.launch();
    try {
      const open = async (time, world) => {
        const ctx = await browser.newContext(opts); ctx.setDefaultTimeout(5000);
        await ctx.route(/\/js\/store\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: STORE }));
        await ctx.route(/gstatic\.com|googleapis\.com|apis\.google/, (r) => r.abort());
        await ctx.addInitScript((w) => { window.world = w; }, { group: GROUP, votes: [], ratings: [], ...world });
        const page = await ctx.newPage(), errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.clock.install({ time }); await page.goto(`http://localhost:${site.address().port}/`);
        await page.locator('#openList .row').first().waitFor();
        const row = (text) => page.locator('#openList .row', { hasText: text });
        return {
          page, row, came: async (text) => /Came true/.test(await row(text).textContent()),
          calls: () => page.evaluate(() => window.calls), tap: (sel) => page.locator(sel).click(),
          done: async () => {
            ok(!errors.length, `${who}: no page errors`, errors.join(' | '));
            ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${who}: nothing runs off the side`);
            await ctx.close();
          },
        };
      };
      const two = (id, at) => ['mom', 'kid'].map((by) => vote(id, by, 'yes', 'yes', at));

      { // a rewrite drops the votes cast before it
        const p = await open(utah(1, 3, 12), {
          open: [pred('a', 'mom', 'Rewritten since', utah(1, 3, 10)), pred('b', 'mom', 'Left alone', utah(12, 30)), pred('c', 'me', 'Mine for now', utah(12, 30)), pred('d', 'me', 'Mine to judge', utah(12, 30))],
          votes: [vote('a', 'me', 'yes', '', utah(1, 2)), vote('a', 'kid', 'yes', 'yes', utah(1, 2)), ...two('b', utah(1, 2)), ...two('c', utah(1, 2)), vote('d', 'me', '', 'yes', utah(1, 2))],
        });
        ok(!await p.came('Rewritten since'), `${who}: votes from before a rewrite don't settle it`);
        ok(await p.came('Left alone'), `${who}: votes on words that stood still count`);
        ok(await p.row('Rewritten since').locator('[data-v=yes]').getAttribute('aria-pressed') === 'false', `${who}: your Agree on the old words is off`);
        await p.row('Rewritten since').locator('[data-v=yes]').click();
        ok((await p.calls()).at(-1)?.agree === 'yes', `${who}: one tap agrees with the new words`, JSON.stringify(await p.calls()));
        await p.page.screenshot({ path: `${SHOTS}/votes-${who}.png` });
        const before = (await p.calls()).length;
        await p.row('Mine for now').locator('.say').click(); await p.tap('#sheet .btn.main');
        ok((await p.calls()).length === before && await p.came('Mine for now'), `${who}: Save with nothing changed sends nothing`);
        await p.row('Mine for now').locator('.say').click(); await p.page.fill('#sheet textarea', 'Mine, rewritten'); await p.tap('#sheet .btn.main');
        ok(!await p.came('Mine, rewritten'), `${who}: rewriting yours takes its votes away`);
        await p.row('Mine to judge').locator('.say').click(); await p.page.fill('#sheet textarea', 'Judged anew'); await p.tap('#sheet [data-r=yes]');
        ok((await p.calls()).at(-1)?.truth === 'yes' && await p.came('Judged anew'), `${who}: new words and Yes in one go is a Yes`, JSON.stringify((await p.calls()).slice(-2)));
        await p.done();
      }
      { // the votes are slower than the list
        const p = await open(utah(1, 3, 12), { slowVotes: true, open: [pred('a', 'mom', 'Slow one', utah(12, 30))], votes: [vote('a', 'me', 'yes', '', utah(1, 2))] });
        await p.row('Slow one').locator('[data-v=no]').click({ force: true });
        ok((await p.calls()).length === 0, `${who}: No way before the votes arrive sends nothing`, JSON.stringify(await p.calls()));
        await p.row('Slow one').locator('.say').click(); await p.page.locator('#sheet [data-r=yes]').click({ force: true });
        ok((await p.calls()).length === 0, `${who}: Yes before the votes arrive sends nothing`, JSON.stringify(await p.calls()));
        if (await p.page.locator('#sheet [data-r=yes]').count()) {
          await p.page.evaluate(() => { window.world.slowVotes = false; window.emit('votes'); });
          await p.page.screenshot({ path: `${SHOTS}/judge-${who}.png` });
          await p.tap('#sheet [data-r=yes]');
          const last = (await p.calls()).at(-1);
          ok(last?.agree === 'yes' && last?.truth === 'yes', `${who}: then Yes works and keeps your Agree`, JSON.stringify(last));
          ok(await p.came('Slow one'), `${who}: and it shows`);
        }
        await p.done();
      }
      { // a category picked in the same sheet as Yes
        const p = await open(utah(1, 3, 12), { open: [pred('a', 'me', 'Wrong shelf', utah(12, 30))], votes: [] });
        await p.row('Wrong shelf').locator('.say').click(); await p.page.selectOption('#sheet [name=cat]', 'sports'); await p.tap('#sheet [data-r=yes]');
        ok(/Sports/.test(await p.row('Wrong shelf').textContent()), `${who}: the new category is saved with the Yes`, JSON.stringify(await p.calls()));
        ok(await p.came('Wrong shelf'), `${who}: and the Yes counts`);
        await p.done();
      }
      { // left open over midnight
        const p = await open(utah(12, 31, 23, 59, 30), { open: [pred('a', 'mom', 'Before midnight', utah(12, 30))] });
        ok(await p.row('Before midnight').locator('button.say').count() === 0, `${who}: no came-true vote in the old year`);
        await p.page.clock.fastForward(60e3);
        ok(await p.row('Before midnight').locator('button.say').count() === 1, `${who}: New Year opens the came-true votes by itself`);
        await p.done();
        const q = await open(utah(1, 7, 23, 59, 30), { open: [pred('a', 'mom', 'Last minute', utah(12, 30))] });
        ok(await q.page.locator('#openForm').isVisible(), `${who}: still writing on Jan 7`);
        await q.page.fill('#openText', 'half a sen');
        await q.page.clock.fastForward(60e3);
        ok(await q.page.locator('#openForm').isHidden(), `${who}: the writing box goes at the end of Jan 7 by itself`);
        await q.page.screenshot({ path: `${SHOTS}/closed-${who}.png` });
        await q.done();
      }
    } finally { await browser.close(); }
  }
} catch (e) { failed++; console.log('STOPPED', e.stack.slice(0, 900)); }
site.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
