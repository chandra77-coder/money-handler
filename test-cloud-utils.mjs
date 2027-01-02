// Run with: node test-cloud-utils.mjs
import assert from "node:assert/strict";
import { splitStr, assemble, tryMerge, planKey, CHUNK_SIZE } from "./src/cloudUtils.js";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

t("splitStr: small string stays one chunk", () => {
  assert.deepEqual(splitStr("abc"), ["abc"]);
});
t("splitStr: empty string gives one empty chunk", () => {
  assert.deepEqual(splitStr(""), [""]);
});
t("splitStr: joins back to the exact original (large, with emoji at the cut)", () => {
  // Put an emoji (2 UTF-16 units) exactly across the chunk boundary
  const s = "a".repeat(9) + "😀" + "b".repeat(30);
  const parts = splitStr(s, 10);
  assert.equal(parts.join(""), s);
  for (const p of parts) {
    const last = p.charCodeAt(p.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), "chunk must not end on a lone high surrogate");
  }
  // every chunk is valid UTF-16 (no lone surrogates) => round-trips through UTF-8
  for (const p of parts) assert.equal(Buffer.from(p, "utf8").toString("utf8"), p);
});
t("splitStr: 2MB photo-sized value splits into <1MiB UTF-8 chunks and rejoins", () => {
  const s = JSON.stringify({ photo: "₹".repeat(2_000_000) });
  const parts = splitStr(s);
  assert.equal(parts.join(""), s);
  for (const p of parts) assert.ok(Buffer.byteLength(p, "utf8") < 1_000_000);
});

t("assemble: rebuilds a value from meta + chunks", () => {
  const docs = new Map([
    ["fm_loans", { n: 2 }],
    ["fm_loans__0", { d: "[1," }],
    ["fm_loans__1", { d: "2]" }],
  ]);
  assert.deepEqual(assemble(docs, ["fm_loans"]), { fm_loans: { s: "[1,2]", n: 2 } });
});
t("assemble: skips a key when a chunk is missing (half-arrived data)", () => {
  const docs = new Map([["fm_loans", { n: 2 }], ["fm_loans__0", { d: "[1," }]]);
  assert.deepEqual(assemble(docs, ["fm_loans"]), {});
});
t("assemble: ignores keys it doesn't sync", () => {
  const docs = new Map([["fm_pin", { n: 1 }], ["fm_pin__0", { d: "1234" }]]);
  assert.deepEqual(assemble(docs, ["fm_loans"]), {});
});

t("tryMerge: merges by id, cloud wins on same id, nothing lost", () => {
  const local = JSON.stringify([{ id: 1, amt: 10 }, { id: 2, amt: 20 }]);
  const remote = JSON.stringify([{ id: 2, amt: 999 }, { id: 3, amt: 30 }]);
  const m = JSON.parse(tryMerge(local, remote));
  assert.equal(m.length, 3);
  assert.equal(m.find((x) => x.id === 2).amt, 999);
  assert.ok(m.find((x) => x.id === 1) && m.find((x) => x.id === 3));
});
t("tryMerge: merges plain string lists without duplicates", () => {
  const m = JSON.parse(tryMerge('["PAN Card","Passport"]', '["PAN Card","Aadhar Card"]'));
  assert.deepEqual(m.sort(), ["Aadhar Card", "PAN Card", "Passport"]);
});
t("tryMerge: returns null for objects (caller keeps a backup instead)", () => {
  assert.equal(tryMerge('{"a":1}', '{"a":2}'), null);
});
t("tryMerge: returns null on broken JSON", () => {
  assert.equal(tryMerge("{oops", "[]"), null);
});

// planKey decision table
t("plan: cloud empty + phone has data -> push (first-time upload)", () =>
  assert.deepEqual(planKey('[1]', undefined, false, false), { action: "push", value: "[1]" }));
t("plan: cloud empty + phone empty -> none", () =>
  assert.deepEqual(planKey(null, undefined, false, false), { action: "none" }));
t("plan: new device (no local) + cloud has data -> pull", () =>
  assert.deepEqual(planKey(null, "[1]", false, false), { action: "pull", value: "[1]" }));
t("plan: identical -> none", () =>
  assert.deepEqual(planKey("[1]", "[1]", false, true), { action: "none" }));
t("plan: unsynced offline edit is NEVER overwritten by older cloud copy", () =>
  assert.deepEqual(planKey("[1,2]", "[1]", true, true), { action: "push", value: "[1,2]" }));
t("plan: already-linked device takes newer cloud copy", () =>
  assert.deepEqual(planKey("[1]", "[1,2]", false, true), { action: "pull", value: "[1,2]" }));
t("plan: first link with data on both sides merges lists", () => {
  const r = planKey('[{"id":1}]', '[{"id":2}]', false, false);
  assert.equal(r.action, "merge");
  assert.equal(JSON.parse(r.value).length, 2);
});
t("plan: first link with conflicting objects -> cloud wins + local backup", () =>
  assert.deepEqual(planKey('{"a":1}', '{"a":2}', false, false), { action: "pullSave", value: '{"a":2}' }));

console.log(`\nAll ${n} tests passed`);
