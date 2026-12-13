import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { pool } from './db.js';
import {
  AuthUser,
  hashSecretAsync,
  PosRole,
  requireAuth,
  requireRoles,
  revokeToken,
  signToken,
  verifySecretAsync,
} from './auth.js';
import { getSignedDownloadUrl, headObject, uploadObject } from './storage.js';
import { cleanupExpiredRevokedTokens } from './maintenanceService.js';
import {
  ConcurrentBackupError,
  DEFAULT_BACKUP_DIR,
  isValidBackupFilename,
  listBackupHistory,
  runVerifiedBackup,
  sanitizeErrorMessage,
} from './backupService.js';
import {
  ADMIN_VALID_ROLES,
  canModifyUserTarget,
  normalizeStoreConfigPayload,
  sanitizeCajaPatch,
  sanitizeUserRow,
  validatePasswordStrength,
  validatePinFormat,
  validateStoreConfigInput,
} from './adminService.js';
import {
  authenticateUserByPin,
  isPinInUseByAnotherUser,
  withPinUniquenessTransaction,
} from './pinAuthService.js';
import {
  asyncHandler,
  TtlRateLimiter,
  validateCashMovementPayload,
  validateClientAuditPayload,
  validateInventoryMovementPayload,
  validatePurchasePayload,
  validateSalePayload,
  WsTicketStore,
} from './securityHelpers.js';

export const router = Router();
export const wsTicketStore = new WsTicketStore({ defaultTtlMs: 30_000, maxTickets: 2000 });

const BACKUP_DIR = DEFAULT_BACKUP_DIR;

// Rate limiter con TTL y límite de entradas para endpoints críticos de autenticación
const MAX_AUTH_ATTEMPTS = 5;
const LOCK_WINDOW_MS = 5 * 60 * 1000;
export const authRateLimiter = new TtlRateLimiter({
  maxAttempts: MAX_AUTH_ATTEMPTS,
  lockWindowMs: LOCK_WINDOW_MS,
  ttlMs: 15 * 60 * 1000,
  maxEntries: 5000,
});

function authRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = `${req.ip || req.socket?.remoteAddress || 'unknown'}:${req.path}`;
  const check = authRateLimiter.check(key);
  if (!check.allowed) {
    res.status(429).json({
      error: `Demasiados intentos fallidos. Intentá nuevamente en ${check.retryAfterMinutes} minuto(s).`,
    });
    return;
  }
  next();
}

function recordAuthFailure(req: Request): void {
  const key = `${req.ip || req.socket?.remoteAddress || 'unknown'}:${req.path}`;
  authRateLimiter.recordFailure(key);
}

function clearAuthFailures(req: Request): void {
  const key = `${req.ip || req.socket?.remoteAddress || 'unknown'}:${req.path}`;
  authRateLimiter.clear(key);
}

const DEFAULT_SYNC_LIMIT = 1000;
const MAX_SYNC_LIMIT = 5000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CONSOLIDATED_REPORT_ENTITIES = [
  'ventas',
  'devoluciones',
  'compras',
  'sesiones_caja',
  'movimientos_caja',
  'movimientos_inventario',
  'movimientos_proveedor',
  'movimientos_cuenta_corriente',
] as const;

export type ConsolidatedReportEntity = (typeof CONSOLIDATED_REPORT_ENTITIES)[number];

export function parseSyncParams(query: Record<string, unknown>): {
  updatedSince: string;
  limit: number;
  offset: number;
  afterTs: string | null;
  afterId: string | null;
  error?: string;
} {
  if (query.updated_since !== undefined && query.updated_since !== null) {
    if (typeof query.updated_since !== 'string') {
      return {
        updatedSince: '',
        limit: DEFAULT_SYNC_LIMIT,
        offset: 0,
        afterTs: null,
        afterId: null,
        error: 'Parámetro updated_since inválido. Debe ser una cadena ISO 8601 válida.',
      };
    }
  }
  const rawSince = typeof query.updated_since === 'string' ? query.updated_since.trim() : '';
  if (rawSince) {
    const parsed = new Date(rawSince);
    if (Number.isNaN(parsed.getTime())) {
      return {
        updatedSince: '',
        limit: DEFAULT_SYNC_LIMIT,
        offset: 0,
        afterTs: null,
        afterId: null,
        error: 'Parámetro updated_since inválido. Debe ser una fecha ISO 8601 válida.',
      };
    }
  }

  let limit = DEFAULT_SYNC_LIMIT;
  if (query.limit !== undefined && query.limit !== null) {
    if (typeof query.limit !== 'string' && typeof query.limit !== 'number') {
      return {
        updatedSince: rawSince,
        limit: DEFAULT_SYNC_LIMIT,
        offset: 0,
        afterTs: null,
        afterId: null,
        error: 'Parámetro limit inválido. Debe ser un entero mayor o igual a 1.',
      };
    }
    if (String(query.limit).trim() !== '') {
      const rawLimit = Number(query.limit);
      if (!Number.isInteger(rawLimit) || rawLimit < 1) {
        return {
          updatedSince: rawSince,
          limit: DEFAULT_SYNC_LIMIT,
          offset: 0,
          afterTs: null,
          afterId: null,
          error: 'Parámetro limit inválido. Debe ser un entero mayor o igual a 1.',
        };
      }
      limit = Math.min(rawLimit, MAX_SYNC_LIMIT);
    }
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== null) {
    if (typeof query.offset !== 'string' && typeof query.offset !== 'number') {
      return {
        updatedSince: rawSince,
        limit,
        offset: 0,
        afterTs: null,
        afterId: null,
        error: 'Parámetro offset inválido. Debe ser un entero mayor o igual a 0.',
      };
    }
    if (String(query.offset).trim() !== '') {
      const rawOffset = Number(query.offset);
      if (!Number.isInteger(rawOffset) || rawOffset < 0) {
        return {
          updatedSince: rawSince,
          limit,
          offset: 0,
          afterTs: null,
          afterId: null,
          error: 'Parámetro offset inválido. Debe ser un entero mayor o igual a 0.',
        };
      }
      offset = rawOffset;
    }
  }

  let afterTs: string | null = null;
  let afterId: string | null = null;
  const hasAfterTs = query.after_ts !== undefined && query.after_ts !== null && String(query.after_ts).trim() !== '';
  const hasAfterId = query.after_id !== undefined && query.after_id !== null && String(query.after_id).trim() !== '';
  if (hasAfterTs !== hasAfterId) {
    return {
      updatedSince: rawSince,
      limit,
      offset,
      afterTs: null,
      afterId: null,
      error: 'Los parámetros after_ts y after_id deben enviarse juntos.',
    };
  }
  if (hasAfterTs && hasAfterId) {
    if (typeof query.after_ts !== 'string' || Number.isNaN(new Date(query.after_ts.trim()).getTime())) {
      return {
        updatedSince: rawSince,
        limit,
        offset,
        afterTs: null,
        afterId: null,
        error: 'Parámetro after_ts inválido.',
      };
    }
    if (typeof query.after_id !== 'string' || !UUID_RE.test(query.after_id.trim())) {
      return {
        updatedSince: rawSince,
        limit,
        offset,
        afterTs: null,
        afterId: null,
        error: 'Parámetro after_id inválido.',
      };
    }
    afterTs = query.after_ts.trim();
    afterId = query.after_id.trim();
  }

  return { updatedSince: rawSince, limit, offset, afterTs, afterId };
}

export function parseReportPaginationParams(query: Record<string, unknown>): {
  limit: number;
  offset: number;
  entidad: ConsolidatedReportEntity | null;
  cursorTs: string | null;
  cursorId: string | null;
  error?: string;
} {
  let limit = MAX_SYNC_LIMIT;
  if (query.limit !== undefined && query.limit !== null) {
    if (typeof query.limit !== 'string' && typeof query.limit !== 'number') {
      return { limit: MAX_SYNC_LIMIT, offset: 0, entidad: null, cursorTs: null, cursorId: null, error: 'Parámetro limit inválido.' };
    }
    if (String(query.limit).trim() !== '') {
      const n = Number(query.limit);
      if (!Number.isInteger(n) || n < 1) {
        return { limit: MAX_SYNC_LIMIT, offset: 0, entidad: null, cursorTs: null, cursorId: null, error: 'Parámetro limit inválido. Debe ser entero >= 1.' };
      }
      limit = Math.min(n, MAX_SYNC_LIMIT);
    }
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== null) {
    if (typeof query.offset !== 'string' && typeof query.offset !== 'number') {
      return { limit, offset: 0, entidad: null, cursorTs: null, cursorId: null, error: 'Parámetro offset inválido.' };
    }
    if (String(query.offset).trim() !== '') {
      const n = Number(query.offset);
      if (!Number.isInteger(n) || n < 0) {
        return { limit, offset: 0, entidad: null, cursorTs: null, cursorId: null, error: 'Parámetro offset inválido. Debe ser entero >= 0.' };
      }
      offset = n;
    }
  }

  let entidad: ConsolidatedReportEntity | null = null;
  if (query.entidad !== undefined && query.entidad !== null) {
    if (typeof query.entidad !== 'string') {
      return { limit, offset, entidad: null, cursorTs: null, cursorId: null, error: 'Parámetro entidad inválido.' };
    }
    const rawEnt = query.entidad.trim();
    if (rawEnt) {
      if (!(CONSOLIDATED_REPORT_ENTITIES as readonly string[]).includes(rawEnt)) {
        return { limit, offset, entidad: null, cursorTs: null, cursorId: null, error: `Parámetro entidad inválido: ${rawEnt}.` };
      }
      entidad = rawEnt as ConsolidatedReportEntity;
    }
  }

  let cursorTs: string | null = null;
  let cursorId: string | null = null;
  const rawCursorTs = query.cursor_ts;
  const rawCursorId = query.cursor_id;
  if (rawCursorTs !== undefined && rawCursorTs !== null && typeof rawCursorTs !== 'string') {
    return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Parámetro cursor_ts inválido.' };
  }
  if (rawCursorId !== undefined && rawCursorId !== null && typeof rawCursorId !== 'string') {
    return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Parámetro cursor_id inválido.' };
  }
  const hasCursorTs = typeof rawCursorTs === 'string' && rawCursorTs.trim() !== '';
  const hasCursorId = typeof rawCursorId === 'string' && rawCursorId.trim() !== '';
  if (hasCursorTs !== hasCursorId) {
    return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Los parámetros cursor_ts y cursor_id deben enviarse juntos.' };
  }
  if (hasCursorTs && hasCursorId) {
    if (!entidad) {
      return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Los parámetros cursor_ts y cursor_id requieren especificar entidad.' };
    }
    if (offset > 0) {
      return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'No se puede combinar cursor_ts/cursor_id con offset mayor a 0.' };
    }
    const trimmedTs = (rawCursorTs as string).trim();
    const trimmedId = (rawCursorId as string).trim();
    if (Number.isNaN(new Date(trimmedTs).getTime())) {
      return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Parámetro cursor_ts inválido.' };
    }
    if (!UUID_RE.test(trimmedId)) {
      return { limit, offset, entidad, cursorTs: null, cursorId: null, error: 'Parámetro cursor_id inválido.' };
    }
    cursorTs = trimmedTs;
    cursorId = trimmedId;
  }

  return { limit, offset, entidad, cursorTs, cursorId };
}

export function parseArgentinaDateBoundary(
  raw: unknown,
  endOfDay: boolean
): { value: string | null; error?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { value: null };
  }
  const s = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) {
    return { value: null, error: 'Formato de fecha inválido. Use YYYY-MM-DD.' };
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { value: null, error: `Fecha de calendario inválida: ${s}.` };
  }
  return {
    value: `${s}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-03:00`,
  };
}

const VALID_ROLES: PosRole[] = ['admin', 'encargado', 'cajero', 'repositor', 'auditor'];

const ROLE_MATRIX: Record<PosRole, {
  canReadCostPrice: boolean;
  canWriteProducts: boolean;
  canAdjustStock: boolean;
  canRegisterSales: boolean;
  canVoidOrDeleteSales: boolean;
  canManageCash: boolean;
  canViewReports: boolean;
  canViewAudit: boolean;
  canManageBackups: boolean;
  canManageSuppliers: boolean;
  canManagePurchases: boolean;
  canManageCustomers: boolean;
  canEditCreditLimit: boolean;
  canCollectCustomerDebt: boolean;
}> = {
  admin: {
    canReadCostPrice: true,
    canWriteProducts: true,
    canAdjustStock: true,
    canRegisterSales: true,
    canVoidOrDeleteSales: true,
    canManageCash: true,
    canViewReports: true,
    canViewAudit: true,
    canManageBackups: true,
    canManageSuppliers: true,
    canManagePurchases: true,
    canManageCustomers: true,
    canEditCreditLimit: true,
    canCollectCustomerDebt: true,
  },
  encargado: {
    canReadCostPrice: true,
    canWriteProducts: true,
    canAdjustStock: true,
    canRegisterSales: true,
    canVoidOrDeleteSales: true,
    canManageCash: true,
    canViewReports: true,
    canViewAudit: true,
    canManageBackups: false,
    canManageSuppliers: true,
    canManagePurchases: true,
    canManageCustomers: true,
    canEditCreditLimit: true,
    canCollectCustomerDebt: true,
  },
  cajero: {
    canReadCostPrice: false,
    canWriteProducts: false,
    canAdjustStock: false,
    canRegisterSales: true,
    canVoidOrDeleteSales: false,
    canManageCash: true,
    canViewReports: false,
    canViewAudit: false,
    canManageBackups: false,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: true,
  },
  repositor: {
    canReadCostPrice: false,
    canWriteProducts: false,
    canAdjustStock: true,
    canRegisterSales: false,
    canVoidOrDeleteSales: false,
    canManageCash: false,
    canViewReports: false,
    canViewAudit: false,
    canManageBackups: false,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: false,
  },
  auditor: {
    canReadCostPrice: true,
    canWriteProducts: false,
    canAdjustStock: false,
    canRegisterSales: false,
    canVoidOrDeleteSales: false,
    canManageCash: false,
    canViewReports: true,
    canViewAudit: true,
    canManageBackups: true,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: false,
  },
};

// 1. SETUP INICIAL SEGURO (Solo permitido cuando no existe ningún usuario)
router.post('/auth/setup', authRateLimit, asyncHandler(async (req, res) => {
  const { nombre_completo, email, password, pin } = req.body || {};
  if (!nombre_completo || !email || !password || String(password).length < 8) {
    res.status(400).json({ error: 'Nombre, email válido y contraseña (mín. 8 caracteres) son obligatorios.' });
    return;
  }

  let cleanPin: string | null = null;
  if (pin !== undefined && pin !== null && String(pin).trim() !== '') {
    const pinCheck = validatePinFormat(pin);
    if (!pinCheck.valid) {
      res.status(400).json({ error: pinCheck.error });
      return;
    }
    cleanPin = pinCheck.clean;
  }

  const txResult = await withPinUniquenessTransaction(
    () => pool.connect(),
    async (client) => {
      const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS total FROM perfiles_usuario');
      if (Number(countRows[0]?.total || 0) > 0) {
        return { status: 403, body: { error: 'La configuración inicial ya fue realizada.' } };
      }

      let pinHash: string | null = null;
      if (cleanPin) {
        const duplicated = await isPinInUseByAnotherUser(
          { query: (sql, params) => client.query(sql, params), verifySecret: verifySecretAsync },
          cleanPin
        );
        if (duplicated) {
          return { status: 409, body: { error: 'Ese PIN ya está asignado a otro operador.' } };
        }
        pinHash = await hashSecretAsync(cleanPin);
      }

      const passHash = await hashSecretAsync(String(password));
      const { rows } = await client.query(
        `INSERT INTO perfiles_usuario (sucursal_id, nombre_completo, email, password_hash, pin_hash, rol)
         VALUES ('00000000-0000-0000-0000-000000000001', $1, $2, $3, $4, 'admin')
         RETURNING id, nombre_completo, email, rol, token_version`,
        [String(nombre_completo).trim(), String(email).trim().toLowerCase(), passHash, pinHash]
      );

      const created = rows[0] as {
        id: string;
        nombre_completo: string;
        email: string;
        rol: PosRole;
        token_version: number;
      };
      const authUser: AuthUser = {
        id: created.id,
        nombre_completo: created.nombre_completo,
        email: created.email,
        rol: created.rol,
        token_version: created.token_version,
      };
      return { status: 200, body: { token: signToken(authUser), user: authUser } };
    }
  );

  res.status(txResult.status).json(txResult.body);
}));

// 2. AUTENTICACIÓN (Email/Password, PIN con bloqueo, Refresh y Logout)
router.post('/auth/login', authRateLimit, asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: 'Email y contraseña requeridos.' });
    return;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const { rows } = await pool.query(
    'SELECT * FROM perfiles_usuario WHERE email = $1 AND activo = true',
    [cleanEmail]
  );
  const user = rows[0];

  if (user && user.login_locked_until && new Date(user.login_locked_until).getTime() > Date.now()) {
    const mins = Math.max(1, Math.ceil((new Date(user.login_locked_until).getTime() - Date.now()) / 60000));
    recordAuthFailure(req);
    res.status(423).json({ error: `Cuenta bloqueada temporalmente por intentos fallidos. Reintentá en ${mins} minuto(s).` });
    return;
  }

  if (!user || !(await verifySecretAsync(String(password), user.password_hash))) {
    recordAuthFailure(req);
    if (user) {
      const { rows: failRows } = await pool.query(
        `UPDATE perfiles_usuario
         SET failed_login_attempts = CASE
               WHEN login_locked_until IS NOT NULL AND login_locked_until <= now() THEN 1
               ELSE failed_login_attempts + 1
             END,
             login_locked_until = CASE
               WHEN (CASE WHEN login_locked_until IS NOT NULL AND login_locked_until <= now() THEN 1 ELSE failed_login_attempts + 1 END) >= $1
               THEN now() + ($2::bigint * interval '1 millisecond')
               ELSE NULL
             END,
             actualizado_en = now()
         WHERE id = $3
         RETURNING failed_login_attempts, login_locked_until`,
        [MAX_AUTH_ATTEMPTS, LOCK_WINDOW_MS, user.id]
      );
      const updatedLock = failRows[0]?.login_locked_until;
      if (updatedLock && new Date(updatedLock).getTime() > Date.now()) {
        res.status(423).json({ error: 'Demasiados intentos fallidos. Cuenta bloqueada temporalmente.' });
        return;
      }
    }
    res.status(401).json({ error: 'Credenciales inválidas' });
    return;
  }

  // Reinicio atómico solo si la cuenta no fue bloqueada concurrentemente
  const { rows: unlockRows } = await pool.query(
    `UPDATE perfiles_usuario
     SET failed_login_attempts = 0,
         login_locked_until = NULL,
         actualizado_en = now()
     WHERE id = $1
       AND (login_locked_until IS NULL OR login_locked_until <= now())
     RETURNING id`,
    [user.id]
  );
  if (unlockRows.length === 0) {
    recordAuthFailure(req);
    res.status(423).json({ error: 'Cuenta bloqueada temporalmente por intentos fallidos.' });
    return;
  }
  clearAuthFailures(req);
  const authUser: AuthUser = {
    id: user.id,
    nombre_completo: user.nombre_completo,
    email: user.email,
    rol: user.rol,
    token_version: user.token_version,
  };
  res.json({ token: signToken(authUser), user: authUser });
}));

router.post('/auth/pin', authRateLimit, asyncHandler(async (req, res) => {
  const { pin, email, user_id } = req.body || {};
  const result = await authenticateUserByPin(
    {
      query: (sql, params) => pool.query(sql, params),
      verifySecret: verifySecretAsync,
      lockWindowMs: LOCK_WINDOW_MS,
      maxAttempts: MAX_AUTH_ATTEMPTS,
    },
    { pin, email, user_id }
  );

  if (!result.ok || !result.user) {
    if (result.status === 401 || result.status === 423) {
      recordAuthFailure(req);
    }
    res.status(result.status).json({ error: result.error || 'Error de autenticación por PIN.' });
    return;
  }

  clearAuthFailures(req);
  res.json({ token: signToken(result.user), user: result.user });
}));

router.post('/auth/refresh', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const { rows } = await pool.query(
    'SELECT id, nombre_completo, email, rol, token_version, activo FROM perfiles_usuario WHERE id = $1',
    [user.id]
  );
  const dbUser = rows[0];
  if (
    !dbUser ||
    !dbUser.activo ||
    (user.token_version !== undefined && Number(dbUser.token_version) !== Number(user.token_version))
  ) {
    res.status(401).json({ error: 'Sesión inválida o usuario desactivado' });
    return;
  }

  if (user.jti) {
    await revokeToken(user.jti);
  }

  const newToken = signToken({
    id: dbUser.id,
    nombre_completo: dbUser.nombre_completo,
    email: dbUser.email,
    rol: dbUser.rol,
    token_version: dbUser.token_version,
  });
  res.json({ token: newToken });
}));

router.post('/auth/ws-ticket', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const ticket = wsTicketStore.issue({
    userId: user.id,
    jti: user.jti,
    tokenVersion: user.token_version,
  });
  res.json({ ticket, expires_in_ms: 30000 });
}));

router.post('/auth/logout', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  if (user.jti) {
    await revokeToken(user.jti, user.exp ? new Date(user.exp * 1000).toISOString() : undefined);
  }
  res.json({ status: 'logged_out' });
}));

router.post('/auth/change-pin', requireAuth, asyncHandler(async (req, res) => {
  const authUser = (req as Request & { user: AuthUser }).user;
  const { current_pin, current_password, new_pin } = req.body || {};
  const pinCheck = validatePinFormat(new_pin);
  if (!pinCheck.valid) {
    res.status(400).json({ error: pinCheck.error });
    return;
  }

  const txResult = await withPinUniquenessTransaction(
    () => pool.connect(),
    async (client) => {
      const { rows } = await client.query(
        'SELECT * FROM perfiles_usuario WHERE id = $1 AND activo = true',
        [authUser.id]
      );
      const dbUser = rows[0] as
        | { id: string; email: string; pin_hash: string | null; password_hash: string | null }
        | undefined;
      if (!dbUser) {
        return { status: 404, body: { error: 'Usuario no encontrado o inactivo.' } };
      }

      if (dbUser.pin_hash) {
        const validCurrentPin = current_pin
          ? await verifySecretAsync(String(current_pin).trim(), dbUser.pin_hash)
          : false;
        const validCurrentPassword = current_password
          ? await verifySecretAsync(String(current_password), dbUser.password_hash)
          : false;
        if (!validCurrentPin && !validCurrentPassword) {
          return { status: 401, body: { error: 'Debés confirmar tu PIN actual o tu contraseña.' } };
        }
      } else if (current_password) {
        const validCurrentPassword = await verifySecretAsync(String(current_password), dbUser.password_hash);
        if (!validCurrentPassword) {
          return { status: 401, body: { error: 'Contraseña actual incorrecta.' } };
        }
      }

      const duplicated = await isPinInUseByAnotherUser(
        { query: (sql, params) => client.query(sql, params), verifySecret: verifySecretAsync },
        pinCheck.clean,
        dbUser.id
      );
      if (duplicated) {
        return { status: 409, body: { error: 'Ese PIN ya está asignado a otro operador.' } };
      }

      const nextPinHash = await hashSecretAsync(pinCheck.clean);
      await client.query(
        `UPDATE perfiles_usuario
         SET pin_hash = $1,
             pin_actualizado_en = now(),
             failed_pin_attempts = 0,
             pin_locked_until = NULL,
             actualizado_en = now()
         WHERE id = $2`,
        [nextPinHash, dbUser.id]
      );

      await client
        .query(
          `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
           VALUES ($1, 'PIN_ACTUALIZADO_PROPIO', 'perfiles_usuario', $2, $3::jsonb, $4)
           ON CONFLICT (client_tx_id) DO NOTHING`,
          [
            `pin_self_${dbUser.id}_${Date.now()}`,
            dbUser.id,
            JSON.stringify({ email: dbUser.email }),
            authUser.email || authUser.nombre_completo,
          ]
        )
        .catch(() => {});

      return { status: 200, body: { status: 'ok', has_pin: true } };
    }
  );

  res.status(txResult.status).json(txResult.body);
}));

router.post('/auth/change-password', requireAuth, asyncHandler(async (req, res) => {
  const authUser = (req as Request & { user: AuthUser }).user;
  const { current_password, new_password } = req.body || {};
  if (!current_password) {
    res.status(400).json({ error: 'La contraseña actual es obligatoria.' });
    return;
  }
  const passCheck = validatePasswordStrength(new_password);
  if (!passCheck.valid) {
    res.status(400).json({ error: passCheck.error });
    return;
  }

  const { rows } = await pool.query('SELECT * FROM perfiles_usuario WHERE id = $1 AND activo = true', [authUser.id]);
  const dbUser = rows[0];
  if (!dbUser || !(await verifySecretAsync(String(current_password), dbUser.password_hash))) {
    res.status(401).json({ error: 'La contraseña actual es incorrecta.' });
    return;
  }

  const nextPassHash = await hashSecretAsync(String(new_password));
  const { rows: updatedRows } = await pool.query(
    `UPDATE perfiles_usuario
     SET password_hash = $1,
         token_version = token_version + 1,
         actualizado_en = now()
     WHERE id = $2
     RETURNING id, nombre_completo, email, rol, token_version`,
    [nextPassHash, dbUser.id]
  );

  if (authUser.jti) {
    await revokeToken(authUser.jti, authUser.exp ? new Date(authUser.exp * 1000).toISOString() : undefined).catch(() => {});
  }

  const updated = updatedRows[0];
  const nextToken = signToken({
    id: updated.id,
    nombre_completo: updated.nombre_completo,
    email: updated.email,
    rol: updated.rol,
    token_version: updated.token_version,
  });

  await pool
    .query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
       VALUES ($1, 'PASSWORD_ACTUALIZADO_PROPIO', 'perfiles_usuario', $2, $3::jsonb, $4)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `pwd_self_${dbUser.id}_${Date.now()}`,
        dbUser.id,
        JSON.stringify({ email: dbUser.email }),
        authUser.email || authUser.nombre_completo,
      ]
    )
    .catch(() => {});

  res.json({ status: 'ok', token: nextToken });
}));

// 3. PRODUCTOS (Oculta precio_costo automáticamente si el rol no tiene canReadCostPrice)
router.get('/productos', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const perms = ROLE_MATRIX[user.rol];
  const canSeeCost = Boolean(perms?.canReadCostPrice);
  const { rows } = await pool.query('SELECT * FROM productos ORDER BY nombre ASC');
  const sanitized = canSeeCost
    ? rows
    : rows.map((row) => ({ ...row, precio_costo: null, margen_porcentaje: null, recargo_porcentaje: null }));
  res.json(sanitized);
}));

router.get('/productos/sync', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const perms = ROLE_MATRIX[user.rol];
  const canSeeCost = Boolean(perms?.canReadCostPrice);
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;

  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT * FROM productos
         WHERE actualizado_en >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (actualizado_en, id) > ($2::timestamptz, $3::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT * FROM productos
         WHERE ($1::timestamptz IS NULL OR (actualizado_en, id) > ($1::timestamptz, $2::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  const sanitized = canSeeCost
    ? pageRows
    : pageRows.map((row) => ({ ...row, precio_costo: null, margen_porcentaje: null, recargo_porcentaje: null }));
  res.json({
    server_time: serverTime,
    products: sanitized,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.actualizado_en, after_id: lastRow.id } : null,
  });
}));

router.get('/ventas/sync', requireAuth, requireRoles('admin', 'encargado', 'cajero', 'auditor'), asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const perms = ROLE_MATRIX[user.rol];
  const canSeeCost = Boolean(perms?.canReadCostPrice);
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;

  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT v.*,
                COALESCE((SELECT json_agg(vi) FROM venta_items vi WHERE vi.venta_id = v.id), '[]'::json) AS items,
                COALESCE((SELECT json_agg(vp) FROM venta_pagos vp WHERE vp.venta_id = v.id), '[]'::json) AS pagos
         FROM ventas v
         WHERE v.sincronizado_en >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (v.sincronizado_en, v.id) > ($2::timestamptz, $3::uuid))
         ORDER BY v.sincronizado_en ASC, v.id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT v.*,
                COALESCE((SELECT json_agg(vi) FROM venta_items vi WHERE vi.venta_id = v.id), '[]'::json) AS items,
                COALESCE((SELECT json_agg(vp) FROM venta_pagos vp WHERE vp.venta_id = v.id), '[]'::json) AS pagos
         FROM ventas v
         WHERE ($1::timestamptz IS NULL OR (v.sincronizado_en, v.id) > ($1::timestamptz, $2::uuid))
         ORDER BY v.sincronizado_en ASC, v.id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  const sanitized = canSeeCost
    ? pageRows
    : pageRows.map((v) => ({
        ...v,
        costo_total: null,
        items: Array.isArray(v.items)
          ? v.items.map((it: Record<string, unknown>) => ({ ...it, costo_unitario: null }))
          : [],
      }));
  res.json({
    server_time: serverTime,
    sales: sanitized,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.sincronizado_en, after_id: lastRow.id } : null,
  });
}));

router.get('/caja/sesiones/sync', requireAuth, requireRoles('admin', 'encargado', 'cajero', 'auditor'), asyncHandler(async (req, res) => {
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;
  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT * FROM sesiones_caja
         WHERE COALESCE(cerrada_en, abierta_en) >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (COALESCE(cerrada_en, abierta_en), id) > ($2::timestamptz, $3::uuid))
         ORDER BY COALESCE(cerrada_en, abierta_en) ASC, id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT * FROM sesiones_caja
         WHERE ($1::timestamptz IS NULL OR (COALESCE(cerrada_en, abierta_en), id) > ($1::timestamptz, $2::uuid))
         ORDER BY COALESCE(cerrada_en, abierta_en) ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  res.json({
    server_time: serverTime,
    cash_sessions: pageRows,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.cerrada_en || lastRow.abierta_en, after_id: lastRow.id } : null,
  });
}));

router.get('/caja/movimientos/sync', requireAuth, requireRoles('admin', 'encargado', 'cajero', 'auditor'), asyncHandler(async (req, res) => {
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;
  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT * FROM auditoria
         WHERE entidad = 'cash_movement'
           AND creado_en >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (creado_en, id) > ($2::timestamptz, $3::uuid))
         ORDER BY creado_en ASC, id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT * FROM auditoria
         WHERE entidad = 'cash_movement'
           AND ($1::timestamptz IS NULL OR (creado_en, id) > ($1::timestamptz, $2::uuid))
         ORDER BY creado_en ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  res.json({
    server_time: serverTime,
    cash_movements: pageRows,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.creado_en, after_id: lastRow.id } : null,
  });
}));

router.post('/productos', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const p = req.body || {};
  const salePrice = Number(p.precio_venta);
  const costPrice = Number(p.precio_costo);
  if (!p.nombre || !String(p.nombre).trim() || !Number.isFinite(salePrice) || salePrice < 0 || !Number.isFinite(costPrice) || costPrice < 0) {
    res.status(400).json({ error: 'Datos de producto inválidos.' });
    return;
  }

  if (p.id) {
    const { rows: curRows } = await pool.query('SELECT * FROM productos WHERE id = $1::uuid', [p.id]);
    if (curRows.length > 0) {
      const serverVersion = Number(curRows[0].version);
      const legacyTransition = req.headers['x-legacy-product-sync'] === '1' && serverVersion === 1;
      if (p.expected_version === undefined || p.expected_version === null) {
        if (!legacyTransition) {
          res.status(409).json({
            error: 'Se requiere expected_version para actualizar un producto existente.',
            server_product: curRows[0],
          });
          return;
        }
      } else if (Number(p.expected_version) !== serverVersion) {
        res.status(409).json({
          error: 'Conflicto de versión: el producto fue modificado desde otro terminal.',
          server_product: curRows[0],
        });
        return;
      }
    }
  }

  // IMPORTANTE: Nunca sobrescribir stock_actual en actualizaciones generales; el stock se modifica por movimientos transaccionales
  const { rows } = await pool.query(
    `INSERT INTO productos (id, nombre, codigo_barras, codigo_interno, categoria, precio_costo, precio_venta, margen_porcentaje, recargo_porcentaje, stock_actual, stock_minimo, proveedor, activo, es_favorito, version)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, COALESCE($13, true), COALESCE($14, false), 1)
     ON CONFLICT (id) DO UPDATE SET
       nombre = EXCLUDED.nombre,
       codigo_barras = EXCLUDED.codigo_barras,
       codigo_interno = EXCLUDED.codigo_interno,
       categoria = EXCLUDED.categoria,
       precio_costo = EXCLUDED.precio_costo,
       precio_venta = EXCLUDED.precio_venta,
       margen_porcentaje = EXCLUDED.margen_porcentaje,
       recargo_porcentaje = EXCLUDED.recargo_porcentaje,
       stock_minimo = EXCLUDED.stock_minimo,
       proveedor = EXCLUDED.proveedor,
       activo = EXCLUDED.activo,
       es_favorito = EXCLUDED.es_favorito,
       version = productos.version + 1,
       actualizado_en = now()
     RETURNING *`,
    [
      p.id || null,
      String(p.nombre).trim(),
      p.codigo_barras || '',
      p.codigo_interno || '',
      p.categoria || 'General',
      Number(p.precio_costo) || 0,
      Number(p.precio_venta) || 0,
      Number(p.margen_porcentaje) || 0,
      Number(p.recargo_porcentaje) || 0,
      Number(p.stock_actual) || 0,
      Number(p.stock_minimo) || 5,
      p.proveedor || '',
      p.activo ?? true,
      Boolean(p.es_favorito),
    ]
  );
  res.json(rows[0]);
}));

// 4. SINCRONIZACIÓN ATÓMICA E IDEMPOTENTE DE VENTAS OFFLINE
router.post('/rpc/sync_venta', requireAuth, requireRoles('admin', 'encargado', 'cajero'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const v = req.body || {};
  const saleVal = validateSalePayload(v);
  if (!saleVal.valid) {
    res.status(400).json({ error: saleVal.error });
    return;
  }
  const pagos = Array.isArray(v.pagos) ? v.pagos : [];
  const total = saleVal.total!;
  const creditPaid = saleVal.creditPaid!;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock transaccional por client_tx_id para garantizar idempotencia ante peticiones simultáneas
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(v.client_tx_id)]);

    const existing = await client.query('SELECT id FROM ventas WHERE client_tx_id = $1', [v.client_tx_id]);
    if (existing.rows.length > 0) {
      await client.query('COMMIT');
      res.json({ status: 'already_synced', venta_id: existing.rows[0].id });
      return;
    }

    await client.query(
      `INSERT INTO cajas (nombre, device_id, estado_conexion, ultima_sincronizacion)
       VALUES ($1, $2, 'online', now())
       ON CONFLICT (device_id) DO UPDATE SET estado_conexion = 'online', ultima_sincronizacion = now()`,
      [`Caja ${v.device_id}`, v.device_id]
    );

    const { rows: ventaRows } = await client.query(
      `INSERT INTO ventas (id, client_tx_id, numero_comprobante, sesion_caja_id, cliente_id, device_id, usuario_nombre, subtotal, descuento_total, total, costo_total, vuelto_entregado, estado, creado_en_cliente)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10, $11, $12, COALESCE($13, 'completed'), COALESCE($14::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        v.id || null,
        v.client_tx_id,
        v.numero_comprobante,
        v.sesion_caja_id || null,
        v.cliente_id || null,
        v.device_id,
        v.usuario_nombre,
        v.subtotal,
        v.descuento_total || 0,
        v.total,
        v.costo_total || 0,
        v.vuelto_entregado || 0,
        v.estado || 'completed',
        v.creado_en_cliente,
      ]
    );
    if (ventaRows.length === 0) {
      const again = await client.query('SELECT id FROM ventas WHERE client_tx_id = $1', [v.client_tx_id]);
      await client.query('COMMIT');
      res.json({ status: 'already_synced', venta_id: again.rows[0]?.id });
      return;
    }
    const ventaId = ventaRows[0].id;

    const stockConflicts: { producto_id: string; producto_nombre: string; stock_resultante: number }[] = [];

    const { rows: cfgRows } = await client.query(
      `SELECT datos FROM configuracion_comercio WHERE id = 'default'`
    );
    const storeAllowsNegative = Boolean((cfgRows[0]?.datos as Record<string, unknown> | undefined)?.allow_negative_stock);
    const serverAllowNegative = storeAllowsNegative || actor.rol === 'admin';

    for (const item of v.items) {
      await client.query(
        `INSERT INTO venta_items (id, venta_id, producto_id, producto_nombre, cantidad, precio_unitario, costo_unitario, descuento, subtotal)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9)`,
        [item.id || null, ventaId, item.producto_id, item.producto_nombre, item.cantidad, item.precio_unitario, item.costo_unitario || 0, item.descuento || 0, item.subtotal]
      );

      if (!serverAllowNegative) {
        const { rows: prodRows } = await client.query(
          'SELECT stock_actual FROM productos WHERE id = $1::uuid',
          [item.producto_id]
        );
        if (prodRows.length > 0 && Number(prodRows[0].stock_actual) < 0) {
          stockConflicts.push({
            producto_id: item.producto_id,
            producto_nombre: item.producto_nombre,
            stock_resultante: Number(prodRows[0].stock_actual),
          });
        }
      }
    }

    for (const pago of pagos) {
      await client.query(
        `INSERT INTO venta_pagos (venta_id, metodo, monto) VALUES ($1, $2, $3)`,
        [ventaId, pago.metodo, pago.monto]
      );
    }

    let creditConflict: Record<string, unknown> | null = null;
    if (creditPaid > 0 && v.cliente_id) {
      const { rows: cliRows } = await client.query(
        'SELECT id, nombre, saldo_actual, limite_credito, dias_vencimiento, activo FROM clientes WHERE id = $1::uuid FOR UPDATE',
        [v.cliente_id]
      );
      if (cliRows.length > 0) {
        const cli = cliRows[0];
        const prevBal = Number(cli.saldo_actual) || 0;
        const newBal = Number((prevBal + creditPaid).toFixed(2));
        const limit = Number(cli.limite_credito) || 0;
        const dueDays = cli.dias_vencimiento !== undefined && cli.dias_vencimiento !== null
          ? Math.max(0, Math.round(Number(cli.dias_vencimiento) || 0))
          : 30;
        if (!cli.activo || newBal > limit + 0.01) {
          creditConflict = {
            cliente_id: cli.id,
            cliente_nombre: cli.nombre,
            saldo_resultante: newBal,
            limite_credito: limit,
            activo: cli.activo,
          };
        }
        const { rows: ccIns } = await client.query(
          `INSERT INTO movimientos_cuenta_corriente (client_tx_id, cliente_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, venta_id, sesion_caja_id, motivo, fecha_vencimiento, device_id, usuario_nombre, creado_en_cliente)
           VALUES (
             $1, $2::uuid, 'charge', $3, $4, $5, 'cuenta_corriente', $6::uuid, $7::uuid, $8,
             CASE WHEN $12::int > 0 THEN COALESCE($11::timestamptz, now()) + make_interval(days => $12::int) ELSE NULL END,
             $9, $10, COALESCE($11::timestamptz, now())
           )
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            `${v.client_tx_id}_cc_charge`,
            cli.id,
            creditPaid,
            prevBal,
            newBal,
            ventaId,
            v.sesion_caja_id || null,
            `Venta en cuenta corriente ${v.numero_comprobante}`,
            v.device_id || '',
            v.usuario_nombre || 'Cajero',
            v.creado_en_cliente || null,
            dueDays,
          ]
        );
        if (ccIns.length > 0) {
          await client.query(
            'UPDATE clientes SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
            [newBal, cli.id]
          );
        }
      }
    }

    await client.query('COMMIT');
    if (creditConflict) {
      res.json({ status: 'synced_with_credit_conflict', venta_id: ventaId, credit_conflict: creditConflict, conflicts: stockConflicts });
      return;
    }
    if (stockConflicts.length > 0) {
      res.json({ status: 'synced_with_stock_conflict', venta_id: ventaId, conflicts: stockConflicts });
      return;
    }
    res.json({ status: 'synced', venta_id: ventaId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

// 5. ENDPOINTS IDEMPOTENTES PARA ANULACIONES, INVENTARIO, CAJA, AUDITORÍA Y CONFIGURACIÓN
router.post('/rpc/sync_venta_anulacion', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const clientTxId = String(body.client_tx_id || '').trim();
  const estado = String(body.estado || 'voided').trim();
  const motivo = String(body.motivo_anulacion || '').trim();
  const actorUser = (req as Request & { user?: AuthUser }).user;
  const usuarioNombre = String(body.usuario_nombre || actorUser?.nombre_completo || actorUser?.email || 'Admin').trim();
  const deviceId = String(body.device_id || '').trim();
  const cashSessionId = body.cash_session_id ? String(body.cash_session_id).trim() : null;

  if (!clientTxId || estado !== 'voided' || !motivo) {
    res.status(400).json({ error: 'Datos de anulación inválidos (client_tx_id, estado=voided y motivo_anulacion obligatorios).' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock transaccional anclado a la venta para garantizar idempotencia entre dispositivos simultáneos
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [clientTxId]);

    const { rows: ventaRows } = await client.query(
      'SELECT * FROM ventas WHERE client_tx_id = $1 FOR UPDATE',
      [clientTxId]
    );
    if (ventaRows.length === 0) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Venta no encontrada en el servidor. Se reintentará tras sincronizar la venta.' });
      return;
    }

    const venta = ventaRows[0];
    if (venta.estado === 'voided') {
      await client.query('COMMIT');
      res.json({ status: 'already_synced', venta_id: venta.id });
      return;
    }

    // Validación autoritativa en PostgreSQL contra devoluciones parciales previas
    const { rows: retCountRows } = await client.query(
      'SELECT COUNT(*)::int AS total FROM devoluciones_venta WHERE venta_id = $1::uuid',
      [venta.id]
    );
    if ((retCountRows[0]?.total || 0) > 0 || venta.estado === 'returned') {
      await client.query('ROLLBACK');
      res.status(409).json({
        error: 'La venta ya posee devoluciones parciales registradas y no puede anularse totalmente. Usá devolución parcial para el remanente.',
      });
      return;
    }

    await client.query(
      'UPDATE ventas SET estado = $1, motivo_anulacion = $2, sincronizado_en = now() WHERE id = $3::uuid',
      ['voided', motivo, venta.id]
    );

    // 1. Reintegro de stock desde tabla autoritativa venta_items con clave estable vinculada a venta.id
    const { rows: soldItems } = await client.query(
      'SELECT id, producto_id, producto_nombre, cantidad, costo_unitario FROM venta_items WHERE venta_id = $1::uuid ORDER BY id ASC',
      [venta.id]
    );

    for (const item of soldItems) {
      const qty = Number(item.cantidad) || 0;
      if (qty <= 0) continue;

      const { rows: prodRows } = await client.query(
        'SELECT id, stock_actual FROM productos WHERE id = $1::uuid FOR UPDATE',
        [item.producto_id]
      );
      if (prodRows.length === 0) continue;

      const prevStock = Number(prodRows[0].stock_actual) || 0;
      const newStock = Number((prevStock + qty).toFixed(3));
      const movClientTxId = `void_${venta.id}_item_${item.id}`;

      const { rows: movIns } = await client.query(
        `INSERT INTO movimientos_inventario (client_tx_id, producto_id, tipo, cantidad_delta, stock_anterior, stock_nuevo, costo_unitario, motivo, usuario_nombre, autorizado_negativo)
         VALUES ($1, $2::uuid, 'return', $3, $4, $5, $6, $7, $8, false)
         ON CONFLICT (client_tx_id) DO NOTHING
         RETURNING id`,
        [
          movClientTxId,
          item.producto_id,
          qty,
          prevStock,
          newStock,
          item.costo_unitario || 0,
          `Anulación ${venta.numero_comprobante}: ${motivo}`,
          usuarioNombre,
        ]
      );

      if (movIns.length > 0) {
        await client.query(
          'UPDATE productos SET stock_actual = $1, actualizado_en = now(), version = version + 1 WHERE id = $2::uuid',
          [newStock, item.producto_id]
        );
      }
    }

    // 2. Reversión de cuenta corriente y cálculo de efectivo neto desde tabla autoritativa venta_pagos
    const { rows: payRows } = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN metodo = 'cuenta_corriente' THEN monto ELSE 0 END), 0)::numeric AS total_cc,
         COALESCE(SUM(CASE WHEN metodo = 'efectivo' THEN monto ELSE 0 END), 0)::numeric AS total_efectivo
       FROM venta_pagos
       WHERE venta_id = $1::uuid`,
      [venta.id]
    );
    const creditVoidAmount = Number(Number(payRows[0]?.total_cc || 0).toFixed(2));
    const cashPaidRaw = Number(payRows[0]?.total_efectivo || 0);
    const changeGiven = Number(venta.vuelto_entregado || 0);
    const cashVoidAmount = Math.max(0, Number((cashPaidRaw - changeGiven).toFixed(2)));

    if (creditVoidAmount > 0 && venta.cliente_id) {
      const { rows: cliRows } = await client.query(
        'SELECT id, saldo_actual FROM clientes WHERE id = $1::uuid FOR UPDATE',
        [venta.cliente_id]
      );
      if (cliRows.length > 0) {
        const prevBal = Number(cliRows[0].saldo_actual) || 0;
        const newBal = Number((prevBal - creditVoidAmount).toFixed(2));
        const ccClientTxId = `void_${venta.id}_cc_return`;

        const { rows: ccIns } = await client.query(
          `INSERT INTO movimientos_cuenta_corriente (client_tx_id, cliente_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, venta_id, motivo, device_id, usuario_nombre)
           VALUES ($1, $2::uuid, 'credit_return', $3, $4, $5, 'cuenta_corriente', $6::uuid, $7, $8, $9)
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            ccClientTxId,
            venta.cliente_id,
            creditVoidAmount,
            prevBal,
            newBal,
            venta.id,
            `Anulación venta fiada ${venta.numero_comprobante}: ${motivo}`,
            deviceId,
            usuarioNombre,
          ]
        );
        if (ccIns.length > 0) {
          await client.query(
            'UPDATE clientes SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
            [newBal, venta.cliente_id]
          );
        }
      }
    }

    // 3. Trazabilidad en auditoría con clave estable vinculada a venta.id
    await client.query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, device_id, usuario_nombre, synced_by)
       VALUES ($1, 'ANULACION_VENTA', 'sale', $2, $3::jsonb, $4, $5, $6)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `void_${venta.id}_audit`,
        venta.id,
        JSON.stringify({
          numero_comprobante: venta.numero_comprobante,
          motivo,
          monto_total: Number(venta.total),
          monto_cta_cte_revertido: creditVoidAmount,
          monto_efectivo_neto: cashVoidAmount,
          sesion_caja_reintegro_id: cashSessionId,
          reintegro_efectivo_fuera_de_caja: cashVoidAmount > 0 && !cashSessionId,
        }),
        deviceId,
        usuarioNombre,
        actorUser?.email || actorUser?.nombre_completo || actorUser?.id || 'sistema',
      ]
    );

    await client.query('COMMIT');
    res.json({
      status: 'synced',
      venta_id: venta.id,
      monto_cta_cte_revertido: creditVoidAmount,
      monto_efectivo_neto: cashVoidAmount,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/rpc/sync_devolucion_parcial', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const r = req.body || {};
  const motivo = String(r.motivo || '').trim();
  if (!r.client_tx_id || !r.venta_id || !motivo || !Array.isArray(r.items) || r.items.length === 0) {
    res.status(400).json({ error: 'Datos de devolución parcial inválidos (client_tx_id, venta_id, motivo e ítems obligatorios).' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock por client_tx_id para idempotencia
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(r.client_tx_id)]);

    const existingRet = await client.query('SELECT id FROM devoluciones_venta WHERE client_tx_id = $1', [r.client_tx_id]);
    if (existingRet.rows.length > 0) {
      await client.query('COMMIT');
      res.json({ status: 'already_synced', devolucion_id: existingRet.rows[0].id });
      return;
    }

    // Bloqueo transaccional de la venta para evitar devoluciones simultáneas que superen la cantidad vendida
    const { rows: ventaRows } = await client.query(
      'SELECT id, numero_comprobante, cliente_id, estado, subtotal, descuento_total, total FROM ventas WHERE id = $1::uuid FOR UPDATE',
      [r.venta_id]
    );
    if (ventaRows.length === 0) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Venta no encontrada en el servidor.' });
      return;
    }
    const venta = ventaRows[0];
    if (venta.estado === 'voided') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'No se puede devolver una venta anulada.' });
      return;
    }

    const { rows: soldItems } = await client.query(
      'SELECT * FROM venta_items WHERE venta_id = $1::uuid FOR UPDATE',
      [venta.id]
    );
    const soldByItemId = new Map(soldItems.map((it) => [it.id, it]));

    const { rows: prevRetRows } = await client.query(
      'SELECT venta_item_id, COALESCE(SUM(cantidad), 0) AS devuelto FROM devolucion_items WHERE venta_id = $1::uuid GROUP BY venta_item_id',
      [venta.id]
    );
    const returnedByItemId = new Map<string, number>();
    for (const row of prevRetRows) {
      returnedByItemId.set(row.venta_item_id, Number(row.devuelto) || 0);
    }

    const grossSubtotal = soldItems.reduce((acc, it) => acc + Math.max(0, Number(it.cantidad) * Number(it.precio_unitario) - Number(it.descuento || 0)), 0);
    const globalDiscount = Math.max(0, grossSubtotal - Number(venta.total || 0));

    let totalRefund = 0;
    const validatedItems: Array<{
      sale_item_id: string;
      producto_id: string;
      producto_nombre: string;
      cantidad: number;
      precio_unitario: number;
      costo_unitario: number;
      descuento_original: number;
      monto_reintegro: number;
    }> = [];

    for (const reqItem of r.items) {
      const qty = Number(reqItem.cantidad);
      if (!reqItem.sale_item_id || !Number.isFinite(qty) || qty <= 0) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: 'Cada ítem debe incluir sale_item_id y cantidad > 0.' });
        return;
      }
      const sold = soldByItemId.get(reqItem.sale_item_id);
      if (!sold || (reqItem.producto_id && sold.producto_id !== reqItem.producto_id)) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: `Ítem ${reqItem.sale_item_id} no pertenece a la venta.` });
        return;
      }
      const alreadyReturned = returnedByItemId.get(sold.id) || 0;
      const available = Number((Number(sold.cantidad) - alreadyReturned).toFixed(3));
      if (qty > available + 0.0001) {
        await client.query('ROLLBACK');
        res.status(409).json({
          error: `Cantidad a devolver (${qty}) supera el saldo disponible (${available}) para ${sold.producto_nombre}.`,
        });
        return;
      }
      returnedByItemId.set(sold.id, Number((alreadyReturned + qty).toFixed(3)));

      const soldQty = Number(sold.cantidad) || 1;
      const itemDisc = Number(sold.descuento || 0);
      const itemNetLine = Math.max(0, soldQty * Number(sold.precio_unitario) - itemDisc);
      const itemGlobalShare = grossSubtotal > 0 ? (itemNetLine / grossSubtotal) * globalDiscount : 0;
      const effectiveLineNet = Math.max(0, itemNetLine - itemGlobalShare);
      const refundAmount = Number(((effectiveLineNet / soldQty) * qty).toFixed(2));
      totalRefund = Number((totalRefund + refundAmount).toFixed(2));

      validatedItems.push({
        sale_item_id: sold.id,
        producto_id: sold.producto_id,
        producto_nombre: sold.producto_nombre,
        cantidad: qty,
        precio_unitario: Number(sold.precio_unitario),
        costo_unitario: Number(sold.costo_unitario || 0),
        descuento_original: itemDisc,
        monto_reintegro: refundAmount,
      });
    }

    // Calcular cuánto de la venta fue en cuenta corriente y cuánto ya se acreditó en devoluciones previas
    const { rows: pagoCcRows } = await client.query(
      `SELECT COALESCE(SUM(monto), 0) AS cc_paid FROM venta_pagos WHERE venta_id = $1::uuid AND metodo = 'cuenta_corriente'`,
      [venta.id]
    );
    const { rows: prevCcRetRows } = await client.query(
      `SELECT COALESCE(SUM(monto_cta_cte), 0) AS cc_ret FROM devoluciones_venta WHERE venta_id = $1::uuid`,
      [venta.id]
    );
    const ccPaidOnSale = Number(pagoCcRows[0]?.cc_paid || 0);
    const alreadyCredited = Number(prevCcRetRows[0]?.cc_ret || 0);
    const remainingCreditDebt = Math.max(0, Number((ccPaidOnSale - alreadyCredited).toFixed(2)));
    const creditRefund = Math.min(totalRefund, remainingCreditDebt);
    const cashOrOtherRefund = Number((totalRefund - creditRefund).toFixed(2));

    const { rows: retRows } = await client.query(
      `INSERT INTO devoluciones_venta (id, client_tx_id, venta_id, device_id, usuario_nombre, motivo, monto_total, monto_cta_cte, monto_efectivo_otro, creado_en_cliente)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3::uuid, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        r.id || null,
        r.client_tx_id,
        venta.id,
        r.device_id || '',
        r.usuario_nombre || 'Encargado',
        motivo,
        totalRefund,
        creditRefund,
        cashOrOtherRefund,
        r.creado_en_cliente || null,
      ]
    );

    if (retRows.length === 0) {
      const again = await client.query('SELECT id FROM devoluciones_venta WHERE client_tx_id = $1', [r.client_tx_id]);
      await client.query('COMMIT');
      res.json({ status: 'already_synced', devolucion_id: again.rows[0]?.id });
      return;
    }
    const devolucionId = retRows[0].id;

    for (const item of validatedItems) {
      await client.query(
        `INSERT INTO devolucion_items (devolucion_id, venta_item_id, venta_id, producto_id, producto_nombre, cantidad, precio_unitario, costo_unitario, descuento_original, monto_reintegro)
         VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10)`,
        [
          devolucionId,
          item.sale_item_id,
          venta.id,
          item.producto_id,
          item.producto_nombre,
          item.cantidad,
          item.precio_unitario,
          item.costo_unitario,
          item.descuento_original,
          item.monto_reintegro,
        ]
      );

      // Movimiento compensatorio idempotente; actualiza stock solo si el movimiento fue insertado
      const { rows: prodRows } = await client.query(
        'SELECT stock_actual FROM productos WHERE id = $1::uuid FOR UPDATE',
        [item.producto_id]
      );
      if (prodRows.length > 0) {
        const prevStock = Number(prodRows[0].stock_actual);
        const newStock = Number((prevStock + item.cantidad).toFixed(3));
        const movClientTxId = `${r.client_tx_id}_ret_${item.sale_item_id}`;
        const { rows: movIns } = await client.query(
          `INSERT INTO movimientos_inventario (client_tx_id, producto_id, tipo, cantidad_delta, stock_anterior, stock_nuevo, costo_unitario, motivo, usuario_nombre, autorizado_negativo)
           VALUES ($1, $2::uuid, 'return', $3, $4, $5, $6, $7, $8, false)
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            movClientTxId,
            item.producto_id,
            item.cantidad,
            prevStock,
            newStock,
            item.costo_unitario,
            `Devolución ${venta.numero_comprobante}: ${motivo}`,
            r.usuario_nombre || 'Encargado',
          ]
        );
        if (movIns.length > 0) {
          await client.query(
            'UPDATE productos SET stock_actual = $1, actualizado_en = now(), version = version + 1 WHERE id = $2::uuid',
            [newStock, item.producto_id]
          );
        }
      }
    }

    await client.query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre, synced_by)
       VALUES ($1, 'DEVOLUCION_PARCIAL_VENTA', 'sale', $2, $3::jsonb, $4, $5)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `${r.client_tx_id}_audit`,
        venta.id,
        JSON.stringify({
          numero_comprobante: venta.numero_comprobante,
          devolucion_id: devolucionId,
          motivo,
          monto_total: totalRefund,
          items: validatedItems,
        }),
        r.usuario_nombre || actor.nombre_completo || 'Encargado',
        actor.email || actor.nombre_completo || actor.id,
      ]
    );

    if (creditRefund > 0 && venta.cliente_id) {
      const { rows: cliRows } = await client.query(
        'SELECT id, saldo_actual FROM clientes WHERE id = $1::uuid FOR UPDATE',
        [venta.cliente_id]
      );
      if (cliRows.length > 0) {
        const prevBal = Number(cliRows[0].saldo_actual) || 0;
        const newBal = Number((prevBal - creditRefund).toFixed(2));
        const { rows: ccIns } = await client.query(
          `INSERT INTO movimientos_cuenta_corriente (client_tx_id, cliente_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, venta_id, devolucion_id, motivo, device_id, usuario_nombre)
           VALUES ($1, $2::uuid, 'credit_return', $3, $4, $5, 'cuenta_corriente', $6::uuid, $7::uuid, $8, $9, $10)
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            `${r.client_tx_id}_cc_ret`,
            venta.cliente_id,
            creditRefund,
            prevBal,
            newBal,
            venta.id,
            devolucionId,
            `Devolución sobre venta fiada ${venta.numero_comprobante}: ${motivo}`,
            r.device_id || '',
            r.usuario_nombre || 'Encargado',
          ]
        );
        if (ccIns.length > 0) {
          await client.query(
            'UPDATE clientes SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
            [newBal, venta.cliente_id]
          );
        }
      }
    }

    const allReturned = soldItems.every((it) => (returnedByItemId.get(it.id) || 0) >= Number(it.cantidad) - 0.0001);
    if (allReturned) {
      await client.query(`UPDATE ventas SET estado = 'returned', sincronizado_en = now() WHERE id = $1::uuid`, [venta.id]);
    } else {
      await client.query(`UPDATE ventas SET sincronizado_en = now() WHERE id = $1::uuid`, [venta.id]);
    }

    await client.query('COMMIT');
    res.json({
      status: 'synced',
      devolucion_id: devolucionId,
      monto_total: totalRefund,
      monto_cta_cte: creditRefund,
      monto_efectivo_otro: cashOrOtherRefund,
      fully_returned: allReturned,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/inventario/movimientos', requireAuth, requireRoles('admin', 'encargado', 'repositor'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const m = req.body || {};
  const invVal = validateInventoryMovementPayload(m, actor.rol);
  if (!invVal.valid) {
    res.status(invVal.error?.includes('permisos') ? 403 : 400).json({ error: invVal.error });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(m.client_tx_id)]);

    const { rows: inserted } = await client.query(
      `INSERT INTO movimientos_inventario (id, client_tx_id, producto_id, tipo, cantidad_delta, stock_anterior, stock_nuevo, costo_unitario, motivo, usuario_nombre, autorizado_negativo, creado_en)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, false), COALESCE($12::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        m.id || null,
        m.client_tx_id,
        m.producto_id,
        invVal.tipo,
        invVal.cantidadDelta,
        Number(m.stock_anterior) || 0,
        Number(m.stock_nuevo) || 0,
        invVal.costoUnitario,
        m.motivo || '',
        m.usuario_nombre || actor.nombre_completo || 'Sistema',
        m.autorizado_negativo,
        m.creado_en,
      ]
    );

    if (inserted.length > 0) {
      if (invVal.canUpdateCost) {
        await client.query(
          `UPDATE productos
           SET stock_actual = stock_actual + $1,
               precio_costo = COALESCE(NULLIF($2::numeric, 0), precio_costo),
               actualizado_en = now(),
               version = version + 1
           WHERE id = $3::uuid`,
          [invVal.cantidadDelta, invVal.costoUnitario || 0, m.producto_id]
        );
      } else {
        await client.query(
          `UPDATE productos
           SET stock_actual = stock_actual + $1,
               actualizado_en = now(),
               version = version + 1
           WHERE id = $2::uuid`,
          [invVal.cantidadDelta, m.producto_id]
        );
      }
    }

    await client.query('COMMIT');
    res.json({ status: inserted.length > 0 ? 'synced' : 'already_synced' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/caja/sesiones', requireAuth, requireRoles('admin', 'encargado', 'cajero'), asyncHandler(async (req, res) => {
  const s = req.body || {};
  if (!s.client_tx_id) {
    res.status(400).json({ error: 'Sesión de caja inválida.' });
    return;
  }
  const nextEstado = s.estado === 'closed' ? 'closed' : 'open';
  const lockKey = String(s.id || s.client_tx_id);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);

    const { rows: existingRows } = await client.query(
      `SELECT id, client_tx_id, estado
       FROM sesiones_caja
       WHERE client_tx_id = $1 OR ($2::uuid IS NOT NULL AND id = $2::uuid)
       FOR UPDATE`,
      [s.client_tx_id, s.id || null]
    );

    if (existingRows.length > 0) {
      const existing = existingRows[0];
      if (existing.estado === 'closed') {
        if (existing.client_tx_id === s.client_tx_id && nextEstado === 'closed') {
          await client.query('COMMIT');
          res.json({ status: 'already_synced', sesion_id: existing.id });
          return;
        }
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'La sesión de caja ya está cerrada y no puede reabrirse ni modificarse.' });
        return;
      }
      if (existing.client_tx_id === s.client_tx_id && nextEstado === 'open') {
        await client.query('COMMIT');
        res.json({ status: 'already_synced', sesion_id: existing.id });
        return;
      }
    }

    await client.query(
      `INSERT INTO sesiones_caja (id, client_tx_id, usuario_apertura, abierta_en, monto_inicial, usuario_cierre, cerrada_en, efectivo_esperado, efectivo_contado, diferencia, estado, notas, device_id, resumen_cierre)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, COALESCE($4::timestamptz, now()), $5, $6, $7::timestamptz, $8, $9, $10, $11, $12, $13, $14::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         usuario_cierre = EXCLUDED.usuario_cierre,
         cerrada_en = EXCLUDED.cerrada_en,
         efectivo_esperado = EXCLUDED.efectivo_esperado,
         efectivo_contado = EXCLUDED.efectivo_contado,
         diferencia = EXCLUDED.diferencia,
         estado = EXCLUDED.estado,
         notas = EXCLUDED.notas,
         device_id = COALESCE(sesiones_caja.device_id, EXCLUDED.device_id),
         resumen_cierre = COALESCE(EXCLUDED.resumen_cierre, sesiones_caja.resumen_cierre)
       WHERE sesiones_caja.estado <> 'closed'`,
      [
        s.id || null,
        s.client_tx_id,
        s.usuario_apertura,
        s.abierta_en,
        Number(s.monto_inicial) || 0,
        s.usuario_cierre,
        s.cerrada_en,
        s.efectivo_esperado,
        s.efectivo_contado,
        s.diferencia,
        nextEstado,
        s.notas || '',
        s.device_id || null,
        s.resumen_cierre ? JSON.stringify(s.resumen_cierre) : null,
      ]
    );

    if (s.device_id) {
      const cleanDevice = String(s.device_id).trim();
      if (cleanDevice) {
        await client
          .query(
            `INSERT INTO cajas (nombre, device_id, estado_conexion, ultima_sincronizacion)
             VALUES ($1, $2, 'online', now())
             ON CONFLICT (device_id) DO UPDATE SET estado_conexion = 'online', ultima_sincronizacion = now()`,
            [`Caja ${cleanDevice}`, cleanDevice]
          )
          .catch(() => {});
      }
    }

    await client.query('COMMIT');
    res.json({ status: 'synced' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/caja/movimientos', requireAuth, requireRoles('admin', 'encargado', 'cajero'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const cm = req.body || {};
  const cmVal = validateCashMovementPayload(cm);
  if (!cmVal.valid) {
    res.status(400).json({ error: cmVal.error });
    return;
  }

  const syncedBy = actor.email || actor.nombre_completo || actor.id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Mismo orden de bloqueo que /caja/sesiones (hashtext(sesion_id) -> FOR UPDATE en sesiones_caja) para evitar deadlocks
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(cm.sesion_id)]);

    const { rows: sesRows } = await client.query(
      'SELECT id, estado FROM sesiones_caja WHERE id = $1::uuid FOR UPDATE',
      [cm.sesion_id]
    );
    if (sesRows.length === 0) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Sesión de caja no encontrada.' });
      return;
    }
    if (sesRows[0].estado !== 'open') {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'No se pueden registrar movimientos sobre una sesión de caja cerrada.' });
      return;
    }

    const { rows: ins } = await client.query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre, synced_by, creado_en)
       VALUES ($1, $2, 'cash_movement', $3, $4::jsonb, $5, $6, COALESCE($7::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        cm.client_tx_id,
        `CAJA_${cmVal.tipo!.toUpperCase()}`,
        cm.sesion_id,
        JSON.stringify({ monto: cmVal.monto, metodo: cmVal.metodo_pago, motivo: cmVal.motivo }),
        String(cm.usuario_nombre || actor.nombre_completo || 'Cajero').slice(0, 120),
        syncedBy,
        cm.creado_en,
      ]
    );

    await client.query('COMMIT');
    res.json({ status: ins.length > 0 ? 'synced' : 'already_synced' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/auditoria', requireAuth, asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const a = req.body || {};
  const auditVal = validateClientAuditPayload(a);
  if (!auditVal.valid) {
    const isForbidden = auditVal.error?.includes('restringida') || auditVal.error?.includes('reservada');
    res.status(isForbidden ? 403 : 400).json({ error: auditVal.error });
    return;
  }
  const syncedBy = actor.email || actor.nombre_completo || 'sistema';
  await pool.query(
    `INSERT INTO auditoria (id, client_tx_id, accion, entidad, entidad_id, detalle, device_id, usuario_nombre, synced_by, creado_en)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, COALESCE($6::jsonb, '{}'::jsonb), $7, $8, $9, COALESCE($10::timestamptz, now()))
     ON CONFLICT (client_tx_id) DO NOTHING`,
    [
      a.id || null,
      a.client_tx_id,
      auditVal.accion,
      auditVal.entidad,
      a.entidad_id || '',
      JSON.stringify(a.detalle || {}),
      a.device_id || '',
      a.usuario_nombre || actor.nombre_completo || 'Sistema',
      syncedBy,
      a.creado_en,
    ]
  );
  res.json({ status: 'synced' });
}));

router.get('/configuracion', requireAuth, asyncHandler(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT id, datos, version, actualizado_en FROM configuracion_comercio WHERE id = 'default'`
  );
  if (rows.length === 0) {
    res.json({ id: 'default', datos: null, version: 0, actualizado_en: null });
    return;
  }
  res.json(rows[0]);
}));

router.post('/configuracion', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const validation = validateStoreConfigInput(req.body || {});
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const normalized = normalizeStoreConfigPayload(req.body || {});
  const hasExpectedVersion =
    req.body?.expected_version !== undefined &&
    req.body?.expected_version !== null &&
    Number.isFinite(Number(req.body.expected_version));
  const expectedVersion = hasExpectedVersion ? Number(req.body.expected_version) : null;
  const forceOverwrite = req.body?.force === true;

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `SELECT id, datos, version, actualizado_en
       FROM configuracion_comercio
       WHERE id = 'default'
       FOR UPDATE`
    );

    if (existingRes.rows.length > 0 && !forceOverwrite) {
      const existing = existingRes.rows[0];
      if (expectedVersion !== null && expectedVersion !== Number(existing.version)) {
        await client.query('ROLLBACK');
        res.status(409).json({
          error: 'Conflicto de versión: otra terminal actualizó los datos del comercio.',
          code: 'CONFIG_VERSION_CONFLICT',
          server_config: existing,
        });
        return;
      }
      if (expectedVersion === null && existing.actualizado_en && normalized.updated_at) {
        const incomingMs = new Date(normalized.updated_at).getTime();
        const existingMs = new Date(existing.actualizado_en).getTime();
        if (Number.isFinite(incomingMs) && Number.isFinite(existingMs) && incomingMs < existingMs) {
          await client.query('ROLLBACK');
          res.status(409).json({
            error: 'Conflicto de actualización: existen datos del comercio más recientes en el servidor.',
            code: 'CONFIG_STALE_TIMESTAMP',
            server_config: existing,
          });
          return;
        }
      }
    }

    const upsertRes = await client.query(
      `INSERT INTO configuracion_comercio (id, datos, version, actualizado_en)
       VALUES ('default', $1::jsonb, 1, now())
       ON CONFLICT (id) DO UPDATE SET
         datos = EXCLUDED.datos,
         version = configuracion_comercio.version + 1,
         actualizado_en = now()
       RETURNING id, datos, version, actualizado_en`,
      [JSON.stringify(normalized)]
    );
    rows = upsertRes.rows;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await pool
    .query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
       VALUES ($1, 'CONFIGURACION_ACTUALIZADA', 'configuracion_comercio', 'default', $2::jsonb, $3)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `cfg_${Date.now()}_${user.id}`,
        JSON.stringify({
          store_name: normalized.store_name,
          allow_negative_stock: normalized.allow_negative_stock,
          ticket_width_mm: normalized.ticket_width_mm,
        }),
        user.email || user.nombre_completo || 'admin',
      ]
    )
    .catch(() => {});

  await pool
    .query(
      `SELECT pg_notify('pos_realtime', $1)`,
      [JSON.stringify({ evento: 'configuracion_actualizada', actualizado_en: rows[0]?.actualizado_en })]
    )
    .catch(() => {});

  res.json({ status: 'synced', configuracion: rows[0] });
}));

// 6. STUDIO: SIMULADOR VISUAL DE PERMISOS (RLS)
router.post('/studio/simulate-rls', requireAuth, requireRoles('admin', 'auditor'), asyncHandler(async (req, res) => {
  const { role, action } = req.body as { role: PosRole; action: string };
  if (!VALID_ROLES.includes(role)) {
    res.status(400).json({ error: 'Rol inválido' });
    return;
  }
  const perms = ROLE_MATRIX[role];

  if (action === 'read_products') {
    const { rows } = await pool.query('SELECT id, nombre, precio_costo, precio_venta, stock_actual FROM productos LIMIT 5');
    return res.json({
      role,
      allowed: true,
      note: perms.canReadCostPrice
        ? 'Acceso completo: puede ver precio_costo y precio_venta.'
        : 'Acceso restringido: precio_costo ocultado automáticamente para este rol.',
      preview: perms.canReadCostPrice ? rows : rows.map((r) => ({ ...r, precio_costo: '[OCULTO]' })),
    });
  }

  if (action === 'delete_sale') {
    return res.json({
      role,
      allowed: perms.canVoidOrDeleteSales,
      note: perms.canVoidOrDeleteSales
        ? 'Permitido anular (nunca borrar físicamente) dejando registro en auditoría.'
        : 'BLOQUEADO: Este rol no puede anular ni eliminar ventas confirmadas.',
    });
  }

  return res.json({ role, permissions: perms });
}));

// 7. STUDIO: MONITOR DE SALUD, CAJAS Y STOCK BAJO
router.get('/studio/health', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (_req, res) => {
  const [cajas, lowStock, dbStats] = await Promise.all([
    pool.query('SELECT * FROM cajas ORDER BY ultima_sincronizacion DESC NULLS LAST'),
    pool.query('SELECT id, nombre, stock_actual, stock_minimo FROM productos WHERE activo = true AND stock_actual <= stock_minimo'),
    pool.query(`SELECT count(*)::int AS active_connections FROM pg_stat_activity WHERE datname = current_database()`),
  ]);

  res.json({
    status: 'healthy',
    active_connections: dbStats.rows[0]?.active_connections || 0,
    cajas: cajas.rows,
    low_stock_alerts: lowStock.rows,
    timestamp: new Date().toISOString(),
  });
}));

// 8. STUDIO: RESPALDOS AUTOMÁTICOS, MANUALES, HISTORIAL Y DESCARGA SEGURA DESDE MINIO
router.get('/studio/backups', requireAuth, requireRoles('admin', 'auditor'), asyncHandler(async (_req, res) => {
  try {
    const history = await listBackupHistory(BACKUP_DIR);
    res.json(
      history.map((h) => ({
        ...h,
        // Alias retrocompatibles con la UI existente
        name: h.archivo,
        size_bytes: h.tamano_bytes,
        created_at: h.creado_en,
      }))
    );
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
}));

router.post('/studio/backups/run', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const actor = user.email || user.nombre_completo || 'admin';
  try {
    const backup = await runVerifiedBackup({
      tipo: 'manual',
      ejecutadoPor: actor,
      backupDir: BACKUP_DIR,
    });

    await pool.query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
       VALUES ($1, 'BACKUP_MANUAL_EJECUTADO', 'respaldos_sistema', $2, $3::jsonb, $4)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `backup_manual_${backup.id}`,
        backup.id,
        JSON.stringify({
          archivo: backup.archivo,
          tamano_bytes: backup.tamano_bytes,
          sha256: backup.sha256,
          verificado_integridad: backup.verificado_integridad,
        }),
        actor,
      ]
    );

    res.status(201).json({ status: 'ok', backup });
  } catch (err) {
    if (err instanceof ConcurrentBackupError) {
      res.status(409).json({ error: err.message });
      return;
    }
    const safeMsg = sanitizeErrorMessage(err);
    await pool
      .query(
        `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
         VALUES ($1, 'BACKUP_MANUAL_FALLIDO', 'respaldos_sistema', 'manual', $2::jsonb, $3)
         ON CONFLICT (client_tx_id) DO NOTHING`,
        [`backup_manual_err_${Date.now()}`, JSON.stringify({ error: safeMsg }), actor]
      )
      .catch(() => {});
    res.status(500).json({ error: safeMsg });
  }
}));

router.get('/studio/backups/:filename/download', requireAuth, requireRoles('admin', 'auditor'), asyncHandler(async (req, res) => {
  const rawName = String(req.params.filename || '');
  const safeName = path.basename(rawName);
  if (rawName !== safeName || !isValidBackupFilename(safeName)) {
    res.status(400).json({ error: 'Nombre de respaldo inválido.' });
    return;
  }

  const key = `backups/${safeName}`;
  const resolvedDir = path.resolve(BACKUP_DIR);
  const fullPath = path.resolve(resolvedDir, safeName);
  if (!fullPath.startsWith(`${resolvedDir}${path.sep}`)) {
    res.status(400).json({ error: 'Ruta de respaldo no autorizada.' });
    return;
  }

  try {
    const remoteMeta = await headObject(key);
    if (!remoteMeta.exists) {
      if (!fs.existsSync(fullPath)) {
        res.status(404).json({ error: 'Respaldo no encontrado en MinIO ni en almacenamiento local.' });
        return;
      }
      const buf = fs.readFileSync(fullPath);
      await uploadObject(key, buf, 'application/gzip');
    }

    const user = (req as Request & { user: AuthUser }).user;
    await pool
      .query(
        `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
         VALUES ($1, 'BACKUP_DESCARGA_SOLICITADA', 'respaldos_sistema', $2, $3::jsonb, $4)
         ON CONFLICT (client_tx_id) DO NOTHING`,
        [
          `backup_dl_${Date.now()}_${safeName}`,
          safeName,
          JSON.stringify({ archivo: safeName }),
          user.email || user.nombre_completo || 'admin',
        ]
      )
      .catch(() => {});

    const url = await getSignedDownloadUrl(key);
    res.json({ download_url: url, filename: safeName });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
}));

// 9. ADMINISTRACIÓN CENTRALIZADA DE USUARIOS, PINS Y TERMINALES/CAJAS
router.get('/studio/users', requireAuth, requireRoles('admin'), asyncHandler(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT id, sucursal_id, nombre_completo, email, (pin_hash IS NOT NULL) AS pin_hash, rol,
            failed_pin_attempts, pin_locked_until, token_version, es_favorito, activo,
            creado_en, pin_actualizado_en, actualizado_en
     FROM perfiles_usuario
     ORDER BY creado_en ASC`
  );
  res.json(rows.map((r) => sanitizeUserRow({ ...r, pin_hash: r.pin_hash ? 'set' : null })));
}));

router.post('/studio/users', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const { nombre_completo, email, password, pin, rol } = req.body || {};
  const passCheck = validatePasswordStrength(password);
  if (!nombre_completo || !String(nombre_completo).trim() || !email || !String(email).trim() || !passCheck.valid) {
    res.status(400).json({ error: 'Nombre, email y contraseña (mín. 8 caracteres) son obligatorios.' });
    return;
  }

  let cleanPin: string | null = null;
  if (pin !== undefined && pin !== null && String(pin).trim() !== '') {
    const pinCheck = validatePinFormat(pin);
    if (!pinCheck.valid) {
      res.status(400).json({ error: pinCheck.error });
      return;
    }
    cleanPin = pinCheck.clean;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const safeRole: PosRole = ADMIN_VALID_ROLES.includes(rol) ? rol : 'cajero';

  const txResult = await withPinUniquenessTransaction(
    () => pool.connect(),
    async (client) => {
      const existing = await client.query('SELECT id FROM perfiles_usuario WHERE email = $1', [cleanEmail]);
      if (existing.rows.length > 0) {
        return { status: 409, body: { error: 'Ya existe un usuario registrado con ese email.' } };
      }

      let pinHash: string | null = null;
      if (cleanPin) {
        const duplicated = await isPinInUseByAnotherUser(
          { query: (sql, params) => client.query(sql, params), verifySecret: verifySecretAsync },
          cleanPin
        );
        if (duplicated) {
          return { status: 409, body: { error: 'Ese PIN ya está asignado a otro operador.' } };
        }
        pinHash = await hashSecretAsync(cleanPin);
      }

      const passHash = await hashSecretAsync(String(password));
      const { rows } = await client.query(
        `INSERT INTO perfiles_usuario (sucursal_id, nombre_completo, email, password_hash, pin_hash, rol, pin_actualizado_en, actualizado_en)
         VALUES ('00000000-0000-0000-0000-000000000001', $1, $2, $3, $4, $5, $6, now())
         RETURNING id, sucursal_id, nombre_completo, email, (pin_hash IS NOT NULL) AS has_pin_flag, rol,
                   failed_pin_attempts, pin_locked_until, token_version, es_favorito, activo,
                   creado_en, pin_actualizado_en, actualizado_en`,
        [String(nombre_completo).trim(), cleanEmail, passHash, pinHash, safeRole, pinHash ? new Date().toISOString() : null]
      );

      const rawCreated = rows[0] as Record<string, unknown> & {
        id: string;
        nombre_completo: string;
        email: string;
        rol: string;
        activo: boolean;
        has_pin_flag?: boolean;
      };
      const created = sanitizeUserRow({
        ...rawCreated,
        pin_hash: rawCreated.has_pin_flag ? 'set' : null,
      });

      await client
        .query(
          `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
           VALUES ($1, 'USUARIO_CREADO', 'perfiles_usuario', $2, $3::jsonb, $4)
           ON CONFLICT (client_tx_id) DO NOTHING`,
          [
            `usr_create_${created.id}_${Date.now()}`,
            created.id,
            JSON.stringify({ email: created.email, rol: created.rol, has_pin: created.has_pin }),
            actor.email || actor.nombre_completo || 'admin',
          ]
        )
        .catch(() => {});

      return { status: 201, body: created };
    }
  );

  res.status(txResult.status).json(txResult.body);
}));

router.patch('/studio/users/:id', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const targetId = String(req.params.id || '').trim();
  const body = req.body || {};

  if (body.rol !== undefined && !ADMIN_VALID_ROLES.includes(body.rol)) {
    res.status(400).json({ error: 'Rol inválido.' });
    return;
  }

  let nextCleanPin: string | null = null;
  if (body.clear_pin !== true && body.pin !== undefined && body.pin !== null && String(body.pin).trim() !== '') {
    const pinCheck = validatePinFormat(body.pin);
    if (!pinCheck.valid) {
      res.status(400).json({ error: pinCheck.error });
      return;
    }
    nextCleanPin = pinCheck.clean;
  }

  if (body.password !== undefined && String(body.password).length > 0) {
    const passCheck = validatePasswordStrength(body.password);
    if (!passCheck.valid) {
      res.status(400).json({ error: passCheck.error });
      return;
    }
  }

  const txResult = await withPinUniquenessTransaction(
    () => pool.connect(),
    async (client) => {
      const { rows: targetRows } = await client.query('SELECT * FROM perfiles_usuario WHERE id = $1', [targetId]);
      const target = targetRows[0] as
        | {
            id: string;
            nombre_completo: string;
            email: string;
            rol: PosRole;
            activo: boolean;
            password_hash: string | null;
            pin_hash: string | null;
            token_version: number | null;
          }
        | undefined;
      if (!target) {
        return { status: 404, body: { error: 'Usuario no encontrado.' } };
      }

      const nextName =
        body.nombre_completo !== undefined ? String(body.nombre_completo).trim() : target.nombre_completo;
      if (!nextName) {
        return { status: 400, body: { error: 'El nombre completo no puede quedar vacío.' } };
      }

      const nextEmail = body.email !== undefined ? String(body.email).trim().toLowerCase() : target.email;
      if (!nextEmail) {
        return { status: 400, body: { error: 'El email no puede quedar vacío.' } };
      }

      if (nextEmail !== target.email) {
        const dup = await client.query('SELECT id FROM perfiles_usuario WHERE email = $1 AND id <> $2', [
          nextEmail,
          targetId,
        ]);
        if (dup.rows.length > 0) {
          return { status: 409, body: { error: 'Ese email ya está en uso por otro usuario.' } };
        }
      }

      const nextRole: PosRole = body.rol !== undefined ? body.rol : target.rol;
      const nextActive: boolean = body.activo !== undefined ? Boolean(body.activo) : Boolean(target.activo);

      const { rows: adminCountRows } = await client.query(
        `SELECT COUNT(*)::int AS total FROM perfiles_usuario WHERE rol = 'admin' AND activo = true`
      );
      const guard = canModifyUserTarget({
        actorId: actor.id,
        targetId,
        targetCurrentRole: target.rol,
        targetCurrentActive: Boolean(target.activo),
        nextRole,
        nextActive,
        activeAdminCount: Number(adminCountRows[0]?.total || 0),
      });
      if (!guard.allowed) {
        return { status: 400, body: { error: guard.error } };
      }

      let nextPassHash = target.password_hash;
      let bumpTokenVersion = nextRole !== target.rol || (!nextActive && Boolean(target.activo));
      if (body.password !== undefined && String(body.password).length > 0) {
        nextPassHash = await hashSecretAsync(String(body.password));
        bumpTokenVersion = true;
      }

      let nextPinHash = target.pin_hash;
      let pinTouched = false;
      if (body.clear_pin === true) {
        if ((nextRole === 'admin' || nextRole === 'encargado') && target.pin_hash) {
          return {
            status: 400,
            body: {
              error:
                'Las cuentas administrativas con PIN configurado no pueden quedar sin PIN; asigná un PIN nuevo en su lugar.',
            },
          };
        }
        nextPinHash = null;
        pinTouched = true;
      } else if (nextCleanPin) {
        const duplicated = await isPinInUseByAnotherUser(
          { query: (sql, params) => client.query(sql, params), verifySecret: verifySecretAsync },
          nextCleanPin,
          targetId
        );
        if (duplicated) {
          return { status: 409, body: { error: 'Ese PIN ya está asignado a otro operador.' } };
        }
        nextPinHash = await hashSecretAsync(nextCleanPin);
        pinTouched = true;
      }

      const unlockPin = Boolean(body.unlock_pin) || pinTouched;
      const nextTokenVersion = bumpTokenVersion
        ? Number(target.token_version || 1) + 1
        : Number(target.token_version || 1);

      const { rows: updatedRows } = await client.query(
        `UPDATE perfiles_usuario
         SET nombre_completo = $1,
             email = $2,
             rol = $3,
             activo = $4,
             password_hash = $5,
             pin_hash = $6,
             token_version = $7,
             failed_pin_attempts = CASE WHEN $8 THEN 0 ELSE failed_pin_attempts END,
             pin_locked_until = CASE WHEN $8 THEN NULL ELSE pin_locked_until END,
             pin_actualizado_en = CASE WHEN $9 THEN now() ELSE pin_actualizado_en END,
             actualizado_en = now()
         WHERE id = $10
         RETURNING id, sucursal_id, nombre_completo, email, (pin_hash IS NOT NULL) AS has_pin_flag, rol,
                   failed_pin_attempts, pin_locked_until, token_version, es_favorito, activo,
                   creado_en, pin_actualizado_en, actualizado_en`,
        [
          nextName,
          nextEmail,
          nextRole,
          nextActive,
          nextPassHash,
          nextPinHash,
          nextTokenVersion,
          unlockPin,
          pinTouched,
          targetId,
        ]
      );

      const rawUpdated = updatedRows[0] as Record<string, unknown> & {
        id: string;
        nombre_completo: string;
        email: string;
        rol: string;
        activo: boolean;
        has_pin_flag?: boolean;
      };
      const updated = sanitizeUserRow({
        ...rawUpdated,
        pin_hash: rawUpdated.has_pin_flag ? 'set' : null,
      });

      await client
        .query(
          `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
           VALUES ($1, 'USUARIO_ACTUALIZADO', 'perfiles_usuario', $2, $3::jsonb, $4)
           ON CONFLICT (client_tx_id) DO NOTHING`,
          [
            `usr_upd_${targetId}_${Date.now()}`,
            targetId,
            JSON.stringify({
              email: updated.email,
              rol: updated.rol,
              activo: updated.activo,
              pin_modificado: pinTouched,
              desbloqueado: Boolean(body.unlock_pin),
              token_invalidado: bumpTokenVersion,
            }),
            actor.email || actor.nombre_completo || 'admin',
          ]
        )
        .catch(() => {});

      return { status: 200, body: updated };
    }
  );

  res.status(txResult.status).json(txResult.body);
}));

router.get('/studio/cajas', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM cajas ORDER BY ultima_sincronizacion DESC NULLS LAST, creado_en ASC'
  );
  res.json(rows);
}));

router.post('/cajas/heartbeat', requireAuth, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const deviceId = String(body.device_id || '').trim();
  if (!deviceId) {
    res.status(400).json({ error: 'device_id requerido.' });
    return;
  }
  const cleanName = String(body.nombre || `Caja ${deviceId}`).trim().slice(0, 80);
  const appVersion = String(body.app_version || '').trim().slice(0, 40);
  const clientIp = String(req.ip || req.socket?.remoteAddress || '').slice(0, 64);

  const { rows } = await pool.query(
    `INSERT INTO cajas (nombre, device_id, estado_conexion, ultima_sincronizacion, app_version, ultima_ip)
     VALUES ($1, $2, 'online', now(), $3, $4)
     ON CONFLICT (device_id) DO UPDATE SET
       estado_conexion = 'online',
       ultima_sincronizacion = now(),
       app_version = CASE WHEN EXCLUDED.app_version <> '' THEN EXCLUDED.app_version ELSE cajas.app_version END,
       ultima_ip = CASE WHEN EXCLUDED.ultima_ip <> '' THEN EXCLUDED.ultima_ip ELSE cajas.ultima_ip END
     RETURNING *`,
    [cleanName, deviceId, appVersion, clientIp]
  );

  res.json({ caja: rows[0], activa: Boolean(rows[0]?.activa ?? true) });
}));

router.patch('/studio/cajas/:id', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const cajaId = String(req.params.id || '').trim();
  const patch = sanitizeCajaPatch(req.body || {});
  if (!patch.valid) {
    res.status(400).json({ error: patch.error });
    return;
  }

  const { rows: existing } = await pool.query('SELECT * FROM cajas WHERE id = $1', [cajaId]);
  if (existing.length === 0) {
    res.status(404).json({ error: 'Caja/terminal no encontrada.' });
    return;
  }

  const current = existing[0];
  const { rows: updated } = await pool.query(
    `UPDATE cajas
     SET nombre = $1,
         activa = $2,
         notas = $3
     WHERE id = $4
     RETURNING *`,
    [
      patch.nombre !== undefined ? patch.nombre : current.nombre,
      patch.activa !== undefined ? patch.activa : current.activa,
      patch.notas !== undefined ? patch.notas : current.notas,
      cajaId,
    ]
  );

  await pool
    .query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
       VALUES ($1, 'CAJA_ACTUALIZADA', 'cajas', $2, $3::jsonb, $4)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `caja_upd_${cajaId}_${Date.now()}`,
        cajaId,
        JSON.stringify({
          device_id: updated[0].device_id,
          nombre: updated[0].nombre,
          activa: updated[0].activa,
        }),
        actor.email || actor.nombre_completo || 'admin',
      ]
    )
    .catch(() => {});

  res.json(updated[0]);
}));

// 10. FASE 5: PROVEEDORES, COMPRAS, CLIENTES Y CUENTAS CORRIENTES
router.get('/proveedores', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM proveedores ORDER BY nombre ASC');
  res.json(rows);
}));

router.get('/proveedores/sync', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (req, res) => {
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;
  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT * FROM proveedores
         WHERE actualizado_en >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (actualizado_en, id) > ($2::timestamptz, $3::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT * FROM proveedores
         WHERE ($1::timestamptz IS NULL OR (actualizado_en, id) > ($1::timestamptz, $2::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  res.json({
    server_time: serverTime,
    suppliers: pageRows,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.actualizado_en, after_id: lastRow.id } : null,
  });
}));

router.post('/proveedores', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const p = req.body || {};
  if (!p.nombre || !String(p.nombre).trim()) {
    res.status(400).json({ error: 'El nombre del proveedor es obligatorio.' });
    return;
  }
  const hasExpectedVersion =
    p.expected_version !== undefined &&
    p.expected_version !== null &&
    Number.isFinite(Number(p.expected_version));
  const expectedVersion = hasExpectedVersion ? Number(p.expected_version) : null;

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    if (p.id) {
      const { rows: curRows } = await client.query(
        'SELECT * FROM proveedores WHERE id = $1::uuid FOR UPDATE',
        [p.id]
      );
      if (curRows.length > 0) {
        if (expectedVersion === null) {
          await client.query('ROLLBACK');
          res.status(400).json({
            error: 'Se requiere expected_version para actualizar un proveedor existente.',
            code: 'EXPECTED_VERSION_REQUIRED',
            server_supplier: curRows[0],
          });
          return;
        }
        const serverVersion = Number(curRows[0].version);
        if (expectedVersion !== serverVersion) {
          await client.query('ROLLBACK');
          res.status(409).json({
            error: 'Conflicto de versión: el proveedor fue modificado desde otro terminal.',
            code: 'SUPPLIER_VERSION_CONFLICT',
            server_supplier: curRows[0],
          });
          return;
        }
      }
    }

    // Nunca sobrescribir saldo_actual en actualizaciones generales de proveedor
    const upsertRes = await client.query(
      `INSERT INTO proveedores (id, nombre, cuit, telefono, email, direccion, notas, activo, version)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, COALESCE($8, true), 1)
       ON CONFLICT (id) DO UPDATE SET
         nombre = EXCLUDED.nombre,
         cuit = EXCLUDED.cuit,
         telefono = EXCLUDED.telefono,
         email = EXCLUDED.email,
         direccion = EXCLUDED.direccion,
         notas = EXCLUDED.notas,
         activo = EXCLUDED.activo,
         version = proveedores.version + 1,
         actualizado_en = now()
       RETURNING *`,
      [
        p.id || null,
        String(p.nombre).trim(),
        p.cuit || '',
        p.telefono || '',
        p.email || '',
        p.direccion || '',
        p.notas || '',
        p.activo ?? true,
      ]
    );
    rows = upsertRes.rows;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json(rows[0]);
}));

router.post('/rpc/sync_compra', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const c = req.body || {};
  const purVal = validatePurchasePayload(c);
  if (!purVal.valid) {
    res.status(400).json({ error: purVal.error });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(c.client_tx_id)]);

    const existing = await client.query('SELECT id FROM compras WHERE client_tx_id = $1', [c.client_tx_id]);
    if (existing.rows.length > 0) {
      await client.query('COMMIT');
      res.json({ status: 'already_synced', compra_id: existing.rows[0].id });
      return;
    }

    const total = purVal.total!;
    const initialPay = purVal.initialPay!;

    const { rows: compraRows } = await client.query(
      `INSERT INTO compras (id, client_tx_id, proveedor_id, proveedor_nombre, numero_comprobante, total, monto_pagado_inicial, metodo_pago_inicial, notas, device_id, usuario_nombre, creado_en_cliente)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        c.id || null,
        c.client_tx_id,
        c.proveedor_id || null,
        c.proveedor_nombre || 'Proveedor',
        c.numero_comprobante || '',
        total,
        initialPay,
        c.metodo_pago_inicial || 'efectivo',
        c.notas || '',
        c.device_id || '',
        c.usuario_nombre || 'Admin',
        c.creado_en_cliente || null,
      ]
    );
    if (compraRows.length === 0) {
      const again = await client.query('SELECT id FROM compras WHERE client_tx_id = $1', [c.client_tx_id]);
      await client.query('COMMIT');
      res.json({ status: 'already_synced', compra_id: again.rows[0]?.id });
      return;
    }
    const compraId = compraRows[0].id;

    for (const it of purVal.items!) {
      const qty = it.cantidad;
      const unitCost = it.costo_unitario;

      await client.query(
        `INSERT INTO compra_items (id, compra_id, producto_id, producto_nombre, cantidad, costo_unitario, subtotal)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2::uuid, $3::uuid, $4, $5, $6, $7)`,
        [it.id || null, compraId, it.producto_id, it.producto_nombre, qty, unitCost, Number((qty * unitCost).toFixed(2))]
      );

      const { rows: prodRows } = await client.query(
        'SELECT stock_actual, precio_costo, precio_venta FROM productos WHERE id = $1::uuid FOR UPDATE',
        [it.producto_id]
      );
      if (prodRows.length > 0) {
        const curStock = Number(prodRows[0].stock_actual) || 0;
        const curCost = Number(prodRows[0].precio_costo) || 0;
        const salePrice = Number(prodRows[0].precio_venta) || 0;
        const newStock = Number((curStock + qty).toFixed(3));
        const newCost = curStock <= 0
          ? Number((unitCost > 0 ? unitCost : curCost).toFixed(2))
          : Number((((curStock * curCost) + (qty * unitCost)) / (curStock + qty)).toFixed(2));
        const newMargin = salePrice > 0 ? Number((((salePrice - newCost) / salePrice) * 100).toFixed(2)) : 0;
        const newMarkup = newCost > 0 ? Number((((salePrice - newCost) / newCost) * 100).toFixed(2)) : 0;

        const movTxId = `${c.client_tx_id}_item_${it.id || it.producto_id}`;
        const { rows: movIns } = await client.query(
          `INSERT INTO movimientos_inventario (client_tx_id, producto_id, tipo, cantidad_delta, stock_anterior, stock_nuevo, costo_unitario, motivo, usuario_nombre, autorizado_negativo)
           VALUES ($1, $2::uuid, 'purchase', $3, $4, $5, $6, $7, $8, false)
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            movTxId,
            it.producto_id,
            qty,
            curStock,
            newStock,
            unitCost,
            `Compra ${c.numero_comprobante || compraId} - ${c.proveedor_nombre || ''}`.trim(),
            c.usuario_nombre || 'Admin',
          ]
        );
        if (movIns.length > 0) {
          await client.query(
            `UPDATE productos
             SET stock_actual = $1,
                 precio_costo = $2,
                 margen_porcentaje = $3,
                 recargo_porcentaje = $4,
                 version = version + 1,
                 actualizado_en = now()
             WHERE id = $5::uuid`,
            [newStock, newCost, newMargin, newMarkup, it.producto_id]
          );
        }
      }
    }

    if (c.proveedor_id && total > 0) {
      const { rows: provRows } = await client.query(
        'SELECT saldo_actual FROM proveedores WHERE id = $1::uuid FOR UPDATE',
        [c.proveedor_id]
      );
      if (provRows.length > 0) {
        let runningBal = Number(provRows[0].saldo_actual) || 0;
        const afterCharge = Number((runningBal + total).toFixed(2));
        const { rows: chgIns } = await client.query(
          `INSERT INTO movimientos_proveedor (client_tx_id, proveedor_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, compra_id, motivo, device_id, usuario_nombre, creado_en_cliente)
           VALUES ($1, $2::uuid, 'charge', $3, $4, $5, 'efectivo', $6::uuid, $7, $8, $9, COALESCE($10::timestamptz, now()))
           ON CONFLICT (client_tx_id) DO NOTHING
           RETURNING id`,
          [
            `${c.client_tx_id}_charge`,
            c.proveedor_id,
            total,
            runningBal,
            afterCharge,
            compraId,
            `Compra ${c.numero_comprobante || ''}`.trim(),
            c.device_id || '',
            c.usuario_nombre || 'Admin',
            c.creado_en_cliente || null,
          ]
        );
        if (chgIns.length > 0) runningBal = afterCharge;

        if (initialPay > 0) {
          const afterPay = Number((runningBal - initialPay).toFixed(2));
          const { rows: payIns } = await client.query(
            `INSERT INTO movimientos_proveedor (client_tx_id, proveedor_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, compra_id, sesion_caja_id, motivo, device_id, usuario_nombre, creado_en_cliente)
             VALUES ($1, $2::uuid, 'payment', $3, $4, $5, $6, $7::uuid, $8::uuid, $9, $10, $11, COALESCE($12::timestamptz, now()))
             ON CONFLICT (client_tx_id) DO NOTHING
             RETURNING id`,
            [
              `${c.client_tx_id}_init_pay`,
              c.proveedor_id,
              initialPay,
              runningBal,
              afterPay,
              c.metodo_pago_inicial || 'efectivo',
              compraId,
              c.sesion_caja_id || null,
              `Pago inicial compra ${c.numero_comprobante || ''}`.trim(),
              c.device_id || '',
              c.usuario_nombre || 'Admin',
              c.creado_en_cliente || null,
            ]
          );
          if (payIns.length > 0) runningBal = afterPay;
        }

        await client.query(
          'UPDATE proveedores SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
          [runningBal, c.proveedor_id]
        );
      }
    }

    await client.query(
      `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre, synced_by)
       VALUES ($1, 'COMPRA_PROVEEDOR', 'purchase', $2, $3::jsonb, $4, $5)
       ON CONFLICT (client_tx_id) DO NOTHING`,
      [
        `${c.client_tx_id}_audit`,
        compraId,
        JSON.stringify({ proveedor_id: c.proveedor_id, total, initialPay, items: c.items.length }),
        c.usuario_nombre || actor.nombre_completo || 'Admin',
        actor.email || actor.nombre_completo || actor.id,
      ]
    );

    await client.query('COMMIT');
    res.json({ status: 'synced', compra_id: compraId });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.post('/rpc/sync_pago_proveedor', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const m = req.body || {};
  const monto = Number(m.monto) || 0;
  if (!m.client_tx_id || !m.proveedor_id || monto <= 0) {
    res.status(400).json({ error: 'Pago a proveedor inválido.' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(m.client_tx_id)]);

    const { rows: provRows } = await client.query(
      'SELECT id, saldo_actual FROM proveedores WHERE id = $1::uuid FOR UPDATE',
      [m.proveedor_id]
    );
    if (provRows.length === 0) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Proveedor no encontrado.' });
      return;
    }

    const prevBal = Number(provRows[0].saldo_actual) || 0;
    const newBal = Number((prevBal - monto).toFixed(2));
    const { rows: ins } = await client.query(
      `INSERT INTO movimientos_proveedor (id, client_tx_id, proveedor_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, compra_id, sesion_caja_id, motivo, device_id, usuario_nombre, creado_en_cliente)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3::uuid, 'payment', $4, $5, $6, $7, $8::uuid, $9::uuid, $10, $11, $12, COALESCE($13::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        m.id || null,
        m.client_tx_id,
        m.proveedor_id,
        monto,
        prevBal,
        newBal,
        m.metodo_pago || 'efectivo',
        m.compra_id || null,
        m.sesion_caja_id || null,
        m.motivo || 'Pago a proveedor',
        m.device_id || '',
        m.usuario_nombre || 'Admin',
        m.creado_en_cliente || null,
      ]
    );

    if (ins.length > 0) {
      await client.query(
        'UPDATE proveedores SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
        [newBal, m.proveedor_id]
      );
      await client.query(
        `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre, synced_by)
         VALUES ($1, 'PAGO_PROVEEDOR', 'supplier', $2, $3::jsonb, $4, $5)
         ON CONFLICT (client_tx_id) DO NOTHING`,
        [`${m.client_tx_id}_audit`, m.proveedor_id, JSON.stringify({ monto, prevBal, newBal }), m.usuario_nombre || actor.nombre_completo || 'Admin', actor.email || actor.nombre_completo || actor.id]
      );
    }

    await client.query('COMMIT');
    res.json({ status: ins.length > 0 ? 'synced' : 'already_synced' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

router.get('/clientes', requireAuth, requireRoles('admin', 'encargado', 'cajero', 'auditor'), asyncHandler(async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM clientes ORDER BY nombre ASC');
  res.json(rows);
}));

router.get('/clientes/sync', requireAuth, requireRoles('admin', 'encargado', 'cajero', 'auditor'), asyncHandler(async (req, res) => {
  const syncParams = parseSyncParams(req.query as Record<string, unknown>);
  if (syncParams.error) {
    res.status(400).json({ error: syncParams.error });
    return;
  }
  const { updatedSince, limit, offset, afterTs, afterId } = syncParams;
  const { rows: timeRows } = await pool.query('SELECT now() AS server_time');
  const serverTime = timeRows[0].server_time;

  const effOffset = afterTs && afterId ? 0 : offset;
  const { rows } = updatedSince
    ? await pool.query(
        `SELECT * FROM clientes
         WHERE actualizado_en >= ($1::timestamptz - interval '5 seconds')
           AND ($2::timestamptz IS NULL OR (actualizado_en, id) > ($2::timestamptz, $3::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $4 OFFSET $5`,
        [updatedSince, afterTs, afterId, limit + 1, effOffset]
      )
    : await pool.query(
        `SELECT * FROM clientes
         WHERE ($1::timestamptz IS NULL OR (actualizado_en, id) > ($1::timestamptz, $2::uuid))
         ORDER BY actualizado_en ASC, id ASC
         LIMIT $3 OFFSET $4`,
        [afterTs, afterId, limit + 1, effOffset]
      );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
  res.json({
    server_time: serverTime,
    customers: pageRows,
    has_more: hasMore,
    next_offset: hasMore ? offset + limit : null,
    next_cursor: hasMore && lastRow ? { after_ts: lastRow.actualizado_en, after_id: lastRow.id } : null,
  });
}));

router.post('/clientes', requireAuth, requireRoles('admin', 'encargado'), asyncHandler(async (req, res) => {
  const c = req.body || {};
  if (!c.nombre || !String(c.nombre).trim()) {
    res.status(400).json({ error: 'El nombre del cliente es obligatorio.' });
    return;
  }
  const hasExpectedVersion =
    c.expected_version !== undefined &&
    c.expected_version !== null &&
    Number.isFinite(Number(c.expected_version));
  const expectedVersion = hasExpectedVersion ? Number(c.expected_version) : null;
  const diasVencimiento =
    c.dias_vencimiento !== undefined &&
    c.dias_vencimiento !== null &&
    Number.isFinite(Number(c.dias_vencimiento))
      ? Math.max(0, Math.round(Number(c.dias_vencimiento)))
      : 30;

  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN');
    if (c.id) {
      const { rows: curRows } = await client.query(
        'SELECT * FROM clientes WHERE id = $1::uuid FOR UPDATE',
        [c.id]
      );
      if (curRows.length > 0) {
        if (expectedVersion === null) {
          await client.query('ROLLBACK');
          res.status(400).json({
            error: 'Se requiere expected_version para actualizar un cliente existente.',
            code: 'EXPECTED_VERSION_REQUIRED',
            server_customer: curRows[0],
          });
          return;
        }
        const serverVersion = Number(curRows[0].version);
        if (expectedVersion !== serverVersion) {
          await client.query('ROLLBACK');
          res.status(409).json({
            error: 'Conflicto de versión: el cliente fue modificado desde otro terminal.',
            code: 'CUSTOMER_VERSION_CONFLICT',
            server_customer: curRows[0],
          });
          return;
        }
      }
    }

    // Nunca sobrescribir saldo_actual en actualizaciones generales de cliente
    const upsertRes = await client.query(
      `INSERT INTO clientes (id, nombre, dni_cuit, telefono, email, direccion, limite_credito, dias_vencimiento, notas, activo, version)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, true), 1)
       ON CONFLICT (id) DO UPDATE SET
         nombre = EXCLUDED.nombre,
         dni_cuit = EXCLUDED.dni_cuit,
         telefono = EXCLUDED.telefono,
         email = EXCLUDED.email,
         direccion = EXCLUDED.direccion,
         limite_credito = EXCLUDED.limite_credito,
         dias_vencimiento = EXCLUDED.dias_vencimiento,
         notas = EXCLUDED.notas,
         activo = EXCLUDED.activo,
         version = clientes.version + 1,
         actualizado_en = now()
       RETURNING *`,
      [
        c.id || null,
        String(c.nombre).trim(),
        c.dni_cuit || '',
        c.telefono || '',
        c.email || '',
        c.direccion || '',
        Math.max(0, Number(c.limite_credito) || 0),
        diasVencimiento,
        c.notas || '',
        c.activo ?? true,
      ]
    );
    rows = upsertRes.rows;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  res.json(rows[0]);
}));

router.post('/rpc/sync_pago_cuenta_corriente', requireAuth, requireRoles('admin', 'encargado', 'cajero'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const m = req.body || {};
  const monto = Number(m.monto) || 0;
  if (!m.client_tx_id || !m.cliente_id || monto <= 0) {
    res.status(400).json({ error: 'Pago de cuenta corriente inválido.' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(m.client_tx_id)]);

    const { rows: cliRows } = await client.query(
      'SELECT id, saldo_actual FROM clientes WHERE id = $1::uuid FOR UPDATE',
      [m.cliente_id]
    );
    if (cliRows.length === 0) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Cliente no encontrado.' });
      return;
    }

    const prevBal = Number(cliRows[0].saldo_actual) || 0;
    const newBal = Number((prevBal - monto).toFixed(2));
    const { rows: ins } = await client.query(
      `INSERT INTO movimientos_cuenta_corriente (id, client_tx_id, cliente_id, tipo, monto, saldo_anterior, saldo_nuevo, metodo_pago, sesion_caja_id, motivo, device_id, usuario_nombre, creado_en_cliente)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3::uuid, 'payment', $4, $5, $6, $7, $8::uuid, $9, $10, $11, COALESCE($12::timestamptz, now()))
       ON CONFLICT (client_tx_id) DO NOTHING
       RETURNING id`,
      [
        m.id || null,
        m.client_tx_id,
        m.cliente_id,
        monto,
        prevBal,
        newBal,
        m.metodo_pago || 'efectivo',
        m.sesion_caja_id || null,
        m.motivo || 'Pago de cuenta corriente',
        m.device_id || '',
        m.usuario_nombre || 'Cajero',
        m.creado_en_cliente || null,
      ]
    );

    if (ins.length > 0) {
      await client.query(
        'UPDATE clientes SET saldo_actual = $1, version = version + 1, actualizado_en = now() WHERE id = $2::uuid',
        [newBal, m.cliente_id]
      );
      await client.query(
        `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre, synced_by)
         VALUES ($1, 'PAGO_CUENTA_CORRIENTE', 'customer', $2, $3::jsonb, $4, $5)
         ON CONFLICT (client_tx_id) DO NOTHING`,
        [
          `${m.client_tx_id}_audit`,
          m.cliente_id,
          JSON.stringify({ monto, prevBal, newBal, metodo_pago: m.metodo_pago || 'efectivo', sesion_caja_id: m.sesion_caja_id || null }),
          m.usuario_nombre || actor.nombre_completo || 'Cajero',
          actor.email || actor.nombre_completo || actor.id,
        ]
      );
    }

    await client.query('COMMIT');
    res.json({ status: ins.length > 0 ? 'synced' : 'already_synced' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  } finally {
    client.release();
  }
}));

// 11. FASE 6: INFORMES CONSOLIDADOS Y AUDITORÍA MULTI-TERMINAL
router.get('/reportes/consolidado', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (req, res) => {
  const user = (req as Request & { user: AuthUser }).user;
  const perms = ROLE_MATRIX[user.rol];
  const canSeeCost = Boolean(perms?.canReadCostPrice);

  const desdeParsed = parseArgentinaDateBoundary(req.query.desde, false);
  if (desdeParsed.error) {
    res.status(400).json({ error: `Parámetro desde inválido: ${desdeParsed.error}` });
    return;
  }
  const hastaParsed = parseArgentinaDateBoundary(req.query.hasta, true);
  if (hastaParsed.error) {
    res.status(400).json({ error: `Parámetro hasta inválido: ${hastaParsed.error}` });
    return;
  }
  const desde = desdeParsed.value;
  const hasta = hastaParsed.value;
  if (desde && hasta && new Date(desde).getTime() > new Date(hasta).getTime()) {
    res.status(400).json({ error: 'El rango de fechas es inválido: desde no puede ser posterior a hasta.' });
    return;
  }

  const pageParams = parseReportPaginationParams(req.query as Record<string, unknown>);
  if (pageParams.error) {
    res.status(400).json({ error: pageParams.error });
    return;
  }
  const { limit, offset, entidad, cursorTs, cursorId } = pageParams;
  const effectiveOffset = cursorTs ? 0 : offset;
  const shouldFetch = (key: ConsolidatedReportEntity) => !entidad || entidad === key;
  const emptyRes = { rows: [] as Record<string, unknown>[] };

  const [ventasRes, devRes, comprasRes, cajaRes, cajaMovRes, invRes, movProvRes, movCliRes] = await Promise.all([
    shouldFetch('ventas')
      ? pool.query(
          `SELECT v.*,
                  to_char(v.creado_en_cliente AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts,
                  COALESCE((SELECT json_agg(vi) FROM venta_items vi WHERE vi.venta_id = v.id), '[]'::json) AS items,
                  COALESCE((SELECT json_agg(vp) FROM venta_pagos vp WHERE vp.venta_id = v.id), '[]'::json) AS pagos
           FROM ventas v
           WHERE ($1::timestamptz IS NULL OR v.creado_en_cliente >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR v.creado_en_cliente <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR v.creado_en_cliente < $5::timestamptz OR (v.creado_en_cliente = $5::timestamptz AND v.id > $6::uuid))
           ORDER BY v.creado_en_cliente DESC, v.id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('devoluciones')
      ? pool.query(
          `SELECT d.*,
                  to_char(d.creado_en_cliente AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts,
                  COALESCE((SELECT json_agg(di) FROM devolucion_items di WHERE di.devolucion_id = d.id), '[]'::json) AS items
           FROM devoluciones_venta d
           WHERE ($1::timestamptz IS NULL OR d.creado_en_cliente >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR d.creado_en_cliente <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR d.creado_en_cliente < $5::timestamptz OR (d.creado_en_cliente = $5::timestamptz AND d.id > $6::uuid))
           ORDER BY d.creado_en_cliente DESC, d.id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('compras') && canSeeCost
      ? pool.query(
          `SELECT c.*,
                  to_char(c.creado_en_cliente AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts,
                  COALESCE((SELECT json_agg(ci) FROM compra_items ci WHERE ci.compra_id = c.id), '[]'::json) AS items
           FROM compras c
           WHERE ($1::timestamptz IS NULL OR c.creado_en_cliente >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR c.creado_en_cliente <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR c.creado_en_cliente < $5::timestamptz OR (c.creado_en_cliente = $5::timestamptz AND c.id > $6::uuid))
           ORDER BY c.creado_en_cliente DESC, c.id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('sesiones_caja')
      ? pool.query(
          `SELECT *,
                  to_char(abierta_en AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts
           FROM sesiones_caja
           WHERE ($1::timestamptz IS NULL OR abierta_en >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR abierta_en <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR abierta_en < $5::timestamptz OR (abierta_en = $5::timestamptz AND id > $6::uuid))
           ORDER BY abierta_en DESC, id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('movimientos_caja')
      ? pool.query(
          `SELECT *,
                  to_char(creado_en AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts
           FROM auditoria
           WHERE entidad = 'cash_movement'
             AND ($1::timestamptz IS NULL OR creado_en >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR creado_en <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR creado_en < $5::timestamptz OR (creado_en = $5::timestamptz AND id > $6::uuid))
           ORDER BY creado_en DESC, id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('movimientos_inventario')
      ? pool.query(
          `SELECT m.*,
                  to_char(m.creado_en AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts,
                  p.nombre AS producto_nombre
           FROM movimientos_inventario m
           LEFT JOIN productos p ON p.id = m.producto_id
           WHERE ($1::timestamptz IS NULL OR m.creado_en >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR m.creado_en <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR m.creado_en < $5::timestamptz OR (m.creado_en = $5::timestamptz AND m.id > $6::uuid))
           ORDER BY m.creado_en DESC, m.id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('movimientos_proveedor') && canSeeCost
      ? pool.query(
          `SELECT *,
                  to_char(creado_en_cliente AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts
           FROM movimientos_proveedor
           WHERE ($1::timestamptz IS NULL OR creado_en_cliente >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR creado_en_cliente <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR creado_en_cliente < $5::timestamptz OR (creado_en_cliente = $5::timestamptz AND id > $6::uuid))
           ORDER BY creado_en_cliente DESC, id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
    shouldFetch('movimientos_cuenta_corriente')
      ? pool.query(
          `SELECT *,
                  to_char(creado_en_cliente AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS _cursor_ts
           FROM movimientos_cuenta_corriente
           WHERE ($1::timestamptz IS NULL OR creado_en_cliente >= $1::timestamptz)
             AND ($2::timestamptz IS NULL OR creado_en_cliente <= $2::timestamptz)
             AND ($5::timestamptz IS NULL OR creado_en_cliente < $5::timestamptz OR (creado_en_cliente = $5::timestamptz AND id > $6::uuid))
           ORDER BY creado_en_cliente DESC, id ASC
           LIMIT $3 OFFSET $4`,
          [desde, hasta, limit + 1, effectiveOffset, cursorTs, cursorId]
        )
      : Promise.resolve(emptyRes),
  ]);

  const slicePage = (rows: Record<string, unknown>[], tsField: string) => {
    const hasMore = rows.length > limit;
    const rawPage = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = rawPage.length > 0 ? rawPage[rawPage.length - 1] : null;
    const rawTs = lastRow
      ? (typeof lastRow._cursor_ts === 'string' && lastRow._cursor_ts
          ? lastRow._cursor_ts
          : lastRow[tsField] instanceof Date
            ? (lastRow[tsField] as Date).toISOString()
            : lastRow[tsField] ? String(lastRow[tsField]) : '')
      : '';
    const nextCursor = hasMore && lastRow && rawTs && lastRow.id
      ? { cursor_ts: rawTs, cursor_id: String(lastRow.id) }
      : null;
    const page = rawPage.map(({ _cursor_ts: _ignored, ...rest }) => rest);
    return { hasMore, page, nextCursor };
  };

  const vPage = slicePage(ventasRes.rows, 'creado_en_cliente');
  const dPage = slicePage(devRes.rows, 'creado_en_cliente');
  const cPage = slicePage(comprasRes.rows, 'creado_en_cliente');
  const sPage = slicePage(cajaRes.rows, 'abierta_en');
  const cmPage = slicePage(cajaMovRes.rows, 'creado_en');
  const iPage = slicePage(invRes.rows, 'creado_en');
  const mpPage = slicePage(movProvRes.rows, 'creado_en_cliente');
  const mcPage = slicePage(movCliRes.rows, 'creado_en_cliente');

  const ventas = canSeeCost
    ? vPage.page
    : vPage.page.map((v) => ({
        ...v,
        costo_total: null,
        items: Array.isArray(v.items)
          ? v.items.map((it: Record<string, unknown>) => ({ ...it, costo_unitario: null }))
          : [],
      }));

  const hasMoreMap: Record<ConsolidatedReportEntity, boolean> = {
    ventas: vPage.hasMore,
    devoluciones: dPage.hasMore,
    compras: cPage.hasMore,
    sesiones_caja: sPage.hasMore,
    movimientos_caja: cmPage.hasMore,
    movimientos_inventario: iPage.hasMore,
    movimientos_proveedor: mpPage.hasMore,
    movimientos_cuenta_corriente: mcPage.hasMore,
  };

  const nextCursorMap: Record<ConsolidatedReportEntity, { cursor_ts: string; cursor_id: string } | null> = {
    ventas: vPage.nextCursor,
    devoluciones: dPage.nextCursor,
    compras: cPage.nextCursor,
    sesiones_caja: sPage.nextCursor,
    movimientos_caja: cmPage.nextCursor,
    movimientos_inventario: iPage.nextCursor,
    movimientos_proveedor: mpPage.nextCursor,
    movimientos_cuenta_corriente: mcPage.nextCursor,
  };

  res.json({
    ventas,
    devoluciones: dPage.page,
    compras: canSeeCost ? cPage.page : [],
    sesiones_caja: sPage.page,
    movimientos_caja: cmPage.page,
    movimientos_inventario: iPage.page,
    movimientos_proveedor: canSeeCost ? mpPage.page : [],
    movimientos_cuenta_corriente: mcPage.page,
    pagination: {
      limit,
      offset: effectiveOffset,
      entidad,
      has_more: hasMoreMap,
      any_has_more: Object.values(hasMoreMap).some(Boolean),
      next_cursor: nextCursorMap,
    },
  });
}));

router.get('/auditoria', requireAuth, requireRoles('admin', 'encargado', 'auditor'), asyncHandler(async (req, res) => {
  const desdeParsed = parseArgentinaDateBoundary(req.query.desde, false);
  if (desdeParsed.error) {
    res.status(400).json({ error: `Parámetro desde inválido: ${desdeParsed.error}` });
    return;
  }
  const hastaParsed = parseArgentinaDateBoundary(req.query.hasta, true);
  if (hastaParsed.error) {
    res.status(400).json({ error: `Parámetro hasta inválido: ${hastaParsed.error}` });
    return;
  }
  const desde = desdeParsed.value;
  const hasta = hastaParsed.value;
  if (desde && hasta && new Date(desde).getTime() > new Date(hasta).getTime()) {
    res.status(400).json({ error: 'El rango de fechas es inválido: desde no puede ser posterior a hasta.' });
    return;
  }
  const usuario = typeof req.query.usuario === 'string' && req.query.usuario.trim() ? req.query.usuario.trim() : null;
  const deviceId = typeof req.query.device_id === 'string' && req.query.device_id.trim() ? req.query.device_id.trim() : null;
  const entidad = typeof req.query.entidad === 'string' && req.query.entidad.trim() ? req.query.entidad.trim() : null;
  const accion = typeof req.query.accion === 'string' && req.query.accion.trim() ? req.query.accion.trim() : null;

  const { rows } = await pool.query(
    `SELECT * FROM auditoria
     WHERE ($1::timestamptz IS NULL OR creado_en >= $1::timestamptz)
       AND ($2::timestamptz IS NULL OR creado_en <= $2::timestamptz)
       AND ($3::text IS NULL OR usuario_nombre = $3 OR synced_by = $3)
       AND ($4::text IS NULL OR device_id = $4)
       AND ($5::text IS NULL OR entidad = $5)
       AND ($6::text IS NULL OR accion ILIKE '%' || $6 || '%')
     ORDER BY creado_en DESC
     LIMIT 500`,
    [desde, hasta, usuario, deviceId, entidad, accion]
  );
  res.json(rows);
}));

router.post('/admin/maintenance/cleanup-tokens', requireAuth, requireRoles('admin'), asyncHandler(async (req, res) => {
  const actor = (req as Request & { user: AuthUser }).user;
  const graceMinutes = typeof req.body?.grace_minutes === 'number' ? req.body.grace_minutes : undefined;
  const batchSize = typeof req.body?.batch_size === 'number' ? req.body.batch_size : undefined;
  const result = await cleanupExpiredRevokedTokens({ graceMinutes, batchSize });

  await pool.query(
    `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, device_id, usuario_nombre, synced_by)
     VALUES ($1, 'LIMPIEZA_TOKENS_REVOCADOS', 'sistema', 'revoked_tokens', $2::jsonb, 'server', $3, $3)`,
    [
      crypto.randomUUID(),
      JSON.stringify({
        deleted_count: result.deletedCount,
        grace_minutes: result.graceMinutes,
        batch_size: result.batchSize,
        skipped_because_in_flight: Boolean(result.skippedBecauseInFlight),
      }),
      actor.nombre_completo,
    ]
  );

  res.json({
    ok: true,
    deleted_count: result.deletedCount,
    grace_minutes: result.graceMinutes,
    batch_size: result.batchSize,
    skipped_because_in_flight: Boolean(result.skippedBecauseInFlight),
  });
}));
