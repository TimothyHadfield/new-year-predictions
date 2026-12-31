# New Year Predictions — progress

_Last updated 2026-12-31. Read `direction.md` first (Tim's intent), then this._

## START HERE
- Live: https://timothyhadfield.github.io/new-year-predictions/ (build = `js/version.js`). Firebase console: https://console.firebase.google.com/project/family-predictions-th
- The only deadline that matters: **a 2027 group stops taking predictions at the end of Jan 7, 2027.** Anything promised below must happen before then.

## Status
- **Built:** groups by code or link; general predictions (category guessed from the words, sort, Agree / No way, ideas, paste a list); sealed predictions about a member (only the writer until Dec 31); the group votes on what came true (general from Jan 1, sealed once opened); points and a year-end recap; Claude's "N% likely" and a tip only the writer sees; a **Public** tab with public figures' 2027 predictions, also open to people who aren't signed in.
- **Points:** right = 100 minus Claude's percent, unrated counts as 50%, wrong = 0. An edited prediction loses its rating until it is rated again. A tied vote isn't settled.

## Authorized next steps (from Tim, 2026-12-26)
1. **Rate his group.** He was asked for the group code. Then: `node tools/rate.mjs CODE list`, write `[{id, pct, tip}]` to a scratch file (tip only when the wording can't be judged in December; one short sentence), `node tools/rate.mjs CODE save FILE`. Again whenever he asks. It joins as "Claude".
2. **Jeremy's 38 predictions** (`private/jeremy-2027.txt`, never in the repo): "could you add them to his account when he makes one?" Wait for Tim to say Jeremy joined. Rules only let the signed-in writer add, so the easy way is Jeremy tapping General > Paste a list. By Jan 7.
3. **Public predictions:** in December 2027 set `result` to `yes`/`no` in `data/public-2027.json` (each has a `check` line) and bump the build. New ones can be added any time.

## Decisions
- "Private" was read as sealed until Dec 31, then the whole group sees it. Told to Tim, no objection.
- Claude's ratings are made by hand in a chat (free), not by an API (costs money).
- Public items: only ones whose source page was opened. Left out: health or death, private lives, anonymous odds, claims nobody could check, TV Survivor.
- Prior art: nothing worth forking. Fatebook (MIT) and the family repo lmccalman/predictions are the closest; no code was used.

## Traps
- **Deploy rules before pushing a page that needs them**: a refused listener drops you out of the group.
- The rater's uid is in `firestore.rules` and `js/logic.js`; its login is only in `private/rater.json`.
- `isolation: worktree` and shared checkouts are out; the browser test serves whichever checkout it runs from, so don't edit during a run.
- The browser test takes 2 to 4 minutes; a slow machine can time out one sign-up.
- Guests see the same Public list: `#publicPane` is moved between `#guest` and `#panes`.

- Live test account and group: `private/claude-test.json`, group "claude-test" (23JKQX). Never test in the family's group.

## Verified 2026-12-26 (build 2026-12-26.3)
- Emulators: rules 440/440, two-person browser test 239/239, `rate.emulator.mjs`. Live site: email sign-up, new group, a general prediction, Claude joining and rating it, all at 393 px.

## Fixed 2026-12-30 (build 2026-12-30.1; from a new-user test)
- **Google button stayed grey ~9 s** after closing Google's window (Firebase's own wait): it works again as soon as the page is back in front.
- **Spinner forever when Google's Firebase files can't load:** `store.js` is now loaded by `import()` at the bottom of `app.js`, so the page runs without it: "Couldn't load. Check your connection." + Try again + the public list (also after 12 s when the files just hang).
- **Back** closes the open panel, the signed-out public list, or "Join or start another", instead of leaving (`LAYERS`, `opened()`). One history entry per layer; closing with a button leaves its entry and Back skips it. Tabs are not layers. A new panel or screen only needs a line in `LAYERS` and `opened()`.
- `node tests/entry.mjs` (no emulator, both engines): 30/30; 5 failures on the old page. Two-person test 239/239 again.

## Fixed 2026-12-31 (from the code review; no rules change, no data touched)
- **New groups made from Jan 1 on close at the end of the last day the header names** (`lockFor` rounds up to Utah midnight). Existing groups keep their frozen dates.
- **A vote older than the prediction's last edit doesn't count** (`liveVotes`; the page works from `S.live`, never `S.votes` directly). The rules force `updatedAt` on every edit, so a category-only edit looks like a rewrite. It keeps its votes only when a rating of the same words is older than the votes; an unrated one loses them and people vote again. Edits from before `EDITS_COUNT_FROM` (the go-live hour) drop nothing. Ratings never touch the prediction. Save with nothing changed sends nothing.
- **Votes can't be tapped until yours have loaded** (`S.votes` is null till then); a category changed in the same sheet as Yes / No is saved; a page left open redraws at each date (`nextChangeAt`).
- After Agree closes (Jan 15) the server only accepts the Agree it already has, so a came-true vote then brings a dropped Agree back. Agree carries no points.
- Checked 2026-12-31 (emulators or a stand-in store, never live groups): `node tests/votes.mjs` 54/54 at 393 px (Safari's engine) and 1440 px (Chrome), and every one of the five findings fails it or the unit test on the old code; `tests/entry.mjs` 30/30; two-person test 241/241, three runs of four. The other run stopped on a tap that opened nothing (deleting a pasted one, on the phone); not explained. The old code also failed one run, at another step ("a refused edit comes back").

## NOT verified
- The 2026-12-31 fixes inside a real group on the live site (no live group was opened, and none was made in January yet).
- Back on a real iPhone (edge swipe), and the Google button with a real sign-in finished after a cancelled one.
- Sealing on the real server (emulator only: the live test group has one person). Google sign-in, the share menu and a real iPhone. All browser checks used Safari's engine at 393 and 320 px and Chrome at 1440 px, against the emulators.
- Two people sealing about each other in the same second on the real server (the emulator refuses one; the app gives the words back).
- An edit made offline that is refused after a reload is lost.
- Sealed counts are self-reported by each device. Tim, as project owner, could read everything in the Firebase console (he was told).
- The Pichai and Uber source pages block scripts; an agent read them, no second check.

## Rejected or parked
- Reminders, and a new round next year in the same group (parked).
