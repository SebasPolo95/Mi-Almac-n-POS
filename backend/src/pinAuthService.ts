import { AuthUser, PosRole } from './auth.js';
import { ADMIN_VALID_ROLES, validatePinFormat } from './adminService.js';

export const DEFAULT_MAX_PIN_ATTEMPTS = 5;
export const DEFAULT_PIN_LOCK_WINDOW_MS = 5 * 60 * 1000;
export const PIN_UNIQUENESS_ADVISORY_LOCK_KEY = 918273645;

export interface PinAuthUserRow {
  id: string;
  nombre_completo: string;
  email: string;
  rol: string;
  pin_hash: string | null;
  failed_pin_attempts: number | null;
  pin_locked_until: string | Date | null;
  token_version: number | null;
  activo: boolean;
}

export interface PinAuthDeps {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  verifySecret: (plain: string, stored: string | null) => Promise<boolean>;
  now?: () => number;
  maxAttempts?: number;
  lockWindowMs?: number;
}

export interface PinQueryClient {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

export interface PinPoolClient extends PinQueryClient {
  release: () => void;
}

export interface PinAuthResult {
  ok: boolean;
  status: number;
  error?: string;
  user?: AuthUser;
  lockedNow?: boolean;
}

export async function isPinInUseByAnotherUser(
  deps: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
    verifySecret: (plain: string, stored: string | null) => Promise<boolean>;
  },
  plainPin: string,
  excludeUserId?: string
): Promise<boolean> {
  const cleanPin = String(plainPin ?? '').trim();
  if (!cleanPin) return false;

  const { rows } = excludeUserId
    ? await deps.query(
        'SELECT id, pin_hash FROM perfiles_usuario WHERE pin_hash IS NOT NULL AND id <> $1',
        [excludeUserId]
      )
    : await deps.query(
        'SELECT id, pin_hash FROM perfiles_usuario WHERE pin_hash IS NOT NULL'
      );

  for (const row of rows) {
    const storedHash = typeof row.pin_hash === 'string' ? row.pin_hash : null;
    if (!storedHash) continue;
    if (await deps.verifySecret(cleanPin, storedHash)) {
      return true;
    }
  }
  return false;
}

export async function withPinUniquenessTransaction<T>(
  connect: () => Promise<PinPoolClient>,
  fn: (client: PinQueryClient) => Promise<T>
): Promise<T> {
  const client = await connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [PIN_UNIQUENESS_ADVISORY_LOCK_KEY]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function authenticateUserByPin(
  deps: PinAuthDeps,
  payload: { pin?: unknown; email?: unknown; user_id?: unknown }
): Promise<PinAuthResult> {
  const pinCheck = validatePinFormat(payload.pin);
  if (!pinCheck.valid) {
    return {
      ok: false,
      status: 400,
      error: pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.',
    };
  }

  const cleanEmail =
    typeof payload.email === 'string' && payload.email.trim()
      ? payload.email.trim().toLowerCase()
      : '';
  const cleanUserId =
    typeof payload.user_id === 'string' && payload.user_id.trim()
      ? payload.user_id.trim()
      : '';

  if (!cleanEmail && !cleanUserId) {
    return {
      ok: false,
      status: 400,
      error: 'Debés indicar el email o identificador del operador para ingresar con PIN.',
    };
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_PIN_ATTEMPTS;
  const lockWindowMs = deps.lockWindowMs ?? DEFAULT_PIN_LOCK_WINDOW_MS;

  const { rows } = cleanUserId
    ? await deps.query(
        'SELECT id, nombre_completo, email, rol, pin_hash, failed_pin_attempts, pin_locked_until, token_version, activo FROM perfiles_usuario WHERE id = $1 AND activo = true',
        [cleanUserId]
      )
    : await deps.query(
        'SELECT id, nombre_completo, email, rol, pin_hash, failed_pin_attempts, pin_locked_until, token_version, activo FROM perfiles_usuario WHERE email = $1 AND activo = true',
        [cleanEmail]
      );

  const raw = rows[0];
  const user =
    raw && typeof raw.id === 'string'
      ? {
          id: raw.id,
          nombre_completo: typeof raw.nombre_completo === 'string' ? raw.nombre_completo : '',
          email: typeof raw.email === 'string' ? raw.email : '',
          rol: typeof raw.rol === 'string' ? raw.rol : 'cajero',
          pin_hash: typeof raw.pin_hash === 'string' ? raw.pin_hash : null,
          failed_pin_attempts:
            raw.failed_pin_attempts !== null && raw.failed_pin_attempts !== undefined
              ? Number(raw.failed_pin_attempts)
              : null,
          pin_locked_until:
            raw.pin_locked_until instanceof Date || typeof raw.pin_locked_until === 'string'
              ? raw.pin_locked_until
              : null,
          token_version:
            raw.token_version !== null && raw.token_version !== undefined
              ? Number(raw.token_version)
              : null,
          activo: Boolean(raw.activo),
        }
      : undefined;
  if (!user || !user.pin_hash) {
    return {
      ok: false,
      status: 401,
      error: 'PIN incorrecto o usuario sin PIN configurado.',
    };
  }

  if (user.pin_locked_until) {
    const lockUntilMs = new Date(user.pin_locked_until).getTime();
    if (Number.isFinite(lockUntilMs) && lockUntilMs > nowMs) {
      const mins = Math.max(1, Math.ceil((lockUntilMs - nowMs) / 60000));
      return {
        ok: false,
        status: 423,
        error: `Usuario bloqueado temporalmente por intentos fallidos. Intentá nuevamente en ${mins} minuto(s).`,
      };
    }
  }

  const isMatch = await deps.verifySecret(pinCheck.clean, user.pin_hash);
  if (!isMatch) {
    const previousAttempts =
      user.pin_locked_until && new Date(user.pin_locked_until).getTime() <= nowMs
        ? 0
        : Number(user.failed_pin_attempts || 0);
    const nextAttempts = previousAttempts + 1;
    const lockedNow = nextAttempts >= maxAttempts;
    const lockUntilIso = lockedNow ? new Date(nowMs + lockWindowMs).toISOString() : null;

    await deps.query(
      'UPDATE perfiles_usuario SET failed_pin_attempts = $1, pin_locked_until = $2, actualizado_en = now() WHERE id = $3',
      [nextAttempts, lockUntilIso, user.id]
    );

    if (lockedNow) {
      await deps
        .query(
          `INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
           VALUES ($1, 'PIN_BLOQUEADO', 'perfiles_usuario', $2, $3::jsonb, $4)
           ON CONFLICT (client_tx_id) DO NOTHING`,
          [
            `pin_lock_${user.id}_${nowMs}`,
            user.id,
            JSON.stringify({ email: user.email, failed_attempts: nextAttempts }),
            user.email || user.nombre_completo,
          ]
        )
        .catch(() => {});

      const mins = Math.max(1, Math.ceil(lockWindowMs / 60000));
      return {
        ok: false,
        status: 423,
        lockedNow: true,
        error: `Demasiados intentos fallidos. Usuario bloqueado por ${mins} minuto(s).`,
      };
    }

    return {
      ok: false,
      status: 401,
      error: `PIN incorrecto. Te quedan ${maxAttempts - nextAttempts} intento(s).`,
    };
  }

  await deps.query(
    'UPDATE perfiles_usuario SET failed_pin_attempts = 0, pin_locked_until = NULL WHERE id = $1',
    [user.id]
  );

  const safeRole: PosRole = ADMIN_VALID_ROLES.includes(user.rol as PosRole)
    ? (user.rol as PosRole)
    : 'cajero';

  return {
    ok: true,
    status: 200,
    user: {
      id: user.id,
      nombre_completo: user.nombre_completo,
      email: user.email,
      rol: safeRole,
      token_version: Number(user.token_version || 1),
    },
  };
}
