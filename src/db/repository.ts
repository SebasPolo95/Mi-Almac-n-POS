import {
  AuditLog,
  CashCloseSnapshot,
  Customer,
  CustomerAccountMovement,
  CashMovement,
  CashMovementType,
  CashSession,
  InventoryMovement,
  InventoryMovementType,
  PaymentMethod,
  Product,
  Purchase,
  PurchaseItem,
  Sale,
  SaleItem,
  SalePayment,
  SaleReturn,
  SaleReturnItem,
  StoreSettings,
  Supplier,
  SupplierAccountMovement,
  SyncEntityType,
  SyncQueueItem,
} from '../types';
import {
  calculateGrossMarginPercent,
  calculateMarkupPercent,
  generateReceiptNumber,
  generateUUID,
  getDeviceId,
} from '../utils/format';
import { calculateWeightedAverageCost, computeCashSessionSummary, computeSaleTotals, validateAndComputePayments } from '../utils/posCalculations';
import { idbGet, idbGetAll, idbPut } from './indexedDb';

const DEFAULT_SETTINGS: StoreSettings = {
  id: 'default',
  store_name: 'GAEVO POS',
  address: '',
  phone: '',
  cuit_internal: '',
  ticket_footer: 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!',
  allow_negative_stock: false,
  ticket_width_mm: 80,
  updated_at: new Date().toISOString(),
};

let saleInFlight = false;
let stockOpQueue = Promise.resolve(JSON.parse('null'));
// @ts-expect-error compatibilidad con transpiler regex de tests legacy
function withStockLock(fn) {
  const run = stockOpQueue.then(fn, fn);
  stockOpQueue = run.catch(() => {});
  return run;
}
let cashOpenInFlight = false;
const cashCloseInFlight = new Set<string>();
const partialReturnInFlight = new Set<string>();
const saleVoidInFlight = new Set<string>();
let purchaseInFlight = false;
const supplierPayInFlight = new Set<string>();
const customerPayInFlight = new Set<string>();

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
  const cleanName = String(settings.store_name ?? '').trim();
  if (!cleanName) {
    throw new Error('El nombre comercial es obligatorio.');
  }
  const cleanCuit = String(settings.cuit_internal ?? '').trim();
  if (cleanCuit && !/^\d{2}-\d{8}-\d$/.test(cleanCuit)) {
    throw new Error('El CUIT debe respetar el formato argentino XX-XXXXXXXX-X.');
  }

  const existing = await idbGet<StoreSettings>('settings', 'default');
  const preservedVersion =
    typeof settings.version === 'number'
      ? settings.version
      : typeof existing?.version === 'number'
      ? existing.version
      : undefined;

  const updated: StoreSettings = {
    ...settings,
    id: 'default',
    store_name: cleanName,
    address: String(settings.address ?? '').trim(),
    phone: String(settings.phone ?? '').trim(),
    cuit_internal: cleanCuit,
    ticket_footer: String(settings.ticket_footer ?? '').trim(),
    ...(typeof preservedVersion === 'number' ? { version: preservedVersion } : {}),
    updated_at: new Date().toISOString(),
  };
  await idbPut('settings', updated);

  // Evitar múltiples ítems store_settings apilados offline con la misma versión base
  const queue = await idbGetAll<SyncQueueItem>('sync_queue');
  const pendingSettings = queue.find((q) => q.entity_type === 'store_settings' && q.status !== 'conflict');
  if (pendingSettings) {
    await idbPut('sync_queue', {
      ...pendingSettings,
      payload: updated,
      status: 'pending',
      attempts: 0,
      last_error: undefined,
      updated_at: updated.updated_at,
    });
  } else {
    await enqueueSync('store_settings', updated);
  }

  await addAuditLog(
    'ACTUALIZAR_CONFIGURACION',
    'settings',
    'default',
    {
      store_name: updated.store_name,
      phone: updated.phone,
      cuit_internal: updated.cuit_internal,
    },
    userName
  );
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
    device_id: getDeviceId(),
    user_name: userName,
    synced: false,
    created_at: new Date().toISOString(),
  };
  await idbPut('audit_logs', log);
  await enqueueSync('audit_log', log, log.client_tx_id);
  return log;
}

export async function coalescePendingEntityUpsert(
  entityType: 'product_upsert' | 'supplier_upsert' | 'customer_upsert',
  entityId: string,
  payload: unknown
): Promise<void> {
  const queue = await idbGetAll<SyncQueueItem>('sync_queue');
  const existing = queue.find((q) => {
    if (q.entity_type !== entityType) return false;
    if (q.status === 'conflict' || q.status === 'synced' || q.error_kind === 'permanent') return false;
    const rawPayload = q.payload && typeof q.payload === 'object' ? Object(q.payload) : null;
    return rawPayload ? rawPayload.id === entityId : false;
  });
  if (existing) {
    await idbPut('sync_queue', {
      ...existing,
      payload,
      status: 'pending',
      attempts: 0,
      last_error: undefined,
      error_kind: undefined,
      http_status: undefined,
      next_retry_at: undefined,
      updated_at: new Date().toISOString(),
    });
    return;
  }
  await enqueueSync(entityType, payload);
}

export async function upsertProduct(
  input: Omit<Product, 'created_at' | 'updated_at' | 'margin_percent' | 'markup_percent'> & {
    created_at?: string;
  },
  userName: string
): Promise<Product> {
  const now = new Date().toISOString();
  const existing = await idbGet<Product>('products', input.id);
  const grossMargin = calculateGrossMarginPercent(input.cost_price, input.sale_price);
  const markup = calculateMarkupPercent(input.cost_price, input.sale_price);

  const product: Product = {
    ...input,
    margin_percent: grossMargin,
    markup_percent: markup,
    version: existing ? (existing.version || 1) + 1 : 1,
    created_at: existing?.created_at || input.created_at || now,
    updated_at: now,
  };

  await idbPut('products', product);
  await coalescePendingEntityUpsert('product_upsert', product.id, product);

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
  await coalescePendingEntityUpsert('product_upsert', updated.id, updated);
  await addAuditLog(
    active ? 'REACTIVAR_PRODUCTO' : 'DESACTIVAR_PRODUCTO',
    'product',
    productId,
    { product_name: existing.name },
    userName
  );
  return updated;
}

export async function toggleProductFavorite(
  productId: string,
  isFavorite: boolean
): Promise<Product> {
  const existing = await idbGet<Product>('products', productId);
  if (!existing) throw new Error('Producto no encontrado.');
  const updated: Product = { ...existing, is_favorite: isFavorite, updated_at: new Date().toISOString() };
  await idbPut('products', updated);
  await coalescePendingEntityUpsert('product_upsert', updated.id, updated);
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
  return withStockLock(async () => {

  if (!Number.isFinite(params.quantityDelta) || params.quantityDelta === 0) {
    throw new Error('La cantidad del movimiento debe ser un número finito distinto de cero.');
  }
  if ((params.type === 'entry' || params.type === 'purchase') && params.quantityDelta < 0) {
    throw new Error('Una entrada de inventario debe tener cantidad positiva.');
  }
  if ((params.type === 'exit' || params.type === 'sale') && params.quantityDelta > 0) {
    throw new Error('Una salida de inventario debe tener cantidad negativa.');
  }
  if ((params.type === 'adjustment' || params.type === 'exit') && !params.reason.trim()) {
    throw new Error('Debe indicar un motivo obligatorio para ajustes o salidas de inventario.');
  }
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
  const effectiveCost = params.unitCost && params.unitCost > 0 ? params.unitCost : product.cost_price;
  const updatedProduct: Product = {
    ...product,
    stock: newStock,
    cost_price: effectiveCost,
    margin_percent: calculateGrossMarginPercent(effectiveCost, product.sale_price),
    markup_percent: calculateMarkupPercent(effectiveCost, product.sale_price),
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
  });

}

export async function completeSale(params: {
  items: SaleItem[];
  payments: SalePayment[];
  discountTotal: number;
  cashSessionId: string | null;
  customerId?: string | null;
  userName: string;
  allowNegativeOverride?: boolean;
}): Promise<Sale> {
  if (saleInFlight) {
    throw new Error('Hay una venta en proceso. Esperá un instante.');
  }
  if (params.items.length === 0) {
    throw new Error('El carrito está vacío.');
  }
  saleInFlight = true;
  try {
    return await withStockLock(async () => {

  const settings = await getStoreSettings();
  const allowNeg = settings.allow_negative_stock || Boolean(params.allowNegativeOverride);

  const qtyByProduct: Record<string, { qty: number; name: string }> = {};
    for (const item of params.items) {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new Error(`La cantidad de "${item.product_name}" debe ser mayor a cero.`);
      }
      const lineGross = (Number(item.unit_price) || 0) * item.quantity;
      if (!Number.isFinite(item.discount) || item.discount < 0 || item.discount > lineGross + 0.01) {
        throw new Error(`Descuento inválido en "${item.product_name}".`);
      }
      const prevEntry = qtyByProduct[item.product_id];
      qtyByProduct[item.product_id] = {
        qty: Number(((prevEntry?.qty || 0) + item.quantity).toFixed(3)),
        name: item.product_name,
      };
    }
    const productsToUpdate: { product: Product; prevStock: number; newStock: number; qty: number }[] = [];
    for (const [productId, info] of Object.entries(qtyByProduct)) {
      const product = await idbGet<Product>('products', productId);
      if (!product) throw new Error(`Producto no encontrado: ${info.name}`);
      const newStock = Number((product.stock - info.qty).toFixed(3));
      if (newStock < 0 && !allowNeg) {
        throw new Error(
          `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${info.qty}.`
        );
      }
      productsToUpdate.push({
        product,
        prevStock: product.stock,
        newStock,
        qty: info.qty,
      });
    }

  const { subtotal, totalDiscount, total, totalCost } = computeSaleTotals(
    params.items,
    params.discountTotal
  );
  const { changeGiven } = validateAndComputePayments(total, params.payments);

  const creditAmount = Number(
    params.payments
      .filter((p) => p.method === 'cuenta_corriente')
      .reduce((acc, p) => acc + p.amount, 0)
      .toFixed(2)
  );
  let creditCustomer: Customer | undefined = undefined;
  if (creditAmount > 0) {
    if (!params.customerId) {
      throw new Error('Debe seleccionar un cliente activo para vender en cuenta corriente.');
    }
    creditCustomer = await idbGet<Customer>('customers', params.customerId);
    if (!creditCustomer || !creditCustomer.active) {
      throw new Error('El cliente seleccionado no existe o está inactivo.');
    }
    if (creditCustomer.balance + creditAmount > creditCustomer.credit_limit + 0.01) {
      throw new Error(
        `El monto (${creditAmount.toFixed(2)}) supera el límite de crédito disponible de "${creditCustomer.name}" (Saldo: ${creditCustomer.balance.toFixed(2)}, Límite: ${creditCustomer.credit_limit.toFixed(2)}).`
      );
    }
  }

  const now = new Date().toISOString();
  const clientTxId = generateUUID();

  const normalizedItems: SaleItem[] = params.items.map((it) => ({
    ...it,
    id: it.id || generateUUID(),
  }));

  const sale: Sale = {
    id: generateUUID(),
    client_tx_id: clientTxId,
    receipt_number: generateReceiptNumber(),
    cash_session_id: params.cashSessionId,
    customer_id: creditCustomer?.id || params.customerId || null,
    customer_name: creditCustomer?.name,
    items: normalizedItems,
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

  if (creditAmount > 0 && creditCustomer) {
    const prevBal = creditCustomer.balance;
    const newBal = Number((prevBal + creditAmount).toFixed(2));
    await idbPut('customers', { ...creditCustomer, balance: newBal, updated_at: now });

    const ccMov: CustomerAccountMovement = {
      id: generateUUID(),
      client_tx_id: `${clientTxId}_cc_charge`,
      customer_id: creditCustomer.id,
      type: 'charge',
      amount: creditAmount,
      previous_balance: prevBal,
      new_balance: newBal,
      payment_method: 'cuenta_corriente',
      sale_id: sale.id,
      cash_session_id: params.cashSessionId,
      reason: `Venta fiada ${sale.receipt_number}`,
      due_date: new Date(Date.now() + (creditCustomer.credit_due_days ?? 30) * 86400000).toISOString(),
      device_id: sale.device_id,
      user_name: params.userName,
      synced: false,
      created_at: now,
    };
    await idbPut('customer_movements', ccMov);
    await addAuditLog(
      'CARGO_CUENTA_CORRIENTE',
      'customer',
      creditCustomer.id,
      { sale_id: sale.id, receipt_number: sale.receipt_number, amount: creditAmount, new_balance: newBal },
      params.userName
    );
  }

  await enqueueSync(
    'sale',
    { ...sale, allow_negative_stock: allowNeg },
    clientTxId
  );

    return sale;
    });
  } finally {
    saleInFlight = false;
  }

}

export async function voidOrReturnSale(
  saleId: string,
  newStatus: 'voided' | 'returned',
  reason: string,
  userName: string
): Promise<Sale> {
  if (saleVoidInFlight.has(saleId)) {
    throw new Error('La anulación de esta venta ya está en proceso.');
  }
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('Debe ingresar un motivo para registrar la anulación o devolución.');
  }

  saleVoidInFlight.add(saleId);
  try {
    const sale = await idbGet<Sale>('sales', saleId);
    if (!sale) throw new Error('Venta no encontrada.');
    if (sale.status !== 'completed') {
      throw new Error('Esta operación ya fue anulada o devuelta.');
    }

    const existingReturns = (await idbGetAll<SaleReturn>('sale_returns')).filter((r) => r.sale_id === sale.id);
    if (existingReturns.length > 0) {
      throw new Error(
        'Esta venta ya tiene devoluciones parciales registradas y no puede anularse totalmente. Usá "Devolución parcial" para devolver el remanente.'
      );
    }

    const now = new Date().toISOString();
    const voidTxId = generateUUID();
    const deviceId = getDeviceId();

    const updatedSale: Sale = {
      ...sale,
      status: newStatus,
      void_reason: cleanReason,
      synced: false,
    };
    await idbPut('sales', updatedSale);

    // 1. Reintegro local de stock (el servidor reintegra atómicamente en sync_venta_anulacion; no encolar inventory_movement duplicado)
    for (const item of sale.items) {
      const prod = await idbGet<Product>('products', item.product_id);
      if (prod) {
        const prevStock = prod.stock;
        const newStock = Number((prevStock + item.quantity).toFixed(3));
        const updatedProd: Product = { ...prod, stock: newStock, updated_at: now };
        await idbPut('products', updatedProd);

        const itemKey = item.id || item.product_id;
        const mov: InventoryMovement = {
          id: generateUUID(),
          client_tx_id: `${voidTxId}_void_item_${itemKey}`,
          product_id: prod.id,
          product_name: prod.name,
          type: 'return',
          quantity_delta: item.quantity,
          previous_stock: prevStock,
          new_stock: newStock,
          unit_cost: item.unit_cost,
          reason: `${newStatus === 'voided' ? 'Anulación' : 'Devolución'} ${sale.receipt_number}: ${cleanReason}`,
          user_name: userName,
          authorized_negative: false,
          synced: false,
          created_at: now,
        };
        await idbPut('inventory_movements', mov);
      }
    }

    // 2. Reversión de cuenta corriente si hubo pago en cuenta_corriente
    const creditVoidAmount = Number(
      sale.payments
        .filter((p) => p.method === 'cuenta_corriente')
        .reduce((acc, p) => acc + p.amount, 0)
        .toFixed(2)
    );
    if (creditVoidAmount > 0 && sale.customer_id) {
      const cust = await idbGet<Customer>('customers', sale.customer_id);
      if (cust) {
        const prevBal = cust.balance;
        const newBal = Number((prevBal - creditVoidAmount).toFixed(2));
        await idbPut('customers', { ...cust, balance: newBal, updated_at: now });

        const ccRetMov: CustomerAccountMovement = {
          id: generateUUID(),
          client_tx_id: `${voidTxId}_cc_void`,
          customer_id: cust.id,
          type: 'credit_return',
          amount: creditVoidAmount,
          previous_balance: prevBal,
          new_balance: newBal,
          payment_method: 'cuenta_corriente',
          sale_id: sale.id,
          reason: `Anulación venta fiada ${sale.receipt_number}: ${cleanReason}`,
          device_id: deviceId,
          user_name: userName,
          synced: false,
          created_at: now,
        };
        await idbPut('customer_movements', ccRetMov);
        await addAuditLog(
          'ANULACION_CUENTA_CORRIENTE',
          'customer',
          cust.id,
          { sale_id: sale.id, receipt_number: sale.receipt_number, credit_refund: creditVoidAmount, new_balance: newBal },
          userName
        );
      }
    }

    // 3. Reintegro de efectivo neto: solo en caja abierta; si no hay caja abierta, no altera cierres históricos y queda trazado en auditoría
    const cashPaidRaw = sale.payments
      .filter((p) => p.method === 'efectivo')
      .reduce((acc, p) => acc + p.amount, 0);
    const cashVoidAmount = Math.max(0, Number((cashPaidRaw - (sale.change_given || 0)).toFixed(2)));
    const allSessions = await idbGetAll<CashSession>('cash_sessions');
    const openSession = allSessions.find((s) => s.status === 'open') || null;

    let cashRefundStatus = 'not_applicable';
    if (cashVoidAmount > 0) {
      if (openSession) {
        const cashMov: CashMovement = {
          id: generateUUID(),
          client_tx_id: `${voidTxId}_cash_void`,
          session_id: openSession.id,
          type: 'expense',
          amount: cashVoidAmount,
          payment_method: 'efectivo',
          reason: `Anulación venta ${sale.receipt_number}: ${cleanReason}`,
          device_id: deviceId,
          user_name: userName,
          synced: false,
          created_at: now,
        };
        await idbPut('cash_movements', cashMov);
        await enqueueSync('cash_movement', cashMov, cashMov.client_tx_id);
        cashRefundStatus = 'registered_in_open_session';
      } else {
        cashRefundStatus = 'outside_open_cash_session';
      }
    }

    await enqueueSync(
      'sale_void',
      {
        ...updatedSale,
        void_tx_id: voidTxId,
        void_user_name: userName,
        void_device_id: deviceId,
        cash_session_id: openSession?.id || null,
      },
      voidTxId
    );
    await addAuditLog(
      newStatus === 'voided' ? 'ANULACION_VENTA' : 'DEVOLUCION_VENTA',
      'sale',
      sale.id,
      {
        receipt_number: sale.receipt_number,
        total: sale.total,
        reason: cleanReason,
        credit_refund_amount: creditVoidAmount,
        cash_refund_amount: cashVoidAmount,
        cash_refund_status: cashRefundStatus,
        cash_session_id: openSession?.id || null,
      },
      userName
    );

    return updatedSale;
  } finally {
    saleVoidInFlight.delete(saleId);
  }
}

export async function getReturnedQuantitiesBySaleItem(saleId: string): Promise<Record<string, number>> {
  const allReturns = await idbGetAll<SaleReturn>('sale_returns');
  const map: Record<string, number> = {};
  for (const ret of allReturns) {
    if (ret.sale_id !== saleId) continue;
    for (const it of ret.items) {
      map[it.sale_item_id] = Number(((map[it.sale_item_id] || 0) + it.quantity).toFixed(3));
    }
  }
  return map;
}

export async function registerPartialReturn(params: {
  saleId: string;
  items: { saleItemId: string; quantity: number }[];
  reason: string;
  userName: string;
}): Promise<SaleReturn> {
  if (partialReturnInFlight.has(params.saleId)) {
    throw new Error('Ya se está procesando una devolución para esta venta.');
  }
  if (!params.reason.trim()) {
    throw new Error('Debe ingresar un motivo obligatorio para la devolución.');
  }
  if (params.items.length === 0) {
    throw new Error('Seleccioná al menos un producto para devolver.');
  }

  partialReturnInFlight.add(params.saleId);
  try {
    const sale = await idbGet<Sale>('sales', params.saleId);
    if (!sale) throw new Error('Venta no encontrada.');
    if (sale.status === 'voided') {
      throw new Error('No se puede devolver una venta anulada.');
    }

    const allExistingReturns = await idbGetAll<SaleReturn>('sale_returns');
    const returnedMap = await getReturnedQuantitiesBySaleItem(sale.id);
    const alreadyRefundedByItem: Record<string, number> = {};
    let alreadyTotalRefunded = 0;
    for (const r of allExistingReturns) {
      if (r.sale_id !== sale.id) continue;
      alreadyTotalRefunded = Number((alreadyTotalRefunded + (r.total_refund || 0)).toFixed(2));
      for (const it of r.items || []) {
        const key = it.sale_item_id || it.product_id;
        alreadyRefundedByItem[key] = Number(((alreadyRefundedByItem[key] || 0) + (it.refund_amount || 0)).toFixed(2));
      }
    }
    const grossSubtotal = sale.items.reduce(
      (acc, it) => acc + Math.max(0, it.quantity * it.unit_price - (it.discount || 0)),
      0
    );
    const globalDiscount = Math.max(0, grossSubtotal - sale.total);

    const now = new Date().toISOString();
    const clientTxId = generateUUID();
    const returnItems: SaleReturnItem[] = [];
    let totalRefund = 0;

    for (const reqItem of params.items) {
      const qty = Number(reqItem.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('La cantidad a devolver debe ser mayor a cero.');
      }
      const soldItem = sale.items.find((it) => (it.id || it.product_id) === reqItem.saleItemId);
      if (!soldItem) {
        throw new Error('El ítem seleccionado no pertenece a esta venta.');
      }
      const saleItemId = soldItem.id || soldItem.product_id;
      const alreadyReturned = returnedMap[saleItemId] || 0;
      const available = Number((soldItem.quantity - alreadyReturned).toFixed(3));
      if (qty > available + 0.0001) {
        throw new Error(
          `La cantidad a devolver (${qty}) supera el saldo disponible (${available}) para "${soldItem.product_name}".`
        );
      }
      returnedMap[saleItemId] = Number((alreadyReturned + qty).toFixed(3));

      const soldQty = soldItem.quantity || 1;
      const itemDisc = soldItem.discount || 0;
      const itemNetLine = Math.max(0, soldQty * soldItem.unit_price - itemDisc);
      const itemGlobalShare = grossSubtotal > 0 ? (itemNetLine / grossSubtotal) * globalDiscount : 0;
      const effectiveLineNet = Math.max(0, itemNetLine - itemGlobalShare);
      const rawRefundAmount = Number(((effectiveLineNet / soldQty) * qty).toFixed(2));
      const alreadyItemRefunded = alreadyRefundedByItem[saleItemId] || 0;
      const remainingItemNet = Math.max(0, Number((effectiveLineNet - alreadyItemRefunded).toFixed(2)));
      const isLastUnitOfItem = Math.abs(available - qty) <= 0.0001;
      const remainingSaleTotal = Math.max(0, Number((sale.total - alreadyTotalRefunded - totalRefund).toFixed(2)));
      const refundAmount = Math.min(
        isLastUnitOfItem ? remainingItemNet : Math.min(rawRefundAmount, remainingItemNet),
        remainingSaleTotal
      );
      totalRefund = Number((totalRefund + refundAmount).toFixed(2));

      returnItems.push({
        sale_item_id: saleItemId,
        sale_id: sale.id,
        product_id: soldItem.product_id,
        product_name: soldItem.product_name,
        quantity: qty,
        unit_price: soldItem.unit_price,
        unit_cost: soldItem.unit_cost,
        discount: itemDisc,
        refund_amount: refundAmount,
      });
    }

    const ccPaidOnSale = sale.payments
      .filter((p) => p.method === 'cuenta_corriente')
      .reduce((acc, p) => acc + p.amount, 0);
    const alreadyCreditedToAccount = allExistingReturns
      .filter((r) => r.sale_id === sale.id)
      .reduce((acc, r) => acc + (r.credit_refund_amount || 0), 0);
    const remainingCreditDebt = Math.max(0, Number((ccPaidOnSale - alreadyCreditedToAccount).toFixed(2)));
    const creditRefundAmount = Math.min(totalRefund, remainingCreditDebt);
    const cashPaidOnSale = Math.max(
      0,
      Number(
        (
          sale.payments
            .filter((p) => p.method === 'efectivo')
            .reduce((acc, p) => acc + p.amount, 0) - (sale.change_given || 0)
        ).toFixed(2)
      )
    );
    const alreadyCashRefunded = allExistingReturns
      .filter((r) => r.sale_id === sale.id)
      .reduce((acc, r) => acc + (r.cash_refund_amount || 0), 0);
    const remainingCashPaid = Math.max(0, Number((cashPaidOnSale - alreadyCashRefunded).toFixed(2)));
    const cashRefundAmount = Math.min(
      Number((totalRefund - creditRefundAmount).toFixed(2)),
      remainingCashPaid
    );

    const allCashSessionsForReturn = await idbGetAll<CashSession>('cash_sessions');
    const openSessionForReturn = allCashSessionsForReturn.find((s) => s.status === 'open') || null;

    const saleReturn: SaleReturn = {
      id: generateUUID(),
      client_tx_id: clientTxId,
      sale_id: sale.id,
      receipt_number: sale.receipt_number,
      items: returnItems,
      total_refund: totalRefund,
      credit_refund_amount: creditRefundAmount,
      cash_refund_amount: cashRefundAmount,
      cash_session_id: openSessionForReturn ? openSessionForReturn.id : null,
      reason: params.reason.trim(),
      user_name: params.userName,
      device_id: getDeviceId(),
      synced: false,
      created_at: now,
    };

    await idbPut('sale_returns', saleReturn);

    if (creditRefundAmount > 0 && sale.customer_id) {
      const cust = await idbGet<Customer>('customers', sale.customer_id);
      if (cust) {
        const prevBal = cust.balance;
        const newBal = Number((prevBal - creditRefundAmount).toFixed(2));
        await idbPut('customers', { ...cust, balance: newBal, updated_at: now });
        const ccRetMov: CustomerAccountMovement = {
          id: generateUUID(),
          client_tx_id: `${clientTxId}_cc_ret`,
          customer_id: cust.id,
          type: 'credit_return',
          amount: creditRefundAmount,
          previous_balance: prevBal,
          new_balance: newBal,
          payment_method: 'cuenta_corriente',
          sale_id: sale.id,
          return_id: saleReturn.id,
          reason: `Devolución sobre venta fiada ${sale.receipt_number}: ${saleReturn.reason}`,
          device_id: saleReturn.device_id,
          user_name: params.userName,
          synced: false,
          created_at: now,
        };
        await idbPut('customer_movements', ccRetMov);
        await addAuditLog(
          'DEVOLUCION_CUENTA_CORRIENTE',
          'customer',
          cust.id,
          { sale_id: sale.id, return_id: saleReturn.id, credit_refund: creditRefundAmount, cash_refund: cashRefundAmount, new_balance: newBal },
          params.userName
        );
      }
    }

    // Reintegro compensatorio de stock local mediante movimiento de inventario (sin tocar venta histórica)
    for (const retItem of returnItems) {
      const prod = await idbGet<Product>('products', retItem.product_id);
      if (prod) {
        const prevStock = prod.stock;
        const newStock = Number((prevStock + retItem.quantity).toFixed(3));
        await idbPut('products', { ...prod, stock: newStock, updated_at: now });

        const mov: InventoryMovement = {
          id: generateUUID(),
          client_tx_id: `${clientTxId}_ret_${retItem.sale_item_id}`,
          product_id: prod.id,
          product_name: prod.name,
          type: 'return',
          quantity_delta: retItem.quantity,
          previous_stock: prevStock,
          new_stock: newStock,
          unit_cost: retItem.unit_cost,
          reason: `Devolución parcial ${sale.receipt_number}: ${saleReturn.reason}`,
          user_name: params.userName,
          authorized_negative: false,
          synced: false,
          created_at: now,
        };
        await idbPut('inventory_movements', mov);
      }
    }

    const allReturned = sale.items.every((it) => {
      const key = it.id || it.product_id;
      return (returnedMap[key] || 0) >= it.quantity - 0.0001;
    });
    if (allReturned && sale.status !== 'returned') {
      await idbPut('sales', { ...sale, status: 'returned', void_reason: saleReturn.reason });
    }

    await enqueueSync('sale_return', saleReturn, clientTxId);
    await addAuditLog(
      'DEVOLUCION_PARCIAL_VENTA',
      'sale',
      sale.id,
      {
        receipt_number: sale.receipt_number,
        return_id: saleReturn.id,
        total_refund: totalRefund,
        reason: saleReturn.reason,
        items: returnItems,
      },
      params.userName
    );

    return saleReturn;
  } finally {
    partialReturnInFlight.delete(params.saleId);
  }
}

export async function openCashSession(
  openingAmount: number,
  userName: string,
  notes = ''
): Promise<CashSession> {
  if (!Number.isFinite(openingAmount) || openingAmount < 0) {
    throw new Error('El monto de apertura debe ser mayor o igual a cero.');
  }
  if (cashOpenInFlight) {
    throw new Error('La apertura de caja ya está en proceso.');
  }
  cashOpenInFlight = true;
  try {
    const all = await idbGetAll<CashSession>('cash_sessions');
    if (all.some((s) => s.status === 'open')) {
      throw new Error('Ya existe una caja abierta. Debe cerrarla antes de abrir una nueva.');
    }

    const clientTxId = generateUUID();
    const deviceId = getDeviceId();
    const session: CashSession = {
      id: generateUUID(),
      client_tx_id: clientTxId,
      device_id: deviceId,
      opened_by: userName,
      opened_at: new Date().toISOString(),
      opening_amount: Number(openingAmount.toFixed(2)),
      status: 'open',
      notes,
      synced: false,
    };

    await idbPut('cash_sessions', session);
    await enqueueSync('cash_session', session, clientTxId);
    await addAuditLog(
      'APERTURA_CAJA',
      'cash',
      session.id,
      { opening_amount: openingAmount, device_id: deviceId },
      userName
    );
    return session;
  } finally {
    cashOpenInFlight = false;
  }
}

export async function addCashMovement(params: {
  sessionId: string;
  type: CashMovementType;
  amount: number;
  reason: string;
  userName: string;
}): Promise<CashMovement> {
  if (!Number.isFinite(params.amount) || params.amount <= 0) throw new Error('El monto debe ser mayor a cero.');
  const openSessionTarget = await idbGet<CashSession>('cash_sessions', params.sessionId);
  if (!openSessionTarget || openSessionTarget.status !== 'open') {
    throw new Error('Solo se pueden registrar movimientos sobre una sesión de caja abierta.');
  }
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
  expectedCash?: number;
  userName: string;
  notes?: string;
}): Promise<CashSession> {
  if (!Number.isFinite(params.countedCash) || params.countedCash < 0) {
    throw new Error('El efectivo contado debe ser un número válido mayor o igual a cero.');
  }
  if (cashCloseInFlight.has(params.sessionId)) {
    throw new Error('El cierre de esta caja ya está en proceso.');
  }
  cashCloseInFlight.add(params.sessionId);
  try {
    const session = await idbGet<CashSession>('cash_sessions', params.sessionId);
    if (!session || session.status !== 'open') {
      throw new Error('La sesión de caja no está abierta.');
    }

    const [allSales, allReturns, allCashMovs] = await Promise.all([
      idbGetAll<Sale>('sales'),
      idbGetAll<SaleReturn>('sale_returns'),
      idbGetAll<CashMovement>('cash_movements'),
    ]);

    const summary = computeCashSessionSummary({
      session,
      sales: allSales,
      saleReturns: allReturns,
      cashMovements: allCashMovs,
    });

    const closedAt = new Date().toISOString();
    const expectedCash = summary.expectedCash;
    const countedCash = Number(params.countedCash.toFixed(2));
    const difference = Number((countedCash - expectedCash).toFixed(2));
    const finalNotes = params.notes || session.notes || '';
    const deviceId = session.device_id || getDeviceId();

    const snapshot: CashCloseSnapshot = {
      session_id: session.id,
      device_id: deviceId,
      opened_by: session.opened_by,
      opened_at: session.opened_at,
      closed_by: params.userName,
      closed_at: closedAt,
      opening_amount: session.opening_amount,
      sales_count: summary.salesCount,
      sales_total: summary.salesTotal,
      cash_sales_gross: summary.cashSalesGross,
      cash_returns_total: summary.cashReturnsTotal,
      cash_sales_net: summary.cashSalesNet,
      electronic_total: summary.electronicTotal,
      payments_by_method: summary.paymentsByMethod,
      manual_income_total: summary.manualIncome,
      manual_expense_total: summary.manualExpense,
      manual_withdrawal_total: summary.manualWithdrawal,
      expected_cash: expectedCash,
      counted_cash: countedCash,
      difference,
      notes: finalNotes,
    };

    const closed: CashSession = {
      ...session,
      device_id: deviceId,
      status: 'closed',
      closed_by: params.userName,
      closed_at: closedAt,
      expected_cash: expectedCash,
      counted_cash: countedCash,
      difference,
      close_snapshot: snapshot,
      notes: finalNotes,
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
        device_id: deviceId,
      },
      params.userName
    );
    return closed;
  } finally {
    cashCloseInFlight.delete(params.sessionId);
  }
}

// ============================================================================
// FASE 5: PROVEEDORES, COMPRAS, CLIENTES Y CUENTAS CORRIENTES
// ============================================================================

export async function upsertSupplier(
  input: Omit<Supplier, 'balance' | 'created_at' | 'updated_at'> & { created_at?: string },
  userName: string
): Promise<Supplier> {
  if (!input.name.trim()) throw new Error('El nombre del proveedor es obligatorio.');
  const now = new Date().toISOString();
  const existing = await idbGet<Supplier>('suppliers', input.id);
  const supplier: Supplier = {
    ...input,
    name: input.name.trim(),
    balance: existing ? existing.balance : 0,
    version: existing ? existing.version || 1 : 1,
    created_at: existing?.created_at || input.created_at || now,
    updated_at: now,
  };
  await idbPut('suppliers', supplier);
  await coalescePendingEntityUpsert('supplier_upsert', supplier.id, supplier);
  await addAuditLog(
    existing ? 'MODIFICAR_PROVEEDOR' : 'ALTA_PROVEEDOR',
    'supplier',
    supplier.id,
    { name: supplier.name, cuit: supplier.cuit },
    userName
  );
  return supplier;
}

export async function registerPurchase(params: {
  supplierId: string;
  invoiceNumber: string;
  items: { productId: string; quantity: number; unitCost: number }[];
  initialPayment: number;
  initialPaymentMethod: Exclude<PaymentMethod, 'cuenta_corriente'>;
  cashSessionId: string | null;
  notes?: string;
  userName: string;
}): Promise<Purchase> {
  return withStockLock(async () => {

  if (purchaseInFlight) {
    throw new Error('Hay una compra en proceso. Esperá un instante.');
  }
  const cleanInvoiceNumber = (params.invoiceNumber || '').trim();
  if (!params.supplierId) throw new Error('Debe seleccionar un proveedor.');
  if (params.items.length === 0) throw new Error('Agregá al menos un producto a la compra.');

  purchaseInFlight = true;
  try {
    const supplier = await idbGet<Supplier>('suppliers', params.supplierId);
    if (!supplier || !supplier.active) throw new Error('Proveedor no encontrado o inactivo.');

    const now = new Date().toISOString();
    const clientTxId = generateUUID();
    const deviceId = getDeviceId();
    const purchaseItems: PurchaseItem[] = [];
    let total = 0;

    for (const reqItem of params.items) {
      const qty = Number(reqItem.quantity);
      const unitCost = Math.max(0, Number(reqItem.unitCost));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('La cantidad comprada debe ser mayor a cero.');
      }
      const prod = await idbGet<Product>('products', reqItem.productId);
      if (!prod) throw new Error('Producto no encontrado.');

      const subtotal = Number((qty * unitCost).toFixed(2));
      total = Number((total + subtotal).toFixed(2));
      const itemId = generateUUID();

      purchaseItems.push({
        id: itemId,
        product_id: prod.id,
        product_name: prod.name,
        quantity: qty,
        unit_cost: unitCost,
        subtotal,
      });

      const prevStock = Number(prod.stock);
      const newStock = Number((prevStock + qty).toFixed(3));
      const newCost = calculateWeightedAverageCost(prevStock, prod.cost_price, qty, unitCost);
      const updatedProd: Product = {
        ...prod,
        stock: newStock,
        cost_price: newCost,
        margin_percent: calculateGrossMarginPercent(newCost, prod.sale_price),
        markup_percent: calculateMarkupPercent(newCost, prod.sale_price),
        supplier: supplier.name,
        updated_at: now,
      };
      await idbPut('products', updatedProd);

      const mov: InventoryMovement = {
        id: generateUUID(),
        client_tx_id: `${clientTxId}_item_${itemId}`,
        product_id: prod.id,
        product_name: prod.name,
        type: 'purchase',
        quantity_delta: qty,
        previous_stock: prevStock,
        new_stock: newStock,
        unit_cost: unitCost,
        supplier: supplier.name,
        reason: `Compra ${cleanInvoiceNumber} - ${supplier.name}`.trim(),
        user_name: params.userName,
        authorized_negative: false,
        synced: false,
        created_at: now,
      };
      await idbPut('inventory_movements', mov);
    }

    const safeInitialPay = Math.max(0, Math.min(total, Number(params.initialPayment) || 0));
    const purchase: Purchase = {
      id: generateUUID(),
      client_tx_id: clientTxId,
      supplier_id: supplier.id,
      supplier_name: supplier.name,
      invoice_number: cleanInvoiceNumber,
      items: purchaseItems,
      total,
      initial_payment: safeInitialPay,
      initial_payment_method: params.initialPaymentMethod,
      cash_session_id: params.cashSessionId,
      notes: (params.notes || '').trim(),
      device_id: deviceId,
      user_name: params.userName,
      synced: false,
      created_at: now,
    };

    await idbPut('purchases', purchase);

    let runningBal = supplier.balance;
    if (total > 0) {
      const afterCharge = Number((runningBal + total).toFixed(2));
      const chargeMov: SupplierAccountMovement = {
        id: generateUUID(),
        client_tx_id: `${clientTxId}_charge`,
        supplier_id: supplier.id,
        type: 'charge',
        amount: total,
        previous_balance: runningBal,
        new_balance: afterCharge,
        payment_method: params.initialPaymentMethod,
        purchase_id: purchase.id,
        reason: `Compra ${purchase.invoice_number || purchase.id.slice(0, 8)}`,
        device_id: deviceId,
        user_name: params.userName,
        synced: false,
        created_at: now,
      };
      await idbPut('supplier_movements', chargeMov);
      runningBal = afterCharge;
    }

    if (safeInitialPay > 0) {
      const afterPay = Number((runningBal - safeInitialPay).toFixed(2));
      const payMov: SupplierAccountMovement = {
        id: generateUUID(),
        client_tx_id: `${clientTxId}_init_pay`,
        supplier_id: supplier.id,
        type: 'payment',
        amount: safeInitialPay,
        previous_balance: runningBal,
        new_balance: afterPay,
        payment_method: params.initialPaymentMethod,
        purchase_id: purchase.id,
        cash_session_id: params.cashSessionId,
        reason: `Pago inicial compra ${purchase.invoice_number || ''}`.trim(),
        device_id: deviceId,
        user_name: params.userName,
        synced: false,
        created_at: now,
      };
      await idbPut('supplier_movements', payMov);
      runningBal = afterPay;

      if (params.initialPaymentMethod === 'efectivo' && params.cashSessionId) {
        const cashMov: CashMovement = {
          id: generateUUID(),
          client_tx_id: `${clientTxId}_init_pay_cash`,
          session_id: params.cashSessionId,
          type: 'expense',
          amount: safeInitialPay,
          payment_method: 'efectivo',
          reason: `Pago compra a ${supplier.name} (${purchase.invoice_number || 'S/N'})`,
          user_name: params.userName,
          synced: false,
          created_at: now,
        };
        await idbPut('cash_movements', cashMov);
        await enqueueSync('cash_movement', cashMov, cashMov.client_tx_id);
      }
    }

    await idbPut('suppliers', { ...supplier, balance: runningBal, updated_at: now });
    // Se encola únicamente 'purchase'; el backend registra compra + movimientos de stock + movimientos proveedor atómicamente
    await enqueueSync('purchase', purchase, clientTxId);
    await addAuditLog(
      'COMPRA_PROVEEDOR',
      'purchase',
      purchase.id,
      {
        supplier_id: supplier.id,
        supplier_name: supplier.name,
        total,
        initial_payment: safeInitialPay,
        cash_session_open: Boolean(params.cashSessionId),
      },
      params.userName
    );

    return purchase;
  } finally {
    purchaseInFlight = false;
  }
  });

}

export async function registerSupplierPayment(params: {
  supplierId: string;
  amount: number;
  paymentMethod: Exclude<PaymentMethod, 'cuenta_corriente'>;
  cashSessionId: string | null;
  reason: string;
  userName: string;
}): Promise<SupplierAccountMovement> {
  if (supplierPayInFlight.has(params.supplierId)) {
    throw new Error('Ya hay un pago en proceso para este proveedor.');
  }
  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('El monto del pago debe ser mayor a cero.');
  }
  if (!params.reason.trim()) {
    throw new Error('Debe indicar el motivo o comprobante del pago.');
  }

  supplierPayInFlight.add(params.supplierId);
  try {
    const supplier = await idbGet<Supplier>('suppliers', params.supplierId);
    if (!supplier) throw new Error('Proveedor no encontrado.');

    const now = new Date().toISOString();
    const clientTxId = generateUUID();
    const prevBal = supplier.balance;
    const newBal = Number((prevBal - amount).toFixed(2));

    const mov: SupplierAccountMovement = {
      id: generateUUID(),
      client_tx_id: clientTxId,
      supplier_id: supplier.id,
      type: 'payment',
      amount: Number(amount.toFixed(2)),
      previous_balance: prevBal,
      new_balance: newBal,
      payment_method: params.paymentMethod,
      cash_session_id: params.cashSessionId,
      reason: params.reason.trim(),
      device_id: getDeviceId(),
      user_name: params.userName,
      synced: false,
      created_at: now,
    };

    await idbPut('supplier_movements', mov);
    await idbPut('suppliers', { ...supplier, balance: newBal, updated_at: now });

    if (params.paymentMethod === 'efectivo' && params.cashSessionId) {
      const cashMov: CashMovement = {
        id: generateUUID(),
        client_tx_id: `${clientTxId}_cash`,
        session_id: params.cashSessionId,
        type: 'expense',
        amount: mov.amount,
        payment_method: 'efectivo',
        reason: `Pago a proveedor ${supplier.name}: ${mov.reason}`,
        user_name: params.userName,
        synced: false,
        created_at: now,
      };
      await idbPut('cash_movements', cashMov);
      await enqueueSync('cash_movement', cashMov, cashMov.client_tx_id);
    }

    await enqueueSync('supplier_payment', mov, clientTxId);
    await addAuditLog(
      'PAGO_PROVEEDOR',
      'supplier',
      supplier.id,
      {
        amount: mov.amount,
        payment_method: mov.payment_method,
        previous_balance: prevBal,
        new_balance: newBal,
        caja_abierta: Boolean(params.cashSessionId),
      },
      params.userName
    );
    return mov;
  } finally {
    supplierPayInFlight.delete(params.supplierId);
  }
}

export async function upsertCustomer(
  input: Omit<Customer, 'balance' | 'created_at' | 'updated_at'> & { created_at?: string },
  userName: string
): Promise<Customer> {
  if (!input.name.trim()) throw new Error('El nombre del cliente es obligatorio.');
  const now = new Date().toISOString();
  const existing = await idbGet<Customer>('customers', input.id);
  const customer: Customer = {
    ...input,
    name: input.name.trim(),
    credit_limit: Math.max(0, Number(input.credit_limit) || 0),
    balance: existing ? existing.balance : 0,
    version: existing ? existing.version || 1 : 1,
    created_at: existing?.created_at || input.created_at || now,
    updated_at: now,
  };
  await idbPut('customers', customer);
  await coalescePendingEntityUpsert('customer_upsert', customer.id, customer);

  if (existing && existing.credit_limit !== customer.credit_limit) {
    await addAuditLog(
      'MODIFICAR_LIMITE_CREDITO',
      'customer',
      customer.id,
      { old_limit: existing.credit_limit, new_limit: customer.credit_limit, name: customer.name },
      userName
    );
  } else {
    await addAuditLog(
      existing ? 'MODIFICAR_CLIENTE' : 'ALTA_CLIENTE',
      'customer',
      customer.id,
      { name: customer.name, credit_limit: customer.credit_limit },
      userName
    );
  }
  return customer;
}

export async function registerCustomerPayment(params: {
  customerId: string;
  amount: number;
  paymentMethod: Exclude<PaymentMethod, 'cuenta_corriente'>;
  cashSessionId: string | null;
  reason: string;
  userName: string;
}): Promise<CustomerAccountMovement> {
  if (customerPayInFlight.has(params.customerId)) {
    throw new Error('Ya hay un cobro en proceso para este cliente.');
  }
  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('El monto del cobro debe ser mayor a cero.');
  }
  if (!params.reason.trim()) {
    throw new Error('Debe indicar un motivo o referencia del cobro.');
  }

  customerPayInFlight.add(params.customerId);
  try {
    const customer = await idbGet<Customer>('customers', params.customerId);
    if (!customer) throw new Error('Cliente no encontrado.');

    const now = new Date().toISOString();
    const clientTxId = generateUUID();
    const prevBal = customer.balance;
    const newBal = Number((prevBal - amount).toFixed(2));

    const mov: CustomerAccountMovement = {
      id: generateUUID(),
      client_tx_id: clientTxId,
      customer_id: customer.id,
      type: 'payment',
      amount: Number(amount.toFixed(2)),
      previous_balance: prevBal,
      new_balance: newBal,
      payment_method: params.paymentMethod,
      cash_session_id: params.cashSessionId,
      reason: params.reason.trim(),
      device_id: getDeviceId(),
      user_name: params.userName,
      synced: false,
      created_at: now,
    };

    await idbPut('customer_movements', mov);
    await idbPut('customers', { ...customer, balance: newBal, updated_at: now });

    // Si es efectivo y hay caja abierta, genera exactamente un ingreso en caja vinculado.
    // Si no hay caja abierta, el cobro se conserva en cuenta corriente sin inventar movimiento de caja.
    if (params.paymentMethod === 'efectivo' && params.cashSessionId) {
      const cashMov: CashMovement = {
        id: generateUUID(),
        client_tx_id: `${clientTxId}_cash`,
        session_id: params.cashSessionId,
        type: 'income',
        amount: mov.amount,
        payment_method: 'efectivo',
        reason: `Cobro cta. cte. ${customer.name}: ${mov.reason}`,
        user_name: params.userName,
        synced: false,
        created_at: now,
      };
      await idbPut('cash_movements', cashMov);
      await enqueueSync('cash_movement', cashMov, cashMov.client_tx_id);
    }

    await enqueueSync('customer_payment', mov, clientTxId);
    await addAuditLog(
      'PAGO_CUENTA_CORRIENTE',
      'customer',
      customer.id,
      {
        amount: mov.amount,
        payment_method: mov.payment_method,
        previous_balance: prevBal,
        new_balance: newBal,
        caja_abierta: Boolean(params.cashSessionId),
      },
      params.userName
    );
    return mov;
  } finally {
    customerPayInFlight.delete(params.customerId);
  }
}
