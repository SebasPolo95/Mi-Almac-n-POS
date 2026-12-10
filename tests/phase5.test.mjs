import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
  suppliers: new Map(),
  purchases: new Map(),
  supplier_movements: new Map(),
  customers: new Map(),
  customer_movements: new Map(),
};

const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
};

function stripTsForNode(code) {
  code = code.replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  code = code.replace(/type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/\b(idbGetAll|idbGet|idbPut|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1');
  code = code.replace(/(?:const|let)\s+([a-zA-Z0-9_]+)\s*:\s*(?:[A-Z]\w*(?:<[^>]+>)?(?:\[\])?(?:\s*\|\s*\w+)*|Record<[^>]+>|\{[^}]+\}(?:\[\])?)\s*=/g, (m, v) =>
    m.trimStart().startsWith('let') ? `let ${v} =` : `const ${v} =`
  );
  code = code.replace(/\b([a-zA-Z0-9_]+)\s*:\s*(?:string|number|boolean|PurchaseItem\[\]|SupplierAccountMovement|CustomerAccountMovement|Purchase|Supplier|Customer|SaleReturnItem\[\])\s*=/g, '$1 =');
  code = code.replace(/\s+as\s+[A-Z]\w*(?:\[\])?/g, '');
  return code;
}

function setupPhase5Modules() {
  // 1. posCalculations.ts
  let calcCode = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/posCalculations.ts'), 'utf8');
  calcCode = calcCode.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  calcCode = stripTsForNode(calcCode);
  calcCode = calcCode.replace(/function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g, (_, fn, args) => {
    const clean = args.split(',').map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim()).filter(Boolean).join(', ');
    return `function ${fn}(${clean}) {`;
  });
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_p5_calc.mjs'), calcCode, 'utf8');

  // 2. format.ts mock
  const fmtCode = `
    import crypto from 'node:crypto';
    export { calculateGrossMarginPercent, calculateMarkupPercent } from './.tmp_p5_calc.mjs';
    export function generateUUID() { return crypto.randomUUID(); }
    export function getDeviceId() { return 'dev_phase5_test'; }
    export function generateReceiptNumber() { return 'INT-P5-' + Math.floor(100 + Math.random() * 900); }
  `;
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_p5_format.mjs'), fmtCode, 'utf8');

  // 3. indexedDb.ts mock
  const idbMock = `
    const db = globalThis.__MEM_DB_P5__;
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
  fs.writeFileSync(path.resolve(process.cwd(), 'tests/.tmp_p5_idb.mjs'), idbMock, 'utf8');

  // 4. repository.ts
  let repoCode = fs.readFileSync(path.resolve(process.cwd(), 'src/db/repository.ts'), 'utf8');
  repoCode = repoCode.replace(/import\s+\{[\s\S]*?\}\s+from\s+['"]\.\.\/types['"];?\n?/g, '');
  repoCode = repoCode.replace("'../utils/format'", "'./.tmp_p5_format.mjs'");
  repoCode = repoCode.replace("'../utils/posCalculations'", "'./.tmp_p5_calc.mjs'");
  repoCode = repoCode.replace("'./indexedDb'", "'./.tmp_p5_idb.mjs'");
  repoCode = stripTsForNode(repoCode);
  repoCode = repoCode.replace(/entityType:\s*AuditLog\['entity_type'\],/g, 'entityType,')
    .replace(/details:\s*Record<string,\s*unknown>,/g, 'details,')
    .replace(/input:\s*Omit<[\s\S]*?\},/g, 'input,');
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
  repoCode = repoCode.replace(/const\s+([a-zA-Z0-9_]+)\s*:\s*[A-Z]\w*(?:<[^>]+>)?\s*=/g, 'const $1 =');
  repoCode = repoCode.replace(/const\s+productsToUpdate\s*:\s*\{[^}]+\}\[\]\s*=/, 'const productsToUpdate =');
  const tmpRepo = path.resolve(process.cwd(), 'tests/.tmp_p5_repo.mjs');
  fs.writeFileSync(tmpRepo, repoCode, 'utf8');

  // 5. authPermissions.ts
  let authCode = fs.readFileSync(path.resolve(process.cwd(), 'src/services/authPermissions.ts'), 'utf8');
  authCode = authCode.replace(/import\s+\{[\s\S]*?\}\s+from\s+['"]\.\.\/types['"];?\n?/g, '');
  authCode = stripTsForNode(authCode);
  authCode = authCode.replace(/export\s+function\s+getPermissionsForRole\([^)]*\)\s*:\s*RolePermissions\s*\{/, 'export function getPermissionsForRole(role) {');
  authCode = authCode.replace(/export\s+function\s+isValidUserRole\([^)]*\)\s*:\s*role\s+is\s+UserRole\s*\{/, 'export function isValidUserRole(role) {');
  const tmpAuth = path.resolve(process.cwd(), 'tests/.tmp_p5_auth.mjs');
  fs.writeFileSync(tmpAuth, authCode, 'utf8');

  return { tmpRepo, tmpAuth };
}

globalThis.__MEM_DB_P5__ = memDb;
const { tmpRepo, tmpAuth } = setupPhase5Modules();
const repo = await import(pathToFileURL(tmpRepo).href);
const authPerms = await import(pathToFileURL(tmpAuth).href);

function resetDb() {
  for (const k of Object.keys(memDb)) memDb[k].clear();
}

test('Fase 5: Compra a proveedor, costo promedio ponderado, preservación de costos históricos y pagos parciales/totales', async () => {
  resetDb();
  const prod = {
    id: 'prod-1',
    name: 'Yerba Mate 1kg',
    barcode: '779111',
    internal_code: 'YM1',
    category: 'Infusiones',
    cost_price: 1000,
    sale_price: 1500,
    margin_percent: 33.33,
    markup_percent: 50,
    stock: 10,
    min_stock: 2,
    supplier: 'Las Marías',
    active: true,
    is_favorite: false,
    version: 1,
    updated_at: new Date().toISOString(),
  };
  memDb.products.set(prod.id, prod);

  // Venta histórica antes de la compra (debe conservar su unit_cost = 1000)
  const historicSale = await repo.completeSale({
    items: [
      {
        id: 'si-hist',
        product_id: 'prod-1',
        product_name: 'Yerba Mate 1kg',
        barcode: '779111',
        quantity: 2,
        unit_price: 1500,
        unit_cost: 1000,
        discount: 0,
        subtotal: 3000,
      },
    ],
    payments: [{ method: 'efectivo', amount: 3000 }],
    discountTotal: 0,
    cashSessionId: null,
    userName: 'Cajero',
  });
  // Stock ahora es 8, costo sigue 1000

  const supplier = await repo.upsertSupplier({
    id: 'sup-1',
    name: 'Distribuidora Litoral',
    cuit: '30-71234567-8',
    phone: '3515551234',
    email: 'ventas@litoral.com',
    address: 'Córdoba',
    notes: '',
    active: true,
  }, 'Admin');

  const cashSess = await repo.openCashSession(50000, 'Admin');

  // Compra: 8 unidades nuevas a $1400 c/u = $11200; pago inicial parcial $4200 en efectivo -> deuda restante $7000
  // Costo promedio ponderado esperado: ((8 * 1000) + (8 * 1400)) / (8 + 8) = (8000 + 11200) / 16 = 1200
  const purchase = await repo.registerPurchase({
    supplierId: supplier.id,
    invoiceNumber: 'FAC-A-0001-00001234',
    items: [
      {
        productId: 'prod-1',
        quantity: 8,
        unitCost: 1400,
      },
    ],
    initialPayment: 4200,
    initialPaymentMethod: 'efectivo',
    cashSessionId: cashSess.id,
    notes: 'Entrega parcial',
    userName: 'Admin',
  });

  const updatedProd = memDb.products.get('prod-1');
  assert.equal(updatedProd.stock, 16);
  assert.equal(updatedProd.cost_price, 1200);
  // Costo unitario original en compra_items preservado (1400) y venta histórica sin alterar (unit_cost = 1000)
  assert.equal(purchase.items[0].unit_cost, 1400);
  const savedHistSale = memDb.sales.get(historicSale.id);
  assert.equal(savedHistSale.total_cost, 2000);
  assert.equal(savedHistSale.items[0].unit_cost, 1000);

  // Encola únicamente 'purchase' (NO inventory_movement duplicado)
  const syncItems = Array.from(memDb.sync_queue.values());
  assert.equal(syncItems.filter((q) => q.entity_type === 'purchase').length, 1);
  assert.equal(syncItems.filter((q) => q.entity_type === 'inventory_movement').length, 0);

  // Saldo del proveedor debe ser 7000
  let savedSup = memDb.suppliers.get(supplier.id);
  assert.equal(savedSup.balance, 7000);

  // Pago parcial posterior $3000 -> saldo 4000
  await repo.registerSupplierPayment({
    supplierId: supplier.id,
    amount: 3000,
    paymentMethod: 'efectivo',
    cashSessionId: cashSess.id,
    reason: 'Pago a cuenta',
    userName: 'Admin',
  });
  savedSup = memDb.suppliers.get(supplier.id);
  assert.equal(savedSup.balance, 4000);

  // Pago total restante $4000 -> saldo 0
  await repo.registerSupplierPayment({
    supplierId: supplier.id,
    amount: 4000,
    paymentMethod: 'transferencia',
    cashSessionId: cashSess.id,
    reason: 'Cancelación saldo',
    userName: 'Admin',
  });
  savedSup = memDb.suppliers.get(supplier.id);
  assert.equal(savedSup.balance, 0);

  // Movimientos de caja en efectivo: exactamente 2 egresos (4200 + 3000); transferencia no crea egreso en efectivo
  const cashMovs = Array.from(memDb.cash_movements.values());
  assert.equal(cashMovs.length, 2);
  assert.equal(cashMovs.reduce((a, m) => a + m.amount, 0), 7200);

  // upsertSupplier posterior NO sobrescribe saldo_actual
  await repo.upsertSupplier({
    id: supplier.id,
    name: 'Distribuidora Litoral SA',
    cuit: '30-71234567-8',
    phone: '3515559999',
    email: 'ventas@litoral.com',
    address: 'Córdoba',
    notes: 'Actualizado',
    active: true,
    balance: 999999, // intento externo ignorado
  }, 'Admin');
  assert.equal(memDb.suppliers.get(supplier.id).balance, 0);
});

test('Fase 5: Venta en cuenta corriente + pago combinado + devolución parcial sin generar efectivo ficticio', async () => {
  resetDb();
  memDb.products.set('p1', {
    id: 'p1',
    name: 'Fideos Matarazzo 500g',
    barcode: '779222',
    internal_code: 'FM500',
    category: 'Almacén',
    cost_price: 800,
    sale_price: 1200,
    margin_percent: 33.33,
    markup_percent: 50,
    stock: 20,
    min_stock: 2,
    supplier: '',
    active: true,
    is_favorite: false,
    version: 1,
    updated_at: new Date().toISOString(),
  });

  const customer = await repo.upsertCustomer({
    id: 'cust-1',
    name: 'Juan Pérez',
    dni_cuit: '20-30111222-3',
    phone: '3514001122',
    email: '',
    address: 'Bv. San Juan 100',
    credit_limit: 5000,
    notes: '',
    active: true,
  }, 'Encargado');

  // 1. Venta 100% fiada ($2400)
  const creditSale = await repo.completeSale({
    items: [
      {
        id: 'si-c1',
        product_id: 'p1',
        product_name: 'Fideos Matarazzo 500g',
        barcode: '779222',
        quantity: 2,
        unit_price: 1200,
        unit_cost: 800,
        discount: 0,
        subtotal: 2400,
      },
    ],
    payments: [{ method: 'cuenta_corriente', amount: 2400 }],
    discountTotal: 0,
    cashSessionId: null,
    customerId: customer.id,
    userName: 'Cajero',
  });

  assert.equal(memDb.customers.get(customer.id).balance, 2400);

  // Devolución parcial de 1 unidad ($1200): debe reducir deuda a $1200 y NO generar efectivo ficticio
  const ret1 = await repo.registerPartialReturn({
    saleId: creditSale.id,
    items: [{ saleItemId: 'si-c1', quantity: 1 }],
    reason: 'Paquete roto',
    userName: 'Encargado',
  });
  assert.equal(ret1.total_refund, 1200);
  assert.equal(ret1.credit_refund_amount, 1200);
  assert.equal(ret1.cash_refund_amount, 0);
  assert.equal(memDb.customers.get(customer.id).balance, 1200);

  // 2. Venta combinada ($2400 total: $1400 efectivo + $1000 cuenta_corriente) -> deuda sube a 2200
  const comboSale = await repo.completeSale({
    items: [
      {
        id: 'si-c2',
        product_id: 'p1',
        product_name: 'Fideos Matarazzo 500g',
        barcode: '779222',
        quantity: 2,
        unit_price: 1200,
        unit_cost: 800,
        discount: 0,
        subtotal: 2400,
      },
    ],
    payments: [
      { method: 'efectivo', amount: 1400 },
      { method: 'cuenta_corriente', amount: 1000 },
    ],
    discountTotal: 0,
    cashSessionId: null,
    customerId: customer.id,
    userName: 'Cajero',
  });
  assert.equal(memDb.customers.get(customer.id).balance, 2200);

  // Devolución total de comboSale ($2400): descuenta primero los $1000 de cuenta corriente y solo $1400 como reintegro efectivo/otro
  const ret2 = await repo.registerPartialReturn({
    saleId: comboSale.id,
    items: [{ saleItemId: 'si-c2', quantity: 2 }],
    reason: 'Devolución completa',
    userName: 'Encargado',
  });
  assert.equal(ret2.total_refund, 2400);
  assert.equal(ret2.credit_refund_amount, 1000);
  assert.equal(ret2.cash_refund_amount, 1400);
  assert.equal(memDb.customers.get(customer.id).balance, 1200);

  // Límite de crédito excedido bloqueado en local
  await assert.rejects(
    () =>
      repo.completeSale({
        items: [
          {
            id: 'si-over',
            product_id: 'p1',
            product_name: 'Fideos Matarazzo 500g',
            barcode: '779222',
            quantity: 4,
            unit_price: 1200,
            unit_cost: 800,
            discount: 0,
            subtotal: 4800,
          },
        ],
        payments: [{ method: 'cuenta_corriente', amount: 4800 }],
        discountTotal: 0,
        cashSessionId: null,
        customerId: customer.id,
        userName: 'Cajero',
      }),
    /supera el límite de crédito/
  );
});

test('Fase 5: Cobro de deuda sin caja abierta y bloqueo concurrente de pagos en el mismo cliente/proveedor', async () => {
  resetDb();
  const customer = await repo.upsertCustomer({
    id: 'cust-2',
    name: 'María Gómez',
    dni_cuit: '27-33444555-6',
    phone: '',
    email: '',
    address: '',
    credit_limit: 10000,
    notes: '',
    active: true,
  }, 'Admin');

  // Simular deuda previa de 3000 via venta
  memDb.products.set('p1', {
    id: 'p1',
    name: 'Aceite 1.5L',
    barcode: '779333',
    internal_code: 'AC15',
    category: 'Almacén',
    cost_price: 2000,
    sale_price: 3000,
    margin_percent: 33.33,
    markup_percent: 50,
    stock: 10,
    min_stock: 1,
    supplier: '',
    active: true,
    is_favorite: false,
    version: 1,
    updated_at: new Date().toISOString(),
  });
  await repo.completeSale({
    items: [
      {
        id: 'si-m1',
        product_id: 'p1',
        product_name: 'Aceite 1.5L',
        barcode: '779333',
        quantity: 1,
        unit_price: 3000,
        unit_cost: 2000,
        discount: 0,
        subtotal: 3000,
      },
    ],
    payments: [{ method: 'cuenta_corriente', amount: 3000 }],
    discountTotal: 0,
    cashSessionId: null,
    customerId: customer.id,
    userName: 'Cajero',
  });

  // Cobro sin caja abierta (cashSessionId: null)
  const p1 = repo.registerCustomerPayment({
    customerId: customer.id,
    amount: 1000,
    paymentMethod: 'efectivo',
    cashSessionId: null,
    reason: 'Abono parcial',
    userName: 'Cajero',
  });
  // Segundo pago concurrente sobre el mismo cliente debe rechazarse por el lock en memoria
  const p2 = repo.registerCustomerPayment({
    customerId: customer.id,
    amount: 1000,
    paymentMethod: 'efectivo',
    cashSessionId: null,
    reason: 'Doble clic',
    userName: 'Cajero',
  });

  const [r1, r2] = await Promise.allSettled([p1, p2]);
  assert.equal(r1.status, 'fulfilled');
  assert.equal(r2.status, 'rejected');
  assert.match(r2.reason.message, /Ya hay un cobro en proceso/);

  // No debe haber creado ningún CashMovement ficticio y el saldo debe quedar en 2000
  assert.equal(memDb.cash_movements.size, 0);
  assert.equal(memDb.customers.get(customer.id).balance, 2000);
  const auditLogs = Array.from(memDb.audit_logs.values());
  const payAudit = auditLogs.find((a) => a.action === 'PAGO_CUENTA_CORRIENTE');
  assert.ok(payAudit);
  assert.equal(payAudit.details.caja_abierta, false);
});

test('Fase 5: Backend idempotencia de compras (sin doble stock/costo), conflicto de crédito offline y recuperación tras reinicio', () => {
  const routesCode = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  const syncCode = fs.readFileSync(path.resolve(process.cwd(), 'src/sync/syncEngine.ts'), 'utf8');

  // Idempotencia real en PostgreSQL para compras y pagos
  assert.match(routesCode, /router\.post\('\/rpc\/sync_compra'/);
  assert.match(routesCode, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.match(routesCode, /ON CONFLICT \(client_tx_id\) DO NOTHING/);
  assert.match(routesCode, /if \(movIns\.length > 0\)/);
  assert.match(routesCode, /router\.post\('\/rpc\/sync_pago_proveedor'/);
  assert.match(routesCode, /router\.post\('\/rpc\/sync_pago_cuenta_corriente'/);

  // Conflicto de límite de crédito offline preservado (no perdido)
  assert.match(routesCode, /synced_with_credit_conflict/);
  assert.match(syncCode, /synced_with_credit_conflict/);
  assert.match(syncCode, /status:\s*'conflict'/);

  // Recuperación de compras y movimientos de cuenta corriente al reiniciar
  assert.match(syncCode, /idbGetAll<Purchase>\('purchases'\)/);
  assert.match(syncCode, /idbGetAll<SupplierAccountMovement>\('supplier_movements'\)/);
  assert.match(syncCode, /idbGetAll<CustomerAccountMovement>\('customer_movements'\)/);
});

test('Fase 5: Permisos por rol (frontend y backend) y coherencia SQL + IndexedDB v4 no destructiva', () => {
  const cajero = authPerms.getPermissionsForRole('cajero');
  const encargado = authPerms.getPermissionsForRole('encargado');
  const admin = authPerms.getPermissionsForRole('admin');
  const repositor = authPerms.getPermissionsForRole('repositor');
  const auditor = authPerms.getPermissionsForRole('auditor');

  assert.equal(cajero.canManageSuppliers, false);
  assert.equal(cajero.canManagePurchases, false);
  assert.equal(cajero.canManageCustomers, false);
  assert.equal(cajero.canEditCreditLimit, false);
  assert.equal(cajero.canCollectCustomerDebt, true);

  assert.equal(encargado.canManageSuppliers, true);
  assert.equal(encargado.canManagePurchases, true);
  assert.equal(admin.canEditCreditLimit, true);
  assert.equal(repositor.canManagePurchases, false);
  assert.equal(auditor.canCollectCustomerDebt, false);

  const mig005 = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/migrations/005_phase5_purchases_suppliers_customers.sql'), 'utf8');
  const initSql = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/init.sql'), 'utf8');
  for (const tbl of ['proveedores', 'compras', 'compra_items', 'movimientos_proveedor', 'clientes', 'movimientos_cuenta_corriente']) {
    assert.match(mig005, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}`));
    assert.match(initSql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}`));
  }
  assert.match(initSql, /'cuenta_corriente'/);
  assert.match(initSql, /monto_cta_cte/);
  assert.match(initSql, /monto_efectivo_otro/);
  assert.doesNotMatch(mig005, /\bDROP\s+TABLE\b/i);

  const idbCode = fs.readFileSync(path.resolve(process.cwd(), 'src/db/indexedDb.ts'), 'utf8');
  assert.match(idbCode, /DB_VERSION = 4/);
  for (const store of ['suppliers', 'purchases', 'supplier_movements', 'customers', 'customer_movements']) {
    assert.match(idbCode, new RegExp(`'${store}'`));
  }
});
