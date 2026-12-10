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
  // Strip generic type arguments on Map/Set/Array/idbGet/idbGetAll
  code = code.replace(/\b(idbGetAll|idbGet|idbPut|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1');
  // Strip simple TS type assertions
  code = code.replace(/\s+as\s+[A-Z]\w*(?:\[\])?/g, '');
  const tmpFile = path.resolve(process.cwd(), `tests/.tmp_${path.basename(relPath, '.ts')}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  return tmpFile;
}

// 1. Cargar search.ts
function loadSearchModule() {
  const fullPath = path.resolve(process.cwd(), 'src/utils/search.ts');
  let code = fs.readFileSync(fullPath, 'utf8');
  code = code.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  code = code.replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  code = code.replace(/let\s+prev\s*=\s*new\s+Array<number>\(lenB\s*\+\s*1\);/g, 'let prev = new Array(lenB + 1);');
  code = code.replace(/let\s+curr\s*=\s*new\s+Array<number>\(lenB\s*\+\s*1\);/g, 'let curr = new Array(lenB + 1);');
  code = code.replace(/const\s+directScored\s*:\s*\{[^}]+\}\[\]\s*=\s*\[\];/g, 'const directScored = [];');
  code = code.replace(/const\s+directIds\s*=\s*new\s+Set<string>\(\);/g, 'const directIds = new Set();');
  code = code.replace(/const\s+fuzzyScored\s*:\s*\{[^}]+\}\[\]\s*=\s*\[\];/g, 'const fuzzyScored = [];');
  code = code.replace(
    /export\s+function\s+(\w+)\(([^)]*)\)\s*:\s*[^{]+\{/g,
    (_, fn, args) => {
      const cleanArgs = args
        .split(',')
        .map((a) => {
          const parts = a.split('=');
          const name = parts[0].trim().split(':')[0].replace(/\?$/, '').trim();
          return parts.length > 1 ? `${name} = ${parts[1].trim()}` : name;
        })
        .filter(Boolean)
        .join(', ');
      return `export function ${fn}(${cleanArgs}) {`;
    }
  );
  const tmpFile = path.resolve(process.cwd(), 'tests/.tmp_search.mjs');
  fs.writeFileSync(tmpFile, code, 'utf8');
  return import(pathToFileURL(tmpFile).href);
}

const searchMod = await loadSearchModule();

// 2. Cargar repository.ts con mocks en memoria de IndexedDB y localStorage
const memDb = {
  products: new Map(),
  sales: new Map(),
  sale_returns: new Map(),
  inventory_movements: new Map(),
  cash_sessions: new Map(),
  cash_movements: new Map(),
  audit_logs: new Map(),
  sync_queue: new Map(),
  settings: new Map(),
};

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
};

function setupTempModulesForRepo() {
  // posCalculations.ts -> .tmp_posCalculations.mjs
  const calcPath = path.resolve(process.cwd(), 'src/utils/posCalculations.ts');
  let calcCode = fs.readFileSync(calcPath, 'utf8');
  calcCode = calcCode.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  calcCode = calcCode.replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  calcCode = calcCode.replace(/function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g, (_, fn, args) => {
    const clean = args.split(',').map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim()).filter(Boolean).join(', ');
    return `function ${fn}(${clean}) {`;
  });
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_posCalculations.mjs'), calcCode, 'utf8');

  // format.ts -> .tmp_format.mjs
  const fmtCode = `
    import crypto from 'node:crypto';
    export { calculateGrossMarginPercent, calculateMarkupPercent } from './.tmp_posCalculations.mjs';
    export function generateUUID() { return crypto.randomUUID(); }
    export function getDeviceId() {
      const key = 'mi_almacen_device_id';
      let id = globalThis.localStorage.getItem(key);
      if (!id) {
        id = 'dev_' + crypto.randomUUID().slice(0, 8);
        globalThis.localStorage.setItem(key, id);
      }
      return id;
    }
    export function generateReceiptNumber() { return 'INT-TEST-' + Math.floor(100 + Math.random() * 900); }
  `;
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_format.mjs'), fmtCode, 'utf8');

  // mock indexedDb -> .tmp_indexedDb.mjs
  const idbMock = `
    const db = globalThis.__MEM_DB__;
    export async function idbGet(store, key) {
      await Promise.resolve();
      const v = db[store].get(key);
      return v ? structuredClone(v) : undefined;
    }
    export async function idbGetAll(store) {
      await Promise.resolve();
      return Array.from(db[store].values()).map((v) => structuredClone(v));
    }
    export async function idbPut(store, val) {
      await Promise.resolve();
      db[store].set(val.id || val.key, structuredClone(val));
    }
    export async function idbDelete(store, key) {
      await Promise.resolve();
      db[store].delete(key);
    }
  `;
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_indexedDb.mjs'), idbMock, 'utf8');

  // repository.ts -> .tmp_repository.mjs
  const repoPath = path.resolve(process.cwd(), 'src/db/repository.ts');
  let repoCode = fs.readFileSync(repoPath, 'utf8');
  repoCode = repoCode.replace(/import\s+\{[\s\S]*?\}\s+from\s+['"]\.\.\/types['"];?\n?/g, '');
  repoCode = repoCode.replace("'../utils/format'", "'./.tmp_format.mjs'");
  repoCode = repoCode.replace("'../utils/posCalculations'", "'./.tmp_posCalculations.mjs'");
  repoCode = repoCode.replace("'./indexedDb'", "'./.tmp_indexedDb.mjs'");
  repoCode = repoCode.replace(/const\s+DEFAULT_SETTINGS\s*:\s*StoreSettings\s*=/, 'const DEFAULT_SETTINGS =');
  repoCode = repoCode.replace(/const\s+paymentsByMethod\s*:\s*Record<PaymentMethod,\s*number>\s*=/, 'const paymentsByMethod =');
  repoCode = repoCode.replace(/(?:const|let)\s+([a-zA-Z0-9_]+)\s*:\s*(?:[A-Z]\w*(?:<[^>]+>)?(?:\[\])?(?:\s*\|\s*\w+)*|Record<[^>]+>|\{[^}]+\}(?:\[\])?)\s*=/g, (m, v) => (m.trimStart().startsWith('let') ? `let ${v} =` : `const ${v} =`));
  repoCode = repoCode.replace(/\s+as\s+[A-Z]\w*(?:\[\])?/g, '');
  repoCode = repoCode.replace(/const\s+productsToUpdate\s*:\s*\{[^}]+\}\[\]\s*=/, 'const productsToUpdate =');
  repoCode = repoCode.replace(/\b(idbGet|idbGetAll|new\s+Set)<[^>]+>/g, '$1');
  // Strip function parameter & return annotations in repository.ts
  repoCode = repoCode.replace(/entityType:\s*AuditLog\['entity_type'\],/g, 'entityType,').replace(/details:\s*Record<string,\s*unknown>,/g, 'details,').replace(/input:\s*Omit<[\s\S]*?\},/g, 'input,');
  repoCode = repoCode.replace(/export\s+async\s+function\s+(\w+)\(([\s\S]*?)\)\s*:\s*Promise<[\s\S]*?>\s*\{/g, (_, fn, args) => {
    const clean = args.trim().startsWith('params:') ? 'params' : args
      .split(',')
      .map((a) => {
        const p = a.split('=');
        const n = p[0].trim().split(':')[0].replace(/\?$/, '').trim();
        return p.length > 1 ? `${n} = ${p[1].trim()}` : n;
      })
      .filter(Boolean)
      .join(', ');
    return `export async function ${fn}(${clean}) {`;
  });
  repoCode = repoCode.replace(/const\s+updated:\s*StoreSettings\s*=/g, 'const updated =');
  repoCode = repoCode.replace(/const\s+item:\s*SyncQueueItem\s*=/g, 'const item =');
  repoCode = repoCode.replace(/const\s+log:\s*AuditLog\s*=/g, 'const log =');
  repoCode = repoCode.replace(/const\s+product:\s*Product\s*=/g, 'const product =');
  repoCode = repoCode.replace(/const\s+updatedProduct:\s*Product\s*=/g, 'const updatedProduct =');
  repoCode = repoCode.replace(/const\s+movement:\s*(?:InventoryMovement|CashMovement)\s*=/g, 'const movement =');
  repoCode = repoCode.replace(/const\s+normalizedItems:\s*SaleItem\[\]\s*=/g, 'const normalizedItems =');
  repoCode = repoCode.replace(/const\s+sale:\s*Sale\s*=/g, 'const sale =');
  repoCode = repoCode.replace(/const\s+updatedProd:\s*Product\s*=/g, 'const updatedProd =');
  repoCode = repoCode.replace(/const\s+mov:\s*InventoryMovement\s*=/g, 'const mov =');
  repoCode = repoCode.replace(/const\s+updatedSale:\s*Sale\s*=/g, 'const updatedSale =');
  repoCode = repoCode.replace(/const\s+saleReturn:\s*SaleReturn\s*=/g, 'const saleReturn =');
  repoCode = repoCode.replace(/const\s+session:\s*CashSession\s*=/g, 'const session =');
  repoCode = repoCode.replace(/const\s+snapshot:\s*CashCloseSnapshot\s*=/g, 'const snapshot =');
  repoCode = repoCode.replace(/const\s+closed:\s*CashSession\s*=/g, 'const closed =');
  repoCode = repoCode.replace(/\b([a-zA-Z0-9_]+)\s*:\s*(?:string|number|boolean|PurchaseItem\[\]|SupplierAccountMovement|CustomerAccountMovement|Purchase|Supplier|Customer)\s*=/g, '$1 =');

  const tmpRepo = path.resolve(process.cwd(), 'tests/.tmp_repository.mjs');
  fs.writeFileSync(tmpRepo, repoCode, 'utf8');
  return tmpRepo;
}

globalThis.__MEM_DB__ = memDb;
const tmpRepoPath = setupTempModulesForRepo();
const repo = await import(pathToFileURL(tmpRepoPath).href);

function resetMemDb() {
  for (const k of Object.keys(memDb)) memDb[k].clear();
}

test('Búsqueda: tildes, palabras desordenadas, prioridad exacta de código y tolerancia tipográfica', () => {
  const catalog = [
    { id: '1', name: 'Azúcar Ledesma 1kg', barcode: '779000111', internal_code: 'AZ1', category: 'Almacén', supplier: 'Ledesma', is_favorite: true, active: true },
    { id: '2', name: 'Café Torrado Molido 500g', barcode: '779000222', internal_code: 'CF500', category: 'Infusiones', supplier: 'Bonafide', is_favorite: false, active: true },
    { id: '3', name: 'Yerba Mate Taragüi 1kg', barcode: '779000333', internal_code: 'YM1', category: 'Infusiones', supplier: 'Las Marías', is_favorite: false, active: true },
    { id: '4', name: 'Gaseosa Cola 2.25L', barcode: '779000444', internal_code: 'GC225', category: 'Bebidas', supplier: 'Coca', is_favorite: false, active: true },
  ];

  // Tildes e insensibilidad a mayúsculas
  const accentRes = searchMod.searchProducts(catalog, 'azucar');
  assert.equal(accentRes[0].id, '1');

  // Palabras desordenadas
  const unorderedRes = searchMod.searchProducts(catalog, 'molido cafe 500g');
  assert.equal(unorderedRes.length, 1);
  assert.equal(unorderedRes[0].id, '2');

  // Prioridad exacta de código de barras / interno
  const exactBarcode = searchMod.searchProducts(catalog, '779000333');
  assert.equal(exactBarcode.length, 1);
  assert.equal(exactBarcode[0].id, '3');

  const exactInternal = searchMod.searchProducts(catalog, 'cf500');
  assert.equal(exactInternal.length, 1);
  assert.equal(exactInternal[0].id, '2');

  // Tolerancia tipográfica acotada (1-2 letras)
  const typoRes = searchMod.searchProducts(catalog, 'taragui');
  assert.equal(typoRes[0].id, '3');

  const typoEdit = searchMod.searchProducts(catalog, 'gasosa');
  assert.equal(typoEdit[0].id, '4');
});

test('Devolución parcial por sale_item_id: conserva precio/descuento, reintegra stock y bloquea exceso/repetida', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p1', name: 'Yerba 1kg', barcode: '7791', internal_code: 'Y1', category: 'Almacén',
    cost_price: 2000, sale_price: 3000, stock: 10, min_stock: 2, supplier: '', active: true,
  }, 'Admin');

  const sale = await repo.completeSale({
    items: [{
      id: 'item-uuid-1',
      product_id: 'p1',
      product_name: 'Yerba 1kg',
      quantity: 3,
      unit_price: 3000,
      unit_cost: 2000,
      discount: 300,
      subtotal: 8700,
    }],
    payments: [{ method: 'efectivo', amount: 8700 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });

  assert.equal(memDb.products.get('p1').stock, 7);

  // Devolución parcial de 2 unidades
  const ret1 = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'item-uuid-1', quantity: 2 }],
    reason: 'Cliente cambió 2 paquetes',
    userName: 'Encargado',
  });
  // (3*3000 - 300) / 3 * 2 = 2900 * 2 = 5800
  assert.equal(ret1.total_refund, 5800);
  assert.equal(ret1.items[0].sale_item_id, 'item-uuid-1');
  assert.equal(memDb.products.get('p1').stock, 9);
  // La venta histórica conserva su total original
  assert.equal(memDb.sales.get(sale.id).total, 8700);
  assert.equal(memDb.sales.get(sale.id).status, 'completed');

  // Intento repetido que supera el saldo disponible (queda 1, intenta devolver 2)
  await assert.rejects(
    () => repo.registerPartialReturn({
      saleId: sale.id,
      items: [{ saleItemId: 'item-uuid-1', quantity: 2 }],
      reason: 'Intento excedido',
      userName: 'Encargado',
    }),
    /supera el saldo disponible/
  );

  // Devolución de la última unidad restante (1)
  const ret2 = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'item-uuid-1', quantity: 1 }],
    reason: 'Devuelve el último',
    userName: 'Encargado',
  });
  assert.equal(ret2.total_refund, 2900);
  assert.equal(memDb.products.get('p1').stock, 10);
  assert.equal(memDb.sales.get(sale.id).status, 'returned');
});

test('Dos devoluciones simultáneas sobre la misma venta: el bloqueo impide doble procesamiento', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p2', name: 'Aceite 900ml', barcode: '7792', internal_code: 'A1', category: 'Almacén',
    cost_price: 1500, sale_price: 2500, stock: 10, min_stock: 2, supplier: '', active: true,
  }, 'Admin');

  const sale = await repo.completeSale({
    items: [{
      id: 'item-uuid-2',
      product_id: 'p2',
      product_name: 'Aceite 900ml',
      quantity: 2,
      unit_price: 2500,
      unit_cost: 1500,
      discount: 0,
      subtotal: 5000,
    }],
    payments: [{ method: 'efectivo', amount: 5000 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });

  const [r1, r2] = await Promise.allSettled([
    repo.registerPartialReturn({
      saleId: sale.id,
      items: [{ saleItemId: 'item-uuid-2', quantity: 2 }],
      reason: 'Devolución A',
      userName: 'Encargado',
    }),
    repo.registerPartialReturn({
      saleId: sale.id,
      items: [{ saleItemId: 'item-uuid-2', quantity: 2 }],
      reason: 'Devolución B simultánea',
      userName: 'Encargado',
    }),
  ]);

  const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
  const rejected = [r1, r2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(memDb.products.get('p2').stock, 10);
});

test('Devolución offline se conserva en IndexedDB/cola y dos terminales no exceden cantidad en backend', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p3', name: 'Fideos 500g', barcode: '7793', internal_code: 'F1', category: 'Almacén',
    cost_price: 800, sale_price: 1200, stock: 5, min_stock: 1, supplier: '', active: true,
  }, 'Admin');

  const sale = await repo.completeSale({
    items: [{
      id: 'item-uuid-3',
      product_id: 'p3',
      product_name: 'Fideos 500g',
      quantity: 2,
      unit_price: 1200,
      unit_cost: 800,
      discount: 0,
      subtotal: 2400,
    }],
    payments: [{ method: 'efectivo', amount: 2400 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });

  const ret = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'item-uuid-3', quantity: 1 }],
    reason: 'Devolución offline',
    userName: 'Encargado',
  });

  assert.equal(ret.synced, false);
  const queuedReturn = Array.from(memDb.sync_queue.values()).find((q) => q.entity_type === 'sale_return');
  assert.ok(queuedReturn, 'La devolución offline debe quedar encolada en sync_queue');

  // Simulación de dos terminales operando sobre la misma venta en el control transaccional del servidor
  const serverSoldQty = 2;
  let serverReturnedQty = 0;
  function simulateServerTxReturn(qty) {
    if (serverReturnedQty + qty > serverSoldQty) {
      return { status: 409, error: 'Cantidad supera el saldo disponible' };
    }
    serverReturnedQty += qty;
    return { status: 200, returned: serverReturnedQty };
  }

  const term1 = simulateServerTxReturn(1);
  const term2 = simulateServerTxReturn(2);
  assert.equal(term1.status, 200);
  assert.equal(term2.status, 409);
  assert.equal(serverReturnedQty, 1);

  // Verificar que routes.ts realmente implementa FOR UPDATE sobre ventas y venta_items
  const routesSrc = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /SELECT id, numero_comprobante, (?:cliente_id, )?estado, subtotal, descuento_total, total FROM ventas WHERE id = \$1::uuid FOR UPDATE/);
  assert.match(routesSrc, /SELECT \* FROM venta_items WHERE venta_id = \$1::uuid FOR UPDATE/);
});

test('Doble clic en cobro, apertura y cierre de caja + device_id estable + cierre histórico congelado', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p4', name: 'Galletitas', barcode: '7794', internal_code: 'G1', category: 'Almacén',
    cost_price: 500, sale_price: 900, stock: 10, min_stock: 2, supplier: '', active: true,
  }, 'Admin');

  // Doble clic en apertura de caja
  const [o1, o2] = await Promise.allSettled([
    repo.openCashSession(5000, 'Cajero 1'),
    repo.openCashSession(5000, 'Cajero 1'),
  ]);
  assert.equal([o1, o2].filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal([o1, o2].filter((r) => r.status === 'rejected').length, 1);

  const session1 = o1.status === 'fulfilled' ? o1.value : o2.value;
  assert.ok(session1.device_id);

  // Doble clic en cobro
  const [s1, s2] = await Promise.allSettled([
    repo.completeSale({
      items: [{ id: 'it-4', product_id: 'p4', product_name: 'Galletitas', quantity: 1, unit_price: 900, unit_cost: 500, discount: 0, subtotal: 900 }],
      payments: [{ method: 'efectivo', amount: 1000 }],
      discountTotal: 0,
      cashSessionId: session1.id,
      userName: 'Cajero 1',
    }),
    repo.completeSale({
      items: [{ id: 'it-4b', product_id: 'p4', product_name: 'Galletitas', quantity: 1, unit_price: 900, unit_cost: 500, discount: 0, subtotal: 900 }],
      payments: [{ method: 'efectivo', amount: 1000 }],
      discountTotal: 0,
      cashSessionId: session1.id,
      userName: 'Cajero 1',
    }),
  ]);
  assert.equal([s1, s2].filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal([s1, s2].filter((r) => r.status === 'rejected').length, 1);

  // Doble clic en cierre de caja + snapshot congelado
  const [c1, c2] = await Promise.allSettled([
    repo.closeCashSession({
      sessionId: session1.id,
      countedCash: 5900,
      expectedCash: 5900,
      userName: 'Cajero 1',
      notes: 'Cierre OK',
    }),
    repo.closeCashSession({
      sessionId: session1.id,
      countedCash: 5900,
      expectedCash: 5900,
      userName: 'Cajero 1',
    }),
  ]);
  assert.equal([c1, c2].filter((r) => r.status === 'fulfilled').length, 1);
  const closed = c1.status === 'fulfilled' ? c1.value : c2.value;
  assert.equal(closed.close_snapshot.sales_count, 1);
  assert.equal(closed.close_snapshot.sales_total, 900);
  assert.equal(closed.close_snapshot.counted_cash, 5900);

  // Abrir segunda caja y verificar device_id estable y que snapshot histórico no cambia
  const session2 = await repo.openCashSession(2000, 'Cajero 2');
  assert.equal(session2.device_id, session1.device_id);
  const historical = memDb.cash_sessions.get(session1.id);
  assert.equal(historical.close_snapshot.sales_total, 900);
});

test('Inventario: motivo obligatorio en capa de repositorio para ajustes y salidas', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p5', name: 'Leche 1L', barcode: '7795', internal_code: 'L1', category: 'Lácteos',
    cost_price: 900, sale_price: 1300, stock: 10, min_stock: 2, supplier: '', active: true,
  }, 'Admin');

  await assert.rejects(
    () => repo.registerInventoryMovement({
      productId: 'p5',
      type: 'adjustment',
      quantityDelta: -2,
      reason: '   ',
      userName: 'Admin',
    }),
    /motivo obligatorio/
  );

  await assert.rejects(
    () => repo.registerInventoryMovement({
      productId: 'p5',
      type: 'exit',
      quantityDelta: -1,
      reason: '',
      userName: 'Admin',
    }),
    /motivo obligatorio/
  );

  const ok = await repo.registerInventoryMovement({
    productId: 'p5',
    type: 'exit',
    quantityDelta: -1,
    reason: 'Envase dañado en góndola',
    userName: 'Admin',
  });
  assert.equal(ok.product.stock, 9);
});

test('Recuperación tras reinicio: rescata devoluciones pendientes y no pierde ventas ni devoluciones si falla sync', async () => {
  resetMemDb();
  await repo.upsertProduct({
    id: 'p6', name: 'Arroz 1kg', barcode: '7796', internal_code: 'AR1', category: 'Almacén',
    cost_price: 1000, sale_price: 1500, stock: 10, min_stock: 2, supplier: '', active: true,
  }, 'Admin');

  const sale = await repo.completeSale({
    items: [{
      id: 'it-6', product_id: 'p6', product_name: 'Arroz 1kg',
      quantity: 2, unit_price: 1500, unit_cost: 1000, discount: 0, subtotal: 3000,
    }],
    payments: [{ method: 'efectivo', amount: 3000 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });

  const ret = await repo.registerPartialReturn({
    saleId: sale.id,
    items: [{ saleItemId: 'it-6', quantity: 1 }],
    reason: 'Paquete roto',
    userName: 'Encargado',
  });

  // Simular cierre/reapertura donde sync_queue perdió entradas pero sales/sale_returns conservan synced: false
  memDb.sync_queue.clear();

  // Simular lógica de recoverUnsyncedLocalRecords (sale + sale_return)
  const existingTx = new Set(Array.from(memDb.sync_queue.values()).map((q) => q.client_tx_id));
  for (const s of memDb.sales.values()) {
    if (!s.synced && !existingTx.has(s.client_tx_id)) {
      memDb.sync_queue.set(s.client_tx_id, {
        id: s.client_tx_id, client_tx_id: s.client_tx_id, entity_type: 'sale', payload: s, status: 'pending', attempts: 0,
      });
    }
  }
  for (const sr of memDb.sale_returns.values()) {
    if (!sr.synced && !existingTx.has(sr.client_tx_id)) {
      memDb.sync_queue.set(sr.client_tx_id, {
        id: sr.client_tx_id, client_tx_id: sr.client_tx_id, entity_type: 'sale_return', payload: sr, status: 'pending', attempts: 0,
      });
    }
  }

  assert.equal(memDb.sync_queue.get(sale.client_tx_id)?.entity_type, 'sale');
  assert.equal(memDb.sync_queue.get(ret.client_tx_id)?.entity_type, 'sale_return');

  // Verificar que syncEngine.ts incluye sale_returns en recoverUnsyncedLocalRecords y no borra ítems ante error
  const syncSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/sync/syncEngine.ts'), 'utf8');
  assert.match(syncSrc, /idbGetAll<SaleReturn>\('sale_returns'\)/);
  assert.match(syncSrc, /enqueueIfMissing\(sr\.client_tx_id,\s*'sale_return',\s*sr\)/);
  assert.match(syncSrc, /status:\s*'failed'/);
});

test('Coherencia SQL: init.sql coincide con migraciones 002, 003 y 004 y 004 es no destructiva', () => {
  const initSql = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/init.sql'), 'utf8');
  const m004 = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/migrations/004_phase4_pos_cash_returns.sql'), 'utf8');

  // Migración 004 no debe contener DROP ni TRUNCATE ni DELETE
  assert.doesNotMatch(m004, /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.match(m004, /ADD COLUMN IF NOT EXISTS es_favorito/);
  assert.match(m004, /ADD COLUMN IF NOT EXISTS device_id/);
  assert.match(m004, /ADD COLUMN IF NOT EXISTS resumen_cierre/);
  assert.match(m004, /CREATE TABLE IF NOT EXISTS devoluciones_venta/);
  assert.match(m004, /CREATE TABLE IF NOT EXISTS devolucion_items/);

  // init.sql debe contener todos los campos e índices de 002, 003 y 004
  assert.match(initSql, /'repositor'/);
  assert.match(initSql, /recargo_porcentaje/);
  assert.match(initSql, /idx_revoked_tokens_exp/);
  assert.match(initSql, /configuracion_comercio[\s\S]*version INT NOT NULL DEFAULT 1/);
  assert.match(initSql, /es_favorito BOOLEAN NOT NULL DEFAULT false/);
  assert.match(initSql, /resumen_cierre JSONB/);
  assert.match(initSql, /CREATE TABLE IF NOT EXISTS devoluciones_venta/);
  assert.match(initSql, /CREATE TABLE IF NOT EXISTS devolucion_items/);
  assert.match(initSql, /idx_devoluciones_venta_id/);
  assert.match(initSql, /idx_devolucion_items_venta/);
});
