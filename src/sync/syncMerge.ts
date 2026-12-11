import { CashMovement, CashSession, Customer, InventoryMovement, Product, Sale, Supplier, SyncQueueItem } from '../types';

function readProp(obj: unknown, key: string): unknown {
  if (typeof obj === 'object' && obj !== null && key in obj) {
    return Object.getOwnPropertyDescriptor(obj, key)?.value;
  }
  return undefined;
}

function isQueuePending(item: SyncQueueItem): boolean {
  return item.status === 'pending' || item.status === 'failed' || item.status === 'processing';
}

/**
 * Calcula el delta de stock pendiente en sync_queue para un producto dado,
 * de modo que al descargar el catálogo remoto no se pise el stock descontado/ajustado offline.
 */
export function computePendingStockDelta(productId: string, queue: SyncQueueItem[]): number {
  let delta = 0;
  for (const item of queue) {
    if (item.status === 'synced' || item.status === 'conflict') continue;

    if (item.entity_type === 'sale') {
      const sale = item.payload as Sale;
      for (const it of sale.items || []) {
        if (it.product_id === productId) {
          delta -= Number(it.quantity) || 0;
        }
      }
    } else if (item.entity_type === 'inventory_movement') {
      const mov = item.payload as InventoryMovement;
      if (mov.product_id === productId) {
        delta += Number(mov.quantity_delta) || 0;
      }
    }
  }
  return Number(delta.toFixed(3));
}

/**
 * Combina un producto remoto del servidor con el estado local y los deltas pendientes en cola.
 * Si el producto local tiene un product_upsert pendiente sin sincronizar, conserva los precios locales.
 */
export function mergeRemoteProductWithLocal(
  remote: Product,
  local: Product | undefined,
  queue: SyncQueueItem[]
): Product {
  const hasPendingUpsert = queue.some(
    (q) =>
      isQueuePending(q) &&
      q.entity_type === 'product_upsert' &&
      (q.payload as Product)?.id === remote.id
  );

  const pendingDelta = computePendingStockDelta(remote.id, queue);
  const adjustedStock = Number((Number(remote.stock) + pendingDelta).toFixed(3));

  if (hasPendingUpsert && local) {
    return {
      ...local,
      stock: adjustedStock,
    };
  }

  return {
    ...remote,
    cost_price: remote.cost_price ?? local?.cost_price ?? 0,
    margin_percent: remote.margin_percent ?? local?.margin_percent ?? 0,
    markup_percent: remote.markup_percent ?? local?.markup_percent ?? 0,
    stock: adjustedStock,
  };
}

export function mergeRemoteCustomerWithLocal(
  remote: Customer,
  local: Customer | undefined,
  queue: SyncQueueItem[],
  localSales?: Sale[]
): Customer {
  const hasPendingUpsert = queue.some(
    (q) =>
      isQueuePending(q) &&
      q.entity_type === 'customer_upsert' &&
      readProp(q.payload, 'id') === remote.id
  );

  let pendingBalanceDelta = 0;
  for (const q of queue) {
    if (!isQueuePending(q)) continue;
    if (q.entity_type === 'customer_payment' && readProp(q.payload, 'customer_id') === remote.id) {
      pendingBalanceDelta -= Number(readProp(q.payload, 'amount')) || 0;
    } else if (q.entity_type === 'sale' && readProp(q.payload, 'customer_id') === remote.id) {
      const payments = readProp(q.payload, 'payments');
      if (Array.isArray(payments)) {
        for (const pay of payments) {
          if (readProp(pay, 'method') === 'cuenta_corriente') {
            pendingBalanceDelta += Number(readProp(pay, 'amount')) || 0;
          }
        }
      }
    } else if (q.entity_type === 'sale_void' && readProp(q.payload, 'customer_id') === remote.id) {
      const payments = readProp(q.payload, 'payments');
      if (Array.isArray(payments)) {
        for (const pay of payments) {
          if (readProp(pay, 'method') === 'cuenta_corriente') {
            pendingBalanceDelta -= Number(readProp(pay, 'amount')) || 0;
          }
        }
      }
    } else if (q.entity_type === 'sale_return') {
      const saleId = String(readProp(q.payload, 'sale_id') || '');
      const linkedCustomerId =
        readProp(q.payload, 'customer_id') ?? (localSales ? localSales.find((s) => s.id === saleId)?.customer_id : undefined);
      if (linkedCustomerId === remote.id) {
        pendingBalanceDelta -= Number(readProp(q.payload, 'credit_refund_amount')) || 0;
      }
    }
  }

  const adjustedBalance = Number((Number(remote.balance || 0) + pendingBalanceDelta).toFixed(2));

  if (hasPendingUpsert && local) {
    return {
      ...local,
      balance: adjustedBalance,
    };
  }

  return {
    ...remote,
    balance: adjustedBalance,
  };
}

export function mergeRemoteSupplierWithLocal(
  remote: Supplier,
  local: Supplier | undefined,
  queue: SyncQueueItem[]
): Supplier {
  const hasPendingUpsert = queue.some(
    (q) =>
      isQueuePending(q) &&
      q.entity_type === 'supplier_upsert' &&
      readProp(q.payload, 'id') === remote.id
  );

  let pendingBalanceDelta = 0;
  for (const q of queue) {
    if (!isQueuePending(q)) continue;
    if (q.entity_type === 'supplier_payment' && readProp(q.payload, 'supplier_id') === remote.id) {
      pendingBalanceDelta -= Number(readProp(q.payload, 'amount')) || 0;
    } else if (q.entity_type === 'purchase' && readProp(q.payload, 'supplier_id') === remote.id) {
      const total = Number(readProp(q.payload, 'total')) || 0;
      const initial = Number(readProp(q.payload, 'initial_payment')) || 0;
      pendingBalanceDelta += Math.max(0, total - initial);
    }
  }

  const adjustedBalance = Number((Number(remote.balance || 0) + pendingBalanceDelta).toFixed(2));

  if (hasPendingUpsert && local) {
    return {
      ...local,
      balance: adjustedBalance,
    };
  }

  return {
    ...remote,
    balance: adjustedBalance,
  };
}

export function mergeRemoteSaleWithLocal(
  remote: Sale,
  local: Sale | undefined,
  queue: SyncQueueItem[]
): Sale {
  const hasPendingSaleMutation = queue.some((q) => {
    if (!isQueuePending(q)) return false;
    if (q.entity_type === 'sale' || q.entity_type === 'sale_void') {
      const qId = readProp(q.payload, 'id');
      const qTx = readProp(q.payload, 'client_tx_id');
      return qId === remote.id || qTx === remote.client_tx_id;
    }
    if (q.entity_type === 'sale_return') {
      return readProp(q.payload, 'sale_id') === remote.id;
    }
    return false;
  });

  if ((local && !local.synced) || hasPendingSaleMutation) {
    return local ? local : { ...remote, synced: true };
  }

  return {
    ...remote,
    total_cost: remote.total_cost || local?.total_cost || 0,
    synced: true,
  };
}

export function mergeRemoteCashSessionWithLocal(
  remote: CashSession,
  local: CashSession | undefined,
  queue: SyncQueueItem[]
): CashSession {
  const hasPendingSession = queue.some((q) => {
    if (!isQueuePending(q) || q.entity_type !== 'cash_session') return false;
    const qId = readProp(q.payload, 'id');
    const qTx = readProp(q.payload, 'client_tx_id');
    return qId === remote.id || qTx === remote.client_tx_id;
  });

  if ((local && !local.synced) || hasPendingSession) {
    return local ? local : { ...remote, synced: true };
  }

  return {
    ...remote,
    close_snapshot: remote.close_snapshot || local?.close_snapshot,
    synced: true,
  };
}

export function mergeRemoteCashMovementWithLocal(
  remote: CashMovement,
  local: CashMovement | undefined,
  queue: SyncQueueItem[]
): CashMovement {
  const hasPendingMovement = queue.some((q) => {
    if (!isQueuePending(q) || q.entity_type !== 'cash_movement') return false;
    const qId = readProp(q.payload, 'id');
    const qTx = readProp(q.payload, 'client_tx_id');
    return qId === remote.id || qTx === remote.client_tx_id;
  });

  if ((local && !local.synced) || hasPendingMovement) {
    return local ? local : { ...remote, synced: true };
  }

  return {
    ...remote,
    id: local ? local.id : remote.id,
    synced: true,
  };
}
