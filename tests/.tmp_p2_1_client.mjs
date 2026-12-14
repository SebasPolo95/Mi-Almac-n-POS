
const BACKEND_URL = 'http://localhost:4000';
const TOKEN_KEY = 'mi_almacen_backend_jwt';

export const isSelfHostedBackendConfigured = Boolean(BACKEND_URL);

export function getBackendToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function clearBackendToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export const DEFAULT_API_TIMEOUT_MS =
  15000;



export class BackendHttpError extends Error {
    constructor(status, message, data, options) {
    super(message);
    this.status = status;
    this.data = data;
    this.retryAfterMs = options?.retryAfterMs ?? null;
    this.isTimeout = options?.isTimeout ?? false;
  }
}

let refreshTokenInFlight = null;

export async function backendRefreshSessionToken() {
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
      const data = await res.json().catch(() => ({}));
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

export async function apiFetch(path, options = {}, hasRetriedAuth = false) {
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

  let res;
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
      return apiFetch(path, options, true);
    }
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfterHeader = typeof res.headers?.get === 'function' ? res.headers.get('Retry-After') : null;
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    throw new BackendHttpError(res.status, data.error || `Error ${res.status}`, data, {
      retryAfterMs,
    });
  }
  return data;
}

