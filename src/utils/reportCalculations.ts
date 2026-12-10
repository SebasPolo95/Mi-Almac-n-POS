import {
  AuditLog,
  CashMovement,
  CashSession,
  Customer,
  CustomerAccountMovement,
  InventoryMovement,
  PaymentMethod,
  Product,
  Purchase,
  Sale,
  SaleReturn,
  Supplier,
  SupplierAccountMovement,
} from '../types';

export interface ConsolidationResult<T> {
  items: T[];
  syncedCount: number;
  pendingCount: number;
}

/**
 * Consolida registros locales (IndexedDB) y remotos (PostgreSQL) sin duplicaciones,
 * usando client_tx_id (o id como fallback) y priorizando registros locales pendientes (!synced).
 */
export function consolidateByClientTxId<
  T extends { id: string; client_tx_id?: string; synced?: boolean }
>(localList: T[], remoteList: T[]): ConsolidationResult<T> {
  const map = new Map<string, T>();

  for (const r of remoteList) {
    const key = r.client_tx_id || r.id;
    map.set(key, { ...r, synced: true });
  }
  for (const l of localList) {
    const key = l.client_tx_id || l.id;
    if (!map.has(key) || l.synced === false) {
      map.set(key, l);
    }
  }

  const items = Array.from(map.values());
  let syncedCount = 0;
  let pendingCount = 0;
  for (const it of items) {
    if (it.synced === false) pendingCount++;
    else syncedCount++;
  }
  return { items, syncedCount, pendingCount };
}

export function isWithinDateRange(isoDate: string, fromDate: string, toDate: string): boolean {
  const t = new Date(isoDate).getTime();
  if (Number.isNaN(t)) return false;
  if (fromDate) {
    const start = new Date(`${fromDate}T00:00:00`).getTime();
    if (!Number.isNaN(start) && t < start) return false;
  }
  if (toDate) {
    const end = new Date(`${toDate}T23:59:59.999`).getTime();
    if (!Number.isNaN(end) && t > end) return false;
  }
  return true;
}

export interface SalesProfitabilityReport {
  operationsCount: number;
  voidedCount: number;
  returnsCount: number;
  grossSubtotal: number;
  discountsTotal: number;
  billedTotal: number;
  returnsTotal: number;
  netRevenue: number;
  historicalCost: number;
  estimatedGrossProfit: number;
  estimatedGrossMarginPercent: number;
  averageMarkupPercent: number;
  averageTicket: number;
  paymentBreakdown: Record<PaymentMethod, number>;
  byCategory: Array<{ category: string; units: number; revenue: number }>;
  topProducts: Array<{ product_id: string; name: string; qty: number; revenue: number }>;
  bottomProducts: Array<{ product_id: string; name: string; qty: number; revenue: number }>;
  syncedOperations: number;
  pendingOperations: number;
}

export function computeSalesAndProfitabilityReport(params: {
  sales: Sale[];
  saleReturns: SaleReturn[];
  products: Product[];
  fromDate: string;
  toDate: string;
}): SalesProfitabilityReport {
  const productCategoryMap = new Map(params.products.map((p) => [p.id, p.category || 'General']));

  const validSales = params.sales.filter(
    (s) => s.status !== 'voided' && isWithinDateRange(s.created_at, params.fromDate, params.toDate)
  );
  const voidedCount = params.sales.filter(
    (s) => s.status === 'voided' && isWithinDateRange(s.created_at, params.fromDate, params.toDate)
  ).length;

  const validSaleById = new Map(validSales.map((s) => [s.id, s]));

  // Deduplicar devoluciones por id/client_tx_id y vincular únicamente a ventas válidas (no anuladas)
  const uniqueReturnsMap = new Map<string, SaleReturn>();
  for (const r of params.saleReturns) {
    const key = r.client_tx_id || r.id;
    if (!uniqueReturnsMap.has(key)) uniqueReturnsMap.set(key, r);
  }

  const returnsBySaleId = new Map<string, SaleReturn[]>();
  const returnsInPeriod: SaleReturn[] = [];
  for (const r of uniqueReturnsMap.values()) {
    if (!validSaleById.has(r.sale_id)) continue;
    const list = returnsBySaleId.get(r.sale_id) || [];
    list.push(r);
    returnsBySaleId.set(r.sale_id, list);
    if (isWithinDateRange(r.created_at, params.fromDate, params.toDate)) {
      returnsInPeriod.push(r);
    }
  }

  let grossSubtotal = 0;
  let discountsTotal = 0;
  let billedTotal = 0;
  let returnsTotal = 0;
  let historicalSaleCost = 0;
  let historicalReturnedCost = 0;
  let syncedOperations = 0;
  let pendingOperations = 0;

  const paymentBreakdown: Record<PaymentMethod, number> = {
    efectivo: 0,
    transferencia: 0,
    mercadopago: 0,
    debito: 0,
    credito: 0,
    cuenta_corriente: 0,
  };

  const productStats = new Map<string, { product_id: string; name: string; qty: number; revenue: number }>();
  for (const p of params.products.filter((pr) => pr.active)) {
    productStats.set(p.id, { product_id: p.id, name: p.name, qty: 0, revenue: 0 });
  }
  const categoryStats = new Map<string, { category: string; units: number; revenue: number }>();

  for (const s of validSales) {
    if (s.synced === false) pendingOperations++;
    else syncedOperations++;

    grossSubtotal += Number(s.subtotal) || 0;
    discountsTotal += Number(s.discount_total) || 0;
    billedTotal += Number(s.total) || 0;

    // Costo histórico exclusivo de la venta original
    const saleItemCost =
      Array.isArray(s.items) && s.items.length > 0
        ? s.items.reduce((acc, it) => acc + (Number(it.unit_cost) || 0) * (Number(it.quantity) || 0), 0)
        : Number(s.total_cost) || 0;
    historicalSaleCost += saleItemCost;

    // Sumar pagos originales
    for (const p of s.payments) {
      if (p.method === 'efectivo') {
        paymentBreakdown.efectivo += Math.max(0, p.amount - (s.change_given || 0));
      } else {
        paymentBreakdown[p.method] = (paymentBreakdown[p.method] || 0) + p.amount;
      }
    }

    // Sumar ítems vendidos
    for (const it of s.items) {
      const cur = productStats.get(it.product_id) || {
        product_id: it.product_id,
        name: it.product_name,
        qty: 0,
        revenue: 0,
      };
      cur.qty = Number((cur.qty + it.quantity).toFixed(3));
      cur.revenue = Number((cur.revenue + it.subtotal).toFixed(2));
      productStats.set(it.product_id, cur);

      const cat = productCategoryMap.get(it.product_id) || 'General';
      const catCur = categoryStats.get(cat) || { category: cat, units: 0, revenue: 0 };
      catCur.units = Number((catCur.units + it.quantity).toFixed(3));
      catCur.revenue = Number((catCur.revenue + it.subtotal).toFixed(2));
      categoryStats.set(cat, catCur);
    }

    // Descontar devoluciones de esta venta UNA SOLA VEZ (tope = s.total y saleItemCost)
    const saleRets = returnsBySaleId.get(s.id) || [];
    let saleRetAmount = 0;
    let saleRetCost = 0;
    for (const r of saleRets) {
      const capLeft = Math.max(0, Number((s.total - saleRetAmount).toFixed(2)));
      const appliedRefund = Math.min(Number(r.total_refund) || 0, capLeft);
      saleRetAmount = Number((saleRetAmount + appliedRefund).toFixed(2));

      const rCost = (r.items || []).reduce(
        (acc, ri) => acc + (Number(ri.unit_cost) || 0) * (Number(ri.quantity) || 0),
        0
      );
      const costCapLeft = Math.max(0, Number((saleItemCost - saleRetCost).toFixed(2)));
      saleRetCost = Number((saleRetCost + Math.min(rCost, costCapLeft)).toFixed(2));

      // Descontar devolución en medios de pago sin generar montos negativos ficticios
      const ccRet = Math.min(Number(r.credit_refund_amount) || 0, appliedRefund);
      const cashOtherRet = Math.max(0, Number((appliedRefund - ccRet).toFixed(2)));
      if (ccRet > 0) {
        paymentBreakdown.cuenta_corriente = Math.max(0, paymentBreakdown.cuenta_corriente - ccRet);
      }
      if (cashOtherRet > 0) {
        if (paymentBreakdown.efectivo >= cashOtherRet) {
          paymentBreakdown.efectivo -= cashOtherRet;
        } else {
          let rem = cashOtherRet - paymentBreakdown.efectivo;
          paymentBreakdown.efectivo = 0;
          for (const m of ['mercadopago', 'transferencia', 'debito', 'credito'] as PaymentMethod[]) {
            if (rem <= 0) break;
            const take = Math.min(paymentBreakdown[m], rem);
            paymentBreakdown[m] -= take;
            rem -= take;
          }
        }
      }

      // Descontar unidades y montos por producto/categoría
      for (const ri of r.items || []) {
        const cur = productStats.get(ri.product_id);
        if (cur) {
          cur.qty = Math.max(0, Number((cur.qty - ri.quantity).toFixed(3)));
          cur.revenue = Math.max(0, Number((cur.revenue - ri.refund_amount).toFixed(2)));
        }
        const cat = productCategoryMap.get(ri.product_id) || 'General';
        const catCur = categoryStats.get(cat);
        if (catCur) {
          catCur.units = Math.max(0, Number((catCur.units - ri.quantity).toFixed(3)));
          catCur.revenue = Math.max(0, Number((catCur.revenue - ri.refund_amount).toFixed(2)));
        }
      }
    }

    returnsTotal += saleRetAmount;
    historicalReturnedCost += saleRetCost;
  }

  for (const m of Object.keys(paymentBreakdown) as PaymentMethod[]) {
    paymentBreakdown[m] = Number(paymentBreakdown[m].toFixed(2));
  }

  const netRevenue = Math.max(0, Number((billedTotal - returnsTotal).toFixed(2)));
  const historicalCost = Math.max(0, Number((historicalSaleCost - historicalReturnedCost).toFixed(2)));
  const estimatedGrossProfit = Number((netRevenue - historicalCost).toFixed(2));
  const estimatedGrossMarginPercent =
    netRevenue > 0 ? Number(((estimatedGrossProfit / netRevenue) * 100).toFixed(2)) : 0;
  const averageMarkupPercent =
    historicalCost > 0 ? Number(((estimatedGrossProfit / historicalCost) * 100).toFixed(2)) : 0;
  const averageTicket =
    validSales.length > 0 ? Number((netRevenue / validSales.length).toFixed(2)) : 0;

  const prodList = Array.from(productStats.values());
  const topProducts = [...prodList].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 10);
  const bottomProducts = [...prodList].sort((a, b) => a.qty - b.qty || a.revenue - b.revenue).slice(0, 10);
  const byCategory = Array.from(categoryStats.values()).sort((a, b) => b.revenue - a.revenue);

  return {
    operationsCount: validSales.length,
    voidedCount,
    returnsCount: returnsInPeriod.length,
    grossSubtotal: Number(grossSubtotal.toFixed(2)),
    discountsTotal: Number(discountsTotal.toFixed(2)),
    billedTotal: Number(billedTotal.toFixed(2)),
    returnsTotal: Number(returnsTotal.toFixed(2)),
    netRevenue,
    historicalCost,
    estimatedGrossProfit,
    estimatedGrossMarginPercent,
    averageMarkupPercent,
    averageTicket,
    paymentBreakdown,
    byCategory,
    topProducts,
    bottomProducts,
    syncedOperations,
    pendingOperations,
  };
}

export interface CashTerminalReport {
  totalIncomes: number;
  customerCollectionsTotal: number;
  totalExpenses: number;
  totalWithdrawals: number;
  sessionsCount: number;
  closedSessionsCount: number;
  totalExpectedCash: number;
  totalCountedCash: number;
  totalDifference: number;
  byTerminal: Array<{
    device_id: string;
    sessions: number;
    closed_sessions: number;
    expected_cash: number;
    counted_cash: number;
    difference: number;
  }>;
  filteredMovements: CashMovement[];
  filteredSessions: CashSession[];
}

export function computeCashReport(params: {
  cashSessions: CashSession[];
  cashMovements: CashMovement[];
  fromDate: string;
  toDate: string;
}): CashTerminalReport {
  const filteredMovements = params.cashMovements.filter((m) =>
    isWithinDateRange(m.created_at, params.fromDate, params.toDate)
  );
  const filteredSessions = params.cashSessions.filter((s) =>
    isWithinDateRange(s.opened_at, params.fromDate, params.toDate)
  );

  let totalIncomes = 0;
  let customerCollectionsTotal = 0;
  let totalExpenses = 0;
  let totalWithdrawals = 0;

  for (const m of filteredMovements) {
    if (m.type === 'income') {
      totalIncomes += m.amount;
      if (m.reason.startsWith('Cobro cta. cte.')) {
        customerCollectionsTotal += m.amount;
      }
    } else if (m.type === 'expense') {
      totalExpenses += m.amount;
    } else if (m.type === 'withdrawal') {
      totalWithdrawals += m.amount;
    }
  }

  let closedSessionsCount = 0;
  let totalExpectedCash = 0;
  let totalCountedCash = 0;
  let totalDifference = 0;
  const termMap = new Map<
    string,
    {
      device_id: string;
      sessions: number;
      closed_sessions: number;
      expected_cash: number;
      counted_cash: number;
      difference: number;
    }
  >();

  for (const s of filteredSessions) {
    const dev = s.device_id || 'Terminal local';
    const cur = termMap.get(dev) || {
      device_id: dev,
      sessions: 0,
      closed_sessions: 0,
      expected_cash: 0,
      counted_cash: 0,
      difference: 0,
    };
    cur.sessions++;
    if (s.status === 'closed') {
      closedSessionsCount++;
      cur.closed_sessions++;
      const exp = Number(s.close_snapshot?.expected_cash ?? s.expected_cash ?? 0);
      const cnt = Number(s.close_snapshot?.counted_cash ?? s.counted_cash ?? 0);
      const diff = Number(s.close_snapshot?.difference ?? s.difference ?? 0);
      cur.expected_cash = Number((cur.expected_cash + exp).toFixed(2));
      cur.counted_cash = Number((cur.counted_cash + cnt).toFixed(2));
      cur.difference = Number((cur.difference + diff).toFixed(2));
      totalExpectedCash += exp;
      totalCountedCash += cnt;
      totalDifference += diff;
    }
    termMap.set(dev, cur);
  }

  return {
    totalIncomes: Number(totalIncomes.toFixed(2)),
    customerCollectionsTotal: Number(customerCollectionsTotal.toFixed(2)),
    totalExpenses: Number(totalExpenses.toFixed(2)),
    totalWithdrawals: Number(totalWithdrawals.toFixed(2)),
    sessionsCount: filteredSessions.length,
    closedSessionsCount,
    totalExpectedCash: Number(totalExpectedCash.toFixed(2)),
    totalCountedCash: Number(totalCountedCash.toFixed(2)),
    totalDifference: Number(totalDifference.toFixed(2)),
    byTerminal: Array.from(termMap.values()),
    filteredMovements,
    filteredSessions,
  };
}

export interface PurchasesSuppliersReport {
  purchasesCount: number;
  totalPurchased: number;
  totalPaidInPeriod: number;
  totalPendingDebt: number;
  filteredPurchases: Purchase[];
  costEvolution: Array<{
    date: string;
    product_id: string;
    product_name: string;
    supplier_name: string;
    unit_cost: number;
    quantity: number;
  }>;
  supplierSummary: Array<{
    id: string;
    name: string;
    purchases_total: number;
    payments_total: number;
    pending_debt: number;
  }>;
}

export function computePurchasesAndSuppliersReport(params: {
  purchases: Purchase[];
  suppliers: Supplier[];
  supplierMovements: SupplierAccountMovement[];
  fromDate: string;
  toDate: string;
}): PurchasesSuppliersReport {
  const filteredPurchases = params.purchases.filter((p) =>
    isWithinDateRange(p.created_at, params.fromDate, params.toDate)
  );
  const filteredPayments = params.supplierMovements.filter(
    (m) => m.type === 'payment' && isWithinDateRange(m.created_at, params.fromDate, params.toDate)
  );

  const totalPurchased = Number(filteredPurchases.reduce((a, p) => a + p.total, 0).toFixed(2));
  const totalPaidInPeriod = Number(filteredPayments.reduce((a, m) => a + m.amount, 0).toFixed(2));
  const totalPendingDebt = Number(
    params.suppliers.reduce((a, s) => a + Math.max(0, s.balance), 0).toFixed(2)
  );

  const costEvolution: PurchasesSuppliersReport['costEvolution'] = [];
  for (const p of [...filteredPurchases].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    for (const it of p.items) {
      costEvolution.push({
        date: p.created_at,
        product_id: it.product_id,
        product_name: it.product_name,
        supplier_name: p.supplier_nombre || p.supplier_name,
        unit_cost: it.unit_cost,
        quantity: it.cantidad ?? it.quantity,
      });
    }
  }

  const supplierSummary = params.suppliers.map((s) => {
    const purTotal = filteredPurchases
      .filter((p) => p.supplier_id === s.id)
      .reduce((a, p) => a + p.total, 0);
    const payTotal = filteredPayments
      .filter((m) => m.supplier_id === s.id)
      .reduce((a, m) => a + m.amount, 0);
    return {
      id: s.id,
      name: s.name,
      purchases_total: Number(purTotal.toFixed(2)),
      payments_total: Number(payTotal.toFixed(2)),
      pending_debt: Number(Math.max(0, s.balance).toFixed(2)),
    };
  });

  return {
    purchasesCount: filteredPurchases.length,
    totalPurchased,
    totalPaidInPeriod,
    totalPendingDebt,
    filteredPurchases,
    costEvolution,
    supplierSummary,
  };
}

export interface CustomersCreditReport {
  totalReceivable: number;
  overdueReceivable: number;
  collectionsInPeriod: number;
  chargesInPeriod: number;
  customersBreakdown: Array<{
    id: string;
    name: string;
    balance: number;
    credit_limit: number;
    overdue_amount: number;
    current_amount: number;
    max_days_overdue: number;
    next_due_date: string | null;
  }>;
  filteredMovements: CustomerAccountMovement[];
}

export function computeCustomersCreditReport(params: {
  customers: Customer[];
  customerMovements: CustomerAccountMovement[];
  fromDate: string;
  toDate: string;
  now?: Date;
}): CustomersCreditReport {
  const refNow = (params.now || new Date()).getTime();
  const filteredMovements = params.customerMovements.filter((m) =>
    isWithinDateRange(m.created_at, params.fromDate, params.toDate)
  );

  const collectionsInPeriod = Number(
    filteredMovements
      .filter((m) => m.type === 'payment')
      .reduce((a, m) => a + m.amount, 0)
      .toFixed(2)
  );
  const chargesInPeriod = Number(
    filteredMovements
      .filter((m) => m.type === 'charge')
      .reduce((a, m) => a + m.amount, 0)
      .toFixed(2)
  );

  let totalReceivable = 0;
  let overdueReceivable = 0;

  const customersBreakdown = params.customers.map((c) => {
    const movs = params.customerMovements
      .filter((m) => m.customer_id === c.id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));

    // FIFO: aplicar pagos y credit_return contra cargos individuales para determinar deuda vencida por movimiento
    const openCharges: Array<{ remaining: number; dueMs: number; dueIso: string }> = [];
    for (const m of movs) {
      if (m.type === 'charge') {
        const dueIso =
          m.due_date ||
          new Date(new Date(m.created_at).getTime() + (c.credit_due_days ?? 30) * 86400000).toISOString();
        openCharges.push({
          remaining: m.amount,
          dueMs: new Date(dueIso).getTime(),
          dueIso,
        });
      } else if (m.type === 'payment' || m.type === 'credit_return') {
        let toApply = m.amount;
        for (const ch of openCharges) {
          if (toApply <= 0) break;
          if (ch.remaining <= 0) continue;
          const used = Math.min(ch.remaining, toApply);
          ch.remaining = Number((ch.remaining - used).toFixed(2));
          toApply = Number((toApply - used).toFixed(2));
        }
      }
    }

    let overdueAmount = 0;
    let currentAmount = 0;
    let maxDaysOverdue = 0;
    let nextDueDate: string | null = null;

    for (const ch of openCharges) {
      if (ch.remaining <= 0.009) continue;
      if (!nextDueDate || ch.dueIso < nextDueDate) nextDueDate = ch.dueIso;
      if (ch.dueMs < refNow) {
        overdueAmount += ch.remaining;
        const days = Math.max(1, Math.floor((refNow - ch.dueMs) / 86400000));
        if (days > maxDaysOverdue) maxDaysOverdue = days;
      } else {
        currentAmount += ch.remaining;
      }
    }

    const bal = Math.max(0, Number(c.balance.toFixed(2)));
    totalReceivable += bal;
    overdueReceivable += overdueAmount;

    return {
      id: c.id,
      name: c.name,
      balance: bal,
      credit_limit: c.credit_limit,
      overdue_amount: Number(overdueAmount.toFixed(2)),
      current_amount: Number(currentAmount.toFixed(2)),
      max_days_overdue: maxDaysOverdue,
      next_due_date: nextDueDate,
    };
  });

  return {
    totalReceivable: Number(totalReceivable.toFixed(2)),
    overdueReceivable: Number(overdueReceivable.toFixed(2)),
    collectionsInPeriod,
    chargesInPeriod,
    customersBreakdown,
    filteredMovements,
  };
}

export interface InventoryReport {
  totalUnits: number;
  valuationAtCost: number;
  valuationAtSale: number;
  lowStockProducts: Product[];
  noMovementProducts: Product[];
  movementsByType: Record<InventoryMovement['type'], { count: number; units: number }>;
  filteredMovements: InventoryMovement[];
}

export function computeInventoryReport(params: {
  products: Product[];
  inventoryMovements: InventoryMovement[];
  sales: Sale[];
  fromDate: string;
  toDate: string;
}): InventoryReport {
  const active = params.products.filter((p) => p.active);
  let totalUnits = 0;
  let valuationAtCost = 0;
  let valuationAtSale = 0;

  for (const p of active) {
    const qty = Math.max(0, Number(p.stock) || 0);
    totalUnits += qty;
    valuationAtCost += qty * (Number(p.cost_price) || 0);
    valuationAtSale += qty * (Number(p.sale_price) || 0);
  }

  const lowStockProducts = active.filter((p) => p.stock <= p.min_stock);
  const filteredMovements = params.inventoryMovements.filter((m) =>
    isWithinDateRange(m.created_at, params.fromDate, params.toDate)
  );

  const movementsByType: Record<InventoryMovement['type'], { count: number; units: number }> = {
    purchase: { count: 0, units: 0 },
    sale: { count: 0, units: 0 },
    return: { count: 0, units: 0 },
    adjustment: { count: 0, units: 0 },
    loss: { count: 0, units: 0 },
  };

  const movedProductIds = new Set<string>();
  for (const m of filteredMovements) {
    movedProductIds.add(m.product_id);
    if (movementsByType[m.type]) {
      movementsByType[m.type].count++;
      movementsByType[m.type].units = Number((movementsByType[m.type].units + Math.abs(m.quantity_delta)).toFixed(3));
    }
  }
  for (const s of params.sales) {
    if (s.status !== 'voided' && isWithinDateRange(s.created_at, params.fromDate, params.toDate)) {
      for (const it of s.items) movedProductIds.add(it.product_id);
    }
  }

  const noMovementProducts = active.filter((p) => !movedProductIds.has(p.id));

  return {
    totalUnits: Number(totalUnits.toFixed(3)),
    valuationAtCost: Number(valuationAtCost.toFixed(2)),
    valuationAtSale: Number(valuationAtSale.toFixed(2)),
    lowStockProducts,
    noMovementProducts,
    movementsByType,
    filteredMovements,
  };
}

export function filterAuditLogs(params: {
  auditLogs: AuditLog[];
  fromDate: string;
  toDate: string;
  userName?: string;
  deviceId?: string;
  entityType?: string;
  search?: string;
}): AuditLog[] {
  const q = (params.search || '').trim().toLowerCase();
  return params.auditLogs.filter((log) => {
    if (!isWithinDateRange(log.created_at, params.fromDate, params.toDate)) return false;
    if (params.userName && log.user_name !== params.userName) return false;
    if (params.deviceId && (log.device_id || '') !== params.deviceId) return false;
    if (params.entityType && log.entity_type !== params.entityType) return false;
    if (q) {
      const hay = `${log.action} ${log.entity_type} ${log.user_name} ${log.device_id || ''} ${JSON.stringify(log.details)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export interface SalesCsvResult {
  headers: string[];
  rows: Array<Array<string | number>>;
  totals: {
    netRevenue: number;
    returnsTotal: number;
    historicalCost: number;
    estimatedGrossProfit: number;
  };
}

/**
 * Construye filas CSV de ventas aplicando exactamente la misma lógica de
 * exclusión de anuladas, deduplicación de devoluciones y costos históricos
 * que computeSalesAndProfitabilityReport, para que los totales coincidan 1:1.
 */
export function buildSalesReportCsvRows(params: {
  sales: Sale[];
  saleReturns: SaleReturn[];
  fromDate: string;
  toDate: string;
  includeCosts: boolean;
  formatDateFn?: (iso: string) => string;
}): SalesCsvResult {
  const fmtDate = params.formatDateFn || ((iso: string) => iso);
  const validSales = params.sales.filter(
    (s) => s.status !== 'voided' && isWithinDateRange(s.created_at, params.fromDate, params.toDate)
  );
  const validSaleIds = new Set(validSales.map((s) => s.id));

  const uniqueReturns = new Map<string, SaleReturn>();
  for (const r of params.saleReturns) {
    const key = r.client_tx_id || r.id;
    if (!uniqueReturns.has(key)) uniqueReturns.set(key, r);
  }

  const returnsBySale = new Map<string, SaleReturn[]>();
  for (const r of uniqueReturns.values()) {
    if (!validSaleIds.has(r.sale_id)) continue;
    const arr = returnsBySale.get(r.sale_id) || [];
    arr.push(r);
    returnsBySale.set(r.sale_id, arr);
  }

  const headers = params.includeCosts
    ? [
        'fecha',
        'comprobante',
        'terminal',
        'cajero',
        'estado',
        'descuento',
        'total_bruto',
        'devuelto',
        'total_neto',
        'costo_historico_neto',
        'ganancia_bruta_estimada_neta',
      ]
    : ['fecha', 'comprobante', 'terminal', 'cajero', 'estado', 'descuento', 'total_bruto', 'devuelto', 'total_neto'];

  const rows: Array<Array<string | number>> = [];
  let sumNet = 0;
  let sumRet = 0;
  let sumCost = 0;

  for (const s of validSales) {
    const saleItemCost =
      Array.isArray(s.items) && s.items.length > 0
        ? s.items.reduce((acc, it) => acc + (Number(it.unit_cost) || 0) * (Number(it.quantity) || 0), 0)
        : Number(s.total_cost) || 0;

    let retAmt = 0;
    let retCost = 0;
    for (const r of returnsBySale.get(s.id) || []) {
      const capLeft = Math.max(0, Number((s.total - retAmt).toFixed(2)));
      retAmt = Number((retAmt + Math.min(Number(r.total_refund) || 0, capLeft)).toFixed(2));
      const rCost = (r.items || []).reduce(
        (acc, ri) => acc + (Number(ri.unit_cost) || 0) * (Number(ri.quantity) || 0),
        0
      );
      const costCapLeft = Math.max(0, Number((saleItemCost - retCost).toFixed(2)));
      retCost = Number((retCost + Math.min(rCost, costCapLeft)).toFixed(2));
    }

    const netTotal = Math.max(0, Number((s.total - retAmt).toFixed(2)));
    const netCost = Math.max(0, Number((saleItemCost - retCost).toFixed(2)));
    const estProfit = Number((netTotal - netCost).toFixed(2));

    sumNet = Number((sumNet + netTotal).toFixed(2));
    sumRet = Number((sumRet + retAmt).toFixed(2));
    sumCost = Number((sumCost + netCost).toFixed(2));

    const baseRow: Array<string | number> = [
      fmtDate(s.created_at),
      s.receipt_number,
      s.device_id || '',
      s.user_name,
      s.status,
      Number((s.discount_total || 0).toFixed(2)),
      Number(s.total.toFixed(2)),
      retAmt,
      netTotal,
    ];
    if (params.includeCosts) {
      baseRow.push(netCost, estProfit);
    }
    rows.push(baseRow);
  }

  return {
    headers,
    rows,
    totals: {
      netRevenue: sumNet,
      returnsTotal: sumRet,
      historicalCost: sumCost,
      estimatedGrossProfit: Number((sumNet - sumCost).toFixed(2)),
    },
  };
}
