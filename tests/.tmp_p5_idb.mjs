
    const db = globalThis.__MEM_DB_P5__;
    export async function idbGet(store, key) {
      await Promise.resolve();
      const v = db[store].get(key);
      return v ? structuredClone(v) : undefined;
    }
    export async function idbGetAll(store) {
      await Promise.resolve();
      return Array.from(db[store].values()).map((v) => structuredClone(v));
    }
    export async function idbPut(store, val) {
      await Promise.resolve();
      db[store].set(val.id || val.key, structuredClone(val));
    }
    export async function idbDelete(store, key) {
      await Promise.resolve();
      db[store].delete(key);
    }
  