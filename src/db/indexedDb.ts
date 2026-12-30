const DB_NAME = 'mi_almacen_pos_db';
const DB_VERSION = 4;

export type StoreName =
  | 'products'
  | 'sales'
  | 'sale_returns'
  | 'inventory_movements'
  | 'cash_sessions'
  | 'cash_movements'
  | 'audit_logs'
  | 'sync_queue'
  | 'sync_meta'
  | 'settings'
  | 'users'
  | 'suppliers'
  | 'purchases'
  | 'supplier_movements'
  | 'customers'
  | 'customer_movements';

let dbPromise: Promise<IDBDatabase> | null = null;

function ensureIndex(
  store: IDBObjectStore,
  name: string,
  keyPath: string | string[],
  options?: IDBIndexParameters
) {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, options);
  }
}

export function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;
      if (!tx) return;

      const idStores: StoreName[] = [
        'products',
        'sales',
        'sale_returns',
        'inventory_movements',
        'cash_sessions',
        'cash_movements',
        'audit_logs',
        'sync_queue',
        'settings',
        'users',
        'suppliers',
        'purchases',
        'supplier_movements',
        'customers',
        'customer_movements',
      ];
      for (const name of idStores) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }

      if (!db.objectStoreNames.contains('sync_meta')) {
        db.createObjectStore('sync_meta', { keyPath: 'key' });
      }

      // Índices secundarios no destructivos para búsquedas rápidas
      ensureIndex(tx.objectStore('products'), 'idx_barcode', 'barcode');
      ensureIndex(tx.objectStore('products'), 'idx_internal_code', 'internal_code');
      ensureIndex(tx.objectStore('products'), 'idx_category', 'category');
      ensureIndex(tx.objectStore('products'), 'idx_updated_at', 'updated_at');

      ensureIndex(tx.objectStore('sales'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('sales'), 'idx_created_at', 'created_at');
      ensureIndex(tx.objectStore('sales'), 'idx_cash_session_id', 'cash_session_id');
      ensureIndex(tx.objectStore('sales'), 'idx_status', 'status');

      ensureIndex(tx.objectStore('sale_returns'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('sale_returns'), 'idx_sale_id', 'sale_id');
      ensureIndex(tx.objectStore('sale_returns'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('inventory_movements'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('inventory_movements'), 'idx_product_id', 'product_id');
      ensureIndex(tx.objectStore('inventory_movements'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('cash_sessions'), 'idx_status', 'status');
      ensureIndex(tx.objectStore('cash_sessions'), 'idx_opened_at', 'opened_at');

      ensureIndex(tx.objectStore('cash_movements'), 'idx_session_id', 'session_id');
      ensureIndex(tx.objectStore('cash_movements'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('audit_logs'), 'idx_created_at', 'created_at');
      ensureIndex(tx.objectStore('audit_logs'), 'idx_entity_type', 'entity_type');

      ensureIndex(tx.objectStore('sync_queue'), 'idx_status', 'status');
      ensureIndex(tx.objectStore('sync_queue'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('suppliers'), 'idx_name', 'name');
      ensureIndex(tx.objectStore('suppliers'), 'idx_updated_at', 'updated_at');

      ensureIndex(tx.objectStore('purchases'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('purchases'), 'idx_supplier_id', 'supplier_id');
      ensureIndex(tx.objectStore('purchases'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('supplier_movements'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('supplier_movements'), 'idx_supplier_id', 'supplier_id');
      ensureIndex(tx.objectStore('supplier_movements'), 'idx_created_at', 'created_at');

      ensureIndex(tx.objectStore('customers'), 'idx_name', 'name');
      ensureIndex(tx.objectStore('customers'), 'idx_updated_at', 'updated_at');

      ensureIndex(tx.objectStore('customer_movements'), 'idx_client_tx_id', 'client_tx_id', { unique: true });
      ensureIndex(tx.objectStore('customer_movements'), 'idx_customer_id', 'customer_id');
      ensureIndex(tx.objectStore('customer_movements'), 'idx_created_at', 'created_at');
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

export async function idbGetAll<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result || []) as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function idbGet<T>(storeName: StoreName, key: string): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function idbPut<T>(storeName: StoreName, value: T): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbDelete(storeName: StoreName, key: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export interface IdbBatchPutOp {
  storeName: StoreName;
  value: unknown;
}

/**
 * Ejecuta múltiples escrituras en una única transacción readwrite de IndexedDB.
 * Si cualquier operación falla, IndexedDB revierte toda la transacción atómicamente.
 */
export async function idbPutBatch(ops: IdbBatchPutOp[]): Promise<void> {
  if (ops.length === 0) return;
  const db = await openDatabase();
  const stores = Array.from(new Set(ops.map((o) => o.storeName)));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    for (const op of ops) {
      tx.objectStore(op.storeName).put(op.value);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción IndexedDB abortada'));
  });
}
