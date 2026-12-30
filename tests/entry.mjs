// The first minute of a new person, headless: node tests/entry.mjs
// Back, a closed Google window, Google's files not loading. js/store.js is swapped for a stand-in, so nothing reaches Firebase.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { webkit, chromium } = createRequire('C:/Users/timha/.claude/tools/node_modules/')('playwright');
const ROOT = process.env.ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SHOTS || 'C:/Users/timha/AppData/Local/Temp/claude/wt/nyp-shots';
fs.mkdirSync(SHOTS, { recursive: true });
let passed = 0, failed = 0;
const ok = (c, name, detail = '') => { if (c) passed++; else { failed++; console.log(`FAIL  ${name} ${detail}`); } };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const site = http.createServer((q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/before') { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<h1>before</h1>'); return; }
  const f = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!f.startsWith(path.resolve(ROOT)) || !fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'text/plain', 'cache-control': 'no-store' }); r.end(fs.readFileSync(f));
});
await new Promise((r) => { site.listen(0, r); });
const URL0 = `http://localhost:${site.address().port}`;

// A person with two groups. google() waits like Firebase does when the window was closed.
const STORE = `
const g = (code, name) => ({ code, name, year: 2027, owner: 'me', lockAt: Date.now() + 5 * 864e5, revealAt: Date.now() + 300 * 864e5 });
const G = { AAAAAA: g('AAAAAA', 'Test Family'), BBBBBB: g('BBBBBB', 'Test Cousins') };
let cb; window.googleCalls = 0;
export const onUser = (f) => { cb = f; setTimeout(f, 50, window.startUser || null); };
export const google = () => { window.googleCalls++; return new Promise((r, no) => setTimeout(no, 8800, Object.assign(new Error('x'), { code: 'auth/popup-closed-by-user' }))); };
export const watchMyGroups = (u, f) => { setTimeout(f, 50, ['AAAAAA', 'BBBBBB']); return () => {}; };
export const watchGroup = (u, c, on) => { setTimeout(() => { on('group', G[c]); on('members', [{ uid: 'me', name: 'Casey', sealed: 0, removed: false, joinedAt: 1 }, { uid: 'mom', name: 'Mom', sealed: 0, removed: false, joinedAt: 2 }]); on('open', []); on('sealed', []); on('votes', []); on('ratings', []); }, 50); return { stop() {}, recheck() {} }; };
export const allSent = async () => true, signOut = async () => {}, canWrite = async () => true, arrived = async () => true;`;
const people = [['phone', await webkit.launch(), { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }], ['laptop', await chromium.launch(), { viewport: { width: 1440, height: 900 } }]];
try {
  for (const [who, browser, opts] of people) {
    const open = async (user, sdk = 'fake') => {
      const ctx = await browser.newContext(opts); ctx.setDefaultTimeout(5000);
      if (sdk === 'fake') await ctx.route(/\/js\/store\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: STORE }));
      await ctx.route(/gstatic\.com|googleapis\.com|apis\.google/, (r) => (sdk === 'hang' ? undefined : r.abort()));
      if (user) await ctx.addInitScript(() => { window.startUser = { uid: 'me', displayName: 'Casey', email: 'c@example.com' }; });
      const page = await ctx.newPage();
      await page.goto(URL0 + '/before'); await page.goto(URL0 + '/');
      return { page, ctx };
    };
    const back = async (page) => { await page.evaluate(() => setTimeout(() => history.back(), 0)); await page.waitForTimeout(350); };
    const here = (page) => !page.url().endsWith('/before');
    const vis = (page, sel) => page.locator(sel).first().isVisible();

    { // signed out
      const { page, ctx } = await open(null);
      await page.locator('#welcome').waitFor();
      await page.click('#welcome [data-act=guest]'); await page.locator('#publicList h3').first().waitFor(); await back(page);
      ok(here(page) && await vis(page, '#welcome'), `${who}: Back from the public list returns to the first screen`, page.url());
      if (here(page)) {
        await page.click('#welcome [data-act=email]'); await page.click('#sheet [data-act=emailCreate]'); await back(page);
        ok(here(page) && !await vis(page, '#backdrop') && await vis(page, '#welcome'), `${who}: Back closes the sign-in panel`, page.url());
        await page.click('#welcome [data-act=email]'); await page.keyboard.press('Escape'); await page.click('#welcome [data-act=guest]'); await page.click('[data-act=guestBack]');
        await back(page); ok(!here(page), `${who}: with nothing open, one Back leaves`, page.url());
      }
      await ctx.close();
    }
    { // signed in
      const { page, ctx } = await open(true);
      await page.locator('#group').waitFor(); await page.click('#meBtn'); await back(page);
      ok(here(page) && !await vis(page, '#backdrop') && await vis(page, '#group'), `${who}: Back closes Account`, page.url());
      if (here(page)) {
        await page.click('#groupBtn'); await page.click('#sheet [data-act=another]'); await page.locator('#start').waitFor(); await back(page);
        ok(here(page) && await vis(page, '#group'), `${who}: Back from "Join or start another" returns to the group`, page.url());
        await page.click('#meBtn'); await page.reload(); await page.locator('#group').waitFor(); await back(page);
        ok(!here(page), `${who}: after a reload with a panel open, one Back leaves`, page.url());
      }
      await ctx.close();
    }
    { // the Google window is closed without signing in
      const { page, ctx } = await open(null);
      const b = page.locator('#welcome [data-act=google]'); await b.click();
      await page.waitForTimeout(100); ok(await b.isDisabled(), `${who}: the Google button waits while its window is open`);
      await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(300);
      ok(await b.isEnabled(), `${who}: the Google button works again when you come back`);
      if (await b.isEnabled()) { await b.click(); ok(await page.evaluate(() => window.googleCalls) === 2, `${who}: and a second tap opens it again`); }
      await ctx.close();
    }
    for (const how of ['refused', 'hang']) { // Google's files don't load
      const { page, ctx } = await open(null, how);
      const got = await page.locator('#loading', { hasText: 'Couldn’t load. Check your connection.' }).waitFor({ timeout: how === 'hang' ? 15000 : 5000 }).then(() => true, () => false);
      ok(got, `${who}: files ${how}: it says so`);
      if (got) {
        await page.screenshot({ path: `${SHOTS}/no-connection-${who}.png` });
        await page.click('#loading [data-act=guest]'); await page.locator('#publicList h3').first().waitFor();
        ok(await vis(page, '#guest'), `${who}: files ${how}: the public list still opens`);
        await back(page); ok(here(page) && await vis(page, '#loading [data-act=reload]'), `${who}: files ${how}: Back returns to Try again`, page.url());
      }
      await ctx.close();
    }
  }
} catch (e) { failed++; console.log('STOPPED', e.stack.slice(0, 900)); }
for (const [, b] of people) await b.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
