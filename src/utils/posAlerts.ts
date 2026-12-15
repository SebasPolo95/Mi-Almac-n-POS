import {
  AppPage,
  CashSession,
  Customer,
  CustomerAccountMovement,
  Product,
  Supplier,
  SupplierAccountMovement,
  SyncQueueItem,
} from '../types';

export interface OperationalAlert {
  id: string;
  severity: 'danger' | 'warning' | 'info';
  category:
    | 'out_of_stock'
    | 'low_stock'
    | 'sync_error'
    | 'sync_pending'
    | 'overdue_accounts'
    | 'pending_cash_close';
  title: string;
  detail: string;
  count: number;
  targetPage: AppPage;
}

export interface ComputeOperationalAlertsInput {
  products: Product[];
  syncQueue: SyncQueueItem[];
  customers: Customer[];
  customerMovements: CustomerAccountMovement[];
  suppliers: Supplier[];
  supplierMovements: SupplierAccountMovement[];
  cashSessions: CashSession[];
  nowIso?: string;
}

const toArgentinaDateYmd = (isoOrDate = '') => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate.trim())) {
    return isoOrDate.trim();
  }
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return String(isoOrDate).slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Cordoba',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function computeOperationalAlerts(input: ComputeOperationalAlertsInput): OperationalAlert[] {
  const alerts: OperationalAlert[] = [];
  const todayStr = toArgentinaDateYmd(input.nowIso || new Date().toISOString());

  const activeProducts = input.products.filter((p) => p.active);
  const outOfStock = activeProducts.filter((p) => p.stock <= 0);
  const lowStock = activeProducts.filter((p) => p.stock > 0 && p.stock <= p.min_stock);

  if (outOfStock.length > 0) {
    alerts.push({
      id: 'alert-out-of-stock',
      severity: 'danger',
      category: 'out_of_stock',
      title: `${outOfStock.length} producto(s) sin existencias`,
      detail: outOfStock
        .slice(0, 3)
        .map((p) => p.name)
        .join(', '),
      count: outOfStock.length,
      targetPage: 'inventory',
    });
  }

  if (lowStock.length > 0) {
    alerts.push({
      id: 'alert-low-stock',
      severity: 'warning',
      category: 'low_stock',
      title: `${lowStock.length} producto(s) con stock bajo`,
      detail: lowStock
        .slice(0, 3)
        .map((p) => `${p.name} (${p.stock})`)
        .join(', '),
      count: lowStock.length,
      targetPage: 'inventory',
    });
  }

  const syncErrors = input.syncQueue.filter(
    (q) => q.status === 'failed' || q.status === 'conflict' || q.error_kind === 'permanent'
  );
  const syncPending = input.syncQueue.filter(
    (q) => (q.status === 'pending' || q.status === 'processing') && q.error_kind !== 'permanent'
  );

  if (syncErrors.length > 0) {
    alerts.push({
      id: 'alert-sync-error',
      severity: 'danger',
      category: 'sync_error',
      title: `${syncErrors.length} operación(es) requieren revisión de sincronización`,
      detail: 'Revisá errores o conflictos en Sincronización. No se eliminó ningún dato.',
      count: syncErrors.length,
      targetPage: 'sync',
    });
  }

  if (syncPending.length > 0) {
    alerts.push({
      id: 'alert-sync-pending',
      severity: 'info',
      category: 'sync_pending',
      title: `${syncPending.length} operación(es) pendientes de sincronizar`,
      detail: 'Se enviarán automáticamente al servidor cuando haya conexión.',
      count: syncPending.length,
      targetPage: 'sync',
    });
  }

  const customersWithDebt = new Set(
    input.customers.filter((c) => c.active && c.balance > 0).map((c) => c.id)
  );
  const overdueCustomerIds = new Set(
    input.customerMovements
      .filter(
        (m) =>
          customersWithDebt.has(m.customer_id) &&
          m.type === 'charge' &&
          typeof m.due_date === 'string' &&
          toArgentinaDateYmd(m.due_date) < todayStr
      )
      .map((m) => m.customer_id)
  );

  if (overdueCustomerIds.size > 0) {
    alerts.push({
      id: 'alert-overdue-customers',
      severity: 'warning',
      category: 'overdue_accounts',
      title: `${overdueCustomerIds.size} cliente(s) con cuenta corriente vencida`,
      detail: 'Hay cargos en cuenta corriente con fecha de vencimiento superada.',
      count: overdueCustomerIds.size,
      targetPage: 'customers',
    });
  }

  const suppliersWithDebt = new Set(
    input.suppliers.filter((s) => s.active && s.balance > 0).map((s) => s.id)
  );
  const overdueSupplierIds = new Set(
    input.supplierMovements
      .filter(
        (m) =>
          suppliersWithDebt.has(m.supplier_id) &&
          m.type === 'charge' &&
          typeof m.due_date === 'string' &&
          toArgentinaDateYmd(m.due_date) < todayStr
      )
      .map((m) => m.supplier_id)
  );

  if (overdueSupplierIds.size > 0) {
    alerts.push({
      id: 'alert-overdue-suppliers',
      severity: 'warning',
      category: 'overdue_accounts',
      title: `${overdueSupplierIds.size} proveedor(es) con saldo vencido`,
      detail: 'Hay compras en cuenta corriente con vencimiento cumplido.',
      count: overdueSupplierIds.size,
      targetPage: 'suppliers',
    });
  }

  const staleOpenSessions = input.cashSessions.filter(
    (s) => s.status === 'open' && typeof s.opened_at === 'string' && toArgentinaDateYmd(s.opened_at) < todayStr
  );

  if (staleOpenSessions.length > 0) {
    alerts.push({
      id: 'alert-pending-cash-close',
      severity: 'warning',
      category: 'pending_cash_close',
      title: `${staleOpenSessions.length} caja(s) abierta(s) de días anteriores`,
      detail: 'Conviene realizar el arqueo y cierre de caja pendiente.',
      count: staleOpenSessions.length,
      targetPage: 'cash',
    });
  }

  return alerts;
}
