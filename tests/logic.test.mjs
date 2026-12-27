// node tests/logic.test.mjs
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';
const DEC26 = new Date(2026, 11, 26, 16).getTime();
assert.equal(L.yearFor(DEC26), 2027);
assert.equal(L.yearFor(new Date(2027, 0, 2).getTime()), 2027);
const lock = L.lockFor(DEC26, 2027), open = L.revealFor(2027);
assert.equal(L.lastDayLabel(lock), 'Jan 7');
assert.equal(L.dayLabel(open), 'Dec 31');
assert.equal(L.lockFor(Date.UTC(2027, 2, 1), 2027), Date.UTC(2027, 2, 8), 'late group still gets a week');
assert.ok(L.lockFor(Date.UTC(2027, 11, 30), 2027) <= open, 'never closes after it opens');
const g = { lockAt: lock, revealAt: open };
assert.deepEqual([lock - 1, lock, open - 1, open].map((t) => L.phase(g, t)), ['writing', 'closed', 'closed', 'opened']);
for (let i = 0; i < 200; i++) assert.equal(L.cleanCode(L.newCode()).length, 6);
assert.equal(L.cleanCode(' abc 234 '), 'ABC234');
assert.equal(L.cleanCode('https://x.io/a/?join=abc234'), 'ABC234');
assert.equal(L.cleanCode('ABC'), '');
assert.equal(L.esc(`<b>&'"`), '&lt;b&gt;&amp;&#39;&quot;');
const m = [{ uid: 'a' }, { uid: 'b' }];
const ps = [{ id: '1', by: 'a', about: 'b', createdAt: 1, result: 'yes' }, { id: '2', by: 'b', about: 'a', createdAt: 2, result: '' }, { id: '3', by: 'a', about: 'b', createdAt: 3, result: 'no' }];
assert.deepEqual(L.groupByAbout(ps, m).map((x) => [x.uid, x.items.map((p) => p.id)]), [['a', ['2']], ['b', ['3', '1']]]);

/* categories and pasted lists */
const cat = (t) => L.guessCat(t);
assert.equal(cat('The Chiefs win the Super Bowl'), 'sports');
assert.equal(cat('He said the paint will dry'), 'other', '"ai" inside words is not Tech');
assert.equal(cat('Mom gets a dog'), 'family');
const pasted = L.parseList(`My 2027 predictions

WORLD
• A war ends, with a treaty
• It rains

AI AND TECH
• A robot folds laundry for under $20K
CULTURE AND FAMILY
• The top artist is new
• Sam starts high school
`);
assert.deepEqual(pasted.map((x) => x.cat), ['world', 'world', 'tech', 'fun', 'family']);
assert.equal(pasted[2].text, 'A robot folds laundry for under $20K');
assert.deepEqual(L.parseList('Dad runs a 5K\nBitcoin hits 1M').map((x) => x.text), ['Dad runs a 5K', 'Bitcoin hits 1M'], 'no bullets: every line counts');
assert.deepEqual(L.parseList('1. One\n2) Two\n- Three\n2027 is hot').map((x) => x.text), ['One', 'Two', 'Three']);
assert.deepEqual(L.parseList(' \n'), []);

/* votes, points, recap */
const V = (pred, by, truth, agree = '') => ({ pred, by, truth, agree });
const votes = [V('1', 'a', 'yes'), V('1', 'b', 'yes', 'no'), V('1', 'c', 'no'), V('2', 'a', 'yes'), V('2', 'b', 'no'), V('3', 'a', 'no')];
assert.deepEqual(['1', '2', '3', '4'].map((id) => L.outcome(votes, id)), ['yes', '', 'no', '']);
assert.deepEqual(L.tally(votes, '1', 'agree'), { yes: 0, no: 1 });
const P = (id, by, more) => ({ id, by, text: 't' + id, createdAt: +id, ...more });
const rate = (id, pct, text = 't' + id) => ({ id, pct, text, tip: '' });
const preds = [P('1', 'a', { cat: 'tech' }), P('2', 'b'), P('3', 'a', { cat: 'family' })];
assert.deepEqual(L.standings(preds, votes, [rate('1', 10), rate('3', 80)]).get('a'), { right: 1, judged: 2, points: 90 });
assert.equal(L.standings(preds, votes, [rate('1', 10, 'old words')]).get('a').points, 50, 'an edited prediction loses its rating');
const rc = L.recap(preds, [P('9', 'b', { about: 'a' })], [...votes, V('9', 'a', 'yes')], [rate('1', 10), rate('3', 80)]);
assert.deepEqual([rc.bold.id, rc.miss.id, rc.knows], ['1', '3', { who: ['b'], count: 1 }]);
assert.deepEqual(L.recap([], [], [], []), { bold: undefined, miss: undefined, knows: null });
const o = { nameOf: (u) => (u === 'b' ? 'You' : 'Al'), ratings: [rate('2', 5), rate('1', 40)] };
const ids = (how) => L.arrange(preds, how, o).map((g) => [g.head, g.items.map((p) => p.id).join('')]);
assert.deepEqual(ids('newest'), [['', '321']]);
assert.deepEqual(ids('person'), [['You', '2'], ['Al', '31']]);
assert.deepEqual(ids('category'), [['Family', '3'], ['Tech', '1'], ['Other', '2']]);
assert.deepEqual(ids('boldest'), [['', '213']]);
assert.ok(L.vague('Gas gets more expensive') && L.vague('The economy improves'));
assert.ok(!L.vague('Gas hits $5, more than now') && !L.vague('Mom moves to Provo'));
const yr = { year: 2027, lockAt: lock, revealAt: open }, JAN1 = Date.UTC(2027, 0, 1, 7);
assert.deepEqual([L.truthOpen(yr, JAN1 - 1, 'open'), L.truthOpen(yr, JAN1, 'open'), L.truthOpen(yr, open - 1, 'sealed'), L.truthOpen(yr, open, 'sealed')], [false, true, false, true]);
assert.deepEqual([L.agreeOpen(yr, lock + 7 * 864e5 - 1), L.agreeOpen(yr, lock + 7 * 864e5)], [true, false]);
// the public file: every entry complete and sourced
const { readFileSync } = await import('node:fs');
const pub = JSON.parse(readFileSync(new URL('../data/public-2027.json', import.meta.url), 'utf8'));
for (const p of pub) {
  assert.ok(p.who && p.role && p.source && p.check && p.text.length <= 160 && p.cat in L.CATS && ['', 'yes', 'no'].includes(p.result), p.who);
  assert.match(p.url, /^https:\/\//); assert.match(p.said, /^20\d\d-\d\d(-\d\d)?$/);
}
assert.equal(new Set(pub.map((p) => p.text)).size, pub.length);
console.log('logic ok');
