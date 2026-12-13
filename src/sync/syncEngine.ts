import { idbDelete, idbGet, idbGetAll, idbPut } from '../db/indexedDb';
import {
  AuditLog,
  CashMovement,
  CashSession,
  Customer,
  CustomerAccountMovement,
  InventoryMovement,
  Product,
  Purchase,
  Sale,
  SaleReturn,
  StoreSettings,
  Supplier,
  SupplierAccountMovement,
  SyncMetaRecord,
  SyncQueueItem,
} from '../types';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import {
  BackendHttpError,
  backendGetStoreSettings,
  backendPullCashMovements,
  backendPullCashSessions,
  backendPullCustomers,
  backendPullProducts,
  backendPullSales,
  backendPullSuppliers,
  backendSendCajaHeartbeat,
  backendSyncAuditLog,
  backendSyncCashMovement,
  backendSyncCashSession,
  backendSyncInventoryMovement,
  backendSyncPartialReturn,
  backendSyncSale,
  backendSyncSaleVoid,
  backendSyncCustomerPayment,
  backendSyncPurchase,
  backendSyncStoreSettings,
  backendSyncSupplierPayment,
  backendUpsertCustomer,
  backendUpsertProduct,
  backendUpsertSupplier,
  getBackendToken,
  isSelfHostedBackendConfigured,
} from '../services/posBackendClient';
import {
  mergeRemoteCashMovementWithLocal,
  mergeRemoteCashSessionWithLocal,
  mergeRemoteCustomerWithLocal,
  mergeRemoteProductWithLocal,
  mergeRemoteSaleWithLocal,
  mergeRemoteSupplierWithLocal,
} from './syncMerge';
import { getDeviceId } from '../utils/format';
import {
  classifySyncError,
  computeNextRetryAt,
  isQueueItemRetryReady,
  isValidServerTime,
} from './syncResilience';

export interface IncrementalPullResult {
  pulledProducts: number;
  pulledCustomers: number;
  pulledSuppliers: number;
  pulledSales: number;
  pulledCashSessions: number;
  pulledCashMovements: number;
  errors: string[];
}

export interface SyncRunResult {
  processed: number;
  succeeded: number;
  conflicts: number;
  failed: number;
  recovered: number;
  pulledProducts: number;
  pulledCustomers: number;
  pulledSuppliers: number;
  pulledSales: number;
  pulledCashSessions: number;
  pulledCashMovements: number;
  message: string;
}

export function withCursorOverlap(iso?: string, overlapSeconds = 5): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(Math.max(0, ts - overlapSeconds * 1000)).toISOString();
}

async function setSyncMeta(key: string, value: string): Promise<void> {
  const record: SyncMetaRecord = {
    key,
    value,
    updated_at: new Date().toISOString(),
  };
  await idbPut('sync_meta', record);
}

export async function getSyncMetaMap(): Promise<Record<string, string>> {
  const rows = await idbGetAll<SyncMetaRecord>('sync_meta');
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  return map;
}

/**
 * Rescata registros locales con synced === false que pudieran haber quedado fuera
 * de sync_queue por versiones anteriores o cierres abruptos.
 */
export async function recoverUnsyncedLocalRecords(): Promise<number> {
  const [queue, sales, saleReturns, purchases, supMovs, custMovs, invMovs, cashSessions, cashMovs, auditLogs] = await Promise.all([
    idbGetAll<SyncQueueItem>('sync_queue'),
    idbGetAll<Sale>('sales'),
    idbGetAll<SaleReturn>('sale_returns'),
    idbGetAll<Purchase>('purchases'),
    idbGetAll<SupplierAccountMovement>('supplier_movements'),
    idbGetAll<CustomerAccountMovement>('customer_movements'),
    idbGetAll<InventoryMovement>('inventory_movements'),
    idbGetAll<CashSession>('cash_sessions'),
    idbGetAll<CashMovement>('cash_movements'),
    idbGetAll<AuditLog>('audit_logs'),
  ]);

  const existingTxIds = new Set(queue.map((q) => q.client_tx_id));
  const now = new Date().toISOString();
  let recovered = 0;

  const enqueueIfMissing = async (
    clientTxId: string,
    entityType: SyncQueueItem['entity_type'],
    payload: unknown
  ) => {
    if (!clientTxId || existingTxIds.has(clientTxId)) return;
    existingTxIds.add(clientTxId);
    const item: SyncQueueItem = {
      id: clientTxId,
      client_tx_id: clientTxId,
      entity_type: entityType,
      payload,
      status: 'pending',
      attempts: 0,
      created_at: now,
      updated_at: now,
    };
    await idbPut('sync_queue', item);
    recovered++;
  };

  const existingSaleVoidTxIds = new Set(
    queue
      .filter((q) => q.entity_type === 'sale_void')
      .map((q) => (q.payload as Sale | undefined)?.client_tx_id)
      .filter((v): v is string => Boolean(v))
  );

  for (const s of sales) {
    if (!s.synced) {
      if (s.status === 'completed') {
        await enqueueIfMissing(s.client_tx_id, 'sale', s);
      } else if (s.status === 'voided') {
        // Si la venta fue creada y anulada offline, garantizar que primero exista 'sale' en la cola y luego 'sale_void'
        if (!existingTxIds.has(s.client_tx_id) && !existingSaleVoidTxIds.has(s.client_tx_id)) {
          await enqueueIfMissing(s.client_tx_id, 'sale', { ...s, status: 'completed', void_reason: undefined });
        }
        if (!existingSaleVoidTxIds.has(s.client_tx_id)) {
          existingSaleVoidTxIds.add(s.client_tx_id);
          await enqueueIfMissing(`${s.client_tx_id}_void`, 'sale_void', s);
        }
      } else {
        await enqueueIfMissing(s.client_tx_id, 'sale', s);
      }
    }
  }
  for (const sr of saleReturns) {
    if (!sr.synced) {
      await enqueueIfMissing(sr.client_tx_id, 'sale_return', sr);
    }
  }
  for (const pur of purchases) {
    if (!pur.synced) {
      await enqueueIfMissing(pur.client_tx_id, 'purchase', pur);
    }
  }
  for (const sm of supMovs) {
    if (!sm.synced && sm.type === 'payment' && !sm.purchase_id) {
      await enqueueIfMissing(sm.client_tx_id, 'supplier_payment', sm);
    }
  }
  for (const cm of custMovs) {
    if (!cm.synced && cm.type === 'payment') {
      await enqueueIfMissing(cm.client_tx_id, 'customer_payment', cm);
    }
  }
  for (const m of invMovs) {
    if (!m.synced) {
      await enqueueIfMissing(m.client_tx_id, 'inventory_movement', m);
    }
  }
  for (const cs of cashSessions) {
    if (!cs.synced) {
      await enqueueIfMissing(cs.client_tx_id, 'cash_session', cs);
    }
  }
  for (const cm of cashMovs) {
    if (!cm.synced) {
      await enqueueIfMissing(cm.client_tx_id, 'cash_movement', cm);
    }
  }
  for (const al of auditLogs) {
    if (!al.synced) {
      await enqueueIfMissing(al.client_tx_id, 'audit_log', al);
    }
  }

  return recovered;
}

export async function pullCatalogIncremental(forceFull = false): Promise<number> {
  if (!navigator.onLine) return 0;

  const useSelfHosted = isSelfHostedBackendConfigured && Boolean(getBackendToken());
  const useSupabase = !useSelfHosted && isSupabaseConfigured && Boolean(supabase);
  if (!useSelfHosted && !useSupabase) return 0;

  const meta = await getSyncMetaMap();
  const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_catalog_sync_at, 5);

  if (useSelfHosted) {
    const { server_time, products } = await backendPullProducts(updatedSince);
    const [queue, localProducts] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<Product>('products'),
    ]);
    const localMap = new Map(localProducts.map((p) => [p.id, p]));
    for (const remote of products) {
      const merged = mergeRemoteProductWithLocal(remote, localMap.get(remote.id), queue);
      await idbPut('products', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_catalog_sync_at', server_time);
    }
    return products.length;
  }

  if (useSupabase && supabase) {
    let query = supabase.from('products').select('*');
    if (updatedSince) {
      query = query.gte('updated_at', updatedSince);
    }
    const { data, error } = await query;
    if (error || !data) return 0;
    const [queue, localProducts] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<Product>('products'),
    ]);
    const localMap = new Map(localProducts.map((p) => [p.id, p]));
    for (const row of data) {
      const remote = row as Product;
      const merged = mergeRemoteProductWithLocal(remote, localMap.get(remote.id), queue);
      await idbPut('products', merged);
    }
    await setSyncMeta('last_catalog_sync_at', new Date().toISOString());
    return data.length;
  }

  return 0;
}

export async function pullIncrementalMultiTerminal(forceFull = false): Promise<IncrementalPullResult> {
  const result: IncrementalPullResult = {
    pulledProducts: 0,
    pulledCustomers: 0,
    pulledSuppliers: 0,
    pulledSales: 0,
    pulledCashSessions: 0,
    pulledCashMovements: 0,
    errors: [],
  };

  if (!navigator.onLine) return result;

  const useSelfHosted = isSelfHostedBackendConfigured && Boolean(getBackendToken());
  const useSupabase = !useSelfHosted && isSupabaseConfigured && Boolean(supabase);
  if (!useSelfHosted && !useSupabase) return result;

  try {
    result.pulledProducts = await pullCatalogIncremental(forceFull);
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar productos');
    }
  }

  if (!useSelfHosted) return result;

  const meta = await getSyncMetaMap();

  try {
    const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_customers_sync_at, 5);
    const { server_time, customers } = await backendPullCustomers(updatedSince);
    const [queue, localCustomers, localSales] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<Customer>('customers'),
      idbGetAll<Sale>('sales'),
    ]);
    const localMap = new Map(localCustomers.map((c) => [c.id, c]));
    for (const remote of customers) {
      const merged = mergeRemoteCustomerWithLocal(remote, localMap.get(remote.id), queue, localSales);
      await idbPut('customers', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_customers_sync_at', server_time);
    } else {
      result.errors.push('Cursor server_time inválido al descargar clientes; se conserva el cursor anterior.');
    }
    result.pulledCustomers = customers.length;
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar clientes');
    }
  }

  try {
    const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_suppliers_sync_at, 5);
    const { server_time, suppliers } = await backendPullSuppliers(updatedSince);
    const [queue, localSuppliers] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<Supplier>('suppliers'),
    ]);
    const localMap = new Map(localSuppliers.map((s) => [s.id, s]));
    for (const remote of suppliers) {
      const merged = mergeRemoteSupplierWithLocal(remote, localMap.get(remote.id), queue);
      await idbPut('suppliers', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_suppliers_sync_at', server_time);
    } else {
      result.errors.push('Cursor server_time inválido al descargar proveedores; se conserva el cursor anterior.');
    }
    result.pulledSuppliers = suppliers.length;
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar proveedores');
    }
  }

  try {
    const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_sales_sync_at, 5);
    const { server_time, sales } = await backendPullSales(updatedSince);
    const [queue, localSales] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<Sale>('sales'),
    ]);
    const localMap = new Map(localSales.map((s) => [s.id, s]));
    for (const remote of sales) {
      const merged = mergeRemoteSaleWithLocal(remote, localMap.get(remote.id), queue);
      await idbPut('sales', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_sales_sync_at', server_time);
    } else {
      result.errors.push('Cursor server_time inválido al descargar ventas; se conserva el cursor anterior.');
    }
    result.pulledSales = sales.length;
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar ventas');
    }
  }

  try {
    const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_cash_sessions_sync_at, 5);
    const { server_time, cash_sessions } = await backendPullCashSessions(updatedSince);
    const [queue, localSessions] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<CashSession>('cash_sessions'),
    ]);
    const localMap = new Map(localSessions.map((cs) => [cs.id, cs]));
    for (const remote of cash_sessions) {
      const merged = mergeRemoteCashSessionWithLocal(remote, localMap.get(remote.id), queue);
      await idbPut('cash_sessions', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_cash_sessions_sync_at', server_time);
    } else {
      result.errors.push('Cursor server_time inválido al descargar sesiones de caja; se conserva el cursor anterior.');
    }
    result.pulledCashSessions = cash_sessions.length;
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar sesiones de caja');
    }
  }

  try {
    const updatedSince = forceFull ? undefined : withCursorOverlap(meta.last_cash_movements_sync_at, 5);
    const { server_time, cash_movements } = await backendPullCashMovements(updatedSince);
    const [queue, localCashMovements] = await Promise.all([
      idbGetAll<SyncQueueItem>('sync_queue'),
      idbGetAll<CashMovement>('cash_movements'),
    ]);
    const localById = new Map(localCashMovements.map((m) => [m.id, m]));
    const localByTx = new Map(localCashMovements.map((m) => [m.client_tx_id, m]));
    for (const remote of cash_movements) {
      const existingLocal = localById.get(remote.id) || localByTx.get(remote.client_tx_id);
      const merged = mergeRemoteCashMovementWithLocal(remote, existingLocal, queue);
      await idbPut('cash_movements', merged);
    }
    if (isValidServerTime(server_time)) {
      await setSyncMeta('last_cash_movements_sync_at', server_time);
    } else {
      result.errors.push('Cursor server_time inválido al descargar movimientos de caja; se conserva el cursor anterior.');
    }
    result.pulledCashMovements = cash_movements.length;
  } catch (err) {
    if (!(err instanceof BackendHttpError && err.status === 403)) {
      result.errors.push(err instanceof Error ? err.message : 'Error al descargar movimientos de caja');
    }
  }

  return result;
}

let syncInFlightPromise: Promise<SyncRunResult> | null = null;

export async function runSyncQueue(options?: { forceFullPull?: boolean }): Promise<SyncRunResult> {
  if (syncInFlightPromise) {
    return syncInFlightPromise;
  }
  syncInFlightPromise = executeSyncQueue(options).finally(() => {
    syncInFlightPromise = null;
  });
  return syncInFlightPromise;
}

async function executeSyncQueue(options?: { forceFullPull?: boolean }): Promise<SyncRunResult> {
  const recovered = await recoverUnsyncedLocalRecords();

  if (!navigator.onLine) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: 0,
      failed: 0,
      recovered,
      pulledProducts: 0,
      pulledCustomers: 0,
      pulledSuppliers: 0,
      pulledSales: 0,
      pulledCashSessions: 0,
      pulledCashMovements: 0,
      message: 'Sin conexión a internet. Las operaciones quedan resguardadas en IndexedDB.',
    };
  }

  const useSelfHosted = isSelfHostedBackendConfigured && Boolean(getBackendToken());
  const useSupabase = !useSelfHosted && isSupabaseConfigured && Boolean(supabase);

  if (!useSelfHosted && !useSupabase) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: 0,
      failed: 0,
      recovered,
      pulledProducts: 0,
      pulledCustomers: 0,
      pulledSuppliers: 0,
      pulledSales: 0,
      pulledCashSessions: 0,
      pulledCashMovements: 0,
      message: 'Modo local activo (sin servidor remoto conectado).',
    };
  }

  const queue = await idbGetAll<SyncQueueItem>('sync_queue');
  const entityOrder = (t: SyncQueueItem['entity_type']): number => {
    if (t === 'product_upsert' || t === 'supplier_upsert' || t === 'customer_upsert') return 0;
    if (t === 'cash_session') return 1;
    if (t === 'sale_return') return 3;
    if (t === 'sale_void') return 4;
    return 2;
  };

  const nowMs = Date.now();
  const pending = queue
    .filter((q) => isQueueItemRetryReady(q, nowMs))
    .sort((a, b) => {
      const cmp = a.created_at.localeCompare(b.created_at);
      if (cmp !== 0) return cmp;
      return entityOrder(a.entity_type) - entityOrder(b.entity_type);
    });

  let succeeded = 0;
  let conflicts = 0;
  let failed = 0;

  // H-01 y H-06: registrar TODAS las ventas y maestros padre aún no confirmados en sync_queue
  // (incluyendo ítems en backoff, fallidos o en conflicto) para evitar 404/FK falsos por orden.
  const blockedSaleClientTxIds = new Set<string>();
  const blockedSaleIds = new Set<string>();
  const blockedCustomerIds = new Set<string>();
  const blockedSupplierIds = new Set<string>();
  const blockedProductIds = new Set<string>();

  const unblockConfirmedParent = (q: SyncQueueItem) => {
    if (q.entity_type === 'sale') {
      const s = q.payload as Partial<Sale> | undefined;
      if (s?.client_tx_id) blockedSaleClientTxIds.delete(s.client_tx_id);
      if (q.client_tx_id) blockedSaleClientTxIds.delete(q.client_tx_id);
      if (s?.id) blockedSaleIds.delete(s.id);
    } else if (q.entity_type === 'customer_upsert') {
      const c = q.payload as Partial<Customer> | undefined;
      if (c?.id) blockedCustomerIds.delete(c.id);
    } else if (q.entity_type === 'supplier_upsert') {
      const sup = q.payload as Partial<Supplier> | undefined;
      if (sup?.id) blockedSupplierIds.delete(sup.id);
    } else if (q.entity_type === 'product_upsert') {
      const prod = q.payload as Partial<Product> | undefined;
      if (prod?.id) blockedProductIds.delete(prod.id);
    }
  };

  for (const q of queue) {
    if (q.status === 'synced') continue;
    if (q.entity_type === 'sale') {
      const s = q.payload as Partial<Sale> | undefined;
      if (s?.client_tx_id || q.client_tx_id) blockedSaleClientTxIds.add(s?.client_tx_id || q.client_tx_id);
      if (s?.id) blockedSaleIds.add(s.id);
    } else if (q.entity_type === 'customer_upsert') {
      const c = q.payload as Partial<Customer> | undefined;
      if (c?.id) blockedCustomerIds.add(c.id);
    } else if (q.entity_type === 'supplier_upsert') {
      const sup = q.payload as Partial<Supplier> | undefined;
      if (sup?.id) blockedSupplierIds.add(sup.id);
    } else if (q.entity_type === 'product_upsert') {
      const prod = q.payload as Partial<Product> | undefined;
      if (prod?.id) blockedProductIds.add(prod.id);
    }
  }

  for (const item of pending) {
    if (item.entity_type === 'sale_void') {
      const sVoid = item.payload as Partial<Sale> | undefined;
      if (
        (sVoid?.client_tx_id && blockedSaleClientTxIds.has(sVoid.client_tx_id)) ||
        (sVoid?.id && blockedSaleIds.has(sVoid.id))
      ) {
        continue;
      }
    } else if (item.entity_type === 'sale_return') {
      const sRet = item.payload as Partial<SaleReturn> | undefined;
      if (sRet?.sale_id && blockedSaleIds.has(sRet.sale_id)) {
        continue;
      }
    } else if (item.entity_type === 'sale') {
      const s = item.payload as Partial<Sale> | undefined;
      if (s?.customer_id && blockedCustomerIds.has(s.customer_id)) {
        continue;
      }
      if (Array.isArray(s?.items) && s.items.some((it) => it.product_id && blockedProductIds.has(it.product_id))) {
        continue;
      }
    } else if (item.entity_type === 'customer_payment') {
      const cm = item.payload as Partial<CustomerAccountMovement> | undefined;
      if (cm?.customer_id && blockedCustomerIds.has(cm.customer_id)) {
        continue;
      }
    } else if (item.entity_type === 'purchase') {
      const pur = item.payload as Partial<Purchase> | undefined;
      if (pur?.supplier_id && blockedSupplierIds.has(pur.supplier_id)) {
        continue;
      }
      if (Array.isArray(pur?.items) && pur.items.some((it) => it.product_id && blockedProductIds.has(it.product_id))) {
        continue;
      }
    } else if (item.entity_type === 'supplier_payment') {
      const sm = item.payload as Partial<SupplierAccountMovement> | undefined;
      if (sm?.supplier_id && blockedSupplierIds.has(sm.supplier_id)) {
        continue;
      }
    } else if (item.entity_type === 'inventory_movement') {
      const im = item.payload as Partial<InventoryMovement> | undefined;
      if (im?.product_id && blockedProductIds.has(im.product_id)) {
        continue;
      }
    }
    try {
      await idbPut('sync_queue', { ...item, status: 'processing', updated_at: new Date().toISOString() });

      if (useSelfHosted) {
        let confirmed = false;

        if (item.entity_type === 'sale') {
          const sale = item.payload as Sale & { allow_negative_stock?: boolean };
          const res = await backendSyncSale(sale);
          if (res.status === 'synced_with_stock_conflict' || res.status === 'synced_with_credit_conflict') {
            conflicts++;
            await idbPut('sync_queue', {
              ...item,
              status: 'conflict',
              attempts: item.attempts + 1,
              conflict_details: res.credit_conflict || res.conflicts,
              last_error:
                res.status === 'synced_with_credit_conflict'
                  ? 'Venta sincronizada superando el límite de crédito del cliente. Revisar cuenta corriente.'
                  : 'Venta sincronizada con diferencia de stock en servidor. Revisar stock.',
              updated_at: new Date().toISOString(),
            });
            await idbPut('sales', { ...sale, synced: true });
            unblockConfirmedParent(item);
            continue;
          }
          await idbPut('sales', { ...sale, synced: true });
          confirmed = true;
        } else if (item.entity_type === 'sale_void') {
          const sale = item.payload as Sale & {
            void_tx_id?: string;
            void_user_name?: string;
            void_device_id?: string;
            cash_session_id?: string | null;
          };
          try {
            await backendSyncSaleVoid(sale);
            const currentLocal = await idbGet<Sale>('sales', sale.id);
            await idbPut('sales', { ...(currentLocal || sale), status: 'voided', void_reason: sale.void_reason, synced: true });
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'sale_return') {
          const ret = item.payload as SaleReturn;
          try {
            await backendSyncPartialReturn(ret);
            await idbPut('sale_returns', { ...ret, synced: true });
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'product_upsert') {
          const localProd = item.payload as Product;
          try {
            const updatedRow = await backendUpsertProduct(localProd);
            const currentLocal = await idbGet<Product>('products', localProd.id);
            if (currentLocal) {
              await idbPut('products', { ...currentLocal, version: updatedRow.version || (currentLocal.version || 1) + 1 });
            }
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'inventory_movement') {
          const mov = item.payload as InventoryMovement;
          try {
            await backendSyncInventoryMovement(mov);
            await idbPut('inventory_movements', { ...mov, synced: true });
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                error_kind: 'conflict',
                http_status: 409,
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                next_retry_at: undefined,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'cash_session') {
          const session = item.payload as CashSession;
          await backendSyncCashSession(session);
          await idbPut('cash_sessions', { ...session, synced: true });
          confirmed = true;
        } else if (item.entity_type === 'cash_movement') {
          const cm = item.payload as CashMovement;
          await backendSyncCashMovement(cm);
          await idbPut('cash_movements', { ...cm, synced: true });
          confirmed = true;
        } else if (item.entity_type === 'audit_log') {
          const log = item.payload as AuditLog;
          await backendSyncAuditLog(log);
          await idbPut('audit_logs', { ...log, synced: true });
          confirmed = true;
        } else if (item.entity_type === 'store_settings') {
          const stPayload = item.payload as StoreSettings;
          try {
            const syncRes = await backendSyncStoreSettings(stPayload);
            if (syncRes.configuracion) {
              const latestLocal = await idbGet<StoreSettings>('settings', 'default');
              if (!latestLocal || latestLocal.updated_at === stPayload.updated_at) {
                await idbPut('settings', {
                  ...stPayload,
                  id: 'default',
                  version: syncRes.configuracion.version,
                  updated_at: syncRes.configuracion.actualizado_en || stPayload.updated_at,
                });
              }
            }
            confirmed = true;
          } catch (cfgErr) {
            if (cfgErr instanceof BackendHttpError && cfgErr.status === 409) {
              const errData = (cfgErr.data || {}) as {
                server_config?: {
                  datos?: Partial<StoreSettings> | null;
                  version?: number;
                  actualizado_en?: string | null;
                };
              };
              const serverCfg = errData.server_config || (await backendGetStoreSettings().catch(() => null));
              if (serverCfg?.datos && serverCfg.datos.store_name) {
                const localCfg = await idbGet<StoreSettings>('settings', 'default');
                await idbPut('settings', {
                  id: 'default',
                  store_name: String(serverCfg.datos.store_name || localCfg?.store_name || 'NEXORA POS'),
                  address: String(serverCfg.datos.address ?? localCfg?.address ?? ''),
                  phone: String(serverCfg.datos.phone ?? localCfg?.phone ?? ''),
                  cuit_internal: String(serverCfg.datos.cuit_internal ?? localCfg?.cuit_internal ?? ''),
                  ticket_footer: String(
                    serverCfg.datos.ticket_footer ??
                      localCfg?.ticket_footer ??
                      'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!'
                  ),
                  allow_negative_stock: Boolean(
                    serverCfg.datos.allow_negative_stock ?? localCfg?.allow_negative_stock ?? false
                  ),
                  ticket_width_mm: Number(serverCfg.datos.ticket_width_mm) === 58 ? 58 : 80,
                  version: typeof serverCfg.version === 'number' ? serverCfg.version : localCfg?.version,
                  updated_at: serverCfg.actualizado_en || serverCfg.datos.updated_at || new Date().toISOString(),
                });
              }
              confirmed = true;
            } else {
              throw cfgErr;
            }
          }
        } else if (item.entity_type === 'supplier_upsert') {
          const localSup = item.payload as Supplier;
          try {
            const updatedRow = await backendUpsertSupplier(localSup);
            const currentLocal = await idbGet<Supplier>('suppliers', localSup.id);
            if (currentLocal) {
              await idbPut('suppliers', {
                ...currentLocal,
                version: updatedRow.version || (currentLocal.version || 1) + 1,
              });
            }
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                error_kind: 'conflict',
                http_status: 409,
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                next_retry_at: undefined,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'purchase') {
          const pur = item.payload as Purchase;
          try {
            await backendSyncPurchase(pur);
            await idbPut('purchases', { ...pur, synced: true });
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                error_kind: 'conflict',
                http_status: 409,
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                next_retry_at: undefined,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'supplier_payment') {
          const sm = item.payload as SupplierAccountMovement;
          await backendSyncSupplierPayment(sm);
          await idbPut('supplier_movements', { ...sm, synced: true });
          confirmed = true;
        } else if (item.entity_type === 'customer_upsert') {
          const localCus = item.payload as Customer;
          try {
            const updatedRow = await backendUpsertCustomer(localCus);
            const currentLocal = await idbGet<Customer>('customers', localCus.id);
            if (currentLocal) {
              await idbPut('customers', {
                ...currentLocal,
                version: updatedRow.version || (currentLocal.version || 1) + 1,
              });
            }
            confirmed = true;
          } catch (err) {
            if (err instanceof BackendHttpError && err.status === 409) {
              conflicts++;
              await idbPut('sync_queue', {
                ...item,
                status: 'conflict',
                error_kind: 'conflict',
                http_status: 409,
                attempts: item.attempts + 1,
                conflict_details: err.data,
                last_error: err.message,
                next_retry_at: undefined,
                updated_at: new Date().toISOString(),
              });
              continue;
            }
            throw err;
          }
        } else if (item.entity_type === 'customer_payment') {
          const cm = item.payload as CustomerAccountMovement;
          await backendSyncCustomerPayment(cm);
          await idbPut('customer_movements', { ...cm, synced: true });
          confirmed = true;
        }

        if (!confirmed) {
          throw new Error(`Operación sin manejador en Ruta A: ${item.entity_type}`);
        }

        unblockConfirmedParent(item);
        await idbDelete('sync_queue', item.id);
        succeeded++;
        continue;
      }

      // RUTA B: Supabase
      if (!supabase) continue;

      let supabaseConfirmed = false;

      if (item.entity_type === 'sale') {
        const sale = item.payload as Sale & { allow_negative_stock?: boolean };
        const { data, error } = await supabase.rpc('sync_process_sale', { payload: sale });
        if (error) throw error;

        if (data?.status === 'synced_with_stock_conflict') {
          conflicts++;
          await idbPut('sync_queue', {
            ...item,
            status: 'conflict',
            attempts: item.attempts + 1,
            conflict_details: data.conflicts,
            last_error: 'Venta sincronizada con diferencia de stock en servidor.',
            updated_at: new Date().toISOString(),
          });
          await idbPut('sales', { ...sale, synced: true });
          unblockConfirmedParent(item);
          continue;
        }

        await idbPut('sales', { ...sale, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'sale_void') {
        const sale = item.payload as Sale;
        const { error } = await supabase
          .from('sales')
          .update({ status: sale.status, void_reason: sale.void_reason })
          .eq('client_tx_id', sale.client_tx_id);
        if (error) throw error;
        await idbPut('sales', { ...sale, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'sale_return') {
        const ret = item.payload as SaleReturn;
        const { error } = await supabase.from('sale_returns').upsert(ret, { onConflict: 'client_tx_id' });
        if (error) throw error;
        await idbPut('sale_returns', { ...ret, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'product_upsert') {
        const product = item.payload as Product;
        const { error } = await supabase.from('products').upsert(product, { onConflict: 'id' });
        if (error) throw error;
        supabaseConfirmed = true;
      } else if (item.entity_type === 'inventory_movement') {
        const mov = item.payload as InventoryMovement;
        const { error } = await supabase
          .from('inventory_movements')
          .upsert(
            {
              id: mov.id,
              client_tx_id: mov.client_tx_id,
              product_id: mov.product_id,
              type: mov.type,
              quantity_delta: mov.quantity_delta,
              previous_stock: mov.previous_stock,
              new_stock: mov.new_stock,
              unit_cost: mov.unit_cost,
              supplier: mov.supplier,
              reason: mov.reason,
              user_name: mov.user_name,
              authorized_negative: mov.authorized_negative,
              created_at: mov.created_at,
            },
            { onConflict: 'client_tx_id' }
          );
        if (error) throw error;
        await idbPut('inventory_movements', { ...mov, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'cash_session') {
        const session = item.payload as CashSession;
        const { error } = await supabase.from('cash_sessions').upsert(
          {
            id: session.id,
            client_tx_id: session.client_tx_id,
            opened_by: session.opened_by,
            opened_at: session.opened_at,
            opening_amount: session.opening_amount,
            closed_by: session.closed_by,
            closed_at: session.closed_at,
            expected_cash: session.expected_cash,
            counted_cash: session.counted_cash,
            difference: session.difference,
            status: session.status,
            notes: session.notes,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        await idbPut('cash_sessions', { ...session, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'cash_movement') {
        const cm = item.payload as CashMovement;
        const { error } = await supabase.from('cash_movements').upsert(
          {
            id: cm.id,
            client_tx_id: cm.client_tx_id,
            session_id: cm.session_id,
            type: cm.type,
            amount: cm.amount,
            payment_method: cm.payment_method,
            reason: cm.reason,
            user_name: cm.user_name,
            created_at: cm.created_at,
          },
          { onConflict: 'client_tx_id' }
        );
        if (error) throw error;
        await idbPut('cash_movements', { ...cm, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'audit_log') {
        const log = item.payload as AuditLog;
        const { error } = await supabase.from('audit_logs').upsert(
          {
            id: log.id,
            client_tx_id: log.client_tx_id,
            action: log.action,
            entity_type: log.entity_type,
            entity_id: log.entity_id,
            details: log.details,
            user_name: log.user_name,
            created_at: log.created_at,
          },
          { onConflict: 'client_tx_id' }
        );
        if (error) throw error;
        await idbPut('audit_logs', { ...log, synced: true });
        supabaseConfirmed = true;
      } else if (item.entity_type === 'store_settings') {
        const st = item.payload as StoreSettings;
        const { error } = await supabase.from('store_settings').upsert({
          id: st.id,
          store_name: st.store_name,
          address: st.address,
          phone: st.phone,
          cuit_internal: st.cuit_internal,
          ticket_footer: st.ticket_footer,
          allow_negative_stock: st.allow_negative_stock,
          updated_at: st.updated_at,
        });
        if (error) throw error;
        supabaseConfirmed = true;
      }

      if (!supabaseConfirmed) {
        throw new Error(`Operación sin manejador en Supabase: ${item.entity_type}`);
      }

      if (item.entity_type === 'sale') {
        const s = item.payload as Partial<Sale> | undefined;
        if (s?.client_tx_id || item.client_tx_id) blockedSaleClientTxIds.delete(s?.client_tx_id || item.client_tx_id);
        if (s?.id) blockedSaleIds.delete(s.id);
      } else if (item.entity_type === 'customer_upsert') {
        const c = item.payload as Partial<Customer> | undefined;
        if (c?.id) blockedCustomerIds.delete(c.id);
      } else if (item.entity_type === 'supplier_upsert') {
        const sup = item.payload as Partial<Supplier> | undefined;
        if (sup?.id) blockedSupplierIds.delete(sup.id);
      } else if (item.entity_type === 'product_upsert') {
        const prod = item.payload as Partial<Product> | undefined;
        if (prod?.id) blockedProductIds.delete(prod.id);
      }

      await idbDelete('sync_queue', item.id);
      succeeded++;
    } catch (err) {
      if (item.entity_type === 'sale') {
        const failedSaleTxId = (item.payload as Sale | undefined)?.client_tx_id || item.client_tx_id;
        if (failedSaleTxId) blockedSaleClientTxIds.add(failedSaleTxId);
      }
      const classified = classifySyncError(err);

      if (classified.kind === 'auth') {
        failed++;
        await idbPut('sync_queue', {
          ...item,
          status: 'failed',
          error_kind: 'auth',
          http_status: 401,
          last_error: 'Sesión expirada o no autorizada. Iniciá sesión nuevamente para continuar.',
          next_retry_at: undefined,
          updated_at: new Date().toISOString(),
        });
        // Detener el envío del resto de la cola sin marcarlas como error permanente
        break;
      }

      if (classified.kind === 'conflict') {
        conflicts++;
        await idbPut('sync_queue', {
          ...item,
          status: 'conflict',
          error_kind: 'conflict',
          http_status: 409,
          attempts: item.attempts + 1,
          last_error: classified.message,
          next_retry_at: undefined,
          updated_at: new Date().toISOString(),
        });
        continue;
      }

      failed++;
      const nextAttempts = item.attempts + 1;
      if (classified.kind === 'permanent') {
        await idbPut('sync_queue', {
          ...item,
          status: 'failed',
          error_kind: 'permanent',
          http_status: classified.status,
          attempts: nextAttempts,
          last_error: classified.message,
          next_retry_at: undefined,
          updated_at: new Date().toISOString(),
        });
        continue;
      }

      const nextRetryAt = computeNextRetryAt(nextAttempts, { retryAfterMs: classified.retryAfterMs });
      await idbPut('sync_queue', {
        ...item,
        status: 'failed',
        error_kind: 'temporary',
        http_status: classified.status,
        attempts: nextAttempts,
        last_error: classified.message,
        next_retry_at: nextRetryAt,
        updated_at: new Date().toISOString(),
      });
    }
  }

  let pullResult: IncrementalPullResult = {
    pulledProducts: 0,
    pulledCustomers: 0,
    pulledSuppliers: 0,
    pulledSales: 0,
    pulledCashSessions: 0,
    pulledCashMovements: 0,
    errors: [],
  };
  try {
    pullResult = await pullIncrementalMultiTerminal(Boolean(options?.forceFullPull));
    if (useSelfHosted) {
      const remainingQueue = await idbGetAll<SyncQueueItem>('sync_queue');
      const hasPendingSettings = remainingQueue.some((q) => q.entity_type === 'store_settings');
      if (!hasPendingSettings) {
        try {
          const remoteCfg = await backendGetStoreSettings();
          if (remoteCfg?.datos && remoteCfg.datos.store_name) {
            const localCfg = await idbGet<StoreSettings>('settings', 'default');
            const remoteUpdated = remoteCfg.actualizado_en || remoteCfg.datos.updated_at || '';
            const localUpdated = localCfg?.updated_at || '';
            const remoteVersion = typeof remoteCfg.version === 'number' ? remoteCfg.version : 0;
            const localVersion = typeof localCfg?.version === 'number' ? localCfg.version : 0;
            if (
              !localCfg ||
              remoteVersion > localVersion ||
              (remoteVersion === localVersion && remoteUpdated && remoteUpdated > localUpdated)
            ) {
              await idbPut('settings', {
                id: 'default',
                store_name: String(remoteCfg.datos.store_name || localCfg?.store_name || 'NEXORA POS'),
                address: String(remoteCfg.datos.address ?? localCfg?.address ?? ''),
                phone: String(remoteCfg.datos.phone ?? localCfg?.phone ?? ''),
                cuit_internal: String(remoteCfg.datos.cuit_internal ?? localCfg?.cuit_internal ?? ''),
                ticket_footer: String(
                  remoteCfg.datos.ticket_footer ??
                    localCfg?.ticket_footer ??
                    'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!'
                ),
                allow_negative_stock: Boolean(
                  remoteCfg.datos.allow_negative_stock ?? localCfg?.allow_negative_stock ?? false
                ),
                ticket_width_mm: Number(remoteCfg.datos.ticket_width_mm) === 58 ? 58 : 80,
                version: remoteVersion || undefined,
                updated_at: remoteUpdated || new Date().toISOString(),
              });
            }
          }
        } catch {
          // No interrumpir sincronización comercial si falla lectura de configuración
        }
      }

      try {
        const hb = await backendSendCajaHeartbeat({ device_id: getDeviceId() });
        await setSyncMeta('terminal_activa', hb.activa ? 'true' : 'false');
      } catch {
        // Heartbeat no bloqueante
      }
    }
    await setSyncMeta('last_sync_at', new Date().toISOString());
    const syncErrorMsg =
      failed > 0
        ? `${failed} operación(es) con error.`
        : pullResult.errors.length > 0
          ? pullResult.errors[0]
          : '';
    await setSyncMeta('last_sync_error', syncErrorMsg);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Error al descargar datos remotos';
    await setSyncMeta('last_sync_error', msg);
  }

  const totalPulled =
    pullResult.pulledProducts +
    pullResult.pulledCustomers +
    pullResult.pulledSuppliers +
    pullResult.pulledSales +
    pullResult.pulledCashSessions +
    pullResult.pulledCashMovements;

  return {
    processed: pending.length,
    succeeded,
    conflicts,
    failed,
    recovered,
    pulledProducts: pullResult.pulledProducts,
    pulledCustomers: pullResult.pulledCustomers,
    pulledSuppliers: pullResult.pulledSuppliers,
    pulledSales: pullResult.pulledSales,
    pulledCashSessions: pullResult.pulledCashSessions,
    pulledCashMovements: pullResult.pulledCashMovements,
    message:
      pending.length === 0
        ? totalPulled > 0
          ? pullResult.pulledProducts > 0 && totalPulled === pullResult.pulledProducts
            ? `Catálogo actualizado (${pullResult.pulledProducts} productos).`
            : `Sincronización incremental: ${pullResult.pulledProducts} prod., ${pullResult.pulledCustomers} cli., ${pullResult.pulledSuppliers} prov., ${pullResult.pulledSales} vtas., ${pullResult.pulledCashSessions} cajas, ${pullResult.pulledCashMovements} mov.`
          : 'Todo sincronizado.'
        : `Sincronizadas: ${succeeded}, Conflictos: ${conflicts}, Fallidas: ${failed}.`,
  };
}

export async function pullCatalogFromSupabase(): Promise<number> {
  return pullCatalogIncremental(true);
}
