import {
  AuditLog,
  CashMovement,
  CashMovementType,
  CashSession,
  InventoryMovement,
  InventoryMovementType,
  Product,
  Sale,
  SaleItem,
  SalePayment,
  StoreSettings,
  SyncEntityType,
  SyncQueueItem,
} from '../types';
import {
  calculateMarginPercent,
  generateReceiptNumber,
  generateUUID,
  getDeviceId,
} from '../utils/format';
import { idbGet, idbGetAll, idbPut } from './indexedDb';

const DEFAULT_SETTINGS: StoreSettings = {
  id: 'default',
  store_name: 'MI ALMACÉN',
  address: '',
  phone: '',
  cuit_internal: '',
  ticket_footer: 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!',
  allow_negative_stock: false,
  ticket_width_mm: 80,
  updated_at: new Date().toISOString(),
};

export async function getStoreSettings(): Promise<StoreSettings> {
  const existing = await idbGet<StoreSettings>('settings', 'default');
  if (existing) return existing;
  await idbPut('settings', DEFAULT_SETTINGS);
  return DEFAULT_SETTINGS;
}

export async function saveStoreSettings(
  settings: StoreSettings,
  userName: string
): Promise<StoreSettings> {
  const updated: StoreSettings = {
    ...settings,
    id: 'default',
    updated_at: new Date().toISOString(),
  };
  await idbPut('settings', updated);
  await enqueueSync('store_settings', updated);
  await addAuditLog('ACTUALIZAR_CONFIGURACION', 'settings', 'default', { store_name: updated.store_name }, userName);
  return updated;
}

export async function enqueueSync(
  entityType: SyncEntityType,
  payload: unknown,
  clientTxId?: string
): Promise<SyncQueueItem> {
  const now = new Date().toISOString();
  const txId = clientTxId || generateUUID();
  const item: SyncQueueItem = {
    id: txId,
    client_tx_id: txId,
    entity_type: entityType,
    payload,
    status: 'pending',
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
  await idbPut('sync_queue', item);
  return item;
}

export async function addAuditLog(
  action: string,
  entityType: AuditLog['entity_type'],
  entityId: string,
  details: Record<string, unknown>,
  userName: string
): Promise<AuditLog> {
  const log: AuditLog = {
    id: generateUUID(),
    client_tx_id: generateUUID(),
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    user_name: userName,
    synced: false,
    created_at: new Date().toISOString(),
  };
  await idbPut('audit_logs', log);
  await enqueueSync('audit_log', log, log.client_tx_id);
  return log;
}

export async function upsertProduct(
  input: Omit<Product, 'created_at' | 'updated_at' | 'margin_percent'> & {
    created_at?: string;
  },
  userName: string
): Promise<Product> {
  const now = new Date().toISOString();
  const existing = await idbGet<Product>('products', input.id);
  const margin = calculateMarginPercent(input.cost_price, input.sale_price);

  const product: Product = {
    ...input,
    margin_percent: margin,
    created_at: existing?.created_at || input.created_at || now,
    updated_at: now,
  };

  await idbPut('products', product);
  await enqueueSync('product_upsert', product);

  if (existing && (existing.sale_price !== product.sale_price || existing.cost_price !== product.cost_price)) {
    await addAuditLog(
      'MODIFICACION_PRECIO',
      'product',
      product.id,
      {
        product_name: product.name,
        old_cost: existing.cost_price,
        new_cost: product.cost_price,
        old_sale: existing.sale_price,
        new_sale: product.sale_price,
      },
      userName
    );
  } else if (!existing) {
    await addAuditLog(
      'ALTA_PRODUCTO',
      'product',
      product.id,
      { product_name: product.name, stock: product.stock, sale_price: product.sale_price },
      userName
    );
  }

  return product;
}

export async function toggleProductActive(
  productId: string,
  active: boolean,
  userName: string
): Promise<Product> {
  const existing = await idbGet<Product>('products', productId);
  if (!existing) throw new Error('Producto no encontrado.');
  const updated: Product = { ...existing, active, updated_at: new Date().toISOString() };
  await idbPut('products', updated);
  await enqueueSync('product_upsert', updated);
  await addAuditLog(
    active ? 'REACTIVAR_PRODUCTO' : 'DESACTIVAR_PRODUCTO',
    'product',
    productId,
    { product_name: existing.name },
    userName
  );
  return updated;
}

export async function registerInventoryMovement(params: {
  productId: string;
  type: InventoryMovementType;
  quantityDelta: number;
  reason: string;
  userName: string;
  unitCost?: number;
  supplier?: string;
  authorizedNegative?: boolean;
}): Promise<{ product: Product; movement: InventoryMovement }> {
  const product = await idbGet<Product>('products', params.productId);
  if (!product) throw new Error('Producto no encontrado.');

  const settings = await getStoreSettings();
  const prevStock = Number(product.stock);
  const newStock = Number((prevStock + params.quantityDelta).toFixed(3));

  if (newStock < 0 && !settings.allow_negative_stock && !params.authorizedNegative) {
    throw new Error(
      `Stock insuficiente para "${product.name}". Disponible: ${prevStock}. Se requiere autorización para stock negativo.`
    );
  }

  const now = new Date().toISOString();
  const updatedProduct: Product = {
    ...product,
    stock: newStock,
    cost_price: params.unitCost && params.unitCost > 0 ? params.unitCost : product.cost_price,
    margin_percent: calculateMarginPercent(
      params.unitCost && params.unitCost > 0 ? params.unitCost : product.cost_price,
      product.sale_price
    ),
    updated_at: now,
  };

  const clientTxId = generateUUID();
  const movement: InventoryMovement = {
    id: generateUUID(),
    client_tx_id: clientTxId,
    product_id: product.id,
    product_name: product.name,
    type: params.type,
    quantity_delta: params.quantityDelta,
    previous_stock: prevStock,
    new_stock: newStock,
    unit_cost: params.unitCost,
    supplier: params.supplier,
    reason: params.reason,
    user_name: params.userName,
    authorized_negative: Boolean(params.authorizedNegative && newStock < 0),
    synced: false,
    created_at: now,
  };

  await idbPut('products', updatedProduct);
  await idbPut('inventory_movements', movement);
  await enqueueSync('product_upsert', updatedProduct);
  await enqueueSync('inventory_movement', movement, clientTxId);

  if (params.type === 'adjustment' || newStock < 0) {
    await addAuditLog(
      newStock < 0 ? 'AJUSTE_STOCK_NEGATIVO_AUTORIZADO' : 'AJUSTE_INVENTARIO',
      'inventory',
      product.id,
      {
        product_name: product.name,
        previous_stock: prevStock,
        new_stock: newStock,
        delta: params.quantityDelta,
        reason: params.reason,
      },
      params.userName
    );
  }

  return { product: updatedProduct, movement };
}

export async function completeSale(params: {
  items: SaleItem[];
  payments: SalePayment[];
  discountTotal: number;
  cashSessionId: string | null;
  userName: string;
  allowNegativeOverride?: boolean;
}): Promise<Sale> {
  if (params.items.length === 0) {
    throw new Error('El carrito está vacío.');
  }

  const settings = await getStoreSettings();
  const allowNeg = settings.allow_negative_stock || Boolean(params.allowNegativeOverride);

  // Verificar stock antes de confirmar
  const productsToUpdate: { product: Product; prevStock: number; newStock: number; qty: number }[] = [];
  for (const item of params.items) {
    const product = await idbGet<Product>('products', item.product_id);
    if (!product) throw new Error(`Producto no encontrado: ${item.product_name}`);
    const newStock = Number((product.stock - item.quantity).toFixed(3));
    if (newStock < 0 && !allowNeg) {
      throw new Error(
        `Stock insuficiente para "${product.name}" (disponible: ${product.stock}, solicitado: ${item.quantity}).`
      );
    }
    productsToUpdate.push({
      product,
      prevStock: product.stock,
      newStock,
      qty: item.quantity,
    });
  }

  const subtotal = Number(
    params.items.reduce((acc, it) => acc + it.unit_price * it.quantity, 0).toFixed(2)
  );
  const itemDiscounts = Number(
    params.items.reduce((acc, it) => acc + (it.discount || 0), 0).toFixed(2)
  );
  const totalDiscount = Number((itemDiscounts + params.discountTotal).toFixed(2));
  const total = Math.max(0, Number((subtotal - totalDiscount).toFixed(2)));
  const totalCost = Number(
    params.items.reduce((acc, it) => acc + it.unit_cost * it.quantity, 0).toFixed(2)
  );
  const totalPaid = Number(
    params.payments.reduce((acc, p) => acc + p.amount, 0).toFixed(2)
  );

  if (totalPaid + 0.01 < total) {
    throw new Error('El monto abonado es menor al total de la venta.');
  }

  const changeGiven = Math.max(0, Number((totalPaid - total).toFixed(2)));
  const now = new Date().toISOString();
  const clientTxId = generateUUID();

  const sale: Sale = {
    id: generateUUID(),
    client_tx_id: clientTxId,
    receipt_number: generateReceiptNumber(),
    cash_session_id: params.cashSessionId,
    items: params.items,
    payments: params.payments,
    subtotal,
    discount_total: totalDiscount,
    total,
    total_cost: totalCost,
    change_given: changeGiven,
    status: 'completed',
    user_name: params.userName,
    device_id: getDeviceId(),
    synced: false,
    created_at: now,
  };

  await idbPut('sales', sale);

  for (const entry of productsToUpdate) {
    const updatedProd: Product = {
      ...entry.product,
      stock: entry.newStock,
      updated_at: now,
    };
    await idbPut('products', updatedProd);

    const mov: InventoryMovement = {
      id: generateUUID(),
      client_tx_id: `${clientTxId}_item_${entry.product.id}`,
      product_id: entry.product.id,
      product_name: entry.product.name,
      type: 'sale',
      quantity_delta: -entry.qty,
      previous_stock: entry.prevStock,
      new_stock: entry.newStock,
      reason: `Venta ${sale.receipt_number}`,
      user_name: params.userName,
      authorized_negative: entry.newStock < 0,
      synced: false,
      created_at: now,
    };
    await idbPut('inventory_movements', mov);
  }

  await enqueueSync(
    'sale',
    { ...sale, allow_negative_stock: allowNeg },
    clientTxId
  );

  return sale;
}

export async function voidOrReturnSale(
  saleId: string,
  newStatus: 'voided' | 'returned',
  reason: string,
  userName: string
): Promise<Sale> {
  const sale = await idbGet<Sale>('sales', saleId);
  if (!sale) throw new Error('Venta no encontrada.');
  if (sale.status !== 'completed') {
    throw new Error('Esta operación ya fue anulada o devuelta.');
  }
  if (!reason.trim()) {
    throw new Error('Debe ingresar un motivo para registrar la anulación o devolución.');
  }

  const now = new Date().toISOString();
  const updatedSale: Sale = {
    ...sale,
    status: newStatus,
    void_reason: reason.trim(),
    synced: false,
  };
  await idbPut('sales', updatedSale);

  // Reintegrar stock automáticamente
  for (const item of sale.items) {
    const prod = await idbGet<Product>('products', item.product_id);
    if (prod) {
      const prevStock = prod.stock;
      const newStock = Number((prevStock + item.quantity).toFixed(3));
      const updatedProd: Product = { ...prod, stock: newStock, updated_at: now };
      await idbPut('products', updatedProd);

      const mov: InventoryMovement = {
        id: generateUUID(),
        client_tx_id: generateUUID(),
        product_id: prod.id,
        product_name: prod.name,
        type: 'return',
        quantity_delta: item.quantity,
        previous_stock: prevStock,
        new_stock: newStock,
        reason: `${newStatus === 'voided' ? 'Anulación' : 'Devolución'} ${sale.receipt_number}: ${reason}`,
        user_name: userName,
        authorized_negative: false,
        synced: false,
        created_at: now,
      };
      await idbPut('inventory_movements', mov);
      await enqueueSync('product_upsert', updatedProd);
      await enqueueSync('inventory_movement', mov, mov.client_tx_id);
    }
  }

  await enqueueSync('sale_void', updatedSale);
  await addAuditLog(
    newStatus === 'voided' ? 'ANULACION_VENTA' : 'DEVOLUCION_VENTA',
    'sale',
    sale.id,
    { receipt_number: sale.receipt_number, total: sale.total, reason },
    userName
  );

  return updatedSale;
}

export async function openCashSession(
  openingAmount: number,
  userName: string,
  notes = ''
): Promise<CashSession> {
  const all = await idbGetAll<CashSession>('cash_sessions');
  if (all.some((s) => s.status === 'open')) {
    throw new Error('Ya existe una caja abierta. Debe cerrarla antes de abrir una nueva.');
  }

  const clientTxId = generateUUID();
  const session: CashSession = {
    id: generateUUID(),
    client_tx_id: clientTxId,
    opened_by: userName,
    opened_at: new Date().toISOString(),
    opening_amount: Number(openingAmount.toFixed(2)),
    status: 'open',
    notes,
    synced: false,
  };

  await idbPut('cash_sessions', session);
  await enqueueSync('cash_session', session, clientTxId);
  await addAuditLog('APERTURA_CAJA', 'cash', session.id, { opening_amount: openingAmount }, userName);
  return session;
}

export async function addCashMovement(params: {
  sessionId: string;
  type: CashMovementType;
  amount: number;
  reason: string;
  userName: string;
}): Promise<CashMovement> {
  if (params.amount <= 0) throw new Error('El monto debe ser mayor a cero.');
  if (!params.reason.trim()) throw new Error('Debe indicar el motivo del movimiento.');

  const clientTxId = generateUUID();
  const movement: CashMovement = {
    id: generateUUID(),
    client_tx_id: clientTxId,
    session_id: params.sessionId,
    type: params.type,
    amount: Number(params.amount.toFixed(2)),
    payment_method: 'efectivo',
    reason: params.reason.trim(),
    user_name: params.userName,
    synced: false,
    created_at: new Date().toISOString(),
  };

  await idbPut('cash_movements', movement);
  await enqueueSync('cash_movement', movement, clientTxId);
  await addAuditLog(
    `CAJA_${params.type.toUpperCase()}`,
    'cash',
    params.sessionId,
    { amount: movement.amount, reason: movement.reason },
    params.userName
  );
  return movement;
}

export async function closeCashSession(params: {
  sessionId: string;
  countedCash: number;
  expectedCash: number;
  userName: string;
  notes?: string;
}): Promise<CashSession> {
  const session = await idbGet<CashSession>('cash_sessions', params.sessionId);
  if (!session || session.status !== 'open') {
    throw new Error('La sesión de caja no está abierta.');
  }

  const difference = Number((params.countedCash - params.expectedCash).toFixed(2));
  const closed: CashSession = {
    ...session,
    status: 'closed',
    closed_by: params.userName,
    closed_at: new Date().toISOString(),
    expected_cash: Number(params.expectedCash.toFixed(2)),
    counted_cash: Number(params.countedCash.toFixed(2)),
    difference,
    notes: params.notes || session.notes,
    synced: false,
  };

  await idbPut('cash_sessions', closed);
  await enqueueSync('cash_session', closed, generateUUID());
  await addAuditLog(
    'CIERRE_CAJA',
    'cash',
    closed.id,
    {
      expected_cash: closed.expected_cash,
      counted_cash: closed.counted_cash,
      difference,
    },
    params.userName
  );
  return closed;
}
