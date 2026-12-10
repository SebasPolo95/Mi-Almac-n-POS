import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function transpileSimpleTs(relPath, customFnStrips = []) {
  let code = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
  code = code.replace(/import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  code = code.replace(/export\s+interface\s+\w+(?:\s*<[^>]+>)?\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  code = code.replace(/type\s+\w+\s*=[\s\S]*?;/g, '');
  for (const [pat, rep] of customFnStrips) {
    code = code.replace(pat, rep);
  }
  code = code.replace(/\b(idbGetAll|idbGet|idbPut|new\s+Set|new\s+Map|new\s+Array)<[^>]+>/g, '$1');
  code = code.replace(/(?:const|let)\s+([a-zA-Z0-9_]+)\s*:\s*(?:(?:[A-Z]\w*|string|number|boolean)(?:<[^>]+>)?(?:\[\])?(?:\s*\|\s*\w+)*|Record<[^>]+>|Array<[^>]+>|\{[^}]+\}(?:\[\])?)\s*=/g, (m, v) =>
    m.trimStart().startsWith('let') ? `let ${v} =` : `const ${v} =`
  );
  code = code.replace(/\s+as\s+(?:[A-Z]\w*(?:\[\])?|PaymentMethod\[\])/g, '');
  const tmp = path.resolve(process.cwd(), `tests/.tmp_p6_${path.basename(relPath, '.ts')}.mjs`);
  fs.writeFileSync(tmp, code, 'utf8');
  return tmp;
}

// Cargar reportCalculations.ts
const repTmp = transpileSimpleTs('src/utils/reportCalculations.ts', [
  [/export\s+function\s+consolidateByClientTxId<[\s\S]*?>\s*\(\s*localList:\s*T\[\],\s*remoteList:\s*T\[\]\s*\)\s*:\s*ConsolidationResult<T>\s*\{/, 'export function consolidateByClientTxId(localList, remoteList) {'],
  [/export\s+function\s+isWithinDateRange\([^)]*\)\s*:\s*boolean\s*\{/, 'export function isWithinDateRange(isoDate, fromDate, toDate) {'],
  [/export\s+function\s+computeSalesAndProfitabilityReport\([\s\S]*?\)\s*:\s*SalesProfitabilityReport\s*\{/, 'export function computeSalesAndProfitabilityReport(params) {'],
  [/export\s+function\s+computeCashReport\([\s\S]*?\)\s*:\s*CashTerminalReport\s*\{/, 'export function computeCashReport(params) {'],
  [/export\s+function\s+computePurchasesAndSuppliersReport\([\s\S]*?\)\s*:\s*PurchasesSuppliersReport\s*\{/, 'export function computePurchasesAndSuppliersReport(params) {'],
  [/export\s+function\s+computeCustomersCreditReport\([\s\S]*?\)\s*:\s*CustomersCreditReport\s*\{/, 'export function computeCustomersCreditReport(params) {'],
  [/export\s+function\s+computeInventoryReport\([\s\S]*?\)\s*:\s*InventoryReport\s*\{/, 'export function computeInventoryReport(params) {'],
  [/export\s+function\s+filterAuditLogs\([\s\S]*?\)\s*:\s*AuditLog\[\]\s*\{/, 'export function filterAuditLogs(params) {'],
  [/const\s+returnsBySaleId\s*=\s*new\s+Map<string,\s*SaleReturn\[\]>\(\);/g, 'const returnsBySaleId = new Map();'],
  [/const\s+productStats\s*=\s*new\s+Map<string,\s*\{[^}]+\}>\(\);/g, 'const productStats = new Map();'],
  [/const\s+categoryStats\s*=\s*new\s+Map<string,\s*\{[^}]+\}>\(\);/g, 'const categoryStats = new Map();'],
  [/const\s+termMap\s*=\s*new\s+Map<[\s\S]*?>\(\);/g, 'const termMap = new Map();'],
  [/const\s+openCharges:\s*Array<\{[^}]+\}>\s*=\s*\[\];/g, 'const openCharges = [];'],
  [/const\s+costEvolution:\s*PurchasesSuppliersReport\['costEvolution'\]\s*=\s*\[\];/g, 'const costEvolution = [];'],
  [/const\s+movementsByType:\s*Record<[\s\S]*?>\s*=\s*\{/, 'const movementsByType = {'],
  [/export\s+function\s+buildSalesReportCsvRows\([\s\S]*?\)\s*:\s*SalesCsvResult\s*\{/, 'export function buildSalesReportCsvRows(params) {'],
  [/const\s+fmtDate\s*=\s*params\.formatDateFn\s*\|\|\s*\(\(iso:\s*string\)\s*=>\s*iso\);/, 'const fmtDate = params.formatDateFn || ((iso) => iso);'],
  [/const\s+baseRow:\s*Array<[^>]+>\s*=/, 'const baseRow ='],
  [/const\s+rows:\s*Array<Array<[^>]+>>\s*=/, 'const rows ='],
]);

// Cargar csv.ts
const csvTmp = transpileSimpleTs('src/utils/csv.ts', [
  [/export\s+function\s+escapeCsvCell\([^)]*\)\s*:\s*string\s*\{/, 'export function escapeCsvCell(val) {'],
  [/export\s+function\s+buildSafeCSV\([\s\S]*?\)\s*:\s*string\s*\{/, 'export function buildSafeCSV(headers, rows) {'],
  [/export\s+function\s+exportProductsToCSV\([^)]*\)\s*:\s*string\s*\{/, 'export function exportProductsToCSV(products) {'],
  [/export\s+function\s+downloadCSV\([^)]*\)\s*:\s*void\s*\{/, 'export function downloadCSV(filename, csvContent) {'],
  [/export\s+function\s+parseProductsCSV\([^)]*\)\s*:\s*\{[\s\S]*?\}\s*\{/, 'export function parseProductsCSV(text) {'],
  [/const\s+splitRow\s*=\s*\(row:\s*string\)\s*:\s*string\[\]\s*=>\s*\{/, 'const splitRow = (row) => {'],
]);

const mapTmp = transpileSimpleTs('src/utils/reportMappers.ts', [
  [/\s+as\s+Record<[^>]+>/g, ''],
  [/\s+as\s+\w+\['[^']+'\]/g, ''],
  [/\s+as\s+CashSession\['close_snapshot'\]/g, ''],
  [/function\s+str\([^)]*\)\s*:\s*string\s*\{/, 'function str(v, fallback = \'\') {'],
  [/function\s+num\([^)]*\)\s*:\s*number\s*\{/, 'function num(v, fallback = 0) {'],
  [/export\s+function\s+(\w+)\((row|raw):\s*RawRow\)\s*:\s*[\w<>]+\s*\{/g, 'export function $1($2) {'],
  [/const\s+arr\s*=\s*\(k:\s*string\)\s*=>\s*\(Array\.isArray\(raw\[k\]\)\s*\?\s*\(raw\[k\]\s*as\s*RawRow\[\]\)\s*:\s*\[\]\);/, 'const arr = (k) => (Array.isArray(raw[k]) ? raw[k] : []);'],
]);
const rep = await import(pathToFileURL(repTmp).href);
const mapMod = await import(pathToFileURL(mapTmp).href);
const csv = await import(pathToFileURL(csvTmp).href);

test('Fase 6: Ventas, devoluciones parciales múltiples, devolución completa, anuladas y costos históricos', () => {
  // Producto cuyo costo ACTUAL subió a 9999 después de las ventas históricas
  const products = [
    { id: 'p1', name: 'Yerba 1kg', category: 'Infusiones', cost_price: 9999, sale_price: 1500, stock: 10, min_stock: 2, active: true },
    { id: 'p2', name: 'Azúcar 1kg', category: 'Almacén', cost_price: 9999, sale_price: 1000, stock: 5, min_stock: 10, active: true },
  ];

  const sales = [
    // Venta 1: 4 Yerba a $1500 (costo histórico $1000), pagada combinada $4000 efectivo + $2000 MP
    {
      id: 's1',
      client_tx_id: 'tx-s1',
      status: 'completed',
      created_at: '2026-12-05T10:00:00',
      subtotal: 6000,
      discount_total: 0,
      total: 6000,
      total_cost: 4000,
      change_given: 0,
      payments: [
        { method: 'efectivo', amount: 4000 },
        { method: 'mercadopago', amount: 2000 },
      ],
      items: [{ id: 'si1', product_id: 'p1', product_name: 'Yerba 1kg', quantity: 4, unit_price: 1500, unit_cost: 1000, subtotal: 6000 }],
      synced: true,
    },
    // Venta 2: Anulada (NO debe alterar totales ni generar doble reversión)
    {
      id: 's2',
      client_tx_id: 'tx-s2',
      status: 'voided',
      created_at: '2026-12-05T11:00:00',
      subtotal: 1000,
      discount_total: 0,
      total: 1000,
      total_cost: 700,
      change_given: 0,
      payments: [{ method: 'efectivo', amount: 1000 }],
      items: [{ id: 'si2', product_id: 'p2', product_name: 'Azúcar 1kg', quantity: 1, unit_price: 1000, unit_cost: 700, subtotal: 1000 }],
      synced: true,
    },
    // Venta 3: Venta fiada de 2 Azúcar a $1000 (costo histórico $600), devuelta completa luego
    {
      id: 's3',
      client_tx_id: 'tx-s3',
      status: 'returned',
      created_at: '2026-12-06T12:00:00',
      subtotal: 2000,
      discount_total: 0,
      total: 2000,
      total_cost: 1200,
      change_given: 0,
      payments: [{ method: 'cuenta_corriente', amount: 2000 }],
      items: [{ id: 'si3', product_id: 'p2', product_name: 'Azúcar 1kg', quantity: 2, unit_price: 1000, unit_cost: 600, subtotal: 2000 }],
      synced: false,
    },
  ];

  // Dos devoluciones parciales sobre s1 (1 + 1 = 2 unidades devueltas) + devolución completa sobre s3 + devolución duplicada por client_tx_id
  const saleReturns = [
    {
      id: 'r1',
      client_tx_id: 'tx-r1',
      sale_id: 's1',
      total_refund: 1500,
      credit_refund_amount: 0,
      cash_refund_amount: 1500,
      created_at: '2026-12-05T14:00:00',
      items: [{ sale_item_id: 'si1', product_id: 'p1', quantity: 1, unit_cost: 1000, refund_amount: 1500 }],
    },
    // Duplicado exacto de tx-r1 (simula reintento) -> debe ignorarse
    {
      id: 'r1-dup',
      client_tx_id: 'tx-r1',
      sale_id: 's1',
      total_refund: 1500,
      credit_refund_amount: 0,
      cash_refund_amount: 1500,
      created_at: '2026-12-05T14:00:00',
      items: [{ sale_item_id: 'si1', product_id: 'p1', quantity: 1, unit_cost: 1000, refund_amount: 1500 }],
    },
    {
      id: 'r2',
      client_tx_id: 'tx-r2',
      sale_id: 's1',
      total_refund: 1500,
      credit_refund_amount: 0,
      cash_refund_amount: 1500,
      created_at: '2026-12-05T15:00:00',
      items: [{ sale_item_id: 'si1', product_id: 'p1', quantity: 1, unit_cost: 1000, refund_amount: 1500 }],
    },
    {
      id: 'r3',
      client_tx_id: 'tx-r3',
      sale_id: 's3',
      total_refund: 2000,
      credit_refund_amount: 2000,
      cash_refund_amount: 0,
      created_at: '2026-12-06T16:00:00',
      items: [{ sale_item_id: 'si3', product_id: 'p2', quantity: 2, unit_cost: 600, refund_amount: 2000 }],
    },
  ];

  const res = rep.computeSalesAndProfitabilityReport({
    sales,
    saleReturns,
    products,
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });

  // Netos esperados: s1 queda con 2 unidades ($3000 facturación, $2000 costo histórico), s3 queda en $0, s2 excluida
  assert.equal(res.operationsCount, 2);
  assert.equal(res.voidedCount, 1);
  assert.equal(res.returnsCount, 3);
  assert.equal(res.netRevenue, 3000);
  assert.equal(res.historicalCost, 2000); // NO usó 9999!
  assert.equal(res.estimatedGrossProfit, 1000);
  assert.equal(res.paymentBreakdown.efectivo, 1000); // 4000 - 3000 devueltos
  assert.equal(res.paymentBreakdown.mercadopago, 2000);
  assert.equal(res.paymentBreakdown.cuenta_corriente, 0); // 2000 - 2000 devueltos
  assert.equal(res.syncedOperations, 1);
  assert.equal(res.pendingOperations, 1);
});

test('Fase 6: Consolidación multi-terminal offline/online sin duplicaciones y caja por terminal', () => {
  const local = [
    { id: 'v1', client_tx_id: 'tx-1', total: 100, synced: true },
    { id: 'v2', client_tx_id: 'tx-2', total: 250, synced: false }, // pendiente offline
  ];
  const remote = [
    { id: 'v1', client_tx_id: 'tx-1', total: 100, synced: true }, // ya sincronizada en ambos lados
    { id: 'v3', client_tx_id: 'tx-3', total: 400, synced: true }, // de otra terminal
  ];
  const cons = rep.consolidateByClientTxId(local, remote);
  assert.equal(cons.items.length, 3);
  assert.equal(cons.syncedCount, 2);
  assert.equal(cons.pendingCount, 1);

  const cashRes = rep.computeCashReport({
    cashSessions: [
      { id: 'cs1', device_id: 'CAJA-01', opened_at: '2026-12-05T08:00:00', status: 'closed', expected_cash: 10000, counted_cash: 9900, difference: -100 },
      { id: 'cs2', device_id: 'CAJA-02', opened_at: '2026-12-05T09:00:00', status: 'closed', expected_cash: 5000, counted_cash: 5000, difference: 0 },
    ],
    cashMovements: [
      { id: 'cm1', type: 'income', amount: 1500, reason: 'Cobro cta. cte. Juan', created_at: '2026-12-05T10:00:00' },
      { id: 'cm2', type: 'withdrawal', amount: 2000, reason: 'Retiro caja', created_at: '2026-12-05T12:00:00' },
    ],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });
  assert.equal(cashRes.customerCollectionsTotal, 1500);
  assert.equal(cashRes.totalWithdrawals, 2000);
  assert.equal(cashRes.totalDifference, -100);
  assert.equal(cashRes.byTerminal.length, 2);
});

test('Fase 6: Vencimientos por movimiento individual en cuenta corriente, compras e inventario sin movimiento', () => {
  const custReport = rep.computeCustomersCreditReport({
    customers: [{ id: 'c1', name: 'Carlos', balance: 2500, credit_limit: 5000, credit_due_days: 30 }],
    customerMovements: [
      // Cargo 1 vencido (due_date explícita en el pasado) por $1500, pagado parcialmente $500 -> quedan $1000 vencidos
      { id: 'm1', customer_id: 'c1', type: 'charge', amount: 1500, due_date: '2026-11-20T00:00:00', created_at: '2026-11-01T10:00:00' },
      // Cargo 2 vigente (due_date futura) por $1500
      { id: 'm2', customer_id: 'c1', type: 'charge', amount: 1500, due_date: '2026-12-25T00:00:00', created_at: '2026-12-05T10:00:00' },
      { id: 'm3', customer_id: 'c1', type: 'payment', amount: 500, created_at: '2026-12-02T10:00:00' },
    ],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
    now: new Date('2026-12-09T12:00:00'),
  });
  assert.equal(custReport.customersBreakdown[0].overdue_amount, 1000);
  assert.equal(custReport.customersBreakdown[0].current_amount, 1500);
  assert.ok(custReport.customersBreakdown[0].max_days_overdue >= 19);

  const invReport = rep.computeInventoryReport({
    products: [
      { id: 'p1', name: 'Activo con venta', category: 'A', stock: 10, min_stock: 2, cost_price: 100, sale_price: 150, active: true },
      { id: 'p2', name: 'Sin movimiento', category: 'B', stock: 4, min_stock: 5, cost_price: 200, sale_price: 300, active: true },
    ],
    inventoryMovements: [],
    sales: [{ id: 's1', status: 'completed', created_at: '2026-12-05T10:00:00', items: [{ product_id: 'p1' }] }],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });
  assert.equal(invReport.valuationAtCost, 1800);
  assert.equal(invReport.valuationAtSale, 2700);
  assert.equal(invReport.lowStockProducts.length, 1);
  assert.equal(invReport.noMovementProducts.length, 1);
  assert.equal(invReport.noMovementProducts[0].id, 'p2');
});

test('Fase 6: Protección CSV contra inyección de fórmulas, auditoría, permisos y migración 006', () => {
  const safe = csv.buildSafeCSV(
    ['nombre', 'nota'],
    [
      ['=CMD()', '+1+1'],
      ['-2+3', '@SUM(A1)'],
    ]
  );
  assert.ok(safe.startsWith('\uFEFF'));
  assert.match(safe, /'=CMD\(\);'\+1\+1/);
  assert.match(safe, /'-2\+3;'@SUM\(A1\)/);

  const filteredAud = rep.filterAuditLogs({
    auditLogs: [
      { id: 'a1', action: 'COMPRA_PROVEEDOR', entity_type: 'purchase', user_name: 'Admin', device_id: 'TERM-1', details: { total: 500 }, created_at: '2026-12-05T10:00:00' },
      { id: 'a2', action: 'AJUSTE_INVENTARIO', entity_type: 'inventory', user_name: 'Repositor', device_id: 'TERM-2', details: { reason: 'Rotura' }, created_at: '2026-12-05T11:00:00' },
    ],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
    deviceId: 'TERM-1',
  });
  assert.equal(filteredAud.length, 1);
  assert.equal(filteredAud[0].id, 'a1');

  // Permisos en backend y frontend + migración 006 coherente con init.sql
  const routes = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  const layout = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
  const reportsUi = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/ReportsPage.tsx'), 'utf8');
  const mig006 = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/migrations/006_phase6_reports_audit_indexes.sql'), 'utf8');
  const initSql = fs.readFileSync(path.resolve(process.cwd(), 'backend/db/init.sql'), 'utf8');

  assert.match(routes, /router\.get\('\/reportes\/consolidado', requireAuth, requireRoles\('admin', 'encargado', 'auditor'\)/);
  assert.match(routes, /router\.get\('\/auditoria', requireAuth, requireRoles\('admin', 'encargado', 'auditor'\)/);
  assert.match(layout, /item\.id === 'reports'\) return permissions\.canViewReports/);
  assert.match(reportsUi, /!permissions\.canViewReports/);
  assert.match(mig006, /ADD COLUMN IF NOT EXISTS device_id/);
  assert.match(mig006, /ADD COLUMN IF NOT EXISTS fecha_vencimiento/);
  assert.match(initSql, /fecha_vencimiento TIMESTAMPTZ/);
  assert.match(initSql, /idx_auditoria_fecha_entidad/);
  assert.doesNotMatch(mig006, /\bDROP\s+TABLE\b/i);
});

test('Fase 6 (Corrección 1 y 2): Mapeo PostgreSQL -> TypeScript, sanitización de venta_items y Caja multi-terminal sin duplicados', () => {
  const rawSqlPayload = {
    ventas: [
      {
        id: 'v-pg-1',
        client_tx_id: 'tx-pg-1',
        numero_comprobante: 'INT-001',
        sesion_caja_id: 'cs-pg-1',
        device_id: 'CAJA-02',
        usuario_nombre: 'Cajero2',
        subtotal: '3000.00',
        descuento_total: '0',
        total: '3000.00',
        costo_total: '1800.00',
        vuelto_entregado: '0',
        estado: 'completed',
        creado_en_cliente: '2026-12-06T11:00:00Z',
        items: [
          { id: 'vi-1', producto_id: 'p1', producto_nombre: 'Yerba 1kg', cantidad: '2', precio_unitario: '1500', costo_unitario: '900', descuento: '0', subtotal: '3000' },
        ],
        pagos: [{ metodo: 'efectivo', monto: '3000' }],
      },
    ],
    devoluciones: [
      {
        id: 'd-pg-1',
        client_tx_id: 'tx-dev-1',
        venta_id: 'v-pg-1',
        device_id: 'CAJA-02',
        usuario_nombre: 'Encargado',
        motivo: 'Envase dañado',
        monto_total: '1500',
        monto_cta_cte: '0',
        monto_efectivo_otro: '1500',
        creado_en_cliente: '2026-12-06T12:00:00Z',
        items: [
          { venta_item_id: 'vi-1', producto_id: 'p1', producto_nombre: 'Yerba 1kg', cantidad: '1', precio_unitario: '1500', costo_unitario: '900', descuento_original: '0', monto_reintegro: '1500' },
        ],
      },
    ],
    compras: [],
    sesiones_caja: [
      {
        id: 'cs-pg-1',
        client_tx_id: 'tx-cs-1',
        device_id: 'CAJA-02',
        usuario_apertura: 'Cajero2',
        abierta_en: '2026-12-06T08:00:00Z',
        monto_inicial: '10000',
        estado: 'closed',
        efectivo_esperado: '11500',
        efectivo_contado: '11500',
        diferencia: '0',
      },
    ],
    movimientos_caja: [
      {
        id: 'aud-cm-1',
        client_tx_id: 'tx-cm-remote-1',
        accion: 'CAJA_INCOME',
        entidad: 'cash_movement',
        entidad_id: 'cs-pg-1',
        detalle: { monto: 2500, metodo: 'efectivo', motivo: 'Cobro cta. cte. Ana' },
        usuario_nombre: 'Cajero2',
        creado_en: '2026-12-06T10:30:00Z',
      },
      {
        id: 'aud-cm-2',
        client_tx_id: 'tx-cm-local-synced',
        accion: 'CAJA_EXPENSE',
        entidad: 'cash_movement',
        entidad_id: 'cs-local-1',
        detalle: { monto: 500, metodo: 'efectivo', motivo: 'Flete' },
        usuario_nombre: 'Cajero1',
        creado_en: '2026-12-06T09:00:00Z',
      },
    ],
    movimientos_inventario: [],
    movimientos_proveedor: [],
    movimientos_cuenta_corriente: [],
  };

  const mapped = mapMod.mapConsolidatedReportsPayload(rawSqlPayload);
  assert.equal(mapped.ventas[0].created_at, '2026-12-06T11:00:00Z');
  assert.equal(mapped.ventas[0].payments[0].method, 'efectivo');
  assert.equal(mapped.devoluciones[0].total_refund, 1500);
  assert.equal(mapped.movimientos_caja.length, 2);

  // Ventas mapeadas funcionan directamente en computeSalesAndProfitabilityReport
  const sReport = rep.computeSalesAndProfitabilityReport({
    sales: mapped.ventas,
    saleReturns: mapped.devoluciones,
    products: [{ id: 'p1', name: 'Yerba 1kg', category: 'Infusiones', active: true }],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });
  assert.equal(sReport.netRevenue, 1500);
  assert.equal(sReport.historicalCost, 900);
  assert.equal(sReport.estimatedGrossProfit, 600);

  // Consolidar movimientos de caja locales (1 ya sincronizado + 1 pendiente offline) con los remotos sin duplicar
  const localCashMovs = [
    { id: 'local-1', client_tx_id: 'tx-cm-local-synced', session_id: 'cs-local-1', type: 'expense', amount: 500, payment_method: 'efectivo', reason: 'Flete', user_name: 'Cajero1', synced: true, created_at: '2026-12-06T09:00:00Z' },
    { id: 'local-2', client_tx_id: 'tx-cm-local-pending', session_id: 'cs-local-1', type: 'withdrawal', amount: 1200, payment_method: 'efectivo', reason: 'Retiro parcial', user_name: 'Cajero1', synced: false, created_at: '2026-12-06T11:30:00Z' },
  ];
  const consCash = rep.consolidateByClientTxId(localCashMovs, mapped.movimientos_caja);
  assert.equal(consCash.items.length, 3); // tx-cm-local-synced no se duplica
  const cReport = rep.computeCashReport({
    cashSessions: mapped.sesiones_caja,
    cashMovements: consCash.items,
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });
  assert.equal(cReport.customerCollectionsTotal, 2500);
  assert.equal(cReport.totalExpenses, 500);
  assert.equal(cReport.totalWithdrawals, 1200);

  // Mapeo de auditoría
  const mappedAud = mapMod.mapRemoteAuditLog({
    id: 'a-pg-1',
    client_tx_id: 'tx-a-1',
    accion: 'DEVOLUCION_PARCIAL_VENTA',
    entidad: 'sale',
    entidad_id: 'v-pg-1',
    detalle: { motivo: 'Envase dañado' },
    device_id: 'CAJA-02',
    usuario_nombre: 'Encargado',
    creado_en: '2026-12-06T12:00:00Z',
  });
  assert.equal(mappedAud.entity_type, 'sale');
  assert.equal(mappedAud.device_id, 'CAJA-02');

  // Verificar sanitización de costo_unitario en backend/src/routes.ts
  const routes = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  assert.match(routes, /costo_unitario:\s*null/);
});

test('Fase 6 (Corrección 3): CSV de ventas coincide 1:1 con KPIs netos de pantalla y respeta permisos y protección CSV', () => {
  const sales = [
    {
      id: 's1',
      client_tx_id: 'tx-s1',
      receipt_number: 'INT-101',
      device_id: 'CAJA-01',
      user_name: '=HACK',
      status: 'completed',
      discount_total: 100,
      total: 2900,
      total_cost: 2000,
      payments: [{ method: 'efectivo', amount: 2900 }],
      items: [{ id: 'si1', product_id: 'p1', product_name: 'Producto', quantity: 2, unit_price: 1500, unit_cost: 1000, subtotal: 2900 }],
      created_at: '2026-12-06T10:00:00',
    },
    {
      id: 's2',
      client_tx_id: 'tx-s2',
      receipt_number: 'INT-102',
      device_id: 'CAJA-01',
      user_name: 'Cajero',
      status: 'voided',
      discount_total: 0,
      total: 5000,
      total_cost: 3000,
      payments: [{ method: 'efectivo', amount: 5000 }],
      items: [{ id: 'si2', product_id: 'p1', product_name: 'Producto', quantity: 5, unit_price: 1000, unit_cost: 600, subtotal: 5000 }],
      created_at: '2026-12-06T11:00:00',
    },
  ];
  const saleReturns = [
    {
      id: 'r1',
      client_tx_id: 'tx-r1',
      sale_id: 's1',
      total_refund: 1450,
      credit_refund_amount: 0,
      cash_refund_amount: 1450,
      created_at: '2026-12-06T12:00:00',
      items: [{ sale_item_id: 'si1', product_id: 'p1', quantity: 1, unit_cost: 1000, refund_amount: 1450 }],
    },
  ];

  const kpis = rep.computeSalesAndProfitabilityReport({
    sales,
    saleReturns,
    products: [{ id: 'p1', name: 'Producto', category: 'General', active: true }],
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });

  const csvWithCosts = rep.buildSalesReportCsvRows({
    sales,
    saleReturns,
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
    includeCosts: true,
  });
  assert.equal(csvWithCosts.rows.length, 1); // s2 voided excluida
  assert.equal(csvWithCosts.totals.netRevenue, kpis.netRevenue);
  assert.equal(csvWithCosts.totals.returnsTotal, kpis.returnsTotal);
  assert.equal(csvWithCosts.totals.historicalCost, kpis.historicalCost);
  assert.equal(csvWithCosts.totals.estimatedGrossProfit, kpis.estimatedGrossProfit);
  assert.ok(csvWithCosts.headers.includes('devuelto'));
  assert.ok(csvWithCosts.headers.includes('total_neto'));
  assert.ok(csvWithCosts.headers.includes('ganancia_bruta_estimada_neta'));

  const safeText = csv.buildSafeCSV(csvWithCosts.headers, csvWithCosts.rows);
  assert.match(safeText, /'=HACK/);

  const csvNoCosts = rep.buildSalesReportCsvRows({
    sales,
    saleReturns,
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
    includeCosts: false,
  });
  assert.ok(!csvNoCosts.headers.includes('costo_historico_neto'));
  assert.ok(!csvNoCosts.headers.includes('ganancia_bruta_estimada_neta'));
});
