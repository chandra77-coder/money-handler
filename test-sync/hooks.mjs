import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const here = new URL("./", import.meta.url);
export async function resolve(spec, ctx, next) {
  if (spec.startsWith("firebase/")) return { url: new URL("fake-firebase.mjs", here).href, shortCircuit: true };
  if (spec.endsWith("/firebaseConfig")) return { url: new URL("fake-config.mjs", here).href, shortCircuit: true };
  if (spec.startsWith("./") && !/\.[a-z]+$/.test(spec)) spec += ".js";
  return next(spec, ctx);
}
// Give each test "device" its own private localStorage by shadowing the global in that module instance.
export async function load(url, ctx, next) {
  const r = await next(url, ctx);
  const m = url.match(/src\/cloud\.js\?dev=(\w+)/);
  if (m) {
    const src = String(r.source);
    return { ...r, source: `const localStorage = globalThis.__LS__["${m[1]}"];\n` + src };
  }
  return r;
}
