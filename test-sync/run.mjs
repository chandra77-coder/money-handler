import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

// minimal browser globals
const mkLS = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };
globalThis.__LS__ = { A: mkLS(), B: mkLS() };
globalThis.window = { addEventListener() {} };
globalThis.document = { addEventListener() {}, visibilityState: "visible" };
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
globalThis.location = { reload() {} };
const S = (globalThis.__SERVER__ ??= { docs: new Map(), listeners: new Set(), commits: 0, authUser: null, authCbs: new Set() });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cloudUrl = (d) => pathToFileURL(path.resolve("../src/cloud.js")).href + "?dev=" + d;
const A = await import(cloudUrl("A"));
const B = await import(cloudUrl("B"));
const lsA = __LS__.A, lsB = __LS__.B;
const serverVal = (uid, key) => {
  let s = "", n = S.docs.get(`users/${uid}/kv/${key}`)?.n;
  if (n === undefined) return undefined;
  for (let i = 0; i < n; i++) s += S.docs.get(`users/${uid}/kv/${key}__${i}`).d;
  return s;
};
let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };
const user = { uid: "u1", email: "chandra@test.com" };

assert.equal(A.cloudConfigured, true);

// ── 1. Phone (A) already has data, cloud is empty -> first upload ──────────
const txA = [{ id: 1, amount: 100, note: "chai ☕" }, { id: 2, amount: 2500, note: "rent" }];
lsA.setItem("fm_transactions", JSON.stringify(txA));
lsA.setItem("fm_opening", "5000");
lsA.setItem("fm_pin", "1234");                       // device-only, must NOT upload
await A.startCloud(user);
await sleep(100);
assert.equal(serverVal("u1", "fm_transactions"), JSON.stringify(txA));
assert.equal(serverVal("u1", "fm_opening"), "5000");
ok("existing phone data is uploaded on first sign-in");
assert.equal(serverVal("u1", "fm_pin"), undefined);
ok("PIN is never uploaded");
assert.equal(A.getStatus().unsynced, 0);
ok("status shows nothing waiting after upload");

// ── 2. Computer (B) is empty, signs in -> gets everything ──────────────────
const gotB = [];
B.cloudSubscribe("fm_transactions", (v) => gotB.push(v));
await B.startCloud(user);
await sleep(50);
assert.equal(lsB.getItem("fm_transactions"), JSON.stringify(txA));
assert.equal(lsB.getItem("fm_opening"), "5000");
ok("new device receives all data from the cloud");
assert.equal(lsB.getItem("fm_pin"), null);
ok("new device does not receive the other device's PIN");

// ── 3. Live update: B adds a transaction, A sees it ────────────────────────
const gotA = [];
A.cloudSubscribe("fm_transactions", (v) => gotA.push(v));
const txB = [...txA, { id: 3, amount: 40, note: "bus" }];
lsB.setItem("fm_transactions", JSON.stringify(txB));
B.cloudPush("fm_transactions", txB);
await sleep(800);
assert.equal(lsA.getItem("fm_transactions"), JSON.stringify(txB));
assert.deepEqual(gotA.at(-1), txB);
ok("a change on one device shows up live on the other");

// ── 4. Rapid edits are grouped into one upload and the last one wins ───────
const before = S.commits;
for (let i = 0; i < 5; i++) { const v = [...txB, { id: 100 + i }]; lsB.setItem("fm_transactions", JSON.stringify(v)); B.cloudPush("fm_transactions", v); }
await sleep(800);
assert.equal(S.commits - before, 1);
assert.equal(JSON.parse(serverVal("u1", "fm_transactions")).at(-1).id, 104);
ok("5 quick saves = 1 upload, latest value wins");

// ── 5. Big value (photos) is chunked and round-trips exactly ───────────────
const photo = "data:image/png;base64," + "A1b2".repeat(600000); // ~2.4MB
const big = [{ id: 9, photo, note: "receipt ₹😀" }];
lsA.setItem("fm_work_records", JSON.stringify(big));
A.cloudPush("fm_work_records", big);
await sleep(800);
const chunks = [...S.docs.keys()].filter((k) => k.startsWith("users/u1/kv/fm_work_records__")).length;
assert.ok(chunks >= 3, "expected several chunks, got " + chunks);
for (const [k, v] of S.docs) if (k.includes("__")) assert.ok(Buffer.byteLength(v.d, "utf8") < 1_000_000, "chunk under 1MB");
assert.equal(lsB.getItem("fm_work_records"), JSON.stringify(big));
ok(`2.4MB value stored as ${chunks} safe chunks and arrives identical on other device`);

// ── 6. Value shrinks -> leftover chunks are deleted ────────────────────────
lsA.setItem("fm_work_records", "[]"); A.cloudPush("fm_work_records", []);
await sleep(800);
assert.equal([...S.docs.keys()].filter((k) => k.startsWith("users/u1/kv/fm_work_records__")).length, 1);
assert.equal(lsB.getItem("fm_work_records"), "[]");
ok("old chunks cleaned up when data gets smaller");

// ── 7. Device-only keys are ignored by push ────────────────────────────────
const c0 = S.commits;
A.cloudPush("fm_pin", "9999"); A.cloudPush("fm_pin_enabled", true); A.cloudPush("fm_notify", true);
await sleep(800);
assert.equal(S.commits, c0);
ok("PIN / notification settings never leave the device");

// ── 8. Offline edit survives: dirty key is pushed, not overwritten ─────────
// Simulate: device C had an unsent change, relaunches; cloud holds older data.
globalThis.__LS__.C = mkLS();
const lsC = __LS__.C;
lsC.setItem("fm_cloud_uid", "u1");                                   // already linked before
lsC.setItem("fm_transactions", JSON.stringify([{ id: 777, note: "made offline" }]));
lsC.setItem("fm_cloud_dirty", JSON.stringify(["fm_transactions"])); // never confirmed
const C = await import(cloudUrl("C"));                               // app starts AFTER storage exists, like real life
await C.startCloud(user);
await sleep(800);
assert.equal(serverVal("u1", "fm_transactions"), JSON.stringify([{ id: 777, note: "made offline" }]));
ok("an edit made offline is uploaded later and NOT overwritten by older cloud data");

// ── 9. Linked device with no unsent edits simply follows the cloud ─────────
assert.equal(lsA.getItem("fm_transactions"), JSON.stringify([{ id: 777, note: "made offline" }]));
ok("other devices then pick up that offline edit");

// ── 10. First link with data on BOTH sides -> lists are merged, nothing lost
lsA.setItem("fm_profile", JSON.stringify({ name: "Cloud name" })); A.cloudPush("fm_profile", { name: "Cloud name" });
await sleep(800);
globalThis.__LS__.D = mkLS();
const D = await import(cloudUrl("D"));
const lsD = __LS__.D;
lsD.setItem("fm_transactions", JSON.stringify([{ id: 5001, note: "old phone tx" }]));
lsD.setItem("fm_profile", JSON.stringify({ name: "Old local name" }));
await D.startCloud(user);
await sleep(800);
const merged = JSON.parse(serverVal("u1", "fm_transactions"));
assert.ok(merged.find((t) => t.id === 5001) && merged.find((t) => t.id === 777));
ok("first sign-in with data on both sides merges transactions (no loss)");
assert.equal(lsD.getItem("fm_backup_fm_profile"), JSON.stringify({ name: "Old local name" }), "local profile kept as backup");
assert.equal(lsD.getItem("fm_profile"), JSON.stringify({ name: "Cloud name" }));
ok("conflicting non-list data: cloud wins, old local copy saved as backup");

// ── 11. Switching to a different account clears the old account's data ─────
D.cloudPush; // (same module)
const D2 = await import(cloudUrl("D"));     // same instance
await D2.startCloud({ uid: "u2", email: "other@test.com" });
await sleep(100);
assert.equal(lsD.getItem("fm_transactions"), null);
assert.equal(serverVal("u2", "fm_transactions"), undefined);
ok("a different account on the same device never mixes data");

console.log(`\nAll ${passed} sync checks passed`);
process.exit(0);
