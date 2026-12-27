// node tests/build.test.mjs: every ?v= is the current BUILD, and no inner import is missing one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const build = read('js/version.js').match(/BUILD = '([^']+)'/)[1];
const app = read('js/app.js'), html = read('index.html');
for (const [f, t] of [['js/app.js', app], ['js/store.js', read('js/store.js')], ['js/logic.js', read('js/logic.js')]]) {
  for (const [, url] of t.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) assert.ok(url.endsWith('.js?v=' + build), `${f} imports ${url}, expected ?v=${build}`);
}
for (const f of ['css/app.css', 'js/app.js']) assert.ok(html.includes(`"${f}?v=${build}"`), `index.html: ${f} needs ?v=${build}`);
assert.deepEqual([...new Set([...(html + app + read('js/store.js')).matchAll(/\?v=([\w.-]+)/g)].map((m) => m[1]))], [build]);
assert.ok(app.includes("fetch('js/version.js', { cache: 'no-store' })"), 'the new-build check must ask for the plain file');
console.log('build ok');
