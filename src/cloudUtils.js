// Pure helpers for cloud sync. No Firebase / DOM imports so they can be tested in Node.

// Firestore documents are limited to ~1 MiB. Photos saved inside transactions can
// make one key large, so every value is stored as a string split into chunks.
// 250k UTF-16 chars is at most ~750 KB of UTF-8, safely under the limit.
export const CHUNK_SIZE = 250000;

// Split a string into chunks without cutting a surrogate pair (emoji) in half.
export function splitStr(s, size = CHUNK_SIZE) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    let j = Math.min(i + size, s.length);
    if (j < s.length) {
      const c = s.charCodeAt(j - 1);
      if (c >= 0xd800 && c <= 0xdbff) j--; // high surrogate at the cut -> move cut back
    }
    out.push(s.slice(i, j));
    i = j;
  }
  return out.length ? out : [""];
}

// Rebuild values from a map of {docId: data}. Only returns keys whose chunks are all present.
// meta doc  : <key>        -> { n }
// chunk doc : <key>__<i>   -> { d }
export function assemble(docs, keys) {
  const res = {};
  for (const key of keys) {
    const m = docs.get(key);
    if (!m || typeof m.n !== "number") continue;
    let s = "";
    let ok = true;
    for (let i = 0; i < m.n; i++) {
      const c = docs.get(`${key}__${i}`);
      if (!c || typeof c.d !== "string") { ok = false; break; }
      s += c.d;
    }
    if (ok) res[key] = { s, n: m.n };
  }
  return res;
}

// Used only the first time a device links to an account, when BOTH the phone
// and the cloud already have data. Lists are merged so nothing is lost.
// Returns a JSON string, or null when the values can't be merged safely.
export function tryMerge(localStr, remoteStr) {
  let a, b;
  try { a = JSON.parse(localStr); b = JSON.parse(remoteStr); } catch { return null; }
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const out = [];
  const seenIds = new Set();
  const seenPrim = new Set();
  const add = (item) => {
    if (item && typeof item === "object") {
      if (item.id === undefined || item.id === null) {
        out.push(item); // no id: keep (can't dedupe safely)
        return;
      }
      const k = String(item.id);
      if (seenIds.has(k)) return;
      seenIds.add(k);
      out.push(item);
    } else {
      const k = typeof item + ":" + String(item);
      if (seenPrim.has(k)) return;
      seenPrim.add(k);
      out.push(item);
    }
  };
  b.forEach(add); // cloud version first, so it wins when the same id exists in both
  a.forEach(add);
  return JSON.stringify(out);
}

// Decide what to do for ONE key during the first reconcile after login.
//   local   : string from localStorage, or null if never saved on this device
//   remote  : string from the cloud, or undefined if the cloud has nothing
//   isDirty : this device has a change that was never confirmed by the server
//   linked  : this device was already linked to this same account before
// Returns { action, value }
//   none      nothing to do
//   push      upload local
//   pull      take the cloud value
//   merge     use merged value locally and upload it
//   pullSave  take the cloud value, but keep the old local copy as a backup
export function planKey(local, remote, isDirty, linked) {
  if (remote === undefined) {
    return local !== null ? { action: "push", value: local } : { action: "none" };
  }
  if (local === null) return { action: "pull", value: remote };
  if (local === remote) return { action: "none" };
  if (isDirty) return { action: "push", value: local };
  if (linked) return { action: "pull", value: remote };
  const merged = tryMerge(local, remote);
  if (merged !== null) return { action: "merge", value: merged };
  return { action: "pullSave", value: remote };
}
