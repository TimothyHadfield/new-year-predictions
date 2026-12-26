// Pure logic: no DOM, no Firebase. Tested by tests/logic.test.mjs.
const TZ = 'America/Denver'; // dates are fixed Utah midnights (07:00 UTC in winter), shown the same to everyone
const DAY = 86400000;

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// From October on, a new group is for the coming year.
export function yearFor(now) {
  const d = new Date(now);
  return d.getFullYear() + (d.getMonth() >= 9 ? 1 : 0);
}
export const revealFor = (year) => Date.UTC(year, 11, 31, 7);
// Writing closes at the end of Jan 7; a group started later still gets a week.
export function lockFor(now, year) {
  return Math.min(Math.max(Date.UTC(year, 0, 8, 7), now + 7 * DAY), revealFor(year));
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

export function score(list, uid) {
  const judged = list.filter((p) => p.by === uid && p.result);
  return { right: judged.filter((p) => p.result === 'yes').length, total: judged.length };
}
