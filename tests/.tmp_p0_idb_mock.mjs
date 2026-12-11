
  const db = globalThis.__P0_MEM_DB;
  export async function idbGetAll(store) { return Array.from(db[store].values()); }
  export async function idbGet(store, key) { return db[store].get(key); }
  export async function idbPut(store, val) {
    const k = store === 'sync_meta' ? val.key : val.id;
    db[store].set(k, structuredClone(val));
    return k;
  }
  export async function idbDelete(store, key) { db[store].delete(key); }
  