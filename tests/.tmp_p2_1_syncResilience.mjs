



export const DEFAULT_SYNC_BASE_DELAY_MS = 5000;
export const DEFAULT_SYNC_MAX_DELAY_MS = 300000; // 5 minutos

/**
 * Parsea el header HTTP Retry-After (segundos enteros o fecha HTTP) a milisegundos.
 */
export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return null;
}

/**
 * Valida que server_time recibido del backend sea una fecha ISO válida antes de actualizar el cursor.
 */
export function isValidServerTime(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) && ts > 0;
}

/**
 * Clasifica un error de sincronización entre:
 * - auth (401): requiere renovación de sesión / reautenticación
 * - conflict (409): conflicto de negocio o versión
 * - permanent (400, 403, 404, 422): error de validación o permisos que no se resuelve reintentando
 * - temporary (red, timeout/408, 429, 5xx): error transitorio reintentable con backoff
 */
export function classifySyncError(err) {
  const anyErr = err;

  const status = typeof anyErr?.status === 'number' ? anyErr.status : undefined;
  const retryAfterMs = typeof anyErr?.retryAfterMs === 'number' ? anyErr.retryAfterMs : null;
  const message =
    err instanceof Error
      ? err.message
      : typeof anyErr?.message === 'string' && anyErr.message.trim()
      ? anyErr.message
      : 'Error de red o servidor';

  if (status === 401) {
    return { kind: 'auth', status: 401, message };
  }

  if (status === 409) {
    return { kind: 'conflict', status: 409, message };
  }

  if (status === 400 || status === 403 || status === 404 || status === 422) {
    return { kind: 'permanent', status, message };
  }

  if (status === 408 || status === 429 || (status !== undefined && status >= 500 && status <= 599)) {
    return { kind: 'temporary', status, retryAfterMs, message };
  }

  if (anyErr?.isTimeout === true || anyErr?.name === 'AbortError' || anyErr?.name === 'TimeoutError') {
    return { kind: 'temporary', status: 408, message };
  }

  // Por seguridad ante errores de red o desconocidos: tratar como temporal para nunca descartar ni bloquear permanente
  return { kind: 'temporary', status, retryAfterMs, message };
}

/**
 * Calcula el próximo timestamp de reintento usando backoff exponencial acotado
 * y respetando Retry-After cuando el servidor lo envía.
 */
export function computeNextRetryAt(attempts, options) {
  const nowMs = options?.nowMs ?? Date.now();
  const baseDelayMs = options?.baseDelayMs ?? DEFAULT_SYNC_BASE_DELAY_MS;
  const maxDelayMs = options?.maxDelayMs ?? DEFAULT_SYNC_MAX_DELAY_MS;

  const expFactor = Math.pow(2, Math.max(0, attempts - 1));
  const expDelay = Math.min(maxDelayMs, Math.round(baseDelayMs * expFactor));

  const retryAfter =
    typeof options?.retryAfterMs === 'number' && Number.isFinite(options.retryAfterMs) && options.retryAfterMs > 0
      ? Math.min(maxDelayMs, Math.round(options.retryAfterMs))
      : 0;

  const finalDelay = Math.max(expDelay, retryAfter);
  return new Date(nowMs + finalDelay).toISOString();
}

/**
 * Determina si una operación en sync_queue está lista para procesarse en este ciclo.
 */
export function isQueueItemRetryReady(item, nowMs = Date.now()) {
  const status = item.status;
  if (status === 'conflict' || status === 'synced') return false;
  if (item.error_kind === 'permanent') return false;

  const eligibleStatus =
    status === 'pending' ||
    status === 'failed' ||
    status === 'error' ||
    status === 'processing' ||
    status === 'syncing';
  if (!eligibleStatus) return false;

  if (item.next_retry_at) {
    const nextTs = Date.parse(item.next_retry_at);
    if (Number.isFinite(nextTs) && nowMs < nextTs) {
      return false;
    }
  }

  return true;
}
