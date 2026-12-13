import { ConsolidatedReportsData, mapConsolidatedReportsPayload, mapRemoteAuditLog, mapRemoteCashMovementFromAudit, mapRemoteCashSession, mapRemoteSale } from '../utils/reportMappers';
import { parseRetryAfterMs } from '../sync/syncResilience';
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
} from '../types';

const BACKEND_URL = (import.meta.env.VITE_POS_BACKEND_URL as string | undefined)?.replace(/\/$/, '') || '';
const TOKEN_KEY = 'mi_almacen_backend_jwt';

export const isSelfHostedBackendConfigured = Boolean(BACKEND_URL);

export function getBackendToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function clearBackendToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export const DEFAULT_API_TIMEOUT_MS =
  Number(import.meta.env.VITE_POS_API_TIMEOUT_MS || 15000) || 15000;

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  skipAuthRefresh?: boolean;
}

export class BackendHttpError extends Error {
  status: number;
  data: unknown;
  retryAfterMs?: number | null;
  isTimeout?: boolean;
  constructor(
    status: number,
    message: string,
    data?: unknown,
    options?: { retryAfterMs?: number | null; isTimeout?: boolean }
  ) {
    super(message);
    this.status = status;
    this.data = data;
    this.retryAfterMs = options?.retryAfterMs ?? null;
    this.isTimeout = options?.isTimeout ?? false;
  }
}

let refreshTokenInFlight: Promise<string | null> | null = null;

export async function backendRefreshSessionToken(): Promise<string | null> {
  if (!BACKEND_URL) return null;
  const currentToken = getBackendToken();
  if (!currentToken) return null;

  if (refreshTokenInFlight) {
    return refreshTokenInFlight;
  }

  refreshTokenInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_API_TIMEOUT_MS);
    try {
      const res = await fetch(`${BACKEND_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${currentToken}`,
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        if (res.status === 401) {
          clearBackendToken();
        }
        return null;
      }
      const data = (await res.json().catch(() => ({}))) as { token?: string };
      if (data.token) {
        localStorage.setItem(TOKEN_KEY, data.token);
        return data.token;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      refreshTokenInFlight = null;
    }
  })();

  return refreshTokenInFlight;
}

async function apiFetch<T>(path: string, options: ApiFetchOptions = {}, hasRetriedAuth = false): Promise<T> {
  if (!BACKEND_URL) throw new Error('Backend autoalojado no configurado en .env');
  const { timeoutMs = DEFAULT_API_TIMEOUT_MS, skipAuthRefresh = false, signal: externalSignal, ...fetchInit } = options;

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));

  let res: Response;
  try {
    const token = getBackendToken();
    res = await fetch(`${BACKEND_URL}${path}`, {
      ...fetchInit,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(fetchInit.headers || {}),
      },
    });
  } catch (err) {
    if (timedOut) {
      throw new BackendHttpError(408, 'Tiempo de espera agotado al conectar con el servidor.', undefined, {
        isTimeout: true,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  const isAuthEndpoint =
    path === '/api/auth/login' ||
    path === '/api/auth/pin' ||
    path === '/api/auth/setup' ||
    path === '/api/auth/refresh';

  if (res.status === 401 && !skipAuthRefresh && !hasRetriedAuth && !isAuthEndpoint) {
    const refreshed = await backendRefreshSessionToken();
    if (refreshed) {
      return apiFetch<T>(path, options, true);
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfterHeader = typeof res.headers?.get === 'function' ? res.headers.get('Retry-After') : null;
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    throw new BackendHttpError(res.status, (data as { error?: string }).error || `Error ${res.status}`, data, {
      retryAfterMs,
    });
  }
  return data as T;
}

export async function backendSetupInitialAdmin(params: {
  nombre_completo: string;
  email: string;
  password: string;
  pin?: string;
}) {
  const data = await apiFetch<{
    token: string;
    user: { id: string; nombre_completo: string; email: string; rol: string };
  }>('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  localStorage.setItem(TOKEN_KEY, data.token);
  return data.user;
}

export async function backendLogin(email: string, password: string) {
  const data = await apiFetch<{ token: string; user: { id: string; nombre_completo: string; email: string; rol: string } }>(
    '/api/auth/login',
    { method: 'POST', body: JSON.stringify({ email, password }) }
  );
  localStorage.setItem(TOKEN_KEY, data.token);
  return data.user;
}

export async function backendPinLogin(pin: string, email?: string, userId?: string) {
  const cleanEmail = email?.trim();
  const cleanUserId = userId?.trim();
  if (!cleanEmail && !cleanUserId) {
    throw new Error('Ingresá el email o identificador del operador para autenticar con PIN.');
  }
  const data = await apiFetch<{ token: string; user: { id: string; nombre_completo: string; email: string; rol: string } }>(
    '/api/auth/pin',
    {
      method: 'POST',
      body: JSON.stringify({
        pin,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        ...(cleanUserId ? { user_id: cleanUserId } : {}),
      }),
    }
  );
  localStorage.setItem(TOKEN_KEY, data.token);
  return data.user;
}

export async function backendLogout() {
  try {
    if (getBackendToken() && BACKEND_URL) {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    }
  } finally {
    clearBackendToken();
  }
}

export interface BackendProductRow {
  id: string;
  nombre: string;
  codigo_barras: string | null;
  codigo_interno: string | null;
  categoria: string;
  precio_costo: number | string | null;
  precio_venta: number | string;
  margen_porcentaje: number | string | null;
  recargo_porcentaje?: number | string | null;
  stock_actual: number | string;
  stock_minimo: number | string;
  proveedor: string | null;
  es_favorito?: boolean;
  activo: boolean;
  version?: number;
  creado_en: string;
  actualizado_en: string;
}

export function mapBackendProductToLocal(row: BackendProductRow): Product {
  return {
    id: row.id,
    name: row.nombre,
    barcode: row.codigo_barras || '',
    internal_code: row.codigo_interno || '',
    category: row.categoria || 'General',
    cost_price: row.precio_costo !== null ? Number(row.precio_costo) : 0,
    sale_price: Number(row.precio_venta) || 0,
    margin_percent: row.margen_porcentaje !== null ? Number(row.margen_porcentaje) : 0,
    markup_percent: row.recargo_porcentaje !== undefined && row.recargo_porcentaje !== null ? Number(row.recargo_porcentaje) : 0,
    stock: Number(row.stock_actual) || 0,
    min_stock: Number(row.stock_minimo) || 5,
    supplier: row.proveedor || '',
    is_favorite: Boolean(row.es_favorito),
    active: row.activo,
    version: row.version || 1,
    created_at: row.creado_en,
    updated_at: row.actualizado_en,
  };
}

const SYNC_PAGE_LIMIT = 1000;
const MAX_SYNC_PAGES = 200;

export class SyncPaginationIncompleteError extends Error {
  endpoint: string;
  fetchedCount: number;
  constructor(message: string, details: { endpoint: string; fetchedCount: number }) {
    super(message);
    this.name = 'SyncPaginationIncompleteError';
    this.endpoint = details.endpoint;
    this.fetchedCount = details.fetchedCount;
  }
}

export interface SyncPageResponseBase {
  server_time: string;
  has_more?: boolean;
  next_offset?: number | null;
  next_cursor?: { after_ts: string; after_id: string } | null;
}

export async function fetchAllSyncPages<
  TRow extends { id?: string },
  TRes extends SyncPageResponseBase,
>(
  endpoint: string,
  updatedSince: string | undefined,
  extractRows: (res: TRes) => TRow[],
  options?: {
    limit?: number;
    maxPages?: number;
    fetcher?: (path: string) => Promise<TRes>;
  }
): Promise<{ server_time: string; rows: TRow[] }> {
  const limit = options?.limit ?? SYNC_PAGE_LIMIT;
  const maxPages = options?.maxPages ?? MAX_SYNC_PAGES;
  const doFetch = options?.fetcher ?? ((path: string) => apiFetch<TRes>(path));

  const dedupById = new Map<string, TRow>();
  const unkeyedRows: TRow[] = [];
  let offset = 0;
  let cursor: { after_ts: string; after_id: string } | null = null;
  let firstServerTime = '';
  let stillHasMore = false;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams();
    if (updatedSince) params.set('updated_since', updatedSince);
    params.set('limit', String(limit));
    if (cursor) {
      params.set('after_ts', cursor.after_ts);
      params.set('after_id', cursor.after_id);
    } else {
      params.set('offset', String(offset));
    }

    const data = await doFetch(`${endpoint}?${params.toString()}`);
    if (!firstServerTime && data.server_time) {
      firstServerTime = data.server_time;
    }

    const rows = extractRows(data) || [];
    for (const r of rows) {
      if (r && typeof r.id === 'string' && r.id) {
        dedupById.set(r.id, r);
      } else {
        unkeyedRows.push(r);
      }
    }

    stillHasMore = Boolean(data.has_more);
    if (!stillHasMore) break;

    if (data.next_cursor && data.next_cursor.after_ts && data.next_cursor.after_id) {
      cursor = data.next_cursor;
    } else {
      cursor = null;
      offset = typeof data.next_offset === 'number' && data.next_offset > offset
        ? data.next_offset
        : offset + limit;
    }
  }

  if (stillHasMore) {
    throw new SyncPaginationIncompleteError(
      `Sincronización incremental incompleta en ${endpoint}: se alcanzó el límite de ${maxPages} páginas con registros pendientes.`,
      { endpoint, fetchedCount: dedupById.size + unkeyedRows.length }
    );
  }

  return {
    server_time: firstServerTime,
    rows: [...dedupById.values(), ...unkeyedRows],
  };
}

export async function backendPullProducts(updatedSince?: string): Promise<{
  server_time: string;
  products: Product[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    BackendProductRow,
    { server_time: string; products: BackendProductRow[]; has_more?: boolean; next_offset?: number | null }
  >('/api/productos/sync', updatedSince, (d) => d.products);
  return {
    server_time,
    products: rows.map(mapBackendProductToLocal),
  };
}

export interface BackendCustomerRow {
  id: string;
  nombre: string;
  dni_cuit: string | null;
  telefono: string | null;
  email: string | null;
  direccion: string | null;
  limite_credito: number | string | null;
  dias_vencimiento?: number | null;
  saldo_actual: number | string | null;
  notas: string | null;
  activo: boolean;
  version?: number;
  creado_en: string;
  actualizado_en: string;
}

export function mapBackendCustomerToLocal(row: BackendCustomerRow): Customer {
  return {
    id: row.id,
    name: row.nombre,
    dni_cuit: row.dni_cuit || '',
    phone: row.telefono || '',
    email: row.email || '',
    address: row.direccion || '',
    credit_limit: Number(row.limite_credito) || 0,
    credit_due_days:
      row.dias_vencimiento !== undefined && row.dias_vencimiento !== null
        ? Math.max(0, Number(row.dias_vencimiento) || 0)
        : 30,
    balance: Number(row.saldo_actual) || 0,
    notes: row.notas || '',
    active: Boolean(row.activo),
    version: row.version || 1,
    created_at: row.creado_en,
    updated_at: row.actualizado_en,
  };
}

export async function backendPullCustomers(updatedSince?: string): Promise<{
  server_time: string;
  customers: Customer[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    BackendCustomerRow,
    { server_time: string; customers: BackendCustomerRow[]; has_more?: boolean; next_offset?: number | null }
  >('/api/clientes/sync', updatedSince, (d) => d.customers);
  return {
    server_time,
    customers: rows.map(mapBackendCustomerToLocal),
  };
}

export interface BackendSupplierRow {
  id: string;
  nombre: string;
  cuit: string | null;
  telefono: string | null;
  email: string | null;
  direccion: string | null;
  saldo_actual: number | string | null;
  notas: string | null;
  activo: boolean;
  version?: number;
  creado_en: string;
  actualizado_en: string;
}

export function mapBackendSupplierToLocal(row: BackendSupplierRow): Supplier {
  return {
    id: row.id,
    name: row.nombre,
    cuit: row.cuit || '',
    phone: row.telefono || '',
    email: row.email || '',
    address: row.direccion || '',
    balance: Number(row.saldo_actual) || 0,
    notes: row.notas || '',
    active: Boolean(row.activo),
    version: row.version || 1,
    created_at: row.creado_en,
    updated_at: row.actualizado_en,
  };
}

export async function backendPullSuppliers(updatedSince?: string): Promise<{
  server_time: string;
  suppliers: Supplier[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    BackendSupplierRow,
    { server_time: string; suppliers: BackendSupplierRow[]; has_more?: boolean; next_offset?: number | null }
  >('/api/proveedores/sync', updatedSince, (d) => d.suppliers);
  return {
    server_time,
    suppliers: rows.map(mapBackendSupplierToLocal),
  };
}

export async function backendPullSales(updatedSince?: string): Promise<{
  server_time: string;
  sales: Sale[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    Record<string, unknown>,
    { server_time: string; sales: Record<string, unknown>[]; has_more?: boolean; next_offset?: number | null }
  >('/api/ventas/sync', updatedSince, (d) => d.sales);
  return {
    server_time,
    sales: rows.map(mapRemoteSale),
  };
}

export async function backendPullCashSessions(updatedSince?: string): Promise<{
  server_time: string;
  cash_sessions: CashSession[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    Record<string, unknown>,
    { server_time: string; cash_sessions: Record<string, unknown>[]; has_more?: boolean; next_offset?: number | null }
  >('/api/caja/sesiones/sync', updatedSince, (d) => d.cash_sessions);
  return {
    server_time,
    cash_sessions: rows.map(mapRemoteCashSession),
  };
}

export async function backendPullCashMovements(updatedSince?: string): Promise<{
  server_time: string;
  cash_movements: CashMovement[];
}> {
  const { server_time, rows } = await fetchAllSyncPages<
    Record<string, unknown>,
    { server_time: string; cash_movements: Record<string, unknown>[]; has_more?: boolean; next_offset?: number | null }
  >('/api/caja/movimientos/sync', updatedSince, (d) => d.cash_movements);
  return {
    server_time,
    cash_movements: rows.map(mapRemoteCashMovementFromAudit),
  };
}

export async function backendSyncSale(sale: Sale & { allow_negative_stock?: boolean }) {
  return apiFetch<{
    status: 'synced' | 'already_synced' | 'synced_with_stock_conflict' | 'synced_with_credit_conflict';
    venta_id: string;
    credit_conflict?: unknown;
    conflicts?: unknown[];
  }>('/api/rpc/sync_venta', {
    method: 'POST',
    body: JSON.stringify({
      id: sale.id,
      client_tx_id: sale.client_tx_id,
      numero_comprobante: sale.receipt_number,
      sesion_caja_id: sale.cash_session_id,
      cliente_id: sale.customer_id ?? null,
      device_id: sale.device_id,
      usuario_nombre: sale.user_name,
      subtotal: sale.subtotal,
      descuento_total: sale.discount_total,
      total: sale.total,
      costo_total: sale.total_cost,
      vuelto_entregado: sale.change_given,
      estado: sale.status,
      allow_negative_stock: Boolean(sale.allow_negative_stock),
      creado_en_cliente: sale.created_at,
      items: sale.items.map((it) => ({
        id: it.id || null,
        producto_id: it.product_id,
        producto_nombre: it.product_name,
        cantidad: it.quantity,
        precio_unitario: it.unit_price,
        costo_unitario: it.unit_cost,
        descuento: it.discount,
        subtotal: it.subtotal,
      })),
      pagos: sale.payments.map((p) => ({
        metodo: p.method,
        monto: p.amount,
      })),
    }),
  });
}

export async function backendSyncSaleVoid(
  sale: Sale & {
    void_tx_id?: string;
    void_user_name?: string;
    void_device_id?: string;
    cash_session_id?: string | null;
  }
) {
  return apiFetch<{ status: string; venta_id?: string }>('/api/rpc/sync_venta_anulacion', {
    method: 'POST',
    body: JSON.stringify({
      client_tx_id: sale.client_tx_id,
      void_tx_id: sale.void_tx_id || null,
      estado: sale.status,
      motivo_anulacion: sale.void_reason || '',
      usuario_nombre: sale.void_user_name || sale.user_name,
      device_id: sale.void_device_id || sale.device_id,
      cash_session_id: sale.cash_session_id ?? null,
    }),
  });
}

export async function backendSyncPartialReturn(ret: SaleReturn) {
  return apiFetch<{ status: string; devolucion_id?: string }>('/api/rpc/sync_devolucion_parcial', {
    method: 'POST',
    body: JSON.stringify({
      id: ret.id,
      client_tx_id: ret.client_tx_id,
      venta_id: ret.sale_id,
      device_id: ret.device_id,
      usuario_nombre: ret.user_name,
      motivo: ret.reason,
      creado_en_cliente: ret.created_at,
      items: ret.items.map((it) => ({
        sale_item_id: it.sale_item_id,
        producto_id: it.product_id,
        cantidad: it.quantity,
      })),
    }),
  });
}

export async function backendUpsertProduct(p: Product) {
  return apiFetch<BackendProductRow>('/api/productos', {
    method: 'POST',
    body: JSON.stringify({
      id: p.id,
      nombre: p.name,
      codigo_barras: p.barcode,
      codigo_interno: p.internal_code,
      categoria: p.category,
      precio_costo: p.cost_price,
      precio_venta: p.sale_price,
      margen_porcentaje: p.margin_percent,
      recargo_porcentaje: p.markup_percent ?? 0,
      stock_actual: p.stock,
      stock_minimo: p.min_stock,
      proveedor: p.supplier,
      es_favorito: Boolean(p.is_favorite),
      activo: p.active,
      expected_version: p.version,
    }),
  });
}

export async function backendSyncInventoryMovement(mov: InventoryMovement) {
  return apiFetch<{ status: string }>('/api/inventario/movimientos', {
    method: 'POST',
    body: JSON.stringify({
      id: mov.id,
      client_tx_id: mov.client_tx_id,
      producto_id: mov.product_id,
      tipo: mov.type,
      cantidad_delta: mov.quantity_delta,
      stock_anterior: mov.previous_stock,
      stock_nuevo: mov.new_stock,
      costo_unitario: mov.unit_cost ?? null,
      motivo: mov.reason,
      usuario_nombre: mov.user_name,
      autorizado_negativo: mov.authorized_negative,
      creado_en: mov.created_at,
    }),
  });
}

export async function backendSyncCashSession(session: CashSession) {
  return apiFetch<{ status: string }>('/api/caja/sesiones', {
    method: 'POST',
    body: JSON.stringify({
      id: session.id,
      client_tx_id: session.client_tx_id,
      usuario_apertura: session.opened_by,
      abierta_en: session.opened_at,
      monto_inicial: session.opening_amount,
      usuario_cierre: session.closed_by ?? null,
      cerrada_en: session.closed_at ?? null,
      efectivo_esperado: session.expected_cash ?? null,
      efectivo_contado: session.counted_cash ?? null,
      diferencia: session.difference ?? null,
      device_id: session.device_id ?? null,
      resumen_cierre: session.close_snapshot ?? null,
      estado: session.status,
      notas: session.notes ?? '',
    }),
  });
}

export async function backendSyncCashMovement(cm: CashMovement) {
  return apiFetch<{ status: string }>('/api/caja/movimientos', {
    method: 'POST',
    body: JSON.stringify({
      id: cm.id,
      client_tx_id: cm.client_tx_id,
      sesion_id: cm.session_id,
      tipo: cm.type,
      monto: cm.amount,
      metodo_pago: cm.payment_method,
      motivo: cm.reason,
      usuario_nombre: cm.user_name,
      creado_en: cm.created_at,
    }),
  });
}

export async function backendSyncAuditLog(log: AuditLog) {
  return apiFetch<{ status: string }>('/api/auditoria', {
    method: 'POST',
    body: JSON.stringify({
      id: log.id,
      client_tx_id: log.client_tx_id,
      accion: log.action,
      entidad: log.entity_type,
      entidad_id: log.entity_id,
      detalle: log.details,
      device_id: log.device_id || '',
      usuario_nombre: log.user_name,
      creado_en: log.created_at,
    }),
  });
}

export async function backendSyncStoreSettings(st: StoreSettings, options?: { force?: boolean }) {
  return apiFetch<{
    status: string;
    configuracion?: {
      id: string;
      datos: Partial<StoreSettings> | null;
      version: number;
      actualizado_en: string | null;
    };
  }>('/api/configuracion', {
    method: 'POST',
    body: JSON.stringify({
      ...st,
      ...(typeof st.version === 'number' ? { expected_version: st.version } : {}),
      ...(options?.force ? { force: true } : {}),
    }),
  });
}

export async function backendSimulateRls(role: string, action: string) {
  return apiFetch<{ role: string; allowed: boolean; note: string; preview?: unknown[] }>(
    '/api/studio/simulate-rls',
    { method: 'POST', body: JSON.stringify({ role, action }) }
  );
}

export async function backendGetHealth() {
  return apiFetch<{
    status: string;
    active_connections: number;
    cajas: { id: string; nombre: string; device_id: string; estado_conexion: string; ultima_sincronizacion: string }[];
    low_stock_alerts: { id: string; nombre: string; stock_actual: number; stock_minimo: number }[];
    timestamp: string;
  }>('/api/studio/health');
}

export async function backendListBackups() {
  return apiFetch<{ name: string; size_bytes: number; created_at: string }[]>('/api/studio/backups');
}

export async function backendGetBackupDownloadUrl(filename: string) {
  return apiFetch<{ download_url: string; filename: string }>(
    `/api/studio/backups/${encodeURIComponent(filename)}/download`
  );
}

export async function backendRequestWsTicket(): Promise<string> {
  const data = await apiFetch<{ ticket: string; expires_in_ms: number }>('/api/auth/ws-ticket', {
    method: 'POST',
  });
  return data.ticket;
}

export function subscribePosRealtime(
  onEvent: (data: unknown) => void,
  onStatusChange?: (connected: boolean) => void,
  options?: { onReconnect?: () => void; dedupWindowMs?: number }
): () => void {
  if (!BACKEND_URL) return () => {};
  const token = getBackendToken();
  if (!token) return () => {};

  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;
  let attempt = 0;
  let hasConnectedOnce = false;
  let wasDisconnected = false;

  const dedupWindowMs = Math.max(250, options?.dedupWindowMs ?? 2500);
  const seenEvents = new Map<string, number>();

  const isDuplicateEvent = (parsed: unknown): boolean => {
    const now = Date.now();
    if (seenEvents.size > 200) {
      for (const [k, ts] of seenEvents.entries()) {
        if (now - ts > dedupWindowMs) seenEvents.delete(k);
      }
      if (seenEvents.size > 200) {
        const oldestKey = seenEvents.keys().next().value;
        if (oldestKey !== undefined) seenEvents.delete(oldestKey);
      }
    }
    const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const sig = obj
      ? `${String(obj.evento || '')}:${String(obj.id || obj.product_id || '')}:${String(obj.updated_at || obj.timestamp || '')}`
      : String(parsed);
    const prevTs = seenEvents.get(sig);
    if (prevTs !== undefined && now - prevTs < dedupWindowMs) {
      return true;
    }
    seenEvents.set(sig, now);
    return false;
  };

  const scheduleReconnect = (customDelayMs?: number) => {
    if (closed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    attempt = Math.min(attempt + 1, 6);
    const delay = customDelayMs ?? Math.min(30000, 1000 * Math.pow(2, attempt));
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (closed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onStatusChange?.(false);
      wasDisconnected = true;
      return;
    }
    const currentToken = getBackendToken();
    if (!currentToken) {
      onStatusChange?.(false);
      return;
    }
    let ticket = '';
    try {
      ticket = await backendRequestWsTicket();
    } catch {
      onStatusChange?.(false);
      wasDisconnected = true;
      scheduleReconnect();
      return;
    }
    if (closed || !ticket) return;
    const wsUrl = `${BACKEND_URL.replace(/^http/, 'ws')}/realtime?ticket=${encodeURIComponent(ticket)}`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      attempt = 0;
      const shouldCatchUp = hasConnectedOnce && wasDisconnected;
      hasConnectedOnce = true;
      wasDisconnected = false;
      onStatusChange?.(true);
      if (shouldCatchUp) {
        options?.onReconnect?.();
      }
    };

    ws.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (!isDuplicateEvent(parsed)) {
          onEvent(parsed);
        }
      } catch {
        // Ignorar mensaje no JSON
      }
    };

    ws.onclose = (evt) => {
      onStatusChange?.(false);
      wasDisconnected = true;
      if (closed) return;
      if (evt?.code === 4001 || evt?.code === 4003) {
        // Sesión/ticket rechazado: esperar más antes de reintentar (y solo si sigue habiendo token)
        if (!getBackendToken()) return;
        scheduleReconnect(15000);
        return;
      }
      scheduleReconnect();
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  const handleOnline = () => {
    if (closed) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    attempt = 0;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    void connect();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }

  void connect();

  return () => {
    closed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
    }
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    ws?.close();
  };
}

export async function backendUpsertSupplier(s: Supplier) {
  return apiFetch<BackendSupplierRow>('/api/proveedores', {
    method: 'POST',
    body: JSON.stringify({
      id: s.id,
      nombre: s.name,
      cuit: s.cuit,
      telefono: s.phone,
      email: s.email,
      direccion: s.address,
      notas: s.notes,
      activo: s.active,
      expected_version: s.version ?? 1,
    }),
  });
}

export async function backendSyncPurchase(p: Purchase) {
  return apiFetch<{ status: string; compra_id?: string }>('/api/rpc/sync_compra', {
    method: 'POST',
    body: JSON.stringify({
      id: p.id,
      client_tx_id: p.client_tx_id,
      proveedor_id: p.supplier_id,
      proveedor_nombre: p.supplier_name,
      numero_comprobante: p.invoice_number,
      total: p.total,
      monto_pagado_inicial: p.initial_payment,
      metodo_pago_inicial: p.initial_payment_method,
      sesion_caja_id: p.cash_session_id ?? null,
      notas: p.notes,
      device_id: p.device_id,
      usuario_nombre: p.user_name,
      creado_en_cliente: p.created_at,
      items: p.items.map((it) => ({
        id: it.id,
        producto_id: it.product_id,
        producto_nombre: it.product_name,
        cantidad: it.quantity,
        costo_unitario: it.unit_cost,
      })),
    }),
  });
}

export async function backendSyncSupplierPayment(m: SupplierAccountMovement) {
  return apiFetch<{ status: string }>('/api/rpc/sync_pago_proveedor', {
    method: 'POST',
    body: JSON.stringify({
      id: m.id,
      client_tx_id: m.client_tx_id,
      proveedor_id: m.supplier_id,
      monto: m.amount,
      metodo_pago: m.payment_method,
      compra_id: m.purchase_id ?? null,
      sesion_caja_id: m.cash_session_id ?? null,
      motivo: m.reason,
      device_id: m.device_id,
      usuario_nombre: m.user_name,
      creado_en_cliente: m.created_at,
    }),
  });
}

export async function backendUpsertCustomer(c: Customer) {
  return apiFetch<BackendCustomerRow>('/api/clientes', {
    method: 'POST',
    body: JSON.stringify({
      id: c.id,
      nombre: c.name,
      dni_cuit: c.dni_cuit,
      telefono: c.phone,
      email: c.email,
      direccion: c.address,
      limite_credito: c.credit_limit,
      dias_vencimiento:
        c.credit_due_days !== undefined && c.credit_due_days !== null
          ? Math.max(0, Math.round(Number(c.credit_due_days) || 0))
          : 30,
      notas: c.notes,
      activo: c.active,
      expected_version: c.version ?? 1,
    }),
  });
}

export async function backendSyncCustomerPayment(m: CustomerAccountMovement) {
  return apiFetch<{ status: string }>('/api/rpc/sync_pago_cuenta_corriente', {
    method: 'POST',
    body: JSON.stringify({
      id: m.id,
      client_tx_id: m.client_tx_id,
      cliente_id: m.customer_id,
      monto: m.amount,
      metodo_pago: m.payment_method,
      sesion_caja_id: m.cash_session_id ?? null,
      motivo: m.reason,
      device_id: m.device_id,
      usuario_nombre: m.user_name,
      creado_en_cliente: m.created_at,
    }),
  });
}

const REPORT_ENTITY_KEYS = [
  'ventas',
  'devoluciones',
  'compras',
  'sesiones_caja',
  'movimientos_caja',
  'movimientos_inventario',
  'movimientos_proveedor',
  'movimientos_cuenta_corriente',
] as const;

const REPORT_PAGE_LIMIT = 5000;
const MAX_REPORT_PAGES = 100;

export async function fetchAllConsolidatedReportPages(
  fromDate?: string,
  toDate?: string,
  options?: {
    limit?: number;
    maxPages?: number;
    fetcher?: (path: string) => Promise<Record<string, unknown>>;
  }
): Promise<Record<string, unknown>> {
  const limit = options?.limit ?? REPORT_PAGE_LIMIT;
  const maxPages = options?.maxPages ?? MAX_REPORT_PAGES;
  const doFetch = options?.fetcher ?? ((path: string) => apiFetch<Record<string, unknown>>(path));

  const buildQuery = (params: {
    offset?: number;
    entidad?: string;
    cursorTs?: string;
    cursorId?: string;
  }) => {
    const qs = new URLSearchParams();
    if (fromDate) qs.set('desde', fromDate);
    if (toDate) qs.set('hasta', toDate);
    qs.set('limit', String(limit));
    if (params.entidad) qs.set('entidad', params.entidad);
    if (params.cursorTs && params.cursorId) {
      qs.set('cursor_ts', params.cursorTs);
      qs.set('cursor_id', params.cursorId);
    } else {
      qs.set('offset', String(params.offset ?? 0));
    }
    return `/api/reportes/consolidado?${qs.toString()}`;
  };

  const firstRaw = await doFetch(buildQuery({ offset: 0 }));
  const combined: Record<string, unknown[]> = {};
  const seenKeys: Record<string, Set<string>> = {};

  const appendUnique = (key: string, items: unknown) => {
    if (!combined[key]) combined[key] = [];
    if (!seenKeys[key]) seenKeys[key] = new Set<string>();
    if (!Array.isArray(items)) return;
    for (const row of items) {
      const rec = row as Record<string, unknown> | null;
      const uid = rec && typeof rec.id === 'string' && rec.id
        ? rec.id
        : rec && typeof rec.client_tx_id === 'string' && rec.client_tx_id
          ? rec.client_tx_id
          : null;
      if (uid) {
        if (seenKeys[key].has(uid)) continue;
        seenKeys[key].add(uid);
      }
      combined[key].push(row);
    }
  };

  for (const key of REPORT_ENTITY_KEYS) {
    appendUnique(key, firstRaw[key]);
  }

  type ReportCursor = { cursor_ts: string; cursor_id: string } | null;
  const pagination = firstRaw.pagination as {
    limit?: number;
    has_more?: Record<string, boolean>;
    any_has_more?: boolean;
    next_cursor?: Record<string, ReportCursor>;
  } | undefined;

  if (pagination?.any_has_more && pagination.has_more) {
    const effectiveLimit = typeof pagination.limit === 'number' && pagination.limit > 0 ? pagination.limit : limit;
    for (const key of REPORT_ENTITY_KEYS) {
      let hasMore = Boolean(pagination.has_more[key]);
      let cursor: ReportCursor = pagination.next_cursor?.[key] ?? null;
      let offset = effectiveLimit;
      let page = 1;
      let prevCursorKey = '';
      while (hasMore) {
        if (page >= maxPages) {
          throw new SyncPaginationIncompleteError(
            `Informe consolidado incompleto en ${key}: se alcanzó el límite de ${maxPages} páginas con registros pendientes.`,
            { endpoint: `/api/reportes/consolidado?entidad=${key}`, fetchedCount: combined[key].length }
          );
        }
        const useCursor = Boolean(cursor && cursor.cursor_ts && cursor.cursor_id);
        if (useCursor && cursor) {
          const cursorKey = `${cursor.cursor_ts}|${cursor.cursor_id}`;
          if (cursorKey === prevCursorKey) {
            throw new SyncPaginationIncompleteError(
              `Informe consolidado detenido en ${key}: el cursor no avanzó entre páginas.`,
              { endpoint: `/api/reportes/consolidado?entidad=${key}`, fetchedCount: combined[key].length }
            );
          }
          prevCursorKey = cursorKey;
        }
        const nextRaw = await doFetch(
          useCursor && cursor
            ? buildQuery({ entidad: key, cursorTs: cursor.cursor_ts, cursorId: cursor.cursor_id })
            : buildQuery({ offset, entidad: key })
        );
        appendUnique(key, nextRaw[key]);
        const nextPag = nextRaw.pagination as {
          has_more?: Record<string, boolean>;
          next_cursor?: Record<string, ReportCursor>;
        } | undefined;
        hasMore = Boolean(nextPag?.has_more?.[key]);
        cursor = nextPag?.next_cursor?.[key] ?? null;
        if (!useCursor) offset += effectiveLimit;
        page++;
      }
    }
  }

  return combined;
}

export async function backendFetchConsolidatedReports(
  fromDate?: string,
  toDate?: string
): Promise<ConsolidatedReportsData> {
  const raw = await fetchAllConsolidatedReportPages(fromDate, toDate);
  return mapConsolidatedReportsPayload(raw);
}

export async function backendFetchAuditLogs(params?: {
  desde?: string;
  hasta?: string;
  usuario?: string;
  device_id?: string;
  entidad?: string;
  accion?: string;
}): Promise<AuditLog[]> {
  const qs = new URLSearchParams();
  if (params?.desde) qs.set('desde', params.desde);
  if (params?.hasta) qs.set('hasta', params.hasta);
  if (params?.usuario) qs.set('usuario', params.usuario);
  if (params?.device_id) qs.set('device_id', params.device_id);
  if (params?.entidad) qs.set('entidad', params.entidad);
  if (params?.accion) qs.set('accion', params.accion);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const rows = await apiFetch<Record<string, unknown>[]>(`/api/auditoria${query}`);
  return (rows || []).map(mapRemoteAuditLog);
}

export interface BackendUserRecord {
  id: string;
  sucursal_id: string | null;
  nombre_completo: string;
  email: string;
  rol: 'admin' | 'encargado' | 'cajero' | 'repositor' | 'auditor';
  has_pin: boolean;
  failed_pin_attempts: number;
  pin_locked_until: string | null;
  token_version: number;
  es_favorito: boolean;
  activo: boolean;
  creado_en: string | null;
  pin_actualizado_en: string | null;
  actualizado_en: string | null;
}

export interface BackendCajaRecord {
  id: string;
  sucursal_id: string | null;
  nombre: string;
  device_id: string;
  estado_conexion: string;
  ultima_sincronizacion: string | null;
  creado_en: string;
  activa: boolean;
  app_version: string;
  ultima_ip: string;
  notas: string;
}

export async function backendGetStoreSettings(): Promise<{
  id: string;
  datos: Partial<StoreSettings> | null;
  version: number;
  actualizado_en: string | null;
}> {
  return apiFetch('/api/configuracion');
}

export async function backendListUsers(): Promise<BackendUserRecord[]> {
  return apiFetch<BackendUserRecord[]>('/api/studio/users');
}

export async function backendCreateUser(payload: {
  nombre_completo: string;
  email: string;
  password: string;
  pin?: string;
  rol: string;
}): Promise<BackendUserRecord> {
  return apiFetch<BackendUserRecord>('/api/studio/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function backendUpdateUser(
  userId: string,
  payload: {
    nombre_completo?: string;
    email?: string;
    rol?: string;
    activo?: boolean;
    password?: string;
    pin?: string;
    clear_pin?: boolean;
    unlock_pin?: boolean;
  }
): Promise<BackendUserRecord> {
  return apiFetch<BackendUserRecord>(`/api/studio/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function backendChangeOwnPin(payload: {
  current_pin?: string;
  current_password?: string;
  new_pin: string;
}): Promise<{ status: string; has_pin: boolean }> {
  return apiFetch('/api/auth/change-pin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function backendChangeOwnPassword(payload: {
  current_password: string;
  new_password: string;
}): Promise<{ status: string; token: string }> {
  const data = await apiFetch<{ status: string; token: string }>('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (data.token) {
    localStorage.setItem(TOKEN_KEY, data.token);
  }
  return data;
}

export async function backendListCajas(): Promise<BackendCajaRecord[]> {
  return apiFetch<BackendCajaRecord[]>('/api/studio/cajas');
}

export async function backendUpdateCaja(
  cajaId: string,
  payload: { nombre?: string; activa?: boolean; notas?: string }
): Promise<BackendCajaRecord> {
  return apiFetch<BackendCajaRecord>(`/api/studio/cajas/${encodeURIComponent(cajaId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function backendSendCajaHeartbeat(payload: {
  device_id: string;
  nombre?: string;
  app_version?: string;
}): Promise<{ caja: BackendCajaRecord; activa: boolean }> {
  return apiFetch('/api/cajas/heartbeat', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
