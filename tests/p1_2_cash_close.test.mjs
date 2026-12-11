import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function transpileSimpleTs(source, replacements = []) {
  let out = source;
  for (const [pattern, value] of replacements) {
    out = out.replace(pattern, value);
  }
  out = out
    .replace(/import\s+type\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];\n?/g, '')
    .replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+\/types['"];\n?/g, '')
    .replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}\n?/g, '')
    .replace(/interface\s+\w+\s*\{[\s\S]*?\n\}\n?/g, '')
    .replace(/export\s+type\s+\w+\s*=[\s\S]*?;\n?/g, '')
    .replace(/type\s+\w+\s*=[\s\S]*?;\n?/g, '')
    .replace(/const\s+(\w+)\s*:\s*[^=]+=/g, 'const $1 =')
    .replace(/let\s+(\w+)\s*:\s*[^=]+=/g, 'let $1 =')
    .replace(/:\s*Record<[^>]+>/g, '')
    .replace(/Omit<[^>]+>(?:\s*&\s*\{[^}]*\})?/g, 'any')
    .replace(/Exclude<[^>]+>/g, 'any')
    .replace(/\b(idbGetAll|idbGet|idbPut|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1')
    .replace(/\s+as\s+[A-Za-z0-9_<>\[\]\| '"]+/g, '')
    .replace(/PaymentValidationResult\s*&\s*\{[\s\S]*?\}/g, 'any');

  const stripArgs = (args) =>
    args
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
      .map((a) => {
        const eqIdx = a.indexOf('=');
        const name = a.slice(0, eqIdx >= 0 ? eqIdx : undefined).split(':')[0].replace(/\?$/, '').trim();
        return eqIdx >= 0 ? `${name} = ${a.slice(eqIdx + 1).trim()}` : name;
      })
      .join(', ');

  out = out.replace(
    /export async function\s+(\w+)\(([\s\S]*?)\)\s*:\s*Promise<[\s\S]*?>\s*\{/g,
    (_, fn, args) => `export async function ${fn}(${stripArgs(args)}) {`
  );
  out = out.replace(
    /async function\s+(\w+)\(([\s\S]*?)\)\s*:\s*Promise<[\s\S]*?>\s*\{/g,
    (_, fn, args) => `async function ${fn}(${stripArgs(args)}) {`
  );
  out = out.replace(
    /export function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g,
    (_, fn, args) => `export function ${fn}(${stripArgs(args)}) {`
  );
  return out;
}

const formatStub = `
let seq = 0;
export function generateUUID() {
  seq += 1;
  return '00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
}
export function getDeviceId() {
  return 'term-p1-2';
}
export function calculateGrossMarginPercent(cost, sale) { return sale > 0 ? Number((((sale - cost) / sale) * 100).toFixed(2)) : 0; }
export function calculateMarkupPercent(cost, sale) { return cost > 0 ? Number((((sale - cost) / cost) * 100).toFixed(2)) : 0; }
export function generateReceiptNumber() {
  return 'T-' + String(seq + 1).padStart(6, '0');
}
`;

const memDb = {
  products: new Map(),
  sales: new Map(),
  sale_returns: new Map(),
  inventory_movements: new Map(),
  cash_sessions: new Map(),
  cash_movements: new Map(),
  suppliers: new Map(),
  purchases: new Map(),
  supplier_movements: new Map(),
  customers: new Map(),
  customer_movements: new Map(),
  audit_logs: new Map(),
  sync_queue: new Map(),
  settings: new Map(),
};

function clearMemDb() {
  for (const m of Object.values(memDb)) m.clear();
}

const idbMockCode = `
export const memDb = globalThis.__P1_2_MEM_DB__;
export async function idbGet(store, id) {
  return memDb[store].get(id);
}
export async function idbGetAll(store) {
  return Array.from(memDb[store].values());
}
export async function idbPut(store, val) {
  memDb[store].set(val.id, structuredClone(val));
  return val;
}
`;

globalThis.__P1_2_MEM_DB__ = memDb;

const tmpFormat = path.join(ROOT, 'tests/.tmp_p1_2_format.mjs');
const tmpIdb = path.join(ROOT, 'tests/.tmp_p1_2_idb.mjs');
const tmpPosCalc = path.join(ROOT, 'tests/.tmp_p1_2_posCalc.mjs');
const tmpRepo = path.join(ROOT, 'tests/.tmp_p1_2_repo.mjs');

fs.writeFileSync(tmpFormat, formatStub);
fs.writeFileSync(tmpIdb, idbMockCode);

const posCalcSrc = fs.readFileSync(path.join(ROOT, 'src/utils/posCalculations.ts'), 'utf8');
fs.writeFileSync(tmpPosCalc, transpileSimpleTs(posCalcSrc));

const repoSrc = fs.readFileSync(path.join(ROOT, 'src/db/repository.ts'), 'utf8');
const repoClean = transpileSimpleTs(repoSrc, [
  [/\.\/indexedDb/g, './.tmp_p1_2_idb.mjs'],
  [/\.\.\/utils\/format/g, './.tmp_p1_2_format.mjs'],
  [/\.\.\/utils\/posCalculations/g, './.tmp_p1_2_posCalc.mjs'],
]);
fs.writeFileSync(tmpRepo, repoClean);

const posCalc = await import(`./.tmp_p1_2_posCalc.mjs?t=${Date.now()}`);
const repo = await import(`./.tmp_p1_2_repo.mjs?t=${Date.now()}`);

function seedProduct(id, price, cost = 300, stock = 20) {
  memDb.products.set(id, {
    id,
    name: `Producto ${id}`,
    barcode: `779${id}`,
    internal_code: id,
    category: 'General',
    cost_price: cost,
    sale_price: price,
    margin_percent: 40,
    markup_percent: 66.67,
    stock,
    min_stock: 2,
    supplier: 'Proveedor',
    active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

test('A: Venta en efectivo y devolución parcial en efectivo descuentan correctamente en vivo y al cerrar', async () => {
  clearMemDb();
  seedProduct('p1', 500, 300, 10);

  const session = await repo.openCashSession(1000, 'Cajero 1');
  const sale = await repo.completeSale({
    items: [
      { id: 'si-1', product_id: 'p1', product_name: 'Producto p1', quantity: 2, unit_price: 500, unit_cost: 300, discount: 0, subtotal: 1000 },
    ],
    payments: [{ method: 'efectivo', amount: 1500 }], // vuelto 500 -> neto 1000
    discountTotal: 0,
    cashSessionId: session.id,
    userName: 'Cajero 1',
  });

  // Devolución parcial de 1 unidad ($500 en efectivo)
  const ret = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'si-1', quantity: 1 }],
    reason: 'Producto dañado',
    userName: 'Encargado',
  });
  assert.equal(ret.cash_refund_amount, 500);
  assert.equal(ret.cash_session_id, session.id);

  const liveSummary = posCalc.computeCashSessionSummary({
    session,
    sales: Array.from(memDb.sales.values()),
    saleReturns: Array.from(memDb.sale_returns.values()),
    cashMovements: Array.from(memDb.cash_movements.values()),
  });

  // 1000 inicial + 1000 venta - 500 devolución = 1500
  assert.equal(liveSummary.cashSalesGross, 1000);
  assert.equal(liveSummary.cashReturnsTotal, 500);
  assert.equal(liveSummary.cashSalesNet, 500);
  assert.equal(liveSummary.expectedCash, 1500);

  const closed = await repo.closeCashSession({
    sessionId: session.id,
    countedCash: 1500,
    userName: 'Cajero 1',
  });
  assert.equal(closed.expected_cash, 1500);
  assert.equal(closed.difference, 0);
  assert.equal(closed.close_snapshot.cash_returns_total, 500);
  assert.equal(closed.close_snapshot.cash_sales_gross, 1000);
  assert.equal(closed.close_snapshot.cash_sales_net, 500);
});

test('B: Venta completamente devuelta mediante varias devoluciones parciales (completed -> returned)', async () => {
  clearMemDb();
  seedProduct('p2', 400, 200, 10);

  const session = await repo.openCashSession(2000, 'Cajero 1');
  const sale = await repo.completeSale({
    items: [
      { id: 'si-2', product_id: 'p2', product_name: 'Producto p2', quantity: 3, unit_price: 400, unit_cost: 200, discount: 0, subtotal: 1200 },
    ],
    payments: [{ method: 'efectivo', amount: 1200 }],
    discountTotal: 0,
    cashSessionId: session.id,
    userName: 'Cajero 1',
  });

  await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'si-2', quantity: 1 }],
    reason: 'Devolución 1',
    userName: 'Encargado',
  });
  assert.equal(memDb.sales.get(sale.id).status, 'completed');

  await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'si-2', quantity: 2 }],
    reason: 'Devolución 2 completa',
    userName: 'Encargado',
  });
  // La venta pasó a status === 'returned'
  assert.equal(memDb.sales.get(sale.id).status, 'returned');

  const closed = await repo.closeCashSession({
    sessionId: session.id,
    countedCash: 2000,
    userName: 'Cajero 1',
  });
  // 2000 inicial + 1200 bruto - 1200 devuelto = 2000
  assert.equal(closed.close_snapshot.sales_count, 1);
  assert.equal(closed.close_snapshot.cash_sales_gross, 1200);
  assert.equal(closed.close_snapshot.cash_returns_total, 1200);
  assert.equal(closed.close_snapshot.cash_sales_net, 0);
  assert.equal(closed.expected_cash, 2000);
  assert.equal(closed.difference, 0);
});

test('C: Venta a cuenta corriente con devolución parcial no descuenta efectivo de caja', async () => {
  clearMemDb();
  seedProduct('p3', 1000, 600, 10);
  const cust = await repo.upsertCustomer({
    id: 'cust-1',
    name: 'Cliente Fiado',
    dni_cuit: '20111222333',
    phone: '',
    email: '',
    address: '',
    credit_limit: 10000,
    balance: 0,
    active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const session = await repo.openCashSession(1500, 'Cajero 1');
  const sale = await repo.completeSale({
    items: [
      { id: 'si-3', product_id: 'p3', product_name: 'Producto p3', quantity: 2, unit_price: 1000, unit_cost: 600, discount: 0, subtotal: 2000 },
    ],
    payments: [{ method: 'cuenta_corriente', amount: 2000 }],
    discountTotal: 0,
    customerId: cust.id,
    cashSessionId: session.id,
    userName: 'Cajero 1',
  });

  const ret = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'si-3', quantity: 1 }],
    reason: 'Ajuste fiado',
    userName: 'Encargado',
  });
  assert.equal(ret.credit_refund_amount, 1000);
  assert.equal(ret.cash_refund_amount, 0);

  const closed = await repo.closeCashSession({
    sessionId: session.id,
    countedCash: 1500,
    userName: 'Cajero 1',
  });
  assert.equal(closed.close_snapshot.cash_returns_total, 0);
  assert.equal(closed.expected_cash, 1500);
  assert.equal(closed.difference, 0);
});

test('D: Evita doble descuento si existe un cash_movement asociado a la devolución', async () => {
  clearMemDb();
  seedProduct('p4', 800, 400, 10);

  const session = await repo.openCashSession(1000, 'Cajero 1');
  const sale = await repo.completeSale({
    items: [
      { id: 'si-4', product_id: 'p4', product_name: 'Producto p4', quantity: 2, unit_price: 800, unit_cost: 400, discount: 0, subtotal: 1600 },
    ],
    payments: [{ method: 'efectivo', amount: 1600 }],
    discountTotal: 0,
    cashSessionId: session.id,
    userName: 'Cajero 1',
  });

  const ret = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'si-4', quantity: 1 }],
    reason: 'Devolución con movimiento manual',
    userName: 'Encargado',
  });

  // Simular que existe un cash_movement asociado a esta devolución
  memDb.cash_movements.set('cm-assoc-1', {
    id: 'cm-assoc-1',
    client_tx_id: `${ret.client_tx_id}_cash_ret`,
    session_id: session.id,
    type: 'expense',
    amount: 800,
    payment_method: 'efectivo',
    reason: `Reintegro devolución ${ret.client_tx_id}`,
    user_name: 'Encargado',
    synced: false,
    created_at: new Date().toISOString(),
  });

  const summary = posCalc.computeCashSessionSummary({
    session,
    sales: Array.from(memDb.sales.values()),
    saleReturns: Array.from(memDb.sale_returns.values()),
    cashMovements: Array.from(memDb.cash_movements.values()),
  });

  // 1000 inicial + 1600 venta - 800 (una sola vez, no 1600) = 1800
  assert.equal(summary.cashReturnsTotal, 800);
  assert.equal(summary.cashReturnsAlreadyInMovements, 800);
  assert.equal(summary.expectedCash, 1800);
});

test('E y F: Cierres históricos permanecen intactos y la anulación total P0 sigue funcionando sin regresiones', async () => {
  clearMemDb();
  seedProduct('p5', 500, 300, 10);

  // Cierre histórico previo congelado
  const session1 = await repo.openCashSession(1000, 'Cajero 1');
  const sale1 = await repo.completeSale({
    items: [
      { id: 'si-5a', product_id: 'p5', product_name: 'Producto p5', quantity: 1, unit_price: 500, unit_cost: 300, discount: 0, subtotal: 500 },
    ],
    payments: [{ method: 'efectivo', amount: 500 }],
    discountTotal: 0,
    cashSessionId: session1.id,
    userName: 'Cajero 1',
  });
  await repo.closeCashSession({
    sessionId: session1.id,
    countedCash: 1500,
    userName: 'Cajero 1',
  });
  const historicalSnapshotBefore = structuredClone(memDb.cash_sessions.get(session1.id).close_snapshot);

  // Nueva sesión abierta: devolución de sale1 y anulación total P0 de sale2
  const session2 = await repo.openCashSession(2000, 'Cajero 2');
  await repo.registerPartialReturn({
    saleId: sale1.id,
    items: [{ saleItemId: 'si-5a', quantity: 1 }],
    reason: 'Devolución en turno siguiente',
    userName: 'Encargado',
  });

  // El cierre histórico de session1 NO cambia
  assert.deepEqual(memDb.cash_sessions.get(session1.id).close_snapshot, historicalSnapshotBefore);

  // P0: venta y anulación total dentro de session2
  const sale2 = await repo.completeSale({
    items: [
      { id: 'si-5b', product_id: 'p5', product_name: 'Producto p5', quantity: 1, unit_price: 500, unit_cost: 300, discount: 0, subtotal: 500 },
    ],
    payments: [{ method: 'efectivo', amount: 500 }],
    discountTotal: 0,
    cashSessionId: session2.id,
    userName: 'Cajero 2',
  });
  const voided = await repo.voidOrReturnSale(sale2.id, 'voided', 'Error de cobro P0', 'Admin');
  assert.equal(voided.status, 'voided');

  // En session2: 2000 inicial - 500 devolución de sale1 - 500 egreso P0 de sale2 = 1000
  const closed2 = await repo.closeCashSession({
    sessionId: session2.id,
    countedCash: 1000,
    userName: 'Cajero 2',
  });
  assert.equal(closed2.close_snapshot.cash_returns_total, 500);
  assert.equal(closed2.expected_cash, 1000);
  assert.deepEqual(memDb.cash_sessions.get(session1.id).close_snapshot, historicalSnapshotBefore);
});
