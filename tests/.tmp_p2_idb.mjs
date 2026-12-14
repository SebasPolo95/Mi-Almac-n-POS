
const storeMap = globalThis.__P2_IDB_BACKING__;
function ensure(name) {
  if (!storeMap.has(name)) storeMap.set(name, new Map());
  return storeMap.get(name);
}
export async function idbGet(storeName, id) {
  const val = ensure(storeName).get(id);
  return val ? structuredClone(val) : undefined;
}
export async function idbGetAll(storeName) {
  return Array.from(ensure(storeName).values()).map((v) => structuredClone(v));
}
export async function idbPut(storeName, value) {
  ensure(storeName).set(value.id, structuredClone(value));
  return value;
}
export async function idbDelete(storeName, id) {
  ensure(storeName).delete(id);
}
