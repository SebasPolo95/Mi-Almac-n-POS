import crypto from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AsyncRouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

/**
 * Wrapper compatible con Express 4 para capturar promesas rechazadas en handlers async
 * y delegarlas al middleware centralizado de errores.
 */
export function asyncHandler(fn: AsyncRouteHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export interface RateLimitEntry {
  count: number;
  lockedUntil: number;
  expiresAt: number;
}

export class TtlRateLimiter {
  private readonly store = new Map<string, RateLimitEntry>();
  private readonly maxAttempts: number;
  private readonly lockWindowMs: number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(opts?: {
    maxAttempts?: number;
    lockWindowMs?: number;
    ttlMs?: number;
    maxEntries?: number;
  }) {
    this.maxAttempts = opts?.maxAttempts ?? 5;
    this.lockWindowMs = opts?.lockWindowMs ?? 5 * 60 * 1000;
    this.ttlMs = opts?.ttlMs ?? 15 * 60 * 1000;
    this.maxEntries = opts?.maxEntries ?? 5000;
  }

  pruneExpired(now = Date.now()): number {
    let removed = 0;
    for (const [k, entry] of this.store.entries()) {
      if (entry.expiresAt <= now && entry.lockedUntil <= now) {
        this.store.delete(k);
        removed++;
      }
    }
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
      removed++;
    }
    return removed;
  }

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterMinutes: number } {
    this.pruneExpired(now);
    const entry = this.store.get(key);
    if (entry && entry.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterMinutes: Math.max(1, Math.ceil((entry.lockedUntil - now) / 60000)),
      };
    }
    return { allowed: true, retryAfterMinutes: 0 };
  }

  recordFailure(key: string, now = Date.now()): RateLimitEntry {
    this.pruneExpired(now);
    const current = this.store.get(key);
    const isWindowReset = !current || (current.lockedUntil > 0 && current.lockedUntil <= now) || current.expiresAt <= now;
    const nextCount = isWindowReset ? 1 : current.count + 1;
    const entry: RateLimitEntry = {
      count: nextCount,
      lockedUntil: nextCount >= this.maxAttempts ? now + this.lockWindowMs : 0,
      expiresAt: now + this.ttlMs,
    };
    this.store.set(key, entry);
    this.pruneExpired(now);
    return entry;
  }

  clear(key: string): void {
    this.store.delete(key);
  }

  size(): number {
    return this.store.size;
  }
}

export interface WsTicketPayload {
  userId: string;
  jti?: string;
  tokenVersion?: number;
  expiresAt: number;
}

export class WsTicketStore {
  private readonly tickets = new Map<string, WsTicketPayload>();
  private readonly defaultTtlMs: number;
  private readonly maxTickets: number;

  constructor(opts?: { defaultTtlMs?: number; maxTickets?: number }) {
    this.defaultTtlMs = opts?.defaultTtlMs ?? 30_000;
    this.maxTickets = opts?.maxTickets ?? 2000;
  }

  pruneExpired(now = Date.now()): number {
    let removed = 0;
    for (const [k, v] of this.tickets.entries()) {
      if (v.expiresAt <= now) {
        this.tickets.delete(k);
        removed++;
      }
    }
    while (this.tickets.size > this.maxTickets) {
      const oldestKey = this.tickets.keys().next().value;
      if (oldestKey === undefined) break;
      this.tickets.delete(oldestKey);
      removed++;
    }
    return removed;
  }

  issue(payload: Omit<WsTicketPayload, 'expiresAt'>, ttlMs = this.defaultTtlMs, now = Date.now()): string {
    this.pruneExpired(now);
    const ticket = crypto.randomBytes(24).toString('hex');
    this.tickets.set(ticket, {
      ...payload,
      expiresAt: now + ttlMs,
    });
    return ticket;
  }

  consume(ticket: string, now = Date.now()): WsTicketPayload | null {
    if (!ticket || typeof ticket !== 'string') return null;
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    // Un solo uso: eliminar inmediatamente al intentar consumir
    this.tickets.delete(ticket);
    if (entry.expiresAt <= now) return null;
    return entry;
  }

  size(): number {
    return this.tickets.size;
  }
}

const BLOCKED_CLIENT_AUDIT_ENTITIES = new Set([
  'cash_movement',
  'perfiles_usuario',
  'respaldos_sistema',
  'revoked_tokens',
]);

const ALLOWED_CLIENT_AUDIT_ENTITIES = new Set([
  'product',
  'productos',
  'sale',
  'inventory',
  'cash',
  'customer',
  'supplier',
  'purchase',
  'settings',
  'auth',
  'system',
]);

const BLOCKED_CLIENT_AUDIT_ACTIONS = new Set([
  'CAJA_INCOME',
  'CAJA_EXPENSE',
  'CAJA_MOV',
  'USUARIO_CREADO',
  'USUARIO_ACTUALIZADO',
  'PIN_ACTUALIZADO_PROPIO',
  'PASSWORD_ACTUALIZADO_PROPIO',
  'RESPALDO_CREADO',
  'CONFIGURACION_ACTUALIZADA',
]);

export function validateClientAuditPayload(a: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  accion?: string;
  entidad?: string;
} {
  const clientTxId = typeof a.client_tx_id === 'string' ? a.client_tx_id.trim() : '';
  const accion = typeof a.accion === 'string' ? a.accion.trim().toUpperCase() : '';
  const entidad = typeof a.entidad === 'string' ? a.entidad.trim().toLowerCase() : '';

  if (!clientTxId || !accion || !entidad) {
    return { valid: false, error: 'Registro de auditoría inválido: client_tx_id, accion y entidad son obligatorios.' };
  }
  if (BLOCKED_CLIENT_AUDIT_ENTITIES.has(entidad)) {
    return { valid: false, error: `Entidad de auditoría restringida al servidor: ${entidad}.` };
  }
  if (!ALLOWED_CLIENT_AUDIT_ENTITIES.has(entidad)) {
    return { valid: false, error: `Entidad de auditoría no permitida: ${entidad}.` };
  }
  if (BLOCKED_CLIENT_AUDIT_ACTIONS.has(accion) || accion.startsWith('CAJA_')) {
    return { valid: false, error: `Acción de auditoría reservada al servidor: ${accion}.` };
  }

  return { valid: true, accion, entidad };
}

export function validateCashMovementPayload(cm: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  tipo?: 'income' | 'expense' | 'withdrawal';
  monto?: number;
  metodo_pago?: string;
  motivo?: string;
} {
  const clientTxId = typeof cm.client_tx_id === 'string' ? cm.client_tx_id.trim() : '';
  const sesionId = typeof cm.sesion_id === 'string' ? cm.sesion_id.trim() : '';
  const tipo = typeof cm.tipo === 'string' ? cm.tipo.trim().toLowerCase() : '';
  const monto = Number(cm.monto);
  const motivo = typeof cm.motivo === 'string' ? cm.motivo.trim() : '';
  const metodoPago = typeof cm.metodo_pago === 'string' && cm.metodo_pago.trim() ? cm.metodo_pago.trim() : 'efectivo';

  if (!clientTxId || !sesionId) {
    return { valid: false, error: 'Movimiento de caja inválido: faltan identificadores.' };
  }
  if (tipo !== 'income' && tipo !== 'expense' && tipo !== 'withdrawal') {
    return { valid: false, error: 'Tipo de movimiento de caja inválido (solo income, expense o withdrawal).' };
  }
  if (!Number.isFinite(monto) || monto <= 0) {
    return { valid: false, error: 'El monto del movimiento de caja debe ser un número mayor a cero.' };
  }
  if (!motivo) {
    return { valid: false, error: 'El motivo del movimiento de caja es obligatorio.' };
  }

  return { valid: true, tipo, monto: Number(monto.toFixed(2)), metodo_pago: metodoPago, motivo };
}

const VALID_PAYMENT_METHODS = new Set([
  'efectivo',
  'transferencia',
  'mercadopago',
  'debito',
  'credito',
  'cuenta_corriente',
]);

export function validateSalePayload(v: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  cashPaid?: number;
  electronicPaid?: number;
  creditPaid?: number;
  total?: number;
  subtotal?: number;
  descuentoTotal?: number;
  vueltoEntregado?: number;
} {
  const clientTxId = typeof v.client_tx_id === 'string' ? v.client_tx_id.trim() : '';
  if (!clientTxId || !Array.isArray(v.items) || v.items.length === 0) {
    return { valid: false, error: 'Venta inválida o sin ítems.' };
  }

  const subtotal = Number(v.subtotal);
  const descuentoTotal = v.descuento_total === undefined || v.descuento_total === null ? 0 : Number(v.descuento_total);
  const total = Number(v.total);
  const costoTotal = v.costo_total === undefined || v.costo_total === null ? 0 : Number(v.costo_total);
  const vueltoEntregado = v.vuelto_entregado === undefined || v.vuelto_entregado === null ? 0 : Number(v.vuelto_entregado);

  if (
    !Number.isFinite(subtotal) || subtotal < 0 ||
    !Number.isFinite(descuentoTotal) || descuentoTotal < 0 ||
    !Number.isFinite(total) || total < 0 ||
    !Number.isFinite(costoTotal) || costoTotal < 0 ||
    !Number.isFinite(vueltoEntregado) || vueltoEntregado < 0
  ) {
    return { valid: false, error: 'Los importes de la venta deben ser numéricos y no negativos.' };
  }

  let computedGross = 0;
  let computedItemDiscounts = 0;
  for (const rawItem of v.items) {
    if (!rawItem || typeof rawItem !== 'object') {
      return { valid: false, error: 'Ítem de venta inválido.' };
    }
    const item = rawItem as Record<string, unknown>;
    const qty = Number(item.cantidad);
    const unitPrice = Number(item.precio_unitario);
    const itemDiscount = item.descuento === undefined || item.descuento === null ? 0 : Number(item.descuento);
    const itemCost = item.costo_unitario === undefined || item.costo_unitario === null ? 0 : Number(item.costo_unitario);
    const itemSubtotal = item.subtotal === undefined || item.subtotal === null ? qty * unitPrice - itemDiscount : Number(item.subtotal);

    if (
      !item.producto_id ||
      !Number.isFinite(qty) || qty <= 0 ||
      !Number.isFinite(unitPrice) || unitPrice < 0 ||
      !Number.isFinite(itemDiscount) || itemDiscount < 0 ||
      !Number.isFinite(itemCost) || itemCost < 0 ||
      !Number.isFinite(itemSubtotal) || itemSubtotal < 0
    ) {
      return { valid: false, error: 'Cada ítem debe tener producto_id, cantidad > 0 y precios no negativos.' };
    }
    computedGross += qty * unitPrice;
    computedItemDiscounts += itemDiscount;
  }

  if (Math.abs(subtotal - computedGross) > 0.05) {
    return { valid: false, error: 'Inconsistencia matemática entre el subtotal y los ítems de la venta.' };
  }
  if (descuentoTotal + 0.05 < computedItemDiscounts) {
    return { valid: false, error: 'El descuento total no puede ser menor a los descuentos por ítem.' };
  }
  const expectedTotal = Math.max(0, Number((subtotal - descuentoTotal).toFixed(2)));
  if (Math.abs(total - expectedTotal) > 0.05) {
    return { valid: false, error: 'Inconsistencia matemática entre subtotal, descuento y total.' };
  }

  const pagos = Array.isArray(v.pagos) ? v.pagos : [];
  let cashPaid = 0;
  let electronicPaid = 0;
  let creditPaid = 0;
  for (const rawPay of pagos) {
    if (!rawPay || typeof rawPay !== 'object') {
      return { valid: false, error: 'Pago inválido.' };
    }
    const p = rawPay as Record<string, unknown>;
    const metodo = typeof p.metodo === 'string' ? p.metodo.trim() : '';
    const monto = Number(p.monto);
    if (!VALID_PAYMENT_METHODS.has(metodo)) {
      return { valid: false, error: `Método de pago no válido: ${metodo || 'vacío'}.` };
    }
    if (!Number.isFinite(monto) || monto < 0) {
      return { valid: false, error: 'Montos de pago inválidos o negativos no permitidos.' };
    }
    if (metodo === 'efectivo') cashPaid += monto;
    else {
      electronicPaid += monto;
      if (metodo === 'cuenta_corriente') creditPaid += monto;
    }
  }

  if (creditPaid > 0 && !v.cliente_id) {
    return { valid: false, error: 'Las ventas en cuenta corriente requieren seleccionar un cliente.' };
  }
  if (electronicPaid > total + 0.01) {
    return { valid: false, error: 'Los pagos electrónicos no pueden superar el total de la venta.' };
  }
  if (cashPaid + electronicPaid + 0.01 < total) {
    return { valid: false, error: 'La suma de los pagos es menor al total de la venta.' };
  }
  const maxAllowedChange = Math.max(0, Number((cashPaid - Math.max(0, total - electronicPaid)).toFixed(2)));
  if (vueltoEntregado > maxAllowedChange + 0.01) {
    return { valid: false, error: 'El vuelto entregado supera el excedente de efectivo abonado.' };
  }

  return {
    valid: true,
    cashPaid: Number(cashPaid.toFixed(2)),
    electronicPaid: Number(electronicPaid.toFixed(2)),
    creditPaid: Number(creditPaid.toFixed(2)),
    total: Number(total.toFixed(2)),
    subtotal: Number(subtotal.toFixed(2)),
    descuentoTotal: Number(descuentoTotal.toFixed(2)),
    vueltoEntregado: Number(vueltoEntregado.toFixed(2)),
  };
}

export function validateInventoryMovementPayload(
  m: Record<string, unknown>,
  userRole: string
): {
  valid: boolean;
  error?: string;
  tipo?: 'entry' | 'exit' | 'adjustment';
  cantidadDelta?: number;
  costoUnitario?: number | null;
  canUpdateCost?: boolean;
} {
  const clientTxId = typeof m.client_tx_id === 'string' ? m.client_tx_id.trim() : '';
  const productoId = typeof m.producto_id === 'string' ? m.producto_id.trim() : '';
  const tipo = typeof m.tipo === 'string' ? m.tipo.trim() : '';
  const cantidadDelta = Number(m.cantidad_delta);

  if (!clientTxId || !productoId) {
    return { valid: false, error: 'Movimiento de inventario inválido.' };
  }
  if (tipo !== 'entry' && tipo !== 'exit' && tipo !== 'adjustment') {
    return { valid: false, error: 'Tipo de movimiento de inventario inválido (permitidos: entry, exit, adjustment).' };
  }
  if (!Number.isFinite(cantidadDelta) || cantidadDelta === 0) {
    return { valid: false, error: 'cantidad_delta debe ser un número finito distinto de cero.' };
  }
  if (tipo === 'entry' && cantidadDelta <= 0) {
    return { valid: false, error: 'Un movimiento de tipo entry requiere cantidad_delta > 0.' };
  }
  if (tipo === 'exit' && cantidadDelta >= 0) {
    return { valid: false, error: 'Un movimiento de tipo exit requiere cantidad_delta < 0.' };
  }

  let costoUnitario: number | null = null;
  if (m.costo_unitario !== undefined && m.costo_unitario !== null && m.costo_unitario !== '') {
    const parsedCost = Number(m.costo_unitario);
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      return { valid: false, error: 'costo_unitario debe ser un número finito no negativo.' };
    }
    costoUnitario = Number(parsedCost.toFixed(2));
  }

  const canUpdateCost = userRole === 'admin' || userRole === 'encargado';
  if (!canUpdateCost && costoUnitario !== null && costoUnitario > 0) {
    return { valid: false, error: 'El rol actual no tiene permisos para modificar el precio de costo.' };
  }

  return {
    valid: true,
    tipo,
    cantidadDelta: Number(cantidadDelta.toFixed(3)),
    costoUnitario: canUpdateCost ? costoUnitario : null,
    canUpdateCost,
  };
}

export function validatePurchasePayload(c: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  total?: number;
  initialPay?: number;
  items?: Array<{
    id: string | null;
    producto_id: string;
    producto_nombre: string;
    cantidad: number;
    costo_unitario: number;
  }>;
} {
  const clientTxId = typeof c.client_tx_id === 'string' ? c.client_tx_id.trim() : '';
  if (!clientTxId || !Array.isArray(c.items) || c.items.length === 0) {
    return { valid: false, error: 'Compra inválida o sin ítems.' };
  }

  const total = Number(c.total);
  if (!Number.isFinite(total) || total < 0) {
    return { valid: false, error: 'El total de la compra debe ser un número no negativo.' };
  }

  const rawInitial = c.monto_pagado_inicial === undefined || c.monto_pagado_inicial === null ? 0 : Number(c.monto_pagado_inicial);
  if (!Number.isFinite(rawInitial) || rawInitial < 0 || rawInitial > total + 0.01) {
    return { valid: false, error: 'El pago inicial debe ser >= 0 y no superar el total de la compra.' };
  }

  const validatedItems: Array<{
    id: string | null;
    producto_id: string;
    producto_nombre: string;
    cantidad: number;
    costo_unitario: number;
  }> = [];

  for (const rawIt of c.items) {
    if (!rawIt || typeof rawIt !== 'object') {
      return { valid: false, error: 'Ítem de compra inválido.' };
    }
    const it = rawIt as Record<string, unknown>;
    const qty = Number(it.cantidad);
    const unitCost = Number(it.costo_unitario);
    if (!it.producto_id || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
      return { valid: false, error: 'Todos los ítems de la compra deben tener producto_id, cantidad > 0 y costo >= 0.' };
    }
    validatedItems.push({
      id: typeof it.id === 'string' && it.id.trim() ? it.id.trim() : null,
      producto_id: String(it.producto_id),
      producto_nombre: String(it.producto_nombre || 'Producto'),
      cantidad: Number(qty.toFixed(3)),
      costo_unitario: Number(unitCost.toFixed(2)),
    });
  }

  if (validatedItems.length === 0) {
    return { valid: false, error: 'La compra debe contener al menos un ítem válido.' };
  }

  return {
    valid: true,
    total: Number(total.toFixed(2)),
    initialPay: Number(Math.min(total, rawInitial).toFixed(2)),
    items: validatedItems,
  };
}
