// In-memory stand-in for Firebase, shared by every "device" in the test.
const S = (globalThis.__SERVER__ ??= { docs: new Map(), listeners: new Set(), commits: 0, authUser: null, authCbs: new Set() });

export const initializeApp = () => ({});
export const getAuth = () => ({});
export const onAuthStateChanged = (_a, cb) => { S.authCbs.add(cb); setTimeout(() => cb(S.authUser), 1); return () => S.authCbs.delete(cb); };
export const signInWithEmailAndPassword = async () => {};
export const createUserWithEmailAndPassword = async () => {};
export const sendPasswordResetEmail = async () => {};
export const signOut = async () => {};

export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const terminate = async () => {};
export const clearIndexedDbPersistence = async () => {};
export const collection = (_db, ...p) => ({ path: p.join("/") });
export const doc = (col, id) => ({ path: col.path + "/" + id, id });

const deliver = (l) => {
  const prefix = l.col.path + "/";
  const entries = [...S.docs.entries()].filter(([p]) => p.startsWith(prefix));
  l.next({
    metadata: { fromCache: false },
    forEach: (fn) => entries.forEach(([p, data]) => fn({ id: p.slice(prefix.length), data: () => JSON.parse(JSON.stringify(data)) })),
  });
};
export const onSnapshot = (col, _opts, next, err) => {
  const l = { col, next, err };
  S.listeners.add(l);
  setTimeout(() => deliver(l), 5);
  return () => S.listeners.delete(l);
};
export const writeBatch = () => {
  const ops = [];
  return {
    set: (ref, data) => ops.push(["set", ref.path, data]),
    delete: (ref) => ops.push(["del", ref.path]),
    commit: async () => {
      for (const [k, p, d] of ops) k === "set" ? S.docs.set(p, JSON.parse(JSON.stringify(d))) : S.docs.delete(p);
      S.commits++;
      setTimeout(() => S.listeners.forEach(deliver), 5);
    },
  };
};
