// Pure logic: no DOM, no Firebase. Tested by tests/logic.test.mjs.
const TZ = 'America/Denver'; // dates are fixed Utah midnights (07:00 UTC in winter), shown the same to everyone
const DAY = 86400000, HOUR = 3600000;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// From October on, a new group is for the coming year.
export function yearFor(now) {
  const d = new Date(now);
  return d.getFullYear() + (d.getMonth() >= 9 ? 1 : 0);
}
export const revealFor = (year) => Date.UTC(year, 11, 31, 7);
const utahHour = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
// Writing closes at the end of Jan 7; a group started later gets a week, to the end of that day in Utah.
export function lockFor(now, year) {
  let end = Math.ceil((now + 7 * DAY) / HOUR) * HOUR;
  while (+utahHour.format(end) !== 0) end += HOUR;
  return Math.min(Math.max(Date.UTC(year, 0, 8, 7), end), revealFor(year));
}
export const dayLabel = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }).format(ms);
export const lastDayLabel = (lockMs) => dayLabel(lockMs - 1);
export function daysLeft(now, ms) { return Math.max(0, Math.ceil((ms - now) / DAY)); }

// No 0/O/1/I so a code read out loud can't be mistyped.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newCode(rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) {
  return Array.from({ length: 6 }, () => ALPHABET[Math.floor(rand() * ALPHABET.length)]).join('');
}
// Accepts a typed code or a whole pasted invite link.
export function cleanCode(raw) {
  const s = String(raw ?? '');
  const m = s.match(/[?&]join=([A-Za-z0-9]+)/);
  const code = (m ? m[1] : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z2-9]{6}$/.test(code) ? code : '';
}

export const cleanText = (raw, max) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function phase(group, now) {
  if (now >= group.revealAt) return 'opened';
  return now >= group.lockAt ? 'closed' : 'writing';
}

export const newestFirst = (list) => [...list].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));

// [{uid, items}] in member order; people with nothing are left out.
export function groupByAbout(list, members) {
  const order = new Map(members.map((m, i) => [m.uid, i]));
  const by = new Map();
  for (const p of newestFirst(list)) by.set(p.about, [...(by.get(p.about) || []), p]);
  return [...by].map(([uid, items]) => ({ uid, items }))
    .sort((a, b) => (order.get(a.uid) ?? 999) - (order.get(b.uid) ?? 999));
}

/* ---- categories ---- */
export const CATS = { family: 'Family', sports: 'Sports', world: 'World', politics: 'Politics', tech: 'Tech', money: 'Money', climate: 'Climate', fun: 'Culture', other: 'Other' };
export const catOf = (p) => (p.cat in CATS ? p.cat : 'other');
// Most hits wins; a tie goes to the earlier line. Whole words only ("AI" is not in "said").
const WORDS = {
  sports: 'sports?|nfl|nba|mlb|nhl|super bowl|world series|world cup|playoffs?|championship|touchdowns?|olympics?|quarterback|football|basketball|baseball|soccer|hockey|golf|tennis|ufc|coach|lakers|jazz|chiefs|byu|uvu|utes|march madness',
  climate: 'climate|hottest|warming|solar|arctic|ecosystems?|amazon rainforest|carbon|emissions|fossil fuels?|hurricanes?|wildfires?|earthquakes?|drought|snow\\w*|temperatures?',
  politics: 'politics|president\\w*|election|elected|senate|senator|congress|democrats?|democratic|republicans?|trump|vance|governor|mayor|polls?|impeach\\w*|supreme court|vote[sd]?|federal|states',
  tech: 'tech|technology|ai|a\\.i\\.|openai|chatgpt|claude|robot\\w*|apple|iphone|google|siri|tesla|spacex|llms?|chips?|software|video games?|hack\\w*|cyberattack|data centers?|self-driving',
  world: 'world|war|wars|invasion|invades?|military|nato|eu|ukraine|russia\\w*|china|taiwan|iran|israel|gaza|cuba|saudi|korea|treaty|ceasefire|europe\\w*',
  money: 'money|economy|economic|stocks?|s&p|dow|bitcoin|crypto|inflation|recession|unemployment|interest rates?|house prices|gas prices|salary|raise|mortgage',
  fun: 'culture|entertainment|movies?|films?|oscars?|grammys?|albums?|songs?|artist|singer|taylor swift|celebrit\\w*|tv|netflix|disney|box office|concert',
  family: 'family|mom|dad|grandma|grandpa|brother|sister|cousins?|aunt|uncle|baby|pregnant|engaged|married|wedding|graduates?|high school|college|moves? out|dog|cat|we|our|i|my',
};
const RE = Object.entries(WORDS).map(([k, w]) => [k, new RegExp(`(?<![\\w])(?:${w})(?![\\w])`, 'gi')]);
export function guessCat(text) {
  let best = 'other', most = 0;
  for (const [k, re] of RE) { const n = (String(text).match(re) || []).length; if (n > most) { most = n; best = k; } }
  return best;
}

/* ---- a pasted list: one prediction per line, headings set the category ---- */
const BULLET = /^\s*(?:[•●◦▪*–—-]|\d{1,3}[.)])\s+/;
export function parseList(raw) {
  const lines = String(raw ?? '').split(/\r?\n/).filter((l) => l.trim());
  const bulleted = lines.some((l) => BULLET.test(l));
  let head = '';
  const out = [];
  for (const line of lines) {
    const text = cleanText(line.replace(BULLET, ''), 500), isBullet = BULLET.test(line);
    const caps = text.length <= 40 && /[A-Z]{2}/.test(text) && text === text.toUpperCase() && !/\d/.test(text);
    // In a bulleted list any plain short line is a heading; otherwise only ALL CAPS or "Sports:" is.
    if (!isBullet && (caps || /:$/.test(text) || (bulleted && text.length <= 40))) { head = text; continue; }
    if (!text) continue;
    const named = guessCat(head), own = guessCat(text);
    // "CULTURE AND FAMILY" names two: let the line choose between them.
    const two = RE.filter(([, re]) => head.match(re)).map(([k]) => k);
    out.push({ text, cat: two.length > 1 ? (two.includes(own) ? own : two[0]) : named !== 'other' ? named : own });
  }
  return out;
}

/* ---- votes, points, recap ---- */
// A vote is about the words it was cast on: one older than the prediction's last edit doesn't count.
// The rules stamp updatedAt on every edit, a category change included, so the stamp alone can't tell a rewrite.
// Two things keep good votes: a rating of the same words proves they stood since it was made, and edits from
// before this check went live drop nothing.
export const EDITS_COUNT_FROM = Date.UTC(2026, 11, 31, 12);
export function liveVotes(votes, preds, ratings) {
  const since = new Map(preds.map((p) => {
    const edited = p.updatedAt >= EDITS_COUNT_FROM ? p.updatedAt : 0;
    return [p.id, Math.min(edited, ratingOf(ratings, p)?.updatedAt || edited)];
  }));
  return votes.filter((v) => !v.updatedAt || v.updatedAt >= (since.get(v.pred) || 0)); // no stamp: still being sent
}
export function tally(votes, id, field) {
  const v = votes.filter((x) => x.pred === id && x[field]);
  return { yes: v.filter((x) => x[field] === 'yes').length, no: v.filter((x) => x[field] === 'no').length };
}
// The group decides: more Yes than No. A tie isn't settled.
export function outcome(votes, id) {
  const t = tally(votes, id, 'truth');
  return t.yes > t.no ? 'yes' : t.no > t.yes ? 'no' : '';
}
// A rating only counts for the exact words Claude read, so an edit after it drops it.
export const ratingOf = (ratings, p) => { const r = ratings.find((x) => x.id === p.id); return r && r.text === p.text ? r : null; };
// A 10% long shot that comes true is worth 90. Unrated ones count as 50/50.
export const points = (r, result) => (result === 'yes' ? 100 - (r ? r.pct : 50) : 0);

export function standings(preds, votes, ratings) {
  const by = new Map();
  for (const p of preds) {
    const s = by.get(p.by) || { right: 0, judged: 0, points: 0 }, res = outcome(votes, p.id);
    if (res) { s.judged++; if (res === 'yes') s.right++; s.points += points(ratingOf(ratings, p), res); }
    by.set(p.by, s);
  }
  return by;
}
export function recap(open, sealed, votes, ratings) {
  const rated = [...open, ...sealed].map((p) => ({ p, r: ratingOf(ratings, p), res: outcome(votes, p.id) })).filter((x) => x.r && x.res);
  const bold = rated.filter((x) => x.res === 'yes').sort((a, b) => a.r.pct - b.r.pct)[0];
  const miss = rated.filter((x) => x.res === 'no').sort((a, b) => b.r.pct - a.r.pct)[0];
  const n = new Map();
  for (const p of sealed) if (outcome(votes, p.id) === 'yes') n.set(p.by, (n.get(p.by) || 0) + 1);
  const top = Math.max(0, ...n.values());
  return { bold: bold && { ...bold.p, pct: bold.r.pct }, miss: miss && { ...miss.p, pct: miss.r.pct }, knows: top ? { who: [...n].filter(([, c]) => c === top).map(([u]) => u), count: top } : null };
}

/* ---- sorting the general list: [{head, items}] ---- */
export function arrange(list, how, { nameOf, ratings }) {
  const all = newestFirst(list);
  const bucket = (key, order) => {
    const m = new Map();
    for (const p of all) m.set(key(p), [...(m.get(key(p)) || []), p]);
    return [...m].sort(order).map(([head, items]) => ({ head, items }));
  };
  if (how === 'person') return bucket((p) => nameOf(p.by), ([a], [b]) => (b === 'You') - (a === 'You') || a.localeCompare(b));
  const cats = Object.values(CATS);
  if (how === 'category') return bucket((p) => CATS[catOf(p)], ([a], [b]) => cats.indexOf(a) - cats.indexOf(b));
  if (how === 'boldest') {
    const pct = new Map(all.map((p) => [p.id, ratingOf(ratings, p)?.pct ?? 101]));
    return [{ head: '', items: all.sort((a, b) => pct.get(a.id) - pct.get(b.id)) }];
  }
  return [{ head: '', items: all }];
}

/* ---- starters: tapping one puts it in the box to finish ---- */
export const STARTERS = {
  open: ['The Super Bowl winner will be ', 'The biggest news story will be ', 'The top movie of the year will be ', 'Gas will cost ', 'The first person in the family to move will be ',
    'Our family will take a trip to ', 'The next new pet will be ', 'The S&P 500 will end the year up ', 'AI will be able to ', 'Everyone will be talking about '],
  sealed: ['Will be living in ', 'Will start working at ', 'Will finally ', 'Will quit ', 'Will buy ', 'Will get really into ', 'Will be dating ', 'Will travel to ', 'Will break ', 'By December, will be able to '],
};

/* ---- Claude, and when votes are open (firestore.rules has the same dates) ---- */
export const RATER = '86qpzT7UptUxVbZ7WaLRtuabRti2';
export const agreeOpen = (g, now) => now < g.lockAt + 7 * DAY;
export const truthOpen = (g, now, kind) => (kind === 'sealed' ? now >= g.revealAt : now >= Date.UTC(g.year, 0, 1, 7));
// The next moment one of these (or writing, or the sealed ones) opens or closes; Infinity after the last.
export const nextChangeAt = (g, now) => Math.min(...[Date.UTC(g.year, 0, 1, 7), g.lockAt, g.lockAt + 7 * DAY, g.revealAt].filter((t) => t > now));
// "Gas gets more expensive": more by how much? Any number settles it.
const FUZZY = /(?<![\w])(?:more|less|better|worse|bigger|smaller|higher|lower|closer|improves?|increases?|decreases?|a lot|lots|huge|crazy|popular|good|great|bad|amazing|interesting|happier|healthier|changes?)(?![\w])/i;
export const vague = (text) => !/\d/.test(text) && FUZZY.test(text);
