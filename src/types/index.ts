export type UserRole = 'admin' | 'encargado' | 'cajero' | 'repositor' | 'auditor';

export interface UserProfile {
  id: string;
  full_name: string;
  avatar_url?: string;
  email: string;
  role: UserRole;
  has_pin?: boolean;
  pin_hash?: string;
  pin_salt?: string;
  failed_pin_attempts?: number;
  pin_locked_until?: string | null;
  active: boolean;
}

export type SafeUserProfile = Omit<UserProfile, 'pin_hash' | 'pin_salt'>;

export type PaymentMethod =
  | 'efectivo'
  | 'transferencia'
  | 'mercadopago'
  | 'debito'
  | 'credito'
  | 'cuenta_corriente';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia bancaria',
  mercadopago: 'Mercado Pago',
  debito: 'Tarjeta de Débito',
  credito: 'Tarjeta de Crédito',
  cuenta_corriente: 'Cuenta Corriente (Fiado)',
};

export interface StoreSettings {
  id: string;
  store_name: string;
  address: string;
  phone: string;
  cuit_internal: string;
  ticket_footer: string;
  allow_negative_stock: boolean;
  ticket_width_mm: 58 | 80;
  version?: number;
  updated_at: string;
}

export interface Product {
  id: string;
  name: string;
  barcode: string;
  internal_code: string;
  category: string;
  cost_price: number;
  sale_price: number;
  /** Margen bruto sobre venta: ((venta - costo) / venta) * 100 */
  margin_percent: number;
  /** Recargo sobre costo (markup): ((venta - costo) / costo) * 100 */
  markup_percent?: number;
  stock: number;
  min_stock: number;
  supplier: string;
  is_favorite?: boolean;
  active: boolean;
  version?: number;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
  id?: string;
  product_id: string;
  product_name: string;
  barcode?: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  discount: number;
  subtotal: number;
}

export interface SalePayment {
  method: PaymentMethod;
  amount: number;
}

export type SaleStatus = 'completed' | 'voided' | 'returned';

export interface Sale {
  id: string;
  client_tx_id: string;
  receipt_number: string;
  cash_session_id: string | null;
  customer_id?: string | null;
  customer_name?: string;
  items: SaleItem[];
  payments: SalePayment[];
  subtotal: number;
  discount_total: number;
  total: number;
  total_cost: number;
  change_given: number;
  status: SaleStatus;
  void_reason?: string;
  user_name: string;
  device_id: string;
  synced: boolean;
  created_at: string;
}

export interface SaleReturnItem {
  sale_item_id: string;
  sale_id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  discount: number;
  refund_amount: number;
}

export interface SaleReturn {
  id: string;
  client_tx_id: string;
  sale_id: string;
  receipt_number: string;
  items: SaleReturnItem[];
  total_refund: number;
  credit_refund_amount?: number;
  cash_refund_amount?: number;
  cash_session_id?: string | null;
  reason: string;
  user_name: string;
  device_id: string;
  synced: boolean;
  created_at: string;
}

export type InventoryMovementType =
  | 'purchase'
  | 'entry'
  | 'exit'
  | 'adjustment'
  | 'sale'
  | 'return';

export const INVENTORY_TYPE_LABELS: Record<InventoryMovementType, string> = {
  purchase: 'Compra a proveedor',
  entry: 'Entrada de mercadería',
  exit: 'Salida / Merma',
  adjustment: 'Ajuste de inventario',
  sale: 'Venta POS',
  return: 'Devolución / Anulación',
};

export interface InventoryMovement {
  id: string;
  client_tx_id: string;
  product_id: string;
  product_name: string;
  type: InventoryMovementType;
  quantity_delta: number;
  previous_stock: number;
  new_stock: number;
  unit_cost?: number;
  supplier?: string;
  reason: string;
  user_name: string;
  authorized_negative: boolean;
  synced: boolean;
  created_at: string;
}

export interface CashCloseSnapshot {
  session_id: string;
  device_id: string;
  opened_by: string;
  opened_at: string;
  closed_by: string;
  closed_at: string;
  opening_amount: number;
  sales_count: number;
  sales_total: number;
  cash_sales_gross?: number;
  cash_returns_total?: number;
  cash_sales_net: number;
  electronic_total: number;
  payments_by_method: Record<PaymentMethod, number>;
  manual_income_total: number;
  manual_expense_total: number;
  manual_withdrawal_total: number;
  expected_cash: number;
  counted_cash: number;
  difference: number;
  notes?: string;
}

export interface CashSession {
  id: string;
  client_tx_id: string;
  device_id?: string;
  opened_by: string;
  opened_at: string;
  opening_amount: number;
  closed_by?: string;
  closed_at?: string;
  expected_cash?: number;
  counted_cash?: number;
  difference?: number;
  close_snapshot?: CashCloseSnapshot;
  status: 'open' | 'closed';
  notes?: string;
  synced: boolean;
}

export type CashMovementType = 'income' | 'expense' | 'withdrawal';

export const CASH_MOVEMENT_LABELS: Record<CashMovementType, string> = {
  income: 'Ingreso manual',
  expense: 'Egreso / Gasto',
  withdrawal: 'Retiro de caja',
};

export interface CashMovement {
  id: string;
  client_tx_id: string;
  session_id: string;
  type: CashMovementType;
  amount: number;
  payment_method: PaymentMethod;
  reason: string;
  device_id?: string;
  user_name: string;
  synced: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  client_tx_id: string;
  action: string;
  entity_type: 'product' | 'sale' | 'inventory' | 'cash' | 'settings' | 'auth' | 'user' | 'supplier' | 'purchase' | 'customer';
  entity_id: string;
  details: Record<string, unknown>;
  device_id?: string;
  user_name: string;
  synced: boolean;
  created_at: string;
}

export type SyncEntityType =
  | 'sale'
  | 'sale_void'
  | 'sale_return'
  | 'product_upsert'
  | 'inventory_movement'
  | 'cash_session'
  | 'cash_movement'
  | 'audit_log'
  | 'store_settings'
  | 'supplier_upsert'
  | 'purchase'
  | 'supplier_payment'
  | 'customer_upsert'
  | 'customer_payment';

export type SyncStatus = 'pending' | 'processing' | 'synced' | 'failed' | 'conflict';

export interface SyncQueueItem {
  id: string;
  client_tx_id: string;
  entity_type: SyncEntityType;
  payload: unknown;
  status: SyncStatus;
  attempts: number;
  last_error?: string;
  error_kind?: 'temporary' | 'permanent' | 'auth' | 'conflict';
  http_status?: number;
  next_retry_at?: string;
  conflict_details?: unknown;
  created_at: string;
  updated_at: string;
}

export type AppPage =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'inventory'
  | 'suppliers'
  | 'customers'
  | 'cash'
  | 'sales'
  | 'reports'
  | 'sync'
  | 'studio'
  | 'settings';

export interface SyncMetaRecord {
  key: string;
  value: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  name: string;
  cuit: string;
  phone: string;
  email: string;
  address: string;
  balance: number;
  notes: string;
  active: boolean;
  version?: number;
  created_at: string;
  updated_at: string;
}

export interface PurchaseItem {
  id: string;
  product_id: string;
  product_name: string;
  quantity: number;
  unit_cost: number;
  subtotal: number;
}

export interface Purchase {
  id: string;
  client_tx_id: string;
  supplier_id: string;
  supplier_name: string;
  invoice_number: string;
  items: PurchaseItem[];
  total: number;
  initial_payment: number;
  initial_payment_method: Exclude<PaymentMethod, 'cuenta_corriente'>;
  cash_session_id?: string | null;
  notes: string;
  device_id: string;
  user_name: string;
  synced: boolean;
  created_at: string;
}

export interface SupplierAccountMovement {
  id: string;
  client_tx_id: string;
  supplier_id: string;
  type: 'charge' | 'payment' | 'adjustment';
  amount: number;
  previous_balance: number;
  new_balance: number;
  payment_method: Exclude<PaymentMethod, 'cuenta_corriente'>;
  purchase_id?: string | null;
  cash_session_id?: string | null;
  reason: string;
  due_date?: string | null;
  device_id: string;
  user_name: string;
  synced: boolean;
  created_at: string;
}

export interface Customer {
  id: string;
  name: string;
  dni_cuit: string;
  phone: string;
  email: string;
  address: string;
  credit_limit: number;
  credit_due_days?: number;
  balance: number;
  notes: string;
  active: boolean;
  version?: number;
  created_at: string;
  updated_at: string;
}

export interface CustomerAccountMovement {
  id: string;
  client_tx_id: string;
  customer_id: string;
  type: 'charge' | 'payment' | 'credit_return' | 'adjustment';
  amount: number;
  previous_balance: number;
  new_balance: number;
  payment_method: PaymentMethod;
  sale_id?: string | null;
  return_id?: string | null;
  cash_session_id?: string | null;
  reason: string;
  due_date?: string | null;
  device_id: string;
  user_name: string;
  synced: boolean;
  created_at: string;
}
