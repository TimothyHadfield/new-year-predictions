# New Year Predictions — notes for Claude
Family groups write predictions for the coming year. Read `direction.md` (overrules everything), then `progress.md`.
- Live: https://timothyhadfield.github.io/new-year-predictions/ (Pages, `main`, root, no build). Firebase project `family-predictions-th` (free Spark; Google + email sign-in, Firestore).
- `js/logic.js` pure logic · `js/store.js` the only file that talks to Firebase · `js/app.js` screens and events · `firestore.rules` the real privacy guard (data model in its header).
- **Sealed predictions stay unreadable to everyone but the writer until `revealAt`. Never loosen that rule, and never read the real family's data.**
- Tests: `node tests/logic.test.mjs`; `node tests/entry.mjs` (Back, sign-in button, no connection; no emulator); the emulator ones use project `demo-nyp`: `firebase emulators:exec --only firestore,auth --project demo-nyp "<cmd>"` (Firestore 8093, auth 9193). The page uses the emulators at `http://localhost:<port>/?emu`.
- `data/public-2027.json` public figures' predictions · `tools/rate.mjs` Claude's ratings (rater login in `private/`, gitignored; never commit anything from there).
- Release: bump `BUILD` in `js/version.js` and every `?v=` (index.html, app.js, store.js; `node tests/build.test.mjs` checks); deploy changed rules first; push; curl the live `js/version.js`. Rules: `firebase deploy --only firestore:rules` after the rules tests pass.
