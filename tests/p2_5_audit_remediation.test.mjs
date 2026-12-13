import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';

const ROOT = process.cwd();

function loadRouteHelpers() {
  const src = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const start = src.indexOf('const DEFAULT_SYNC_LIMIT = 1000;');
  const end = src.indexOf('const VALID_ROLES', start);
  assert.ok(start !== -1 && end > start, 'No se encontraron helpers en routes.ts');
  const block = src
    .slice(start, end)
    .replace(/\s+as\s+const;/g, ';')
    .replace(/\s+as\s+readonly\s+string\[\]/g, '')
    .replace(/\s+as\s+ConsolidatedReportEntity/g, '')
    .replace(/\s+as\s+string/g, '')
    .replace(/export\s+type\s+ConsolidatedReportEntity\s*=[\s\S]*?;\n/g, '')
    .replace(/\(query:\s*Record<string,\s*unknown>\)\s*:\s*\{[\s\S]*?\}\s*\{/g, '(query) {')
    .replace(/raw:\s*unknown,\s*\n\s*endOfDay:\s*boolean\s*\)\s*:\s*\{[^}]+\}\s*\{/g, 'raw, endOfDay) {')
    .replace(/let\s+(\w+)\s*:\s*[^=]+=/g, 'let $1 =');
  const tmpPath = path.join(ROOT, 'tests/.tmp_p25_route_helpers.mjs');
  fs.writeFileSync(tmpPath, block, 'utf8');
  return tmpPath;
}

function loadClientPaginationHelpers() {
  const src = fs.readFileSync(path.join(ROOT, 'src/services/posBackendClient.ts'), 'utf8');
  const start = src.indexOf('const SYNC_PAGE_LIMIT = 1000;');
  const end = src.indexOf('export async function backendPullProducts', start);
  assert.ok(start !== -1 && end > start, 'No se encontró fetchAllSyncPages');

  const repStart = src.indexOf('const REPORT_ENTITY_KEYS = [');
  const repEnd = src.indexOf('export async function backendFetchConsolidatedReports', repStart);
  assert.ok(repStart !== -1 && repEnd > repStart, 'No se encontró fetchAllConsolidatedReportPages');

  const stripTs = (code) =>
    code
      .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '')
      .replace(/export\s+class\s+SyncPaginationIncompleteError\s+extends\s+Error\s*\{[\s\S]*?\n\}/g, `
export class SyncPaginationIncompleteError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'SyncPaginationIncompleteError';
    this.endpoint = details.endpoint;
    this.fetchedCount = details.fetchedCount;
  }
}`)
      .replace(/export\s+async\s+function\s+fetchAllSyncPages<[\s\S]*?\n\)\s*:\s*Promise<[^>]+>\s*\{/, 'export async function fetchAllSyncPages(endpoint, updatedSince, extractRows, options) {')
      .replace(/export\s+async\s+function\s+fetchAllConsolidatedReportPages\([\s\S]*?\):\s*Promise<Record<string,\s*unknown>>\s*\{/, 'export async function fetchAllConsolidatedReportPages(fromDate, toDate, options) {')
      .replace(/\s+as\s+const;/g, ';')
      .replace(/new\s+Map<[^>]+>\(\)/g, 'new Map()')
      .replace(/new\s+Set<[^>]+>\(\)/g, 'new Set()')
      .replace(/const\s+(\w+)\s*:\s*[^=]+=/g, 'const $1 =')
      .replace(/let\s+(\w+)\s*:\s*[^=]+=/g, 'let $1 =')
      .replace(/\s+as\s+\{[\s\S]*?\}\s*\|\s*undefined/g, '')
      .replace(/\s+as\s+Record<string,\s*unknown>\s*\|\s*null/g, '')
      .replace(/:\s*\(\)\s*=>\s*Promise<[^>]+>/g, '')
      .replace(/\(path:\s*string\)\s*=>/g, '(path) =>')
      .replace(/\(row:\s*[^)]+\)\s*=>/g, '(row) =>')
      .replace(/^\s*type\s+\w+\s*=.*\n/gm, '')
      .replace(/const buildQuery = \(params:\s*\{[\s\S]*?\}\)\s*=>\s*\{/, 'const buildQuery = (params) => {')
      .replace(/const appendUnique = \(key: string, items: unknown\) => \{/g, 'const appendUnique = (key, items) => {');

  const combined =
    'const apiFetch = async () => { throw new Error("apiFetch mock required"); };\n' +
    'const mapConsolidatedReportsPayload = (r) => r;\n' +
    stripTs(src.slice(start, end)) +
    '\n' +
    stripTs(src.slice(repStart, repEnd));

  const tmpPath = path.join(ROOT, 'tests/.tmp_p25_client_pag.mjs');
  fs.writeFileSync(tmpPath, combined, 'utf8');
  return tmpPath;
}

function buildSyncEngineHarness(memStore, backendHandlers) {
  const src = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');
  const resSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncResilience.ts'), 'utf8');

  const tmpResPath = path.join(ROOT, 'tests/.tmp_p25_res.mjs');
  const resJs = resSrc
    .replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\n/g, '')
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export\s+type\s+\w+\s*=[\s\S]*?;\n/g, '')
    .replace(/function\s+(\w+)\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\s*\{/g, (_m, fn, args) => `function ${fn}(${args.split(',').map((pt) => pt.replace(/\??:\s*[^=]+/, '').trim()).join(', ')}) {`)
    .replace(/export function parseRetryAfterMs\([^\n]+\{/g, 'export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {')
    .replace(/export function isQueueItemRetryReady\([\s\S]*?\): boolean \{/g, 'export function isQueueItemRetryReady(item, nowMs = Date.now()) {')
    .replace(/\(err:\s*unknown\)/g, '(err)')
    .replace(/\(item:\s*[^,)]+,\s*nowMs\s*=\s*Date\.now\(\)\)\s*:\s*boolean/g, '(item, nowMs = Date.now())')
    .replace(/\(attempts:\s*number,\s*retryAfterMs\?:\s*number\s*\|\s*null\)\s*:\s*number/g, '(attempts, retryAfterMs = null)')
    .replace(/\)\s*:\s*ClassifiedSyncError\s*\{/g, ') {')
    .replace(/const\s+(\w+)\s*:\s*[^=]+=/g, 'const $1 =')
    .replace(/\s+as\s+\{[^}]+\}/g, '')
    .replace(/\s+as\s+string\b/g, '');
  fs.writeFileSync(
    tmpResPath,
    'export class BackendHttpError extends Error { constructor(status, message, data, opts) { super(message); this.status = status; this.data = data; this.retryAfterMs = opts?.retryAfterMs ?? null; this.isTimeout = opts?.isTimeout ?? false; } }\n' +
      resJs.replace(/err instanceof BackendHttpError/g, 'err instanceof BackendHttpError'),
    'utf8'
  );

  // Strip TS types from syncEngine.ts cleanly
  let engineBody = src
    .replace(/const errData = \(cfgErr\.data \|\| \{\}\) as \{[\s\S]*?\n {14}\};/g, 'const errData = (cfgErr.data || {});')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\n/gm, '')
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export\s+type\s+\w+\s*=[\s\S]*?;\n/g, '')
    .replace(/async\s+function\s+(\w+)\s*<[^>]+>\s*\(/g, 'async function $1(')
    .replace(/\(options\?:\s*\{\s*forceFullPull\?:\s*boolean\s*\}\)/g, '(options)')
    .replace(/\(forceFull\s*=\s*false\)/g, '(forceFull = false)')
    .replace(/function\s+(\w+)\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\s*\{/g, (_m, fn, args) => {
      const cleanArgs = args
        .split(',')
        .map((part) => part.replace(/\??:\s*[^=]+/, '').trim())
        .join(', ');
      return `function ${fn}(${cleanArgs}) {`;
    })
    .replace(/\(([^()]*?)\)\s*=>\s*\{/g, (_m, args) => {
      if (!args.includes(':')) return `(${args}) => {`;
      const cleanArgs = args.replace(/:\s*[^,=)]+/g, '');
      return `(${cleanArgs}) => {`;
    })
    .replace(/\b(idbGetAll|idbGet|idbPut|idbDelete|Partial|Record|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1')
    .replace(/const\s+(\w+)\s*:\s*[^=]+=/g, 'const $1 =')
    .replace(/let\s+(\w+)\s*:\s*[^=]+=/g, 'let $1 =')
    .replace(/const errData = \(cfgErr\.data \|\| \{\}\) as \{[\s\S]*?\n\s*\};/g, 'const errData = (cfgErr.data || {});')
    .replace(/\s+as\s+\{[^}]+\}/g, '')
    .replace(/\s+as\s+[A-Z]\w*(?:\s*&\s*\{[\s\S]*?\})?(?:\s*\|\s*undefined)?(?:\[\])?/g, '')
    .replace(/\(item\.entity_type\)/g, '(item.entity_type)')
    .replace(/\(t:\s*SyncQueueItem\['entity_type'\]\):\s*number/g, '(t)')
    .replace(/\(q:\s*SyncQueueItem\)\s*=>/g, '(q) =>')
    .replace(/\(a,\s*b\)\s*=>/g, '(a, b) =>')
    .replace(/\(v\):\s*v is string\s*=>/g, '(v) =>')
    .replace(/const\s+useSelfHosted\s*=.*$/m, 'const useSelfHosted = true;')
    .replace(/const\s+useSupabase\s*=.*$/m, 'const useSupabase = false;');

  const preamble = `
import { BackendHttpError, classifySyncError, computeNextRetryAt, isQueueItemRetryReady, isValidServerTime } from './.tmp_p25_res.mjs';
const getDeviceId = () => 'term-test-1';
const navigator = { onLine: true };
const supabase = null;
const isSelfHostedBackendConfigured = true;
const isSupabaseConfigured = false;
const getBackendToken = () => 'test-token';
const mergeRemoteProductWithLocal = (r) => r;
const mergeRemoteCustomerWithLocal = (r) => r;
const mergeRemoteSupplierWithLocal = (r) => r;
const mergeRemoteSaleWithLocal = (r) => r;
const mergeRemoteCashSessionWithLocal = (r) => r;
const mergeRemoteCashMovementWithLocal = (r) => r;
export const __mem = new Map();
export function __setStore(initial) {
  __mem.clear();
  for (const [k, arr] of Object.entries(initial)) {
    const m = new Map();
    for (const row of arr) m.set(row.id, structuredClone(row));
    __mem.set(k, m);
  }
}
export function __getStore(storeName) {
  return Array.from((__mem.get(storeName) || new Map()).values());
}
async function idbGetAll(store) { return Array.from((__mem.get(store) || new Map()).values()); }
async function idbGet(store, id) { return (__mem.get(store) || new Map()).get(id); }
async function idbPut(store, obj) {
  if (!__mem.has(store)) __mem.set(store, new Map());
  __mem.get(store).set(obj.id, structuredClone(obj));
}
async function idbDelete(store, id) {
  if (__mem.has(store)) __mem.get(store).delete(id);
}
export const __calls = [];
export const __handlers = {};
const wrap = (name) => async (...args) => {
  __calls.push({ name, args: structuredClone(args) });
  if (__handlers[name]) return __handlers[name](...args);
  return { status: 'synced' };
};
const backendPullProducts = wrap('backendPullProducts');
const backendPullCustomers = wrap('backendPullCustomers');
const backendPullSuppliers = wrap('backendPullSuppliers');
const backendPullSales = wrap('backendPullSales');
const backendPullCashSessions = wrap('backendPullCashSessions');
const backendPullCashMovements = wrap('backendPullCashMovements');
const backendSyncSale = wrap('backendSyncSale');
const backendSyncSaleVoid = wrap('backendSyncSaleVoid');
const backendSyncPartialReturn = wrap('backendSyncSaleReturn');
const backendSyncStoreSettings = wrap('backendSyncStoreSettings');
const backendGetStoreSettings = wrap('backendGetStoreSettings');
const backendSendCajaHeartbeat = wrap('backendSendCajaHeartbeat');
const backendUpsertProduct = wrap('backendUpsertProduct');
const backendSyncInventoryMovement = wrap('backendSyncInventoryMovement');
const backendSyncCashSession = wrap('backendSyncCashSession');
const backendSyncCashMovement = wrap('backendSyncCashMovement');
const backendSyncAuditLog = wrap('backendSyncAuditLog');
const backendUpsertStoreSettings = wrap('backendUpsertStoreSettings');
const backendUpsertSupplier = wrap('backendUpsertSupplier');
const backendSyncPurchase = wrap('backendSyncPurchase');
const backendSyncSupplierPayment = wrap('backendSyncSupplierPayment');
const backendUpsertCustomer = wrap('backendUpsertCustomer');
const backendSyncCustomerPayment = wrap('backendSyncCustomerPayment');
`;

  const tmpEnginePath = path.join(ROOT, 'tests/.tmp_p25_engine.mjs');
  fs.writeFileSync(tmpEnginePath, preamble + '\n' + engineBody, 'utf8');
  return { tmpEnginePath, tmpResPath };
}

test('H-03: parseSyncParams y parseReportPaginationParams rechazan parámetros inválidos o de tipo incorrecto', async () => {
  const tmpPath = loadRouteHelpers();
  try {
    const mod = await import(`${pathToFileURL(tmpPath).href}?t=${Date.now()}`);

    // updated_since presente pero de tipo inválido (array/objeto de Express qs) debe rechazarse
    assert.ok(mod.parseSyncParams({ updated_since: ['2026-12-10T00:00:00Z'] }).error);
    assert.ok(mod.parseSyncParams({ updated_since: { gte: '2026-12-10' } }).error);
    assert.ok(mod.parseSyncParams({ updated_since: 'fecha-invalida' }).error);

    // limit y offset inválidos o de tipo incorrecto
    assert.ok(mod.parseSyncParams({ limit: ['10'] }).error);
    assert.ok(mod.parseSyncParams({ limit: '0' }).error);
    assert.ok(mod.parseSyncParams({ limit: '10.5' }).error);
    assert.ok(mod.parseSyncParams({ offset: '-1' }).error);
    assert.ok(mod.parseSyncParams({ offset: ['0'] }).error);

    // after_ts / after_id deben venir juntos y válidos
    assert.ok(mod.parseSyncParams({ after_ts: '2026-12-10T00:00:00Z' }).error);
    assert.ok(mod.parseSyncParams({ after_id: '550e8400-e29b-41d4-a716-446655440000' }).error);
    assert.ok(mod.parseSyncParams({ after_ts: '2026-12-10T00:00:00Z', after_id: 'no-uuid' }).error);

    const okSync = mod.parseSyncParams({
      updated_since: '2026-12-10T00:00:00Z',
      limit: '99999',
      after_ts: '2026-12-10T01:00:00Z',
      after_id: '550e8400-e29b-41d4-a716-446655440000',
    });
    assert.equal(okSync.error, undefined);
    assert.equal(okSync.limit, 5000);

    // parseReportPaginationParams
    assert.ok(mod.parseReportPaginationParams({ entidad: 'inexistente' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: ['ventas'] }).error);
    assert.ok(mod.parseReportPaginationParams({ limit: '0' }).error);
    assert.ok(mod.parseReportPaginationParams({ offset: '-5' }).error);
    const okRep = mod.parseReportPaginationParams({ limit: '1000', offset: '5000', entidad: 'ventas' });
    assert.equal(okRep.error, undefined);
    assert.equal(okRep.limit, 1000);
    assert.equal(okRep.offset, 5000);
    assert.equal(okRep.entidad, 'ventas');

    // Validación de cursor keyset compuesto en reportes consolidados
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', cursor_ts: '2026-12-10T10:00:00Z' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', cursor_id: '00000000-0000-4000-8000-000000000001' }).error);
    assert.ok(mod.parseReportPaginationParams({ cursor_ts: '2026-12-10T10:00:00Z', cursor_id: '00000000-0000-4000-8000-000000000001' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', offset: '10', cursor_ts: '2026-12-10T10:00:00Z', cursor_id: '00000000-0000-4000-8000-000000000001' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', cursor_ts: ['2026-12-10T10:00:00Z'], cursor_id: '00000000-0000-4000-8000-000000000001' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', cursor_ts: 'fecha-mala', cursor_id: '00000000-0000-4000-8000-000000000001' }).error);
    assert.ok(mod.parseReportPaginationParams({ entidad: 'ventas', cursor_ts: '2026-12-10T10:00:00Z', cursor_id: 'no-uuid' }).error);
    const okCursor = mod.parseReportPaginationParams({
      limit: '500',
      entidad: 'ventas',
      cursor_ts: '2026-12-10T10:00:00.123456Z',
      cursor_id: '00000000-0000-4000-8000-000000000001',
    });
    assert.equal(okCursor.error, undefined);
    assert.equal(okCursor.cursorTs, '2026-12-10T10:00:00.123456Z');
    assert.equal(okCursor.cursorId, '00000000-0000-4000-8000-000000000001');
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
});

test('H-03: fetchAllSyncPages pagina por keyset sin duplicados, conserva firstServerTime y falla explícitamente si excede maxPages', async () => {
  const tmpPath = loadClientPaginationHelpers();
  try {
    const mod = await import(`${pathToFileURL(tmpPath).href}?t=${Date.now()}`);

    // 1) Paginación con modificación concurrente: p2 repite id-2 actualizado -> deduplica y conserva v2 + firstServerTime
    const requests = [];
    const res = await mod.fetchAllSyncPages(
      '/api/productos/sync',
      '2026-12-10T00:00:00.000Z',
      (d) => d.products,
      {
        limit: 2,
        maxPages: 5,
        fetcher: async (reqUrl) => {
          requests.push(reqUrl);
          if (requests.length === 1) {
            return {
              server_time: '2026-12-10T10:00:00.000Z',
              products: [
                { id: '00000000-0000-0000-0000-000000000001', nombre: 'A', actualizado_en: '2026-12-10T09:00:00Z' },
                { id: '00000000-0000-0000-0000-000000000002', nombre: 'B-v1', actualizado_en: '2026-12-10T09:01:00Z' },
              ],
              has_more: true,
              next_cursor: { after_ts: '2026-12-10T09:01:00Z', after_id: '00000000-0000-0000-0000-000000000002' },
            };
          }
          return {
            server_time: '2026-12-10T10:00:05.000Z',
            products: [
              { id: '00000000-0000-0000-0000-000000000002', nombre: 'B-v2', actualizado_en: '2026-12-10T10:00:02Z' },
              { id: '00000000-0000-0000-0000-000000000003', nombre: 'C', actualizado_en: '2026-12-10T10:00:03Z' },
            ],
            has_more: false,
            next_cursor: null,
          };
        },
      }
    );

    assert.equal(res.server_time, '2026-12-10T10:00:00.000Z');
    assert.equal(res.rows.length, 3);
    assert.equal(res.rows.find((r) => r.id.endsWith('2')).nombre, 'B-v2');
    assert.ok(requests[1].includes('after_ts='), 'Segunda página debe usar keyset after_ts');

    // 2) Al llegar a maxPages con has_more: true, debe lanzar SyncPaginationIncompleteError (no truncamiento silencioso)
    await assert.rejects(
      () =>
        mod.fetchAllSyncPages('/api/productos/sync', undefined, (d) => d.products, {
          limit: 1,
          maxPages: 3,
          fetcher: async () => ({
            server_time: '2026-12-10T10:00:00.000Z',
            products: [{ id: crypto.randomUUID() }],
            has_more: true,
            next_offset: 1,
          }),
        }),
      (err) => err instanceof mod.SyncPaginationIncompleteError && err.fetchedCount === 3
    );
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
});

test('H-03: fetchAllConsolidatedReportPages recupera >5000 registros completos sin duplicar ni truncar', async () => {
  const tmpPath = loadClientPaginationHelpers();
  try {
    const mod = await import(`${pathToFileURL(tmpPath).href}?t=${Date.now()}`);

    const totalSales = 5250;
    const allSales = Array.from({ length: totalSales }, (_, i) => ({
      id: `sale-${i + 1}`,
      client_tx_id: `tx-${i + 1}`,
      total: 100,
    }));
    const allReturns = [{ id: 'ret-1', client_tx_id: 'tx-ret-1' }];
    const calls = [];

    const full = await mod.fetchAllConsolidatedReportPages('2026-12-01', '2026-12-10', {
      limit: 5000,
      maxPages: 10,
      fetcher: async (reqUrl) => {
        calls.push(reqUrl);
        const u = new URL(`http://localhost${reqUrl}`);
        const limit = Number(u.searchParams.get('limit') || 5000);
        const offset = Number(u.searchParams.get('offset') || 0);
        const entidad = u.searchParams.get('entidad');

        const sliceVentas = (!entidad || entidad === 'ventas') ? allSales.slice(offset, offset + limit) : [];
        const hasMoreVentas = (!entidad || entidad === 'ventas') && offset + limit < allSales.length;

        return {
          ventas: sliceVentas,
          devoluciones: !entidad ? allReturns : [],
          compras: [],
          sesiones_caja: [],
          movimientos_caja: [],
          movimientos_inventario: [],
          movimientos_proveedor: [],
          movimientos_cuenta_corriente: [],
          pagination: {
            limit,
            offset,
            entidad,
            has_more: {
              ventas: hasMoreVentas,
              devoluciones: false,
              compras: false,
              sesiones_caja: false,
              movimientos_caja: false,
              movimientos_inventario: false,
              movimientos_proveedor: false,
              movimientos_cuenta_corriente: false,
            },
            any_has_more: hasMoreVentas,
          },
        };
      },
    });

    assert.equal(full.ventas.length, 5250);
    assert.equal(full.devoluciones.length, 1);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].includes('entidad=ventas'), 'Segunda página debe pedir solo entidad=ventas');
    assert.ok(calls[1].includes('offset=5000'));
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
});

test('H-03: fetchAllConsolidatedReportPages con keyset por entidad no omite ni duplica registros ante escrituras concurrentes y detecta límite de páginas', async () => {
  const tmpPath = loadClientPaginationHelpers();
  try {
    const mod = await import(`${pathToFileURL(tmpPath).href}?t=${Date.now()}`);

    // Conjunto inicial ordenado por (creado_en_cliente DESC, id ASC), incluyendo empates de timestamp
    let rows = [
      { id: '00000000-0000-4000-8000-000000000001', client_tx_id: 'tx-1', creado_en_cliente: '2026-12-10T15:00:00.000000Z', estado: 'completada', total: 100 },
      { id: '00000000-0000-4000-8000-000000000002', client_tx_id: 'tx-2', creado_en_cliente: '2026-12-10T14:00:00.500123Z', estado: 'completada', total: 200 },
      { id: '00000000-0000-4000-8000-000000000003', client_tx_id: 'tx-3', creado_en_cliente: '2026-12-10T14:00:00.500123Z', estado: 'completada', total: 300 },
      { id: '00000000-0000-4000-8000-000000000004', client_tx_id: 'tx-4', creado_en_cliente: '2026-12-10T14:00:00.500123Z', estado: 'completada', total: 400 },
      { id: '00000000-0000-4000-8000-000000000005', client_tx_id: 'tx-5', creado_en_cliente: '2026-12-10T13:00:00.000000Z', estado: 'completada', total: 500 },
      { id: '00000000-0000-4000-8000-000000000006', client_tx_id: 'tx-6', creado_en_cliente: '2026-12-10T11:00:00.000000Z', estado: 'completada', total: 600 },
      { id: '00000000-0000-4000-8000-000000000007', client_tx_id: 'tx-7', creado_en_cliente: '2026-12-10T10:00:00.000000Z', estado: 'completada', total: 700 },
    ];

    const sortDeterministic = (arr) => [...arr].sort((a, b) => {
      if (a.creado_en_cliente !== b.creado_en_cliente) {
        return a.creado_en_cliente > b.creado_en_cliente ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    const calls = [];
    let pageCalls = 0;

    const full = await mod.fetchAllConsolidatedReportPages('2026-12-10', '2026-12-10', {
      limit: 3,
      maxPages: 10,
      fetcher: async (reqUrl) => {
        calls.push(reqUrl);
        pageCalls += 1;
        const u = new URL(`http://localhost${reqUrl}`);
        const limit = Number(u.searchParams.get('limit') || 3);
        const cursorTs = u.searchParams.get('cursor_ts');
        const cursorId = u.searchParams.get('cursor_id');

        // Simular escrituras concurrentes entre página 1 y página 2:
        // - Eliminación de fila ya entregada en página 1 (con OFFSET provocaría omisión de tx-4)
        // - Inserción nueva arriba del todo (con OFFSET provocaría duplicación)
        // - Inserción offline en medio del rango pendiente (tx-mid)
        // - Modificación de estado en una fila pendiente (tx-5 -> anulada)
        if (pageCalls === 2) {
          rows = rows.filter((r) => r.id !== '00000000-0000-4000-8000-000000000001');
          rows.push({
            id: '00000000-0000-4000-8000-000000000099',
            client_tx_id: 'tx-new-top',
            creado_en_cliente: '2026-12-10T16:00:00.000000Z',
            estado: 'completada',
            total: 999,
          });
          rows.push({
            id: '00000000-0000-4000-8000-000000000055',
            client_tx_id: 'tx-offline-mid',
            creado_en_cliente: '2026-12-10T12:00:00.000000Z',
            estado: 'completada',
            total: 550,
          });
          rows = rows.map((r) =>
            r.id === '00000000-0000-4000-8000-000000000005' ? { ...r, estado: 'anulada' } : r
          );
        }

        const ordered = sortDeterministic(rows);
        const filtered = cursorTs && cursorId
          ? ordered.filter((r) =>
              r.creado_en_cliente < cursorTs ||
              (r.creado_en_cliente === cursorTs && r.id > cursorId)
            )
          : ordered;

        const slice = filtered.slice(0, limit);
        const hasMore = filtered.length > limit;
        const last = slice[slice.length - 1];

        return {
          ventas: slice,
          devoluciones: [],
          compras: [],
          sesiones_caja: [],
          movimientos_caja: [],
          movimientos_inventario: [],
          movimientos_proveedor: [],
          movimientos_cuenta_corriente: [],
          pagination: {
            limit,
            offset: 0,
            entidad: u.searchParams.get('entidad'),
            has_more: {
              ventas: hasMore,
              devoluciones: false,
              compras: false,
              sesiones_caja: false,
              movimientos_caja: false,
              movimientos_inventario: false,
              movimientos_proveedor: false,
              movimientos_cuenta_corriente: false,
            },
            any_has_more: hasMore,
            next_cursor: {
              ventas: hasMore && last ? { cursor_ts: last.creado_en_cliente, cursor_id: last.id } : null,
              devoluciones: null,
              compras: null,
              sesiones_caja: null,
              movimientos_caja: null,
              movimientos_inventario: null,
              movimientos_proveedor: null,
              movimientos_cuenta_corriente: null,
            },
          },
        };
      },
    });

    assert.equal(calls.length, 3);
    assert.ok(calls[1].includes('entidad=ventas'));
    assert.ok(calls[1].includes('cursor_ts=2026-12-10T14%3A00%3A00.500123Z'));
    assert.ok(calls[1].includes('cursor_id=00000000-0000-4000-8000-000000000003'));
    assert.ok(!calls[1].includes('offset='), 'No debe usar offset cuando hay cursor keyset');

    const ids = full.ventas.map((v) => v.client_tx_id);
    assert.equal(new Set(ids).size, ids.length, 'No debe haber duplicados');
    // Debe incluir tx-4 (sin omisión tras eliminación de tx-1), tx-5 modificada, tx-offline-mid, tx-6 y tx-7
    for (const expected of ['tx-1', 'tx-2', 'tx-3', 'tx-4', 'tx-5', 'tx-offline-mid', 'tx-6', 'tx-7']) {
      assert.ok(ids.includes(expected), `Falta registro ${expected}`);
    }
    const tx5 = full.ventas.find((v) => v.client_tx_id === 'tx-5');
    assert.equal(tx5.estado, 'anulada');

    // Límite máximo de páginas debe lanzar SyncPaginationIncompleteError explícito
    await assert.rejects(
      () =>
        mod.fetchAllConsolidatedReportPages('2026-12-10', '2026-12-10', {
          limit: 1,
          maxPages: 2,
          fetcher: async (reqUrl) => {
            const u = new URL(`http://localhost${reqUrl}`);
            const cur = u.searchParams.get('cursor_id') || '00000000-0000-4000-8000-000000000000';
            const nextNum = Number(cur.slice(-1)) + 1;
            const nextId = `00000000-0000-4000-8000-00000000000${nextNum}`;
            return {
              ventas: [{ id: nextId, creado_en_cliente: '2026-12-10T10:00:00Z' }],
              devoluciones: [], compras: [], sesiones_caja: [], movimientos_caja: [],
              movimientos_inventario: [], movimientos_proveedor: [], movimientos_cuenta_corriente: [],
              pagination: {
                limit: 1,
                has_more: { ventas: true, devoluciones: false, compras: false, sesiones_caja: false, movimientos_caja: false, movimientos_inventario: false, movimientos_proveedor: false, movimientos_cuenta_corriente: false },
                any_has_more: true,
                next_cursor: { ventas: { cursor_ts: '2026-12-10T10:00:00Z', cursor_id: nextId }, devoluciones: null, compras: null, sesiones_caja: null, movimientos_caja: null, movimientos_inventario: null, movimientos_proveedor: null, movimientos_cuenta_corriente: null },
              },
            };
          },
        }),
      (err) => err instanceof mod.SyncPaginationIncompleteError && err.message.includes('límite de 2 páginas')
    );
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
});

test('H-01 y H-06 comportamiento real: runSyncQueue bloquea dependientes mientras padres están en backoff y los despacha al confirmarse', async () => {
  const { tmpEnginePath, tmpResPath } = buildSyncEngineHarness();
  try {
    const engine = await import(`${pathToFileURL(tmpEnginePath).href}?t=${Date.now()}`);
    const futureRetry = new Date(Date.now() + 120_000).toISOString();

    engine.__setStore({
      sync_queue: [
        // H-01: sale en backoff + sale_return + sale_void listos
        { id: 'q-sale-1', client_tx_id: 'tx-sale-1', entity_type: 'sale', status: 'pending', attempts: 1, next_retry_at: futureRetry, payload: { id: 'sale-1', client_tx_id: 'tx-sale-1', items: [] }, created_at: '2026-12-10T10:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
        { id: 'q-ret-1', client_tx_id: 'tx-ret-1', entity_type: 'sale_return', status: 'pending', attempts: 0, payload: { id: 'ret-1', client_tx_id: 'tx-ret-1', sale_id: 'sale-1' }, created_at: '2026-12-10T10:01:00Z', updated_at: '2026-12-10T10:01:00Z' },
        { id: 'q-void-1', client_tx_id: 'tx-sale-1_void', entity_type: 'sale_void', status: 'pending', attempts: 0, payload: { id: 'sale-1', client_tx_id: 'tx-sale-1', void_reason: 'Error' }, created_at: '2026-12-10T10:02:00Z', updated_at: '2026-12-10T10:02:00Z' },

        // H-06: customer_upsert en backoff + sale dependiente + customer_payment dependiente
        { id: 'q-cust-1', client_tx_id: 'tx-cust-1', entity_type: 'customer_upsert', status: 'pending', attempts: 1, next_retry_at: futureRetry, payload: { id: 'cust-1', name: 'Juan' }, created_at: '2026-12-10T10:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
        { id: 'q-sale-cust', client_tx_id: 'tx-sale-cust', entity_type: 'sale', status: 'pending', attempts: 0, payload: { id: 'sale-cust', client_tx_id: 'tx-sale-cust', customer_id: 'cust-1', items: [] }, created_at: '2026-12-10T10:01:00Z', updated_at: '2026-12-10T10:01:00Z' },
        { id: 'q-cpay-1', client_tx_id: 'tx-cpay-1', entity_type: 'customer_payment', status: 'pending', attempts: 0, payload: { id: 'cpay-1', client_tx_id: 'tx-cpay-1', customer_id: 'cust-1', amount: 500 }, created_at: '2026-12-10T10:02:00Z', updated_at: '2026-12-10T10:02:00Z' },

        // H-06: supplier_upsert en backoff + purchase + supplier_payment
        { id: 'q-sup-1', client_tx_id: 'tx-sup-1', entity_type: 'supplier_upsert', status: 'pending', attempts: 1, next_retry_at: futureRetry, payload: { id: 'sup-1', name: 'Distri' }, created_at: '2026-12-10T10:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
        { id: 'q-pur-1', client_tx_id: 'tx-pur-1', entity_type: 'purchase', status: 'pending', attempts: 0, payload: { id: 'pur-1', client_tx_id: 'tx-pur-1', supplier_id: 'sup-1', items: [{ product_id: 'prod-other' }] }, created_at: '2026-12-10T10:01:00Z', updated_at: '2026-12-10T10:01:00Z' },
        { id: 'q-spay-1', client_tx_id: 'tx-spay-1', entity_type: 'supplier_payment', status: 'pending', attempts: 0, payload: { id: 'spay-1', client_tx_id: 'tx-spay-1', supplier_id: 'sup-1', amount: 1000 }, created_at: '2026-12-10T10:02:00Z', updated_at: '2026-12-10T10:02:00Z' },

        // H-06: product_upsert en backoff + sale + purchase + inventory_movement
        { id: 'q-prod-1', client_tx_id: 'tx-prod-1', entity_type: 'product_upsert', status: 'pending', attempts: 1, next_retry_at: futureRetry, payload: { id: 'prod-1', name: 'Yerba' }, created_at: '2026-12-10T10:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
        { id: 'q-sale-prod', client_tx_id: 'tx-sale-prod', entity_type: 'sale', status: 'pending', attempts: 0, payload: { id: 'sale-prod', client_tx_id: 'tx-sale-prod', items: [{ product_id: 'prod-1' }] }, created_at: '2026-12-10T10:01:00Z', updated_at: '2026-12-10T10:01:00Z' },
        { id: 'q-pur-prod', client_tx_id: 'tx-pur-prod', entity_type: 'purchase', status: 'pending', attempts: 0, payload: { id: 'pur-prod', client_tx_id: 'tx-pur-prod', supplier_id: 'sup-other', items: [{ product_id: 'prod-1' }] }, created_at: '2026-12-10T10:01:00Z', updated_at: '2026-12-10T10:01:00Z' },
        { id: 'q-inv-1', client_tx_id: 'tx-inv-1', entity_type: 'inventory_movement', status: 'pending', attempts: 0, payload: { id: 'inv-1', client_tx_id: 'tx-inv-1', product_id: 'prod-1', quantity_delta: 2 }, created_at: '2026-12-10T10:02:00Z', updated_at: '2026-12-10T10:02:00Z' },
      ],
      sales: [{ id: 'sale-1', client_tx_id: 'tx-sale-1', status: 'voided', synced: false }],
    });

    // Pasada 1: todos los padres están en backoff -> NINGÚN dependiente debe enviarse ni gastar intentos
    await engine.runSyncQueue();
    const isQueueMutation = (name) => !name.startsWith('backendPull') && name !== 'backendGetStoreSettings' && name !== 'backendSendCajaHeartbeat';
    const syncCallsPass1 = engine.__calls.filter((c) => isQueueMutation(c.name));
    assert.deepEqual(syncCallsPass1, [], 'Ningún dependiente debe enviarse mientras el padre está en backoff');
    const queuePass1 = engine.__getStore('sync_queue');
    assert.equal(queuePass1.length, 13);
    for (const q of queuePass1) {
      if (!['q-sale-1', 'q-cust-1', 'q-sup-1', 'q-prod-1'].includes(q.id)) {
        assert.equal(q.attempts, 0, `${q.id} no debe incrementar attempts mientras está bloqueado`);
        assert.equal(q.status, 'pending');
      }
    }

    // Pasada 2: expira backoff de los padres -> se confirman padres primero y luego todos los dependientes en la misma corrida
    const pastIso = new Date(Date.now() - 1000).toISOString();
    const updatedQueue = queuePass1.map((q) =>
      ['q-sale-1', 'q-cust-1', 'q-sup-1', 'q-prod-1'].includes(q.id) ? { ...q, next_retry_at: pastIso } : q
    );
    engine.__setStore({
      sync_queue: updatedQueue,
      sales: [{ id: 'sale-1', client_tx_id: 'tx-sale-1', status: 'voided', synced: false }],
    });
    engine.__calls.length = 0;

    const r2 = await engine.runSyncQueue();
    assert.equal(r2.succeeded, 13, 'Todos los 13 ítems (padres + dependientes) deben confirmarse al desbloquearse');
    assert.equal(engine.__getStore('sync_queue').length, 0);

    const namesOrder = engine.__calls.filter((c) => isQueueMutation(c.name)).map((c) => c.name);
    assert.ok(namesOrder.indexOf('backendUpsertCustomer') < namesOrder.indexOf('backendSyncCustomerPayment'));
    assert.ok(namesOrder.indexOf('backendUpsertSupplier') < namesOrder.indexOf('backendSyncPurchase'));
    assert.ok(namesOrder.indexOf('backendUpsertSupplier') < namesOrder.indexOf('backendSyncSupplierPayment'));
    assert.ok(namesOrder.indexOf('backendUpsertProduct') < namesOrder.indexOf('backendSyncInventoryMovement'));
    assert.ok(namesOrder.indexOf('backendSyncSale') < namesOrder.indexOf('backendSyncSaleReturn'));
    assert.ok(namesOrder.indexOf('backendSyncSale') < namesOrder.indexOf('backendSyncSaleVoid'));
  } finally {
    if (fs.existsSync(tmpEnginePath)) fs.unlinkSync(tmpEnginePath);
    if (fs.existsSync(tmpResPath)) fs.unlinkSync(tmpResPath);
  }
});

test('H-02, H-04, H-05 y H-07: invariantes críticas intactas', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  assert.match(idbSrc, /DB_VERSION\s*=\s*4/);
  assert.match(capSrc, /appId:\s*['"]ar\.mialmacen\.pos['"]/);
});
