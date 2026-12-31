// Firebase: sign-in and data. The only file that talks to the server.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js';
import {
  getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut as fbSignOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile, sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator, doc, collection, query, where, onSnapshot,
  getDoc, getDocFromServer, setDoc, updateDoc, writeBatch, serverTimestamp, Timestamp, arrayUnion, increment,
  waitForPendingWrites, terminate, clearIndexedDbPersistence,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';
import { newCode, yearFor, lockFor, revealFor } from './logic.js?v=2026-12-31.2';

const EMU = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emu');
const app = initializeApp({
  apiKey: 'AIzaSyCpxF26zaNe62YxuC7u9d0ambnmuKQfyhI',
  authDomain: 'family-predictions-th.firebaseapp.com',
  projectId: EMU ? 'demo-nyp' : 'family-predictions-th',
  appId: '1:948414256666:web:d89cd0dee9e03b400fa3a3',
  messagingSenderId: '948414256666',
});
const auth = getAuth(app);
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch { db = initializeFirestore(app, {}); }
if (EMU) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9193', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8093);
}

/* ---- sign-in ---- */
export const onUser = (cb) => onAuthStateChanged(auth, cb);
// True once everything written here has reached the server (sent or refused).
const settled = (wait) => Promise.race([
  waitForPendingWrites(db).then(() => true, () => false),
  new Promise((r) => { setTimeout(r, wait, false); }),
]);
export const allSent = () => settled(3000);
// Leaves nothing of this person's on the device, then starts the page fresh.
export async function signOut() {
  await fbSignOut(auth);
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch (e) { console.warn(e); } // another tab still has it open
  location.reload();
}
// Call straight from a tap: iPhone blocks the popup after any await.
export const google = () => signInWithPopup(auth, new GoogleAuthProvider());
export const emailSignIn = (email, pw) => signInWithEmailAndPassword(auth, email, pw);
export async function emailCreate(name, email, pw) {
  const { user } = await createUserWithEmailAndPassword(auth, email, pw);
  await updateProfile(user, { displayName: name });
}
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);

/* ---- groups ---- */
const groupRef = (code) => doc(db, 'groups', code);
const memberRef = (code, uid) => doc(db, 'groups', code, 'members', uid);
const userRef = (uid) => doc(db, 'users', uid);
const newMember = (name) => ({ name, sealed: 0, removed: false, joinedAt: serverTimestamp() });

export function watchMyGroups(uid, cb, fail) {
  return onSnapshot(userRef(uid), { includeMetadataChanges: true }, (s) => {
    if (!s.exists() && s.metadata.fromCache) return; // not known yet: don't flash "join a group"
    if (s.metadata.hasPendingWrites) return; // joining isn't on the server yet: listening now would be refused for good
    cb(s.exists() ? s.data().groups : []);
  }, fail);
}

export async function createGroup(uid, groupName, myName) {
  for (let i = 0; i < 4; i++) {
    const code = newCode();
    if ((await getDoc(groupRef(code))).exists()) continue;
    const now = Date.now(), year = yearFor(now);
    const b = writeBatch(db);
    b.set(groupRef(code), {
      name: groupName, year, owner: uid, createdAt: serverTimestamp(),
      lockAt: Timestamp.fromMillis(lockFor(now, year)), revealAt: Timestamp.fromMillis(revealFor(year)),
    });
    b.set(memberRef(code, uid), newMember(myName));
    b.set(userRef(uid), { groups: arrayUnion(code) }, { merge: true });
    await b.commit();
    return code;
  }
  throw new Error('no-code');
}

export async function joinGroup(uid, code, myName) {
  if (!(await getDoc(groupRef(code))).exists()) throw new Error('no-group');
  const me = await getDoc(memberRef(code, uid));
  if (me.exists() && me.data().removed) throw new Error('removed');
  const b = writeBatch(db);
  if (!me.exists()) b.set(memberRef(code, uid), newMember(myName));
  b.set(userRef(uid), { groups: arrayUnion(code) }, { merge: true });
  await b.commit();
}

/* ---- one group, live ---- */
const ms = (t) => (t ? t.toMillis() : Date.now());
const pred = (d) => { const x = d.data({ serverTimestamps: 'estimate' }); return { id: d.id, ...x, createdAt: ms(x.createdAt), updatedAt: x.updatedAt?.toMillis() || 0 }; };
const stamped = (d) => { const x = d.data(); return { id: d.id, ...x, updatedAt: x.updatedAt?.toMillis() || null }; }; // null = still being sent

// on(part, value) with part = group | members | open | sealed | votes | ratings. Returns { stop, recheck }.
export function watchGroup(uid, code, on, fail) {
  const stops = [];
  let sealedMode = '', stopSealed = null, timer = null, stopped = false, revealAt = Infinity, holdUntil = 0;
  const col = (n) => collection(db, 'groups', code, n);
  function sealed() {
    if (stopped) return;
    clearTimeout(timer);
    const mode = Date.now() >= Math.max(revealAt, holdUntil) ? 'all' : 'mine';
    if (mode !== sealedMode) {
      sealedMode = mode;
      if (stopSealed) stopSealed();
      const q = mode === 'all' ? col('sealed') : query(col('sealed'), where('by', '==', uid));
      stopSealed = onSnapshot(q, (s) => on('sealed', s.docs.map(pred)), (e) => {
        if (mode !== 'all' || e.code !== 'permission-denied') { fail(e); return; }
        holdUntil = Date.now() + 60e3; // this device's clock is fast: show your own and ask again in a minute
        sealed();
      });
    }
    // Left open over midnight on the day: open them without a reload.
    if (mode === 'mine') timer = setTimeout(sealed, Math.min(Math.max(revealAt, holdUntil) - Date.now() + 2000, 6 * 3600e3));
  }
  stops.push(onSnapshot(groupRef(code), (s) => {
    if (!s.exists()) return;
    const g = s.data({ serverTimestamps: 'estimate' });
    const group = { code, ...g, lockAt: ms(g.lockAt), revealAt: ms(g.revealAt) };
    revealAt = group.revealAt;
    on('group', group);
    sealed();
  }, fail));
  stops.push(onSnapshot(col('members'), (s) => on('members', s.docs.map((d) => {
    const x = d.data({ serverTimestamps: 'estimate' });
    return { uid: d.id, ...x, joinedAt: ms(x.joinedAt) };
  }).sort((a, b) => a.joinedAt - b.joinedAt)), fail));
  stops.push(onSnapshot(col('open'), (s) => on('open', s.docs.map(pred)), fail));
  stops.push(onSnapshot(col('votes'), { includeMetadataChanges: true }, (s) => {
    if (s.empty && s.metadata.fromCache) return; // offline and never loaded: not the same as no votes
    on('votes', s.docs.map(stamped));
  }, fail));
  stops.push(onSnapshot(col('ratings'), (s) => on('ratings', s.docs.map(stamped)), fail));
  return {
    stop() { stopped = true; clearTimeout(timer); stops.forEach((f) => f()); if (stopSealed) stopSealed(); },
    recheck() { if (revealAt < Infinity) sealed(); }, // a sleeping phone's timers don't run
  };
}

/* ---- predictions. These resolve when the server has them; the screen updates at once. ---- */
const stamps = () => ({ result: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
export const newId = () => doc(collection(db, 'groups')).id;
export const addOpen = (uid, code, id, text, cat) => setDoc(doc(db, 'groups', code, 'open', id), { by: uid, text, cat, ...stamps() });
export function addSealed(uid, code, id, about, text) {
  const b = writeBatch(db);
  b.set(doc(db, 'groups', code, 'sealed', id), { by: uid, about, text, ...stamps() });
  b.update(memberRef(code, uid), { sealed: increment(1) });
  return b.commit();
}
// After a reload: did a queued prediction arrive? Waits for the queue. Throws if the server can't be asked.
export async function arrived({ code, kind, id }) {
  await waitForPendingWrites(db);
  try { return (await getDocFromServer(doc(db, 'groups', code, kind, id))).exists(); }
  catch (e) { if (e.code === 'permission-denied') return false; throw e; } // what the rules say for a sealed one that isn't there
}
export async function canWrite(uid, code) {
  try {
    const [g, me] = await Promise.all([getDoc(groupRef(code)), getDoc(memberRef(code, uid))]);
    return Date.now() < ms(g.data().lockAt) && me.data().removed === false;
  } catch { return false; }
}
// One vote per person per prediction: agree and truth, each '' | yes | no.
export const vote = (uid, code, pred, agree, truth) => setDoc(doc(db, 'groups', code, 'votes', `${pred}_${uid}`), { pred, by: uid, agree, truth, updatedAt: serverTimestamp() });
export const change = (code, kind, id, fields) => updateDoc(doc(db, 'groups', code, kind, id), { ...fields, updatedAt: serverTimestamp() });
export function remove(uid, code, kind, id) {
  const b = writeBatch(db);
  b.delete(doc(db, 'groups', code, kind, id));
  if (kind === 'sealed') b.update(memberRef(code, uid), { sealed: increment(-1) });
  return b.commit();
}
export const rename = (uid, code, name) => updateDoc(memberRef(code, uid), { name });
export const removeMember = (code, uid) => updateDoc(memberRef(code, uid), { removed: true });
