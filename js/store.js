// Firebase: sign-in and data. The only file that talks to the server.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js';
import {
  getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut as fbSignOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile, sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, connectFirestoreEmulator, doc, collection, query, where, onSnapshot,
  getDoc, setDoc, updateDoc, writeBatch, serverTimestamp, Timestamp, arrayUnion, increment,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';
import { newCode, yearFor, lockFor, revealFor } from './logic.js';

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
try { db = initializeFirestore(app, EMU ? {} : { localCache: persistentLocalCache() }); }
catch { db = initializeFirestore(app, {}); }
if (EMU) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9193', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8093);
}

/* ---- sign-in ---- */
export const onUser = (cb) => onAuthStateChanged(auth, cb);
export const signOut = () => fbSignOut(auth);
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
const pred = (d) => { const x = d.data({ serverTimestamps: 'estimate' }); return { id: d.id, ...x, createdAt: ms(x.createdAt) }; };

// on(part, value) with part = group | members | open | sealed. Returns a stop function.
export function watchGroup(uid, code, on, fail) {
  const stops = [];
  let sealedMode = '', stopSealed = null, timer = null, stopped = false;
  const col = (n) => collection(db, 'groups', code, n);
  function sealed(revealAt) {
    if (stopped) return;
    clearTimeout(timer);
    const mode = Date.now() >= revealAt ? 'all' : 'mine';
    if (mode !== sealedMode) {
      sealedMode = mode;
      if (stopSealed) stopSealed();
      const q = mode === 'all' ? col('sealed') : query(col('sealed'), where('by', '==', uid));
      stopSealed = onSnapshot(q, (s) => on('sealed', s.docs.map(pred)), fail);
    }
    // Left open over midnight on the day: open them without a reload.
    if (mode === 'mine') timer = setTimeout(() => sealed(revealAt), Math.min(revealAt - Date.now() + 2000, 6 * 3600e3));
  }
  stops.push(onSnapshot(groupRef(code), (s) => {
    if (!s.exists()) return;
    const g = s.data({ serverTimestamps: 'estimate' });
    const group = { code, ...g, lockAt: ms(g.lockAt), revealAt: ms(g.revealAt) };
    on('group', group);
    sealed(group.revealAt);
  }, fail));
  stops.push(onSnapshot(col('members'), (s) => on('members', s.docs.map((d) => {
    const x = d.data({ serverTimestamps: 'estimate' });
    return { uid: d.id, ...x, joinedAt: ms(x.joinedAt) };
  }).sort((a, b) => a.joinedAt - b.joinedAt)), fail));
  stops.push(onSnapshot(col('open'), (s) => on('open', s.docs.map(pred)), fail));
  return () => { stopped = true; clearTimeout(timer); stops.forEach((f) => f()); if (stopSealed) stopSealed(); };
}

/* ---- predictions. These resolve when the server has them; the screen updates at once. ---- */
const stamps = () => ({ result: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
export const addOpen = (uid, code, text) => setDoc(doc(collection(db, 'groups', code, 'open')), { by: uid, text, ...stamps() });
export function addSealed(uid, code, about, text) {
  const b = writeBatch(db);
  b.set(doc(collection(db, 'groups', code, 'sealed')), { by: uid, about, text, ...stamps() });
  b.update(memberRef(code, uid), { sealed: increment(1) });
  return b.commit();
}
export const change = (code, kind, id, fields) => updateDoc(doc(db, 'groups', code, kind, id), { ...fields, updatedAt: serverTimestamp() });
export function remove(uid, code, kind, id) {
  const b = writeBatch(db);
  b.delete(doc(db, 'groups', code, kind, id));
  if (kind === 'sealed') b.update(memberRef(code, uid), { sealed: increment(-1) });
  return b.commit();
}
export const rename = (uid, code, name) => updateDoc(memberRef(code, uid), { name });
export const removeMember = (code, uid) => updateDoc(memberRef(code, uid), { removed: true });
