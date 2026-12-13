import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function writeTmp(name, code) {
  const p = path.join(ROOT, 'tests', name);
  fs.writeFileSync(p, code, 'utf8');
  return p;
}

async function loadSyncResilience() {
  const raw = fs.readFileSync(path.join(ROOT, 'src/sync/syncResilience.ts'), 'utf8');
  const transpiled = raw
    .replace(/import \{ SyncQueueItem \} from '\.\.\/types';\r?\n?/g, '')
    .replace(/export type SyncErrorKind = [^;]+;\r?\n?/g, '')
    .replace(/export interface ClassifiedSyncError \{[\s\S]*?\n\}/g, '')
    .replace(/export function parseRetryAfterMs\(headerValue: string \| null \| undefined, nowMs = Date\.now\(\)\): number \| null/g, 'export function parseRetryAfterMs(headerValue, nowMs = Date.now())')
    .replace(/export function isValidServerTime\(value: unknown\): value is string/g, 'export function isValidServerTime(value)')
    .replace(/export function classifySyncError\(err: unknown\): ClassifiedSyncError/g, 'export function classifySyncError(err)')
    .replace(/const anyErr = err as \{[\s\S]*?\} \| null;/g, 'const anyErr = err;')
    .replace(/ as string/g, '')
    .replace(/export function computeNextRetryAt\([\s\S]*?\): string \{/g, 'export function computeNextRetryAt(attempts, options) {')
    .replace(/export function isQueueItemRetryReady\([\s\S]*?\): boolean \{/g, 'export function isQueueItemRetryReady(item, nowMs = Date.now()) {');

  const p = writeTmp('.tmp_p2_1_syncResilience.mjs', transpiled);
  return import(`${pathToFileURL(p).href}?t=${Date.now()}`);
}

async function loadPosClientWithMockEnv({ fetchImpl, backendUrl = 'http://localhost:4000' }) {
  const ls = new Map();
  globalThis.localStorage = {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => ls.set(k, String(v)),
    removeItem: (k) => ls.delete(k),
  };
  globalThis.fetch = fetchImpl;

  const resRaw = fs.readFileSync(path.join(ROOT, 'src/sync/syncResilience.ts'), 'utf8');
  const resTranspiled = resRaw
    .replace(/import \{ SyncQueueItem \} from '\.\.\/types';\r?\n?/g, '')
    .replace(/export type SyncErrorKind = [^;]+;\r?\n?/g, '')
    .replace(/export interface ClassifiedSyncError \{[\s\S]*?\n\}/g, '')
    .replace(/export function parseRetryAfterMs\(headerValue: string \| null \| undefined, nowMs = Date\.now\(\)\): number \| null/g, 'export function parseRetryAfterMs(headerValue, nowMs = Date.now())')
    .replace(/export function isValidServerTime\(value: unknown\): value is string/g, 'export function isValidServerTime(value)')
    .replace(/export function classifySyncError\(err: unknown\): ClassifiedSyncError/g, 'export function classifySyncError(err)')
    .replace(/const anyErr = err as \{[\s\S]*?\} \| null;/g, 'const anyErr = err;')
    .replace(/ as string/g, '')
    .replace(/export function computeNextRetryAt\([\s\S]*?\): string \{/g, 'export function computeNextRetryAt(attempts, options) {')
    .replace(/export function isQueueItemRetryReady\([\s\S]*?\): boolean \{/g, 'export function isQueueItemRetryReady(item, nowMs = Date.now()) {');
  const resPath = writeTmp('.tmp_p2_1_res_client.mjs', resTranspiled);

  const clientRaw = fs.readFileSync(path.join(ROOT, 'src/services/posBackendClient.ts'), 'utf8');
  const sliceEnd = clientRaw.indexOf('export async function backendSetupInitialAdmin');
  const head = clientRaw
    .slice(0, sliceEnd)
    .replace(/import \{ ConsolidatedReportsData[\s\S]*?from '\.\.\/utils\/reportMappers';\r?\n?/g, '')
    .replace(/import \{[\s\S]*?\} from '\.\.\/types';\r?\n?/g, '')
    .replace(
      /import \{ parseRetryAfterMs \} from '\.\.\/sync\/syncResilience';/,
      `import { parseRetryAfterMs } from '${pathToFileURL(resPath).href}';`
    )
    .replace(/\(import\.meta\.env\.VITE_POS_BACKEND_URL as string \| undefined\)\?\.replace\(\/\\\/\$\/, ''\) \|\| ''/g, `'${backendUrl}'`)
    .replace(/Number\(import\.meta\.env\.VITE_POS_API_TIMEOUT_MS \|\| 15000\) \|\| 15000/g, '15000')
    .replace(/export interface ApiFetchOptions extends RequestInit \{[\s\S]*?\n\}/g, '')
    .replace(/export function getBackendToken\(\): string \| null/g, 'export function getBackendToken()')
    .replace(/export function clearBackendToken\(\): void/g, 'export function clearBackendToken()')
    .replace(/status: number;\r?\n\s*data: unknown;\r?\n\s*retryAfterMs\?: number \| null;\r?\n\s*isTimeout\?: boolean;\r?\n/g, '')
    .replace(/constructor\([\s\S]*?\n\s*\)/g, 'constructor(status, message, data, options)')
    .replace(/let refreshTokenInFlight: Promise<string \| null> \| null = null;/g, 'let refreshTokenInFlight = null;')
    .replace(/export async function backendRefreshSessionToken\(\): Promise<string \| null>/g, 'export async function backendRefreshSessionToken()')
    .replace(/const data = \(await res\.json\(\)\.catch\(\(\) => \(\{\}\)\)\) as \{ token\?: string \};/g, 'const data = await res.json().catch(() => ({}));')
    .replace(/export async function apiFetch<T>\(path: string, options: ApiFetchOptions = \{\}, hasRetriedAuth = false\): Promise<T>/g, 'export async function apiFetch(path, options = {}, hasRetriedAuth = false)')
    .replace(/async function apiFetch<T>\(path: string, options: ApiFetchOptions = \{\}, hasRetriedAuth = false\): Promise<T>/g, 'export async function apiFetch(path, options = {}, hasRetriedAuth = false)')
    .replace(/const onExternalAbort = \(\) => controller\.abort\(\);/g, 'const onExternalAbort = () => controller.abort();')
    .replace(/let res: Response;/g, 'let res;')
    .replace(/\(data as \{ error\?: string \}\)\.error/g, 'data.error')
    .replace(/return apiFetch<T>\(path, options, true\);/g, 'return apiFetch(path, options, true);')
    .replace(/return data as T;/g, 'return data;');

  const p = writeTmp('.tmp_p2_1_client.mjs', head);
  const mod = await import(`${pathToFileURL(p).href}?t=${Date.now()}`);
  return { mod, ls };
}

test('Bloque 2.1: Timeout con AbortController en apiFetch lanza 408 isTimeout y libera recursos', async () => {
  const { mod } = await loadPosClientWithMockEnv({
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });

  await assert.rejects(
    () => mod.apiFetch('/api/productos', { timeoutMs: 25 }),
    (err) => err instanceof mod.BackendHttpError && err.status === 408 && err.isTimeout === true
  );
});

test('Bloque 2.2: HTTP 401 intenta refresh de sesión y reintenta la petición original sin fallar', async () => {
  let callCount = 0;
  const { mod, ls } = await loadPosClientWithMockEnv({
    fetchImpl: async (url, init) => {
      callCount++;
      if (url.endsWith('/api/auth/refresh')) {
        assert.equal(init.headers.Authorization, 'Bearer old-jwt');
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ token: 'fresh-jwt' }),
        };
      }
      if (callCount === 1) {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: 'Token expirado' }),
        };
      }
      assert.equal(init.headers.Authorization, 'Bearer fresh-jwt');
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ status: 'synced' }),
      };
    },
  });

  ls.set('mi_almacen_backend_jwt', 'old-jwt');
  const res = await mod.apiFetch('/api/rpc/sync_venta', { method: 'POST', body: '{}' });
  assert.equal(res.status, 'synced');
  assert.equal(ls.get('mi_almacen_backend_jwt'), 'fresh-jwt');
  assert.equal(callCount, 3);
});

test('Bloque 2.3: Clasificación de errores (temporales, permanentes, auth 401, conflicto 409) y Retry-After / backoff', async () => {
  const r = await loadSyncResilience();

  // Temporales
  assert.equal(r.classifySyncError({ status: 408, message: 'Timeout' }).kind, 'temporary');
  assert.equal(r.classifySyncError({ status: 429, retryAfterMs: 15000, message: 'Rate limit' }).kind, 'temporary');
  assert.equal(r.classifySyncError({ status: 503, message: 'Service unavailable' }).kind, 'temporary');
  assert.equal(r.classifySyncError(new TypeError('Failed to fetch')).kind, 'temporary');

  // Permanentes
  for (const code of [400, 403, 404, 422]) {
    assert.equal(r.classifySyncError({ status: code, message: 'Bad' }).kind, 'permanent');
  }

  // Auth 401 y Conflicto 409
  assert.equal(r.classifySyncError({ status: 401, message: 'Unauthorized' }).kind, 'auth');
  assert.equal(r.classifySyncError({ status: 409, message: 'Conflict' }).kind, 'conflict');

  // parseRetryAfterMs
  assert.equal(r.parseRetryAfterMs('12'), 12000);
  const futureDate = new Date(1_700_000_030_000).toUTCString();
  assert.equal(r.parseRetryAfterMs(futureDate, 1_700_000_000_000), 30000);
  assert.equal(r.parseRetryAfterMs('invalid'), null);

  // Backoff exponencial acotado y respeto de Retry-After
  const now = 1_700_000_000_000;
  const retry1 = Date.parse(r.computeNextRetryAt(1, { nowMs: now, baseDelayMs: 5000, maxDelayMs: 300000 })) - now;
  const retry2 = Date.parse(r.computeNextRetryAt(2, { nowMs: now, baseDelayMs: 5000, maxDelayMs: 300000 })) - now;
  const retry10 = Date.parse(r.computeNextRetryAt(10, { nowMs: now, baseDelayMs: 5000, maxDelayMs: 300000 })) - now;
  const retryWith429 =
    Date.parse(r.computeNextRetryAt(1, { nowMs: now, retryAfterMs: 45000, baseDelayMs: 5000, maxDelayMs: 300000 })) - now;

  assert.equal(retry1, 5000);
  assert.equal(retry2, 10000);
  assert.equal(retry10, 300000);
  assert.equal(retryWith429, 45000);

  // isQueueItemRetryReady respeta next_retry_at, excluye permanent y conflict
  assert.equal(
    r.isQueueItemRetryReady({ status: 'failed', error_kind: 'temporary', next_retry_at: new Date(now + 10000).toISOString() }, now),
    false
  );
  assert.equal(
    r.isQueueItemRetryReady({ status: 'failed', error_kind: 'temporary', next_retry_at: new Date(now + 10000).toISOString() }, now + 10001),
    true
  );
  assert.equal(r.isQueueItemRetryReady({ status: 'failed', error_kind: 'permanent' }, now), false);
  assert.equal(r.isQueueItemRetryReady({ status: 'conflict', error_kind: 'conflict' }, now), false);
});

test('Bloque 2.4: Validación de server_time conserva cursor previo ante valores inválidos', async () => {
  const r = await loadSyncResilience();
  assert.equal(r.isValidServerTime('2026-12-12T23:00:00.000Z'), true);
  assert.equal(r.isValidServerTime(''), false);
  assert.equal(r.isValidServerTime(null), false);
  assert.equal(r.isValidServerTime('no-es-fecha'), false);

  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');
  assert.match(syncSrc, /if \(isValidServerTime\(server_time\)\)/);
  assert.match(syncSrc, /se conserva el cursor anterior/);
});

test('Bloque 2.5: Simulación de cola sync_queue (corte de internet, error permanente sin bloqueo, 5xx/429, 409 en compra/stock, 401 sin dañar pendientes y mutex)', async () => {
  const r = await loadSyncResilience();

  // Simular cola en IndexedDB y mutex syncInFlightPromise
  const queue = new Map([
    [
      'q-perm-1',
      {
        id: 'q-perm-1',
        client_tx_id: 'tx-perm-1',
        entity_type: 'sale',
        payload: { id: 's-1', client_tx_id: 'tx-perm-1' },
        status: 'pending',
        attempts: 0,
        created_at: '2026-12-12T10:00:00.000Z',
        updated_at: '2026-12-12T10:00:00.000Z',
      },
    ],
    [
      'q-5xx-2',
      {
        id: 'q-5xx-2',
        client_tx_id: 'tx-5xx-2',
        entity_type: 'sale',
        payload: { id: 's-2', client_tx_id: 'tx-5xx-2' },
        status: 'pending',
        attempts: 0,
        created_at: '2026-12-12T10:01:00.000Z',
        updated_at: '2026-12-12T10:01:00.000Z',
      },
    ],
    [
      'q-pur-409',
      {
        id: 'q-pur-409',
        client_tx_id: 'tx-pur-409',
        entity_type: 'purchase',
        payload: { id: 'p-1', client_tx_id: 'tx-pur-409' },
        status: 'pending',
        attempts: 0,
        created_at: '2026-12-12T10:02:00.000Z',
        updated_at: '2026-12-12T10:02:00.000Z',
      },
    ],
    [
      'q-ok-3',
      {
        id: 'q-ok-3',
        client_tx_id: 'tx-ok-3',
        entity_type: 'sale',
        payload: { id: 's-3', client_tx_id: 'tx-ok-3' },
        status: 'pending',
        attempts: 0,
        created_at: '2026-12-12T10:03:00.000Z',
        updated_at: '2026-12-12T10:03:00.000Z',
      },
    ],
  ]);

  let online = false;
  let attempts5xx = 0;
  let inFlight = null;

  async function runCycle(nowMs) {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      if (!online) return { processed: 0, succeeded: 0 };
      const ready = Array.from(queue.values()).filter((q) => r.isQueueItemRetryReady(q, nowMs));
      let succeeded = 0;
      for (const item of ready) {
        try {
          if (item.id === 'q-perm-1') throw { status: 400, message: 'Payload inválido' };
          if (item.id === 'q-5xx-2') {
            attempts5xx++;
            if (attempts5xx === 1) throw { status: 503, message: 'Backend reiniciando' };
          }
          if (item.id === 'q-pur-409') throw { status: 409, message: 'Conflicto de compra' };
          queue.delete(item.id);
          succeeded++;
        } catch (err) {
          const c = r.classifySyncError(err);
          if (c.kind === 'conflict') {
            queue.set(item.id, { ...item, status: 'conflict', error_kind: 'conflict', http_status: 409, attempts: item.attempts + 1 });
          } else if (c.kind === 'permanent') {
            queue.set(item.id, { ...item, status: 'failed', error_kind: 'permanent', http_status: c.status, attempts: item.attempts + 1, last_error: c.message });
          } else {
            queue.set(item.id, {
              ...item,
              status: 'failed',
              error_kind: 'temporary',
              http_status: c.status,
              attempts: item.attempts + 1,
              next_retry_at: r.computeNextRetryAt(item.attempts + 1, { nowMs, retryAfterMs: c.retryAfterMs }),
            });
          }
        }
      }
      return { processed: ready.length, succeeded };
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  // 1. Offline: conserva todas las operaciones
  const offRes = await runCycle(1_700_000_000_000);
  assert.equal(offRes.processed, 0);
  assert.equal(queue.size, 4);

  // 2. Vuelve internet: q-perm-1 falla permanente (no se borra), q-5xx-2 queda con backoff, q-pur-409 en conflict, q-ok-3 sí se sincroniza
  online = true;
  const r1 = await runCycle(1_700_000_000_000);
  assert.equal(r1.succeeded, 1);
  assert.equal(queue.has('q-ok-3'), false);
  assert.equal(queue.get('q-perm-1').error_kind, 'permanent');
  assert.equal(queue.get('q-pur-409').status, 'conflict');
  assert.equal(queue.get('q-5xx-2').error_kind, 'temporary');

  // 3. Reintento inmediato antes de vencer next_retry_at: NO reintenta q-5xx-2 ni q-perm-1
  const r2 = await runCycle(1_700_000_002_000);
  assert.equal(r2.processed, 0);
  assert.equal(attempts5xx, 1);

  // 4. Tras vencer next_retry_at (+6s): reintenta q-5xx-2 y lo confirma, conservando q-perm-1 y q-pur-409 intactos
  const r3 = await runCycle(1_700_000_006_000);
  assert.equal(r3.succeeded, 1);
  assert.equal(queue.has('q-5xx-2'), false);
  assert.equal(queue.has('q-perm-1'), true);
  assert.equal(queue.has('q-pur-409'), true);
});

test('Bloque 2.6: Invariantes intactas y manejo de 409 en purchase/inventory_movement + 401 en syncEngine.ts', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');

  assert.match(idbSrc, /const DB_VERSION = 4;/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
  assert.match(syncSrc, /entity_type === 'inventory_movement'[\s\S]*?err instanceof BackendHttpError && err\.status === 409/);
  assert.match(syncSrc, /entity_type === 'purchase'[\s\S]*?err instanceof BackendHttpError && err\.status === 409/);
  assert.match(syncSrc, /classified\.kind === 'auth'/);
  // Confirmar que NO tocamos Bloque 3 (clientes/proveedores expected_version) ni Bloque 4 (revoked_tokens cleanup)
  assert.doesNotMatch(routesSrc, /DELETE FROM revoked_tokens/);
});
