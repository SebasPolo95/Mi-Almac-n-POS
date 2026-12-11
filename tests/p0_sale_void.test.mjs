import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function transpileTsFile(relPath, customReplacements = []) {
  const fullPath = path.resolve(process.cwd(), relPath);
  let code = fs.readFileSync(fullPath, 'utf8');
  for (const [pattern, replacement] of customReplacements) {
    code = code.replace(pattern, replacement);
  }
  code = code.replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  code = code.replace(/type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/export\s+const\s+(\w+)\s*:\s*[^=]+=/g, 'export const $1 =');
  code = code.replace(/const\s+(\w+)\s*:\s*[^=]+=/g, 'const $1 =');
  code = code.replace(/let\s+(\w+)\s*:\s*[^=]+=/g, 'let $1 =');
  code = code.replace(/\b(idbGetAll|idbGet|idbPut|idbDelete|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1');
  code = code.replace(/\s+as\s+[A-Z]\w*(?:\[\])?/g, '');
  const tmpFile = path.resolve(process.cwd(), `tests/.tmp_p0_${path.basename(relPath, '.ts')}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  return tmpFile;
}

const memDb = {
  products: new Map(),
  sales: new Map(),
  sale_returns: new Map(),
  inventory_movements: new Map(),
  cash_sessions: new Map(),
  cash_movements: new Map(),
  audit_logs: new Map(),
  sync_queue: new Map(),
  sync_meta: new Map(),
  settings: new Map(),
  suppliers: new Map(),
  purchases: new Map(),
  supplier_movements: new Map(),
  customers: new Map(),
  customer_movements: new Map(),
};

function clearMemDb() {
  for (const m of Object.values(memDb)) m.clear();
}

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
};
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
  });
}

const idbMockPath = path.resolve(process.cwd(), 'tests/.tmp_p0_idb_mock.mjs');
fs.writeFileSync(
  idbMockPath,
  `
  const db = globalThis.__P0_MEM_DB;
  export async function idbGetAll(store) { return Array.from(db[store].values()); }
  export async function idbGet(store, key) { return db[store].get(key); }
  export async function idbPut(store, val) {
    const k = store === 'sync_meta' ? val.key : val.id;
    db[store].set(k, structuredClone(val));
    return k;
  }
  export async function idbDelete(store, key) { db[store].delete(key); }
  `,
  'utf8'
);
globalThis.__P0_MEM_DB = memDb;

let _uuidSeq = 1;
const formatPath = path.resolve(process.cwd(), 'tests/.tmp_p0_format.mjs');
fs.writeFileSync(
  formatPath,
  `
  import crypto from 'node:crypto';
  export function generateUUID() { return crypto.randomUUID(); }
  export function getDeviceId() { return 'dev-test-1'; }
  export function formatARS(amount) { return '$' + Number(amount || 0).toFixed(2); }
  export function formatDateTimeAR(iso) { return String(iso); }
  export function calculateGrossMarginPercent(cost, sale) { return sale > 0 ? Number((((sale - cost) / sale) * 100).toFixed(2)) : 0; }
  export function calculateMarkupPercent(cost, sale) { return cost > 0 ? Number((((sale - cost) / cost) * 100).toFixed(2)) : 0; }
  export function generateReceiptNumber() { return '0001-' + Date.now(); }
  `,
  'utf8'
);

const posCalcPath = path.resolve(process.cwd(), 'tests/.tmp_p0_posCalculations.mjs');
{
  let calcCode = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/posCalculations.ts'), 'utf8');
  calcCode = calcCode.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  calcCode = calcCode.replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  calcCode = calcCode.replace(/function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g, (_, fn, args) => {
    const clean = args.split(',').map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim()).filter(Boolean).join(', ');
    return `function ${fn}(${clean}) {`;
  });
  fs.writeFileSync(posCalcPath, calcCode, 'utf8');
}

const repoPath = transpileTsFile('src/db/repository.ts', [
  [/import\s+\{[\s\S]*?\}\s+from\s+['"]\.\.\/types['"];?\n?/g, ''],
  [/details:\s*Record<string,\s*unknown>,/g, 'details,'],
  [/Omit<[^>]+>(?:\s*&\s*\{[^}]*\})?/g, 'any'],
  [/Exclude<[^>]+>/g, 'any'],
  [/from ['"]\.\.\/utils\/format['"]/g, `from '${pathToFileURL(formatPath).href}'`],
  [/from ['"]\.\.\/utils\/posCalculations['"]/g, `from '${pathToFileURL(posCalcPath).href}'`],
  [/from ['"]\.\/indexedDb['"]/g, `from '${pathToFileURL(idbMockPath).href}'`],
  [/async function\s+(\w+)\(([\s\S]*?)\)\s*:\s*Promise<[\s\S]*?>\s*\{/g, (_, fn, args) => {
    const clean = args
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => {
        const eqIdx = a.indexOf('=');
        const name = a.slice(0, eqIdx >= 0 ? eqIdx : undefined).split(':')[0].replace(/\?$/, '').trim();
        return eqIdx >= 0 ? `${name} = ${a.slice(eqIdx + 1).trim()}` : name;
      })
      .join(', ');
    return `async function ${fn}(${clean}) {`;
  }],
  [/export async function\s+(\w+)\(([\s\S]*?)\)\s*:\s*Promise<[\s\S]*?>\s*\{/g, (_, fn, args) => {
    const clean = args
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => {
        const eqIdx = a.indexOf('=');
        const name = a.slice(0, eqIdx >= 0 ? eqIdx : undefined).split(':')[0].replace(/\?$/, '').trim();
        return eqIdx >= 0 ? `${name} = ${a.slice(eqIdx + 1).trim()}` : name;
      })
      .join(', ');
    return `export async function ${fn}(${clean}) {`;
  }],
  [/\bparams:\s*\{[\s\S]*?\}\s*\)\s*:\s*Promise<[\s\S]*?>\s*\{/g, 'params) {'],
  [/export async function voidOrReturnSale\([\s\S]*?\)\s*:\s*Promise<Sale>\s*\{/g, 'export async function voidOrReturnSale(saleId, newStatus, reason, userName) {'],
  [/export async function toggleProductActive\([\s\S]*?\)\s*:\s*Promise<Product>\s*\{/g, 'export async function toggleProductActive(productId, active, userName) {'],
  [/export async function toggleProductFavorite\([\s\S]*?\)\s*:\s*Promise<Product>\s*\{/g, 'export async function toggleProductFavorite(productId, isFavorite) {'],
  [/export async function openCashSession\([\s\S]*?\)\s*:\s*Promise<CashSession>\s*\{/g, 'export async function openCashSession(openingAmount, userName, notes = "") {'],
  [/export async function upsertProduct\([\s\S]*?\)\s*:\s*Promise<Product>\s*\{/g, 'export async function upsertProduct(input, userName) {'],
  [/export async function upsertSupplier\([\s\S]*?\)\s*:\s*Promise<Supplier>\s*\{/g, 'export async function upsertSupplier(input, userName) {'],
  [/export async function upsertCustomer\([\s\S]*?\)\s*:\s*Promise<Customer>\s*\{/g, 'export async function upsertCustomer(input, userName) {'],
  [/export async function saveStoreSettings\([\s\S]*?\)\s*:\s*Promise<StoreSettings>\s*\{/g, 'export async function saveStoreSettings(settings, userName) {'],
  [/export async function enqueueSync\([\s\S]*?\)\s*:\s*Promise<SyncQueueItem>\s*\{/g, 'export async function enqueueSync(entityType, payload, clientTxId) {'],
  [/export async function addAuditLog\([\s\S]*?\)\s*:\s*Promise<AuditLog>\s*\{/g, 'export async function addAuditLog(action, entityType, entityId, details, userName) {'],
  [/export async function getReturnedQuantitiesBySaleItem\([\s\S]*?\)\s*:\s*Promise<[^>]+>\s*\{/g, 'export async function getReturnedQuantitiesBySaleItem(saleId) {'],
  [/:\s*\{[^}]*\}\s*\[\]/g, ''],
]);

const repo = await import(pathToFileURL(repoPath).href);

function seedBasicProduct(id = 'prod-1', stock = 10, price = 500, cost = 300) {
  memDb.products.set(id, {
    id,
    name: 'Yerba Mate 1kg',
    barcode: '7790001',
    internal_code: 'YM1',
    category: 'Almacén',
    cost_price: cost,
    sale_price: price,
    margin_percent: 40,
    markup_percent: 66.67,
    stock,
    min_stock: 2,
    supplier: 'Distribuidora',
    active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

test('Caso A: Anulación total de venta en efectivo (con vuelto) con caja abierta y sin caja abierta', async () => {
  clearMemDb();
  seedBasicProduct('prod-1', 10, 500, 300);

  // 1. Con caja abierta
  const session = await repo.openCashSession(1000, 'Cajero 1');
  const sale = await repo.completeSale({
    items: [{ id: 'si-1', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 2, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: 2 * memDb.products.get('prod-1').sale_price }],
    payments: [{ method: 'efectivo', amount: 1500 }], // paga 1500, vuelto 500 => neto efectivo 1000
    discountTotal: 0,
    cashSessionId: session.id,
    userName: 'Cajero 1',
  });
  assert.equal(memDb.products.get('prod-1').stock, 8);
  assert.equal(sale.change_given, 500);

  const voided = await repo.voidOrReturnSale(sale.id, 'voided', 'Error de cobro', 'Encargado');
  assert.equal(voided.status, 'voided');
  assert.equal(memDb.products.get('prod-1').stock, 10);

  // No debe encolar inventory_movement duplicado (solo sale + cash_session + sale_void + cash_movement + audit_logs)
  const queueTypes = Array.from(memDb.sync_queue.values()).map((q) => q.entity_type);
  assert.equal(queueTypes.filter((t) => t === 'sale_void').length, 1);
  // Ni la venta ni la anulación deben encolar inventory_movement duplicado (el backend descuenta/reintegra vía RPC/trigger)
  const invQueueCount = queueTypes.filter((t) => t === 'inventory_movement').length;
  assert.equal(invQueueCount, 0);

  const cashExpenses = Array.from(memDb.cash_movements.values()).filter((m) => m.type === 'expense');
  assert.equal(cashExpenses.length, 1);
  assert.equal(cashExpenses[0].amount, 1000);
  assert.equal(cashExpenses[0].session_id, session.id);

  // 2. Sin caja abierta (cierre histórico intacto + trazabilidad en auditoría)
  await repo.closeCashSession({
    sessionId: session.id,
    countedCash: 1000,
    expectedCash: 1000,
    userName: 'Cajero 1',
  });
  const closedSnapshotBefore = structuredClone(memDb.cash_sessions.get(session.id).close_snapshot);

  const sale2 = await repo.completeSale({
    items: [{ id: 'si-2', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 1, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: memDb.products.get('prod-1').sale_price }],
    payments: [{ method: 'efectivo', amount: 500 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Admin',
  });
  await repo.voidOrReturnSale(sale2.id, 'voided', 'Anulación fuera de turno', 'Admin');

  // El cierre histórico no se altera ni se agrega cash_movement sobre sesión cerrada
  assert.deepEqual(memDb.cash_sessions.get(session.id).close_snapshot, closedSnapshotBefore);
  assert.equal(Array.from(memDb.cash_movements.values()).filter((m) => m.type === 'expense').length, 1);

  const auditVoid2 = Array.from(memDb.audit_logs.values()).find(
    (a) => a.action === 'ANULACION_VENTA' && a.entity_id === sale2.id
  );
  assert.equal(auditVoid2.details.cash_refund_amount, 500);
  assert.equal(auditVoid2.details.cash_refund_status, 'outside_open_cash_session');
});

test('Caso B y C: Anulación de venta en cuenta corriente pura y pago combinado (efectivo + cta. cte.)', async () => {
  clearMemDb();
  seedBasicProduct('prod-1', 20, 1000, 600);
  const cust = await repo.upsertCustomer(
    {
      id: 'cust-1',
      name: 'Juan Pérez',
      dni_cuit: '20111222334',
      phone: '',
      email: '',
      address: '',
      credit_limit: 10000,
      notes: '',
      active: true,
    },
    'Admin'
  );
  const session = await repo.openCashSession(500, 'Cajero 1');

  // Caso B: 100% cuenta corriente
  const saleCC = await repo.completeSale({
    items: [{ id: 'si-1', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 2, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: 2 * memDb.products.get('prod-1').sale_price }], // total 2000
    payments: [{ method: 'cuenta_corriente', amount: 2000 }],
    discountTotal: 0,
    cashSessionId: session.id,
    customerId: cust.id,
    userName: 'Cajero 1',
  });
  assert.equal(memDb.customers.get(cust.id).balance, 2000);

  await repo.voidOrReturnSale(saleCC.id, 'voided', 'Anulación venta fiada', 'Encargado');
  assert.equal(memDb.customers.get(cust.id).balance, 0);
  assert.equal(memDb.products.get('prod-1').stock, 20);
  assert.equal(Array.from(memDb.cash_movements.values()).length, 0);

  // Caso C: pago combinado (efectivo 700 con vuelto 200 => 500 neto + cuenta_corriente 500 => total 1000)
  const saleMix = await repo.completeSale({
    items: [{ id: 'si-2', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 1, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: memDb.products.get('prod-1').sale_price }],
    payments: [
      { method: 'efectivo', amount: 700 },
      { method: 'cuenta_corriente', amount: 500 },
    ],
    discountTotal: 0,
    cashSessionId: session.id,
    customerId: cust.id,
    userName: 'Cajero 1',
  });
  assert.equal(saleMix.change_given, 200);
  assert.equal(memDb.customers.get(cust.id).balance, 500);

  await repo.voidOrReturnSale(saleMix.id, 'voided', 'Anulación combinada', 'Encargado');
  assert.equal(memDb.customers.get(cust.id).balance, 0);
  assert.equal(memDb.products.get('prod-1').stock, 20);
  const cashExp = Array.from(memDb.cash_movements.values()).filter((m) => m.type === 'expense');
  assert.equal(cashExp.length, 1);
  assert.equal(cashExp[0].amount, 500);
});

test('Caso D y G: Bloqueo ante devolución parcial previa y bloqueo de anulaciones simultáneas', async () => {
  clearMemDb();
  seedBasicProduct('prod-1', 10, 500, 300);

  const sale1 = await repo.completeSale({
    items: [{ id: 'si-3', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 3, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: 3 * memDb.products.get('prod-1').sale_price }],
    payments: [{ method: 'efectivo', amount: 1500 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });
  await repo.registerPartialReturn({
    saleId: sale1.id,
    items: [{ saleItemId: sale1.items[0].id, quantity: 1 }],
    reason: 'Envase roto',
    userName: 'Encargado',
  });

  await assert.rejects(
    () => repo.voidOrReturnSale(sale1.id, 'voided', 'Intento anular tras dev parcial', 'Admin'),
    /devoluciones parciales registradas/i
  );
  assert.equal(memDb.sales.get(sale1.id).status, 'completed');
  assert.equal(memDb.products.get('prod-1').stock, 8);

  // Caso G: dos anulaciones simultáneas sobre una venta sin devoluciones
  const sale2 = await repo.completeSale({
    items: [{ id: 'si-2', product_id: 'prod-1', product_name: 'Yerba Mate 1kg', quantity: 1, unit_price: memDb.products.get('prod-1').sale_price, unit_cost: 300, discount: 0, subtotal: memDb.products.get('prod-1').sale_price }],
    payments: [{ method: 'efectivo', amount: 500 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });

  const [r1, r2] = await Promise.allSettled([
    repo.voidOrReturnSale(sale2.id, 'voided', 'Anulación A', 'Admin'),
    repo.voidOrReturnSale(sale2.id, 'voided', 'Anulación B', 'Admin'),
  ]);
  const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
  const rejected = [r1, r2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(memDb.products.get('prod-1').stock, 8);
});

test('Caso E, F y H: Orden offline sale -> sale_void, invariantes en backend/UI y bloqueo ante fallos', () => {
  const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  const syncSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/sync/syncEngine.ts'), 'utf8');
  const uiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/SalesHistoryPage.tsx'), 'utf8');

  // Backend invariants (Casos D, F, G, H)
  assert.match(routesSrc, /router\.post\('\/rpc\/sync_venta_anulacion'/);
  assert.match(routesSrc, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.match(routesSrc, /SELECT \* FROM ventas WHERE client_tx_id = \$1 FOR UPDATE/);
  assert.match(routesSrc, /if \(venta\.estado === 'voided'\)/);
  assert.match(routesSrc, /SELECT COUNT\(\*\)::int AS total FROM devoluciones_venta WHERE venta_id = \$1::uuid/);
  assert.match(routesSrc, /status\(409\)/);
  assert.match(routesSrc, /FROM venta_items WHERE venta_id = \$1::uuid/);
  assert.match(routesSrc, /`void_\$\{venta\.id\}_item_\$\{item\.id\}`/);
  assert.match(routesSrc, /FROM venta_pagos\s+WHERE venta_id = \$1::uuid/);
  assert.match(routesSrc, /`void_\$\{venta\.id\}_cc_return`/);
  assert.match(routesSrc, /ON CONFLICT \(client_tx_id\) DO NOTHING/);
  assert.match(routesSrc, /`void_\$\{venta\.id\}_audit`/);

  // SyncEngine invariants (Caso E: orden sale -> sale_void, recuperación offline y 409)
  assert.match(syncSrc, /entityOrder/);
  assert.match(syncSrc, /blockedSaleClientTxIds/);
  assert.match(syncSrc, /Si la venta fue creada y anulada offline/);
  assert.match(syncSrc, /err instanceof BackendHttpError && err\.status === 409/);

  // UI invariant (Caso D)
  assert.match(uiSrc, /!retSummary &&/);
  assert.match(uiSrc, /outside_open_cash_session|Sin caja abierta/);
});
