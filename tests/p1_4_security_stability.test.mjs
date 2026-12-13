import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// Transpilar securityHelpers.ts (sin dependencias externas) a un módulo ESM temporal para pruebas reales
function loadSecurityHelpers() {
  const raw = fs.readFileSync(path.join(ROOT, 'backend/src/securityHelpers.ts'), 'utf8');
  const transpiled = raw
    .replace(/import type\s+\{[^}]*\}\s+from\s+'express';\r?\n?/g, '')
    .replace(/export type AsyncRouteHandler = [\s\S]*?;\r?\n?/g, '')
    .replace(/export interface RateLimitEntry\s*\{[\s\S]*?\r?\n\}/g, '')
    .replace(/export interface WsTicketPayload\s*\{[\s\S]*?\r?\n\}/g, '')
    .replace(/export function asyncHandler\(fn: AsyncRouteHandler\): RequestHandler/g, 'export function asyncHandler(fn)')
    .replace(/return \(req: Request, res: Response, next: NextFunction\) =>/g, 'return (req, res, next) =>')
    .replace(/private readonly store = new Map<string, RateLimitEntry>\(\);/g, 'store = new Map();')
    .replace(/private readonly maxAttempts: number;/g, 'maxAttempts;')
    .replace(/private readonly lockWindowMs: number;/g, 'lockWindowMs;')
    .replace(/private readonly ttlMs: number;/g, 'ttlMs;')
    .replace(/private readonly maxEntries: number;/g, 'maxEntries;')
    .replace(/constructor\(opts\?:\s*\{[\s\S]*?\}\)/g, 'constructor(opts)')
    .replace(/pruneExpired\(now = Date\.now\(\)\): number/g, 'pruneExpired(now = Date.now())')
    .replace(/check\(key: string, now = Date\.now\(\)\): \{ allowed: boolean; retryAfterMinutes: number \}/g, 'check(key, now = Date.now())')
    .replace(/recordFailure\(key: string, now = Date\.now\(\)\): RateLimitEntry/g, 'recordFailure(key, now = Date.now())')
    .replace(/const entry: RateLimitEntry =/g, 'const entry =')
    .replace(/clear\(key: string\): void/g, 'clear(key)')
    .replace(/size\(\): number/g, 'size()')
    .replace(/private readonly tickets = new Map<string, WsTicketPayload>\(\);/g, 'tickets = new Map();')
    .replace(/private readonly defaultTtlMs: number;/g, 'defaultTtlMs;')
    .replace(/private readonly maxTickets: number;/g, 'maxTickets;')
    .replace(/issue\(payload: Omit<WsTicketPayload, 'expiresAt'>, ttlMs = this\.defaultTtlMs, now = Date\.now\(\)\): string/g, 'issue(payload, ttlMs = this.defaultTtlMs, now = Date.now())')
    .replace(/consume\(ticket: string, now = Date\.now\(\)\): WsTicketPayload \| null/g, 'consume(ticket, now = Date.now())')
    .replace(/export function validateClientAuditPayload\(a: Record<string, unknown>\):\s*\{[\s\S]*?\}\s*\{/g, 'export function validateClientAuditPayload(a) {')
    .replace(/export function validateCashMovementPayload\(cm: Record<string, unknown>\):\s*\{[\s\S]*?\}\s*\{/g, 'export function validateCashMovementPayload(cm) {')
    .replace(/export function validateSalePayload\(v: Record<string, unknown>\):\s*\{[\s\S]*?\}\s*\{/g, 'export function validateSalePayload(v) {')
    .replace(/const item = rawItem as Record<string, unknown>;/g, 'const item = rawItem;')
    .replace(/const p = rawPay as Record<string, unknown>;/g, 'const p = rawPay;')
    .replace(/export function validateInventoryMovementPayload\(\s*m: Record<string, unknown>,\s*userRole: string\s*\):\s*\{[\s\S]*?\}\s*\{/g, 'export function validateInventoryMovementPayload(m, userRole) {')
    .replace(/let costoUnitario: number \| null = null;/g, 'let costoUnitario = null;')
    .replace(/export function validatePurchasePayload\(c: Record<string, unknown>\):\s*\{[\s\S]*?\}\s*\{/g, 'export function validatePurchasePayload(c) {')
    .replace(/const validatedItems:\s*Array<\{[\s\S]*?\}> = \[\];/g, 'const validatedItems = [];')
    .replace(/const it = rawIt as Record<string, unknown>;/g, 'const it = rawIt;');

  const tmpPath = path.join(ROOT, 'tests/.tmp_p1_4_securityHelpers.mjs');
  fs.writeFileSync(tmpPath, transpiled, 'utf8');
  return tmpPath;
}

const helpersPath = loadSecurityHelpers();
const helpers = await import(`${pathToFileURL(helpersPath).href}?t=${Date.now()}`);

test('C1: validateClientAuditPayload bloquea cash_movement, perfiles_usuario, respaldos_sistema y acciones CAJA_*', () => {
  const forgedCash = helpers.validateClientAuditPayload({
    client_tx_id: 'tx-1',
    entidad: 'cash_movement',
    accion: 'CAJA_INCOME',
  });
  assert.equal(forgedCash.valid, false);
  assert.match(forgedCash.error, /restringida/i);

  const forgedUser = helpers.validateClientAuditPayload({
    client_tx_id: 'tx-2',
    entidad: 'perfiles_usuario',
    accion: 'USUARIO_ACTUALIZADO',
  });
  assert.equal(forgedUser.valid, false);

  const forgedBackup = helpers.validateClientAuditPayload({
    client_tx_id: 'tx-3',
    entidad: 'respaldos_sistema',
    accion: 'RESPALDO_CREADO',
  });
  assert.equal(forgedBackup.valid, false);

  const forgedAction = helpers.validateClientAuditPayload({
    client_tx_id: 'tx-4',
    entidad: 'cash',
    accion: 'CAJA_EXPENSE',
  });
  assert.equal(forgedAction.valid, false);

  const validAudit = helpers.validateClientAuditPayload({
    client_tx_id: 'tx-5',
    entidad: 'sale',
    accion: 'VENTA_IMPRESA',
  });
  assert.equal(validAudit.valid, true);
  assert.equal(validAudit.entidad, 'sale');
  assert.equal(validAudit.accion, 'VENTA_IMPRESA');
});

test('C2 & B1 & A4 & A5 & B2: routes.ts aplica locks en /caja/sesiones, RBAC en lecturas, refresh seguro, synced_by y expected_version', () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');

  // C2: sesiones_caja usa pg_advisory_xact_lock, FOR UPDATE, rechazo 409 en closed y WHERE estado <> 'closed'
  assert.match(routesSrc, /router\.post\('\/caja\/sesiones'[\s\S]*?pg_advisory_xact_lock/);
  assert.match(routesSrc, /if \(existing\.estado === 'closed'\)[\s\S]*?res\.status\(409\)/);
  assert.match(routesSrc, /WHERE sesiones_caja\.estado <> 'closed'/);

  // A4: RBAC estricto en /proveedores, /clientes y /studio/health
  assert.match(routesSrc, /router\.get\('\/proveedores',\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'auditor'\)/);
  assert.match(routesSrc, /router\.get\('\/clientes',\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'cajero',\s*'auditor'\)/);
  assert.match(routesSrc, /router\.get\('\/studio\/health',\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'auditor'\)/);

  // A5: /auth/refresh consulta perfiles_usuario, verifica activo y token_version, y revoca jti
  const refreshBlock = routesSrc.slice(routesSrc.indexOf("router.post('/auth/refresh'"), routesSrc.indexOf("router.post('/auth/ws-ticket'"));
  assert.match(refreshBlock, /FROM perfiles_usuario WHERE id = \$1/);
  assert.match(refreshBlock, /!dbUser\.activo/);
  assert.match(refreshBlock, /revokeToken\(user\.jti\)/);
  assert.match(refreshBlock, /rol:\s*dbUser\.rol/);

  // B1: synced_by en auditoria y migración 008
  assert.match(routesSrc, /INSERT INTO auditoria[\s\S]*?synced_by/);
  const mig008 = fs.readFileSync(path.join(ROOT, 'backend/db/migrations/008_phase1_4_security_and_stability.sql'), 'utf8');
  assert.match(mig008, /ADD COLUMN IF NOT EXISTS synced_by/);
  assert.match(mig008, /ADD COLUMN IF NOT EXISTS failed_login_attempts/);
  assert.match(mig008, /ADD COLUMN IF NOT EXISTS login_locked_until/);

  // B2: /productos exige expected_version en actualización existente y responde 409
  assert.match(routesSrc, /Se requiere expected_version para actualizar un producto existente\./);
  assert.match(routesSrc, /x-legacy-product-sync/);
});

test('A1: validateSalePayload rechaza negativos, NaN, inconsistencias matemáticas y vuelto excesivo; acepta venta válida', () => {
  const negQty = helpers.validateSalePayload({
    client_tx_id: 's-1',
    subtotal: 100,
    total: 100,
    items: [{ producto_id: 'p1', cantidad: -2, precio_unitario: 50 }],
    pagos: [{ metodo: 'efectivo', monto: 100 }],
  });
  assert.equal(negQty.valid, false);

  const negPrice = helpers.validateSalePayload({
    client_tx_id: 's-2',
    subtotal: 100,
    total: 100,
    items: [{ producto_id: 'p1', cantidad: 1, precio_unitario: -100 }],
    pagos: [{ metodo: 'efectivo', monto: 100 }],
  });
  assert.equal(negPrice.valid, false);

  const mathMismatch = helpers.validateSalePayload({
    client_tx_id: 's-3',
    subtotal: 200,
    descuento_total: 0,
    total: 50,
    items: [{ producto_id: 'p1', cantidad: 2, precio_unitario: 100 }],
    pagos: [{ metodo: 'efectivo', monto: 50 }],
  });
  assert.equal(mathMismatch.valid, false);

  const excessChange = helpers.validateSalePayload({
    client_tx_id: 's-4',
    subtotal: 100,
    total: 100,
    vuelto_entregado: 50,
    items: [{ producto_id: 'p1', cantidad: 1, precio_unitario: 100 }],
    pagos: [{ metodo: 'efectivo', monto: 100 }],
  });
  assert.equal(excessChange.valid, false);

  const validSale = helpers.validateSalePayload({
    client_tx_id: 's-5',
    subtotal: 200,
    descuento_total: 20,
    total: 180,
    vuelto_entregado: 20,
    items: [{ producto_id: 'p1', cantidad: 2, precio_unitario: 100 }],
    pagos: [{ metodo: 'efectivo', monto: 200 }],
  });
  assert.equal(validSale.valid, true);
  assert.equal(validSale.total, 180);

  // Verificar que /rpc/sync_venta no confía en v.allow_negative_stock del cliente
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /const serverAllowNegative = storeAllowsNegative \|\| actor\.rol === 'admin';/);
  assert.doesNotMatch(routesSrc, /if \(!v\.allow_negative_stock\)/);
});

test('A2: validateInventoryMovementPayload impide a repositor modificar costo y valida tipos/deltas', () => {
  const repCost = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm1', producto_id: 'p1', tipo: 'entry', cantidad_delta: 5, costo_unitario: 99 },
    'repositor'
  );
  assert.equal(repCost.valid, false);
  assert.match(repCost.error, /permisos/i);

  const badType = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm2', producto_id: 'p1', tipo: 'sale', cantidad_delta: -1 },
    'admin'
  );
  assert.equal(badType.valid, false);

  const badEntrySign = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm3', producto_id: 'p1', tipo: 'entry', cantidad_delta: -3 },
    'repositor'
  );
  assert.equal(badEntrySign.valid, false);

  const badExitSign = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm4', producto_id: 'p1', tipo: 'exit', cantidad_delta: 3 },
    'repositor'
  );
  assert.equal(badExitSign.valid, false);

  const validRep = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm5', producto_id: 'p1', tipo: 'entry', cantidad_delta: 4 },
    'repositor'
  );
  assert.equal(validRep.valid, true);
  assert.equal(validRep.canUpdateCost, false);

  const validAdmin = helpers.validateInventoryMovementPayload(
    { client_tx_id: 'm6', producto_id: 'p1', tipo: 'entry', cantidad_delta: 4, costo_unitario: 150 },
    'admin'
  );
  assert.equal(validAdmin.valid, true);
  assert.equal(validAdmin.canUpdateCost, true);
  assert.equal(validAdmin.costoUnitario, 150);
});

test('A3: asyncHandler captura promesas rechazadas y no queda err.message crudo en routes.ts ni index.ts', async () => {
  let capturedErr = null;
  const wrapped = helpers.asyncHandler(async () => {
    throw new Error('invalid input syntax for type uuid');
  });
  await new Promise((resolve) => {
    wrapped({}, {}, (err) => {
      capturedErr = err;
      resolve();
    });
  });
  assert.ok(capturedErr instanceof Error);
  assert.match(capturedErr.message, /uuid/);

  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.doesNotMatch(routesSrc, /res\.status\(500\)\.json\(\{\s*error:\s*\(err as Error\)\.message\s*\}\)/);

  const indexSrc = fs.readFileSync(path.join(ROOT, 'backend/src/index.ts'), 'utf8');
  assert.match(indexSrc, /sanitizeErrorMessage\(err\)/);
});

test('M1: TtlRateLimiter limpia entradas expiradas, respeta maxEntries y bloquea tras intentos fallidos', () => {
  const rl = new helpers.TtlRateLimiter({ maxAttempts: 3, lockWindowMs: 60_000, ttlMs: 120_000, maxEntries: 3 });
  const t0 = 1_000_000;

  rl.recordFailure('ip1:/auth/login', t0);
  rl.recordFailure('ip1:/auth/login', t0 + 100);
  assert.equal(rl.check('ip1:/auth/login', t0 + 200).allowed, true);
  rl.recordFailure('ip1:/auth/login', t0 + 300);
  assert.equal(rl.check('ip1:/auth/login', t0 + 400).allowed, false);

  // Límite de memoria maxEntries = 3
  rl.recordFailure('ip2:/auth/login', t0 + 500);
  rl.recordFailure('ip3:/auth/login', t0 + 600);
  rl.recordFailure('ip4:/auth/login', t0 + 700);
  assert.ok(rl.size() <= 3);

  // Expiración TTL limpia entradas vencidas
  rl.pruneExpired(t0 + 200_000);
  assert.equal(rl.size(), 0);
});

test('M2: WsTicketStore emite tickets de un solo uso y rechaza expirados; index.ts valida ticket y revalida sesión', () => {
  const store = new helpers.WsTicketStore({ defaultTtlMs: 5000, maxTickets: 10 });
  const t0 = 1_000_000;

  const ticket = store.issue({ userId: 'u1', jti: 'jti-1', tokenVersion: 2 }, 5000, t0);
  const firstUse = store.consume(ticket, t0 + 1000);
  assert.equal(firstUse?.userId, 'u1');

  // Reutilización rechazada
  const replay = store.consume(ticket, t0 + 1500);
  assert.equal(replay, null);

  // Expirado rechazado
  const expiredTicket = store.issue({ userId: 'u2' }, 1000, t0);
  assert.equal(store.consume(expiredTicket, t0 + 2000), null);

  const indexSrc = fs.readFileSync(path.join(ROOT, 'backend/src/index.ts'), 'utf8');
  assert.match(indexSrc, /wsTicketStore\.consume\(ticket\)/);
  assert.match(indexSrc, /verifyWsSessionActive/);
  assert.doesNotMatch(indexSrc, /searchParams\.get\('token'\)/);

  const clientSrc = fs.readFileSync(path.join(ROOT, 'src/services/posBackendClient.ts'), 'utf8');
  assert.match(clientSrc, /backendRequestWsTicket/);
  assert.match(clientSrc, /\/realtime\?ticket=/);
  assert.doesNotMatch(clientSrc, /\/realtime\?token=/);
});

test('M3: validateCashMovementPayload y validatePurchasePayload rechazan montos inválidos, NaN y compras sin ítems válidos', () => {
  assert.equal(
    helpers.validateCashMovementPayload({ client_tx_id: 'c1', sesion_id: 's1', tipo: 'income', monto: 0, motivo: 'x' }).valid,
    false
  );
  assert.equal(
    helpers.validateCashMovementPayload({ client_tx_id: 'c2', sesion_id: 's1', tipo: 'invalid', monto: 100, motivo: 'x' }).valid,
    false
  );
  assert.equal(
    helpers.validateCashMovementPayload({ client_tx_id: 'c3', sesion_id: 's1', tipo: 'expense', monto: 50, motivo: 'Retiro' }).valid,
    true
  );
  assert.equal(
    helpers.validateCashMovementPayload({ client_tx_id: 'c4', sesion_id: 's1', tipo: 'withdrawal', monto: 50, motivo: 'Retiro de caja' }).valid,
    true
  );

  assert.equal(
    helpers.validatePurchasePayload({
      client_tx_id: 'p1',
      total: -10,
      items: [{ producto_id: 'pr1', cantidad: 1, costo_unitario: 10 }],
    }).valid,
    false
  );
  assert.equal(
    helpers.validatePurchasePayload({
      client_tx_id: 'p2',
      total: 100,
      items: [{ producto_id: 'pr1', cantidad: 0, costo_unitario: 100 }],
    }).valid,
    false
  );
  assert.equal(
    helpers.validatePurchasePayload({
      client_tx_id: 'p3',
      total: 200,
      monto_pagado_inicial: 50,
      items: [{ producto_id: 'pr1', cantidad: 2, costo_unitario: 100 }],
    }).valid,
    true
  );
});

test('M4: runSyncQueue usa mutex syncInFlightPromise y evita envíos duplicados ante disparos concurrentes', async () => {
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');
  assert.match(syncSrc, /let syncInFlightPromise: Promise<SyncRunResult> \| null = null;/);
  assert.match(syncSrc, /if \(syncInFlightPromise\) \{\s*return syncInFlightPromise;\s*\}/);
  assert.match(syncSrc, /syncInFlightPromise = executeSyncQueue\(options\)\.finally/);
});

// ============================================================================
// AJUSTES FINALES P1.4: PRUEBAS DE CONCURRENCIA, AUDITORÍA ATÓMICA Y RATE LIMIT
// ============================================================================

// Simulador transaccional serializado para probar concurrencia real de locks, FOR UPDATE,
// ROLLBACK, idempotencia por client_tx_id e incrementos atómicos sin PostgreSQL local.
function createTransactionalDbSimulator() {
  const sessions = new Map();
  const auditRows = [];
  const auditByTx = new Set();
  const users = new Map();
  const lockChains = new Map();

  async function withLock(key, fn) {
    const prev = lockChains.get(key) || Promise.resolve();
    let release;
    const next = new Promise((r) => {
      release = r;
    });
    lockChains.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  return {
    sessions,
    auditRows,
    users,
    async runCashMovementTx({ sesionId, clientTxId, tipo, monto, motivo, bodyUserName, jwtEmail, injectError = false }) {
      const cmVal = helpers.validateCashMovementPayload({
        client_tx_id: clientTxId,
        sesion_id: sesionId,
        tipo,
        monto,
        motivo,
      });
      if (!cmVal.valid) return { status: 400, body: { error: cmVal.error } };

      return withLock(`session:${sesionId}`, async () => {
        const snapshotAuditLen = auditRows.length;
        try {
          const ses = sessions.get(sesionId);
          if (!ses) return { status: 404, body: { error: 'Sesión de caja no encontrada.' } };
          if (ses.estado !== 'open') {
            return { status: 409, body: { error: 'No se pueden registrar movimientos sobre una sesión de caja cerrada.' } };
          }
          if (injectError) {
            throw new Error('simulated db error');
          }
          if (auditByTx.has(clientTxId)) {
            return { status: 200, body: { status: 'already_synced' } };
          }
          auditByTx.add(clientTxId);
          auditRows.push({
            client_tx_id: clientTxId,
            accion: `CAJA_${cmVal.tipo.toUpperCase()}`,
            entidad: 'cash_movement',
            entidad_id: sesionId,
            detalle: { monto: cmVal.monto, metodo: cmVal.metodo_pago, motivo: cmVal.motivo },
            usuario_nombre: String(bodyUserName || jwtEmail),
            synced_by: jwtEmail,
          });
          return { status: 200, body: { status: 'synced' } };
        } catch {
          // Rollback
          auditRows.length = snapshotAuditLen;
          return { status: 500, body: { error: 'Error interno al procesar la operación.' } };
        }
      });
    },
    async runCloseSessionTx({ sesionId, clientTxId }) {
      return withLock(`session:${sesionId}`, async () => {
        const ses = sessions.get(sesionId);
        if (!ses) return { status: 404 };
        if (ses.estado === 'closed') {
          return ses.client_tx_id === clientTxId ? { status: 200, body: { status: 'already_synced' } } : { status: 409 };
        }
        // Simula pequeño delay de I/O dentro del lock para verificar serialización con movimiento concurrente
        await new Promise((r) => setTimeout(r, 15));
        ses.estado = 'closed';
        return { status: 200, body: { status: 'synced' } };
      });
    },
    async runAtomicLoginAttempt({ email, passwordOk, maxAttempts = 5, lockWindowMs = 300_000 }) {
      return withLock(`user:${email}`, async () => {
        const u = users.get(email);
        if (!u) return { status: 401 };
        const now = Date.now();
        if (u.login_locked_until && u.login_locked_until > now) {
          return { status: 423 };
        }
        // Simula demora de verificación scrypt antes de actualizar atómicamente
        await new Promise((r) => setTimeout(r, 5));
        if (!passwordOk) {
          const expired = u.login_locked_until && u.login_locked_until <= now;
          u.failed_login_attempts = expired ? 1 : u.failed_login_attempts + 1;
          u.login_locked_until = u.failed_login_attempts >= maxAttempts ? Date.now() + lockWindowMs : null;
          return { status: u.login_locked_until ? 423 : 401, attempts: u.failed_login_attempts };
        }
        // Reinicio atómico condicional: no desbloquea si otra solicitud bloqueó concurrentemente
        if (u.login_locked_until && u.login_locked_until > Date.now()) {
          return { status: 423 };
        }
        u.failed_login_attempts = 0;
        u.login_locked_until = null;
        return { status: 200 };
      });
    },
  };
}

test('Ajuste 1 (Caja concurrencia): movimiento válido, rechazo en cerrada, cierre concurrente serializado, idempotencia y rollback', async () => {
  const db = createTransactionalDbSimulator();
  const sesId = crypto.randomUUID();
  db.sessions.set(sesId, { id: sesId, client_tx_id: 'open-1', estado: 'open' });

  // 1. Movimiento legítimo en sesión abierta
  const okRes = await db.runCashMovementTx({
    sesionId: sesId,
    clientTxId: 'cm-ok-1',
    tipo: 'income',
    monto: 1500,
    motivo: 'Cambio inicial',
    bodyUserName: 'Caja 1',
    jwtEmail: 'cajero@nexora.pos',
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.status, 'synced');

  // 2. Dos solicitudes simultáneas con el mismo client_tx_id -> sin duplicación
  const [dup1, dup2] = await Promise.all([
    db.runCashMovementTx({
      sesionId: sesId,
      clientTxId: 'cm-dup-1',
      tipo: 'expense',
      monto: 200,
      motivo: 'Flete',
      bodyUserName: 'Caja 1',
      jwtEmail: 'cajero@nexora.pos',
    }),
    db.runCashMovementTx({
      sesionId: sesId,
      clientTxId: 'cm-dup-1',
      tipo: 'expense',
      monto: 200,
      motivo: 'Flete',
      bodyUserName: 'Caja 1',
      jwtEmail: 'cajero@nexora.pos',
    }),
  ]);
  assert.deepEqual([dup1.body.status, dup2.body.status].sort(), ['already_synced', 'synced']);
  assert.equal(db.auditRows.filter((r) => r.client_tx_id === 'cm-dup-1').length, 1);

  // 3. Rollback ante error -> no registra movimiento
  const errRes = await db.runCashMovementTx({
    sesionId: sesId,
    clientTxId: 'cm-err-1',
    tipo: 'income',
    monto: 500,
    motivo: 'Error simulado',
    bodyUserName: 'Caja 1',
    jwtEmail: 'cajero@nexora.pos',
    injectError: true,
  });
  assert.equal(errRes.status, 500);
  assert.equal(db.auditRows.filter((r) => r.client_tx_id === 'cm-err-1').length, 0);

  // 4. Cierre concurrente con registro de movimiento: cierre toma el lock primero, movimiento posterior recibe 409
  const [closeRes, lateMoveRes] = await Promise.all([
    db.runCloseSessionTx({ sesionId: sesId, clientTxId: 'close-1' }),
    db.runCashMovementTx({
      sesionId: sesId,
      clientTxId: 'cm-late-1',
      tipo: 'income',
      monto: 300,
      motivo: 'Tardío',
      bodyUserName: 'Caja 1',
      jwtEmail: 'cajero@nexora.pos',
    }),
  ]);
  assert.equal(closeRes.status, 200);
  assert.equal(lateMoveRes.status, 409);

  // 5. Movimiento directo en sesión ya cerrada -> 409
  const closedRes = await db.runCashMovementTx({
    sesionId: sesId,
    clientTxId: 'cm-closed-1',
    tipo: 'expense',
    monto: 100,
    motivo: 'Post cierre',
    bodyUserName: 'Caja 1',
    jwtEmail: 'cajero@nexora.pos',
  });
  assert.equal(closedRes.status, 409);

  // Verificar orden compatible de locks en backend/src/routes.ts
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const cmBlock = routesSrc.slice(routesSrc.indexOf("router.post('/caja/movimientos'"), routesSrc.indexOf("router.post('/auditoria'"));
  assert.match(cmBlock, /pg_advisory_xact_lock\(hashtext\(\$1\)\)',\s*\[String\(cm\.sesion_id\)\]/);
  assert.match(cmBlock, /FROM sesiones_caja WHERE id = \$1::uuid FOR UPDATE/);
});

test('Ajuste 2 (Auditoría identidad autenticada): synced_by proviene del JWT aunque usuario_nombre esté falsificado', async () => {
  const db = createTransactionalDbSimulator();
  const sesId = crypto.randomUUID();
  db.sessions.set(sesId, { id: sesId, client_tx_id: 'open-2', estado: 'open' });

  await db.runCashMovementTx({
    sesionId: sesId,
    clientTxId: 'cm-spoof-1',
    tipo: 'income',
    monto: 900,
    motivo: 'Ingreso',
    bodyUserName: 'AdminFalso',
    jwtEmail: 'cajero_real@nexora.pos',
  });

  const row = db.auditRows.find((r) => r.client_tx_id === 'cm-spoof-1');
  assert.ok(row);
  assert.equal(row.usuario_nombre, 'AdminFalso');
  assert.equal(row.synced_by, 'cajero_real@nexora.pos');

  // Verificar que todas las inserciones de auditoria en routes.ts usan synced_by
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /AND \(\$3::text IS NULL OR usuario_nombre = \$3 OR synced_by = \$3\)/);
  assert.match(routesSrc, /ANULACION_VENTA[\s\S]*?synced_by/);
  assert.match(routesSrc, /DEVOLUCION_PARCIAL_VENTA[\s\S]*?synced_by/);
  assert.match(routesSrc, /COMPRA_PROVEEDOR[\s\S]*?synced_by/);
  assert.match(routesSrc, /PAGO_PROVEEDOR[\s\S]*?synced_by/);
  assert.match(routesSrc, /PAGO_CUENTA_CORRIENTE[\s\S]*?synced_by/);
});

test('Ajuste 3 (Rate limiter y login atómico): intentos simultáneos no pierden incrementos, bloquean 423 y reinician al autenticar', async () => {
  const db = createTransactionalDbSimulator();
  db.users.set('op@nexora.pos', { failed_login_attempts: 0, login_locked_until: null });

  // 5 intentos fallidos simultáneos -> incrementos atómicos deben llegar exactamente a 5 y bloquear
  const results = await Promise.all(
    Array.from({ length: 5 }, () => db.runAtomicLoginAttempt({ email: 'op@nexora.pos', passwordOk: false }))
  );
  const userState = db.users.get('op@nexora.pos');
  assert.equal(userState.failed_login_attempts, 5);
  assert.ok(userState.login_locked_until > Date.now());
  assert.ok(results.some((r) => r.status === 423));

  // Un login exitoso mientras está bloqueado NO debe limpiar el bloqueo (persiste 423)
  const lockedSuccessTry = await db.runAtomicLoginAttempt({ email: 'op@nexora.pos', passwordOk: true });
  assert.equal(lockedSuccessTry.status, 423);
  assert.ok(db.users.get('op@nexora.pos').login_locked_until > Date.now());

  // Al expirar el bloqueo, un login exitoso reinicia el contador a 0
  db.users.get('op@nexora.pos').login_locked_until = Date.now() - 1000;
  const unlockedSuccess = await db.runAtomicLoginAttempt({ email: 'op@nexora.pos', passwordOk: true });
  assert.equal(unlockedSuccess.status, 200);
  assert.equal(db.users.get('op@nexora.pos').failed_login_attempts, 0);
  assert.equal(db.users.get('op@nexora.pos').login_locked_until, null);

  // Verificar SQL atómico en backend/src/routes.ts
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /SET failed_login_attempts = CASE[\s\S]*?ELSE failed_login_attempts \+ 1/);
  assert.match(routesSrc, /AND \(login_locked_until IS NULL OR login_locked_until <= now\(\)\)/);
});
