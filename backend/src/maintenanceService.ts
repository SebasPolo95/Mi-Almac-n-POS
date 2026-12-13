import { pool } from './db.js';
import { sanitizeErrorMessage } from './backupService.js';

export const REVOKED_TOKENS_GRACE_MINUTES = 60;
export const DEFAULT_CLEANUP_BATCH_SIZE = 5000;
export const DEFAULT_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const INITIAL_CLEANUP_DELAY_MS = 15_000;

let cleanupInFlight = false;

export interface TokenCleanupOptions {
  graceMinutes?: number;
  batchSize?: number;
}

export interface TokenCleanupResult {
  deletedCount: number;
  graceMinutes: number;
  batchSize: number;
  skippedBecauseInFlight?: boolean;
}

/**
 * Elimina únicamente tokens revocados ya expirados hace más de `graceMinutes` minutos
 * (por defecto 60 min). Nunca elimina tokens vigentes ni tablas históricas/contables
 * (`auditoria`, `ventas`, `compras`, `sesiones_caja`, `movimientos_*`).
 */
export async function cleanupExpiredRevokedTokens(
  options: TokenCleanupOptions = {}
): Promise<TokenCleanupResult> {
  const graceMinutes = Math.max(5, Math.floor(options.graceMinutes ?? REVOKED_TOKENS_GRACE_MINUTES));
  const batchSize = Math.min(20_000, Math.max(1, Math.floor(options.batchSize ?? DEFAULT_CLEANUP_BATCH_SIZE)));

  if (cleanupInFlight) {
    return {
      deletedCount: 0,
      graceMinutes,
      batchSize,
      skippedBecauseInFlight: true,
    };
  }

  cleanupInFlight = true;
  try {
    const result = await pool.query(
      `DELETE FROM revoked_tokens
       WHERE jti IN (
         SELECT jti
         FROM revoked_tokens
         WHERE expires_at < now() - make_interval(mins => $1)
         ORDER BY expires_at ASC
         LIMIT $2
       )`,
      [graceMinutes, batchSize]
    );
    return {
      deletedCount: result.rowCount ?? 0,
      graceMinutes,
      batchSize,
    };
  } finally {
    cleanupInFlight = false;
  }
}

export function startBackendMaintenanceScheduler(
  intervalMs: number = DEFAULT_CLEANUP_INTERVAL_MS
): () => void {
  const safeInterval = Math.max(60_000, Math.floor(intervalMs));

  const runSafely = async () => {
    try {
      const res = await cleanupExpiredRevokedTokens();
      if (res.deletedCount > 0) {
        console.log(
          `[maintenance] Limpieza segura de revoked_tokens: ${res.deletedCount} registros expirados eliminados (gracia ${res.graceMinutes} min).`
        );
      }
    } catch (err) {
      console.warn('[maintenance] Error en limpieza periódica de tokens:', sanitizeErrorMessage(err));
    }
  };

  const initialTimer = setTimeout(() => {
    void runSafely();
  }, INITIAL_CLEANUP_DELAY_MS);
  if (typeof initialTimer.unref === 'function') {
    initialTimer.unref();
  }

  const periodicTimer = setInterval(() => {
    void runSafely();
  }, safeInterval);
  if (typeof periodicTimer.unref === 'function') {
    periodicTimer.unref();
  }

  return () => {
    clearTimeout(initialTimer);
    clearInterval(periodicTimer);
  };
}
