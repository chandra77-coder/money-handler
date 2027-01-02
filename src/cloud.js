// Firebase sync layer for MoneyMate.
//
// Idea: the app still saves to localStorage first (so it stays instant and works
// offline). Every save is ALSO sent to Firestore under users/<uid>/kv. When another
// device changes something, the change arrives here and is pushed into the app's state.
//
// Firestore layout (per user):
//   users/<uid>/kv/<key>        -> { n, rev, by }     meta: how many chunks
//   users/<uid>/kv/<key>__<i>   -> { d }              chunk i of the JSON string
import { initializeApp } from "firebase/app";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
} from "firebase/auth";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  memoryLocalCache, collection, doc, onSnapshot, writeBatch,
  terminate, clearIndexedDbPersistence,
} from "firebase/firestore";
import { firebaseConfig } from "./firebaseConfig";
import { splitStr, assemble, planKey } from "./cloudUtils";

// Device-only settings are deliberately NOT synced (PIN, PIN switch, notifications).
export const SYNC_KEYS = [
  "fm_transactions", "fm_loans", "fm_accounts", "fm_opening", "fm_declared",
  "fm_goal", "fm_manual", "fm_upi", "fm_profile", "fm_categories", "fm_trash",
  "fm_work_names", "fm_work_records", "fm_recurring", "fm_monthly_history",
];
const SYNC_SET = new Set(SYNC_KEYS);

const UID_KEY = "fm_cloud_uid";        // which account this device is linked to
const DIRTY_KEY = "fm_cloud_dirty";    // keys with changes the server hasn't confirmed
const DEVICE_KEY = "fm_device_id";

export const cloudConfigured =
  !!firebaseConfig.apiKey && !/^PASTE/.test(firebaseConfig.apiKey) &&
  !!firebaseConfig.appId && !/^PASTE/.test(firebaseConfig.appId);

// ── tiny localStorage helpers (never throw) ──────────────────────────────────
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch {} };

let app = null, auth = null, db = null;
if (cloudConfigured) {
  try {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    try {
      // Offline-capable cache: writes made without internet are queued and sent later.
      db = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      });
    } catch (e) {
      console.warn("Firestore persistence unavailable, using memory cache:", e);
      db = initializeFirestore(app, { localCache: memoryLocalCache() });
    }
  } catch (e) {
    console.error("Firebase failed to start:", e);
  }
}
export const cloudReady = !!(app && auth && db);

// ── state ────────────────────────────────────────────────────────────────────
let uid = null;
let email = null;
let active = false;          // true between startCloud() and sign-out
let reconciled = false;
let unsubSnap = null;
let lastError = null;
let online = typeof navigator === "undefined" ? true : navigator.onLine;

const pending = new Map();   // key -> latest JSON string waiting to upload
const timers = new Map();    // key -> debounce timer
const remoteN = new Map();   // key -> chunk count currently in the cloud
const dirty = new Set();     // persisted copy lives in DIRTY_KEY
const keyListeners = new Map();   // key -> Set(fn)
const statusListeners = new Set();

try { JSON.parse(lsGet(DIRTY_KEY) || "[]").forEach((k) => SYNC_SET.has(k) && dirty.add(k)); } catch {}

const deviceId = (() => {
  let d = lsGet(DEVICE_KEY);
  if (!d) { d = Math.random().toString(36).slice(2) + Date.now().toString(36); lsSet(DEVICE_KEY, d); }
  return d;
})();

const saveDirty = () => lsSet(DIRTY_KEY, JSON.stringify([...dirty]));
const markDirty = (k) => { dirty.add(k); saveDirty(); emitStatus(); };
const clearDirty = (k) => { dirty.delete(k); saveDirty(); emitStatus(); };

// ── status (shown in Settings → Account & Sync) ──────────────────────────────
export function getStatus() {
  return {
    signedIn: !!uid, email, online,
    unsynced: dirty.size,
    error: lastError,
  };
}
function emitStatus() { const s = getStatus(); statusListeners.forEach((f) => { try { f(s); } catch {} }); }
export function subscribeStatus(fn) { statusListeners.add(fn); fn(getStatus()); return () => statusListeners.delete(fn); }

if (typeof window !== "undefined") {
  window.addEventListener("online", () => { online = true; emitStatus(); flushAll(); });
  window.addEventListener("offline", () => { online = false; emitStatus(); });
  // Send anything waiting when the app goes to the background / tab closes.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushAll(); });
  window.addEventListener("pagehide", () => flushAll());
}

// ── app <-> cloud plumbing ───────────────────────────────────────────────────
export function cloudSubscribe(key, fn) {
  if (!keyListeners.has(key)) keyListeners.set(key, new Set());
  keyListeners.get(key).add(fn);
  return () => keyListeners.get(key)?.delete(fn);
}
function notify(key, str) {
  const set = keyListeners.get(key);
  if (!set || !set.size) return;
  let val; try { val = JSON.parse(str); } catch { return; }
  set.forEach((fn) => { try { fn(val); } catch {} });
}

// Called by the app on every save.
export function cloudPush(key, value) {
  if (!active || !SYNC_SET.has(key)) return;
  let s; try { s = JSON.stringify(value); } catch { return; }
  pending.set(key, s);
  markDirty(key);
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => flushKey(key), 600)); // group quick successive saves
}

async function flushKey(key) {
  if (!active || !db || !uid) return;
  clearTimeout(timers.get(key));
  const s = pending.get(key);
  if (s === undefined) return;
  const col = collection(db, "users", uid, "kv");
  const parts = splitStr(s);
  const prevN = remoteN.get(key) || 0;
  const b = writeBatch(db); // all-or-nothing: other devices never see half a value
  b.set(doc(col, key), { n: parts.length, rev: Date.now(), by: deviceId });
  parts.forEach((p, i) => b.set(doc(col, `${key}__${i}`), { d: p }));
  for (let i = parts.length; i < prevN; i++) b.delete(doc(col, `${key}__${i}`));
  remoteN.set(key, parts.length);
  try {
    await b.commit(); // resolves only when the SERVER has confirmed (may wait while offline)
    lastError = null;
    if (pending.get(key) === s) { pending.delete(key); clearDirty(key); }
  } catch (e) {
    console.warn("Cloud save failed for", key, e);
    lastError = e && e.code === "permission-denied"
      ? "Cloud blocked the save. Publish the Firestore rules (see setup steps)."
      : "Could not reach the cloud. Will retry.";
    emitStatus();
  }
}
export function flushAll() { [...pending.keys()].forEach((k) => flushKey(k)); }

// ── incoming changes ─────────────────────────────────────────────────────────
function applyRemote(key, str) { lsSet(key, str); notify(key, str); }

function reconcile(remote) {
  const linked = lsGet(UID_KEY) === uid;
  lsSet(UID_KEY, uid);
  for (const key of SYNC_KEYS) {
    const local = lsGet(key);
    const r = remote[key] ? remote[key].s : undefined;
    const plan = planKey(local, r, dirty.has(key), linked);
    switch (plan.action) {
      case "push":
        pending.set(key, plan.value); markDirty(key); flushKey(key); break;
      case "pull":
        applyRemote(key, plan.value); clearDirty(key); break;
      case "merge":
        applyRemote(key, plan.value);
        pending.set(key, plan.value); markDirty(key); flushKey(key); break;
      case "pullSave":
        lsSet("fm_backup_" + key, local); // keep the old phone copy, just in case
        applyRemote(key, plan.value); clearDirty(key); break;
      default:
        if (dirty.has(key)) clearDirty(key);
    }
  }
}

let resolveReady = null;
function onSnap(snap) {
  const docs = new Map();
  snap.forEach((d) => docs.set(d.id, d.data()));
  const remote = assemble(docs, SYNC_KEYS);
  remoteN.clear();
  Object.entries(remote).forEach(([k, v]) => remoteN.set(k, v.n));

  if (!reconciled) {
    // An empty answer from the local cache proves nothing (we may just be offline).
    // Wait for the server's answer before deciding the cloud is really empty.
    if (snap.metadata.fromCache && Object.keys(remote).length === 0) return;
    reconcile(remote);
    reconciled = true;
    if (resolveReady) resolveReady();
    return;
  }
  // Normal operation: apply changes made on other devices.
  for (const [key, { s }] of Object.entries(remote)) {
    if (pending.has(key)) continue;     // our own newer change is in flight -> ours wins
    if (lsGet(key) === s) continue;     // already identical (this is our own write echoing back)
    applyRemote(key, s);
  }
  lastError = null;
  emitStatus();
}

// Start syncing for a signed-in user. Resolves when the first merge is done
// (or after a few seconds if the network is slow, so the app never hangs).
export function startCloud(user) {
  uid = user.uid; email = user.email || null;
  // A different account on this device? Don't mix two people's money data.
  const prev = lsGet(UID_KEY);
  if (prev && prev !== uid) clearLocalData();
  active = true; reconciled = false; lastError = null;
  const ready = new Promise((res) => { resolveReady = res; });
  const col = collection(db, "users", uid, "kv");
  unsubSnap && unsubSnap();
  unsubSnap = onSnapshot(col, { includeMetadataChanges: true }, onSnap, (err) => {
    console.warn("Cloud listener error:", err);
    lastError = err && err.code === "permission-denied"
      ? "Cloud blocked reading. Publish the Firestore rules (see setup steps)."
      : "Cloud connection problem.";
    emitStatus();
    if (resolveReady) resolveReady();
  });
  emitStatus();
  return Promise.race([ready, new Promise((res) => setTimeout(res, 7000))]);
}

function clearLocalData() {
  SYNC_KEYS.forEach((k) => { lsDel(k); lsDel("fm_backup_" + k); });
  lsDel(UID_KEY); lsDel(DIRTY_KEY);
  dirty.clear(); pending.clear();
}

// ── auth ─────────────────────────────────────────────────────────────────────
export function watchAuth(cb) { return onAuthStateChanged(auth, cb); }
export const signIn = (e, p) => signInWithEmailAndPassword(auth, e, p);
export const signUp = (e, p) => createUserWithEmailAndPassword(auth, e, p);
export const resetPassword = (e) => sendPasswordResetEmail(auth, e);

export function friendlyAuthError(e) {
  switch (e && e.code) {
    case "auth/invalid-email": return "That email address doesn't look right.";
    case "auth/missing-password": return "Please enter your password.";
    case "auth/weak-password": return "Password must be at least 6 characters.";
    case "auth/email-already-in-use": return "This email already has an account. Try signing in.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential": return "Email or password is wrong.";
    case "auth/too-many-requests": return "Too many tries. Wait a few minutes and try again.";
    case "auth/network-request-failed": return "No internet. Connect once to sign in.";
    case "auth/operation-not-allowed": return "Email/Password sign-in is not switched on in Firebase.";
    default: return "Something went wrong. Please try again.";
  }
}

// Sign out: send pending changes, forget this account's data on THIS device, reload.
export async function signOutUser() {
  // 1) try to upload anything still waiting (max 4 seconds)
  try {
    await Promise.race([
      Promise.all([...pending.keys()].map((k) => flushKey(k))),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
  } catch {}
  // 2) stop syncing, sign out, wipe this account's data from this device
  active = false;
  unsubSnap && unsubSnap(); unsubSnap = null;
  try { await signOut(auth); } catch {}
  clearLocalData();
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch {}
  uid = null; email = null;
  if (typeof location !== "undefined") location.reload();
}
