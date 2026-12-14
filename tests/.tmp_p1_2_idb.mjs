
export const memDb = globalThis.__P1_2_MEM_DB__;
export async function idbGet(store, id) {
  return memDb[store].get(id);
}
export async function idbGetAll(store) {
  return Array.from(memDb[store].values());
}
export async function idbPut(store, val) {
  memDb[store].set(val.id, structuredClone(val));
  return val;
}
