export type UserRole = 'admin' | 'cajero' | 'repositor';

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  active: boolean;
}

export type PaymentMethod =
  | 'efectivo'
  | 'transferencia'
  | 'mercadopago'
  | 'debito'
  | 'credito';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia bancaria',
  mercadopago: 'Mercado Pago',
  debito: 'Tarjeta de Débito',
  credito: 'Tarjeta de Crédito',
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
  margin_percent: number;
  stock: number;
  min_stock: number;
  supplier: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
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

export interface CashSession {
  id: string;
  client_tx_id: string;
  opened_by: string;
  opened_at: string;
  opening_amount: number;
  closed_by?: string;
  closed_at?: string;
  expected_cash?: number;
  counted_cash?: number;
  difference?: number;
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
  user_name: string;
  synced: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  client_tx_id: string;
  action: string;
  entity_type: 'product' | 'sale' | 'inventory' | 'cash' | 'settings' | 'auth';
  entity_id: string;
  details: Record<string, unknown>;
  user_name: string;
  synced: boolean;
  created_at: string;
}

export type SyncEntityType =
  | 'sale'
  | 'sale_void'
  | 'product_upsert'
  | 'inventory_movement'
  | 'cash_session'
  | 'cash_movement'
  | 'audit_log'
  | 'store_settings';

export type SyncStatus = 'pending' | 'syncing' | 'error' | 'conflict';

export interface SyncQueueItem {
  id: string;
  client_tx_id: string;
  entity_type: SyncEntityType;
  payload: unknown;
  status: SyncStatus;
  attempts: number;
  last_error?: string;
  conflict_details?: unknown;
  created_at: string;
  updated_at: string;
}

export type AppPage =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'inventory'
  | 'cash'
  | 'sales'
  | 'reports'
  | 'settings';
