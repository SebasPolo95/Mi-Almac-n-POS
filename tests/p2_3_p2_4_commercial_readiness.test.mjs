import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();

async function loadStoreSettingsMod() {
  const formatTmp = path.join(ROOT, 'tests/.tmp_p23_format.mjs');
  const typesTmp = path.join(ROOT, 'tests/.tmp_p23_types.mjs');
  const ssTmp = path.join(ROOT, 'tests/.tmp_p23_ss.mjs');

  fs.writeFileSync(
    formatTmp,
    `export function formatARS(v) { return '$' + Number(v || 0).toFixed(2); }\nexport function formatDateTimeAR(iso) { return String(iso); }\n`,
    'utf8'
  );
  fs.writeFileSync(
    typesTmp,
    `export const PAYMENT_METHOD_LABELS = { efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito', transferencia: 'Transferencia', qr: 'QR', cuenta_corriente: 'Cuenta Corriente' };\n`,
    'utf8'
  );

  const raw = fs.readFileSync(path.join(ROOT, 'src/utils/storeSettings.ts'), 'utf8');
  let src =
    `import { PAYMENT_METHOD_LABELS } from '${pathToFileURL(typesTmp).href}';\n` +
    `import { formatARS, formatDateTimeAR } from '${pathToFileURL(formatTmp).href}';\n` +
    raw.slice(raw.indexOf('export function buildTicketHeaderData'));
  src = src
    .replace(/export function buildTicketHeaderData\(settings\?:\s*Partial<StoreSettings> \| null\):\s*TicketHeaderData\s*\{/g, 'export function buildTicketHeaderData(settings) {')
    .replace(/export function buildDigitalTicketText\(sale:\s*Sale,\s*settings\?:\s*Partial<StoreSettings> \| null\):\s*string\s*\{/g, 'export function buildDigitalTicketText(sale, settings) {');

  fs.writeFileSync(ssTmp, src, 'utf8');
  try {
    return await import(`${pathToFileURL(ssTmp).href}?t=${Date.now()}`);
  } finally {
    for (const f of [formatTmp, typesTmp, ssTmp]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

async function loadPosAlertsMod() {
  const alertsTmp = path.join(ROOT, 'tests/.tmp_p23_alerts.mjs');
  let src = fs.readFileSync(path.join(ROOT, 'src/utils/posAlerts.ts'), 'utf8');
  src = src
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+['"]\.\.\/types['"];\n?/g, '')
    .replace(/export interface \w+\s*\{[\s\S]*?\n\}\n?/g, '')
    .replace(/export function computeOperationalAlerts\(input:\s*ComputeOperationalAlertsInput\):\s*OperationalAlert\[\]\s*\{/g, 'export function computeOperationalAlerts(input) {')
    .replace(/const alerts:\s*OperationalAlert\[\]\s*=/g, 'const alerts =');

  fs.writeFileSync(alertsTmp, src, 'utf8');
  try {
    return await import(`${pathToFileURL(alertsTmp).href}?t=${Date.now()}`);
  } finally {
    if (fs.existsSync(alertsTmp)) fs.unlinkSync(alertsTmp);
  }
}

test('P2.3.1: Ticket digital y térmico incluyen datos del comercio, cliente, descuentos y leyenda no fiscal', async () => {
  const mod = await loadStoreSettingsMod();
  const ticketModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/TicketModal.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  const text = mod.buildDigitalTicketText(
    {
      receipt_number: 'T-000123',
      created_at: '2026-12-13T12:00:00Z',
      customer_name: 'Juan Pérez',
      subtotal: 2500,
      discount_total: 300,
      total: 2200,
      change_given: 300,
      items: [{ product_name: 'Yerba 1kg', quantity: 1, unit_price: 2500, subtotal: 2500 }],
      payments: [{ method: 'efectivo', amount: 2500 }],
    },
    {
      store_name: 'Almacén Don Julio',
      phone: '351-4445566',
      cuit_internal: '20-12345678-9',
    }
  );

  assert.match(text, /Almacén Don Julio/);
  assert.match(text, /Tel: 351-4445566/);
  assert.match(text, /CUIT: 20-12345678-9/);
  assert.match(text, /COMPROBANTE INTERNO NO FISCAL/);
  assert.match(text, /Cliente: Juan Pérez/);
  assert.match(text, /Subtotal:/);
  assert.match(text, /Descuento:/);
  assert.match(text, /TOTAL:/);
  assert.match(text, /Vuelto:/);

  assert.match(ticketModalSrc, /data-ticket-width=/);
  assert.match(ticketModalSrc, /sale\.customer_name/);
  assert.match(ticketModalSrc, /Desc\. ítem:/);
  assert.match(cssSrc, /#printable-ticket\[data-ticket-width="58"\]/);
});

test('P2.3.2: computeOperationalAlerts detecta las 6 categorías sin falsos positivos', async () => {
  const { computeOperationalAlerts } = await loadPosAlertsMod();

  const empty = computeOperationalAlerts({
    products: [{ id: 'p1', name: 'Arroz', active: true, stock: 10, min_stock: 3 }],
    syncQueue: [],
    customers: [],
    customerMovements: [],
    suppliers: [],
    supplierMovements: [],
    cashSessions: [{ id: 'cs1', status: 'open', opened_at: '2026-12-13T08:00:00Z' }],
    nowIso: '2026-12-13T15:00:00Z',
  });
  assert.equal(empty.length, 0);

  const alerts = computeOperationalAlerts({
    products: [
      { id: 'p1', name: 'Leche', active: true, stock: 0, min_stock: 5 },
      { id: 'p2', name: 'Azúcar', active: true, stock: 2, min_stock: 5 },
      { id: 'p3', name: 'Inactivo', active: false, stock: 0, min_stock: 5 },
    ],
    syncQueue: [
      { id: 'q1', status: 'failed', error_kind: 'permanent' },
      { id: 'q2', status: 'pending' },
    ],
    customers: [{ id: 'c1', active: true, balance: 1500 }],
    customerMovements: [{ id: 'cm1', customer_id: 'c1', type: 'charge', due_date: '2026-12-01' }],
    suppliers: [{ id: 's1', active: true, balance: 5000 }],
    supplierMovements: [{ id: 'sm1', supplier_id: 's1', type: 'charge', due_date: '2026-12-05' }],
    cashSessions: [{ id: 'cs-old', status: 'open', opened_at: '2026-12-11T09:00:00Z' }],
    nowIso: '2026-12-13T15:00:00Z',
  });

  const categories = alerts.map((a) => a.category);
  assert.ok(categories.includes('out_of_stock'));
  assert.ok(categories.includes('low_stock'));
  assert.ok(categories.includes('sync_error'));
  assert.ok(categories.includes('sync_pending'));
  assert.ok(categories.includes('overdue_accounts'));
  assert.ok(categories.includes('pending_cash_close'));
  assert.equal(alerts.find((a) => a.category === 'out_of_stock').count, 1);
});

test('P2.3.3 y P2.4: SyncStatusPage limpia backoff al reintentar y existe procedimiento de prueba piloto', () => {
  const syncPageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/SyncStatusPage.tsx'), 'utf8');
  const dashSrc = fs.readFileSync(path.join(ROOT, 'src/pages/DashboardPage.tsx'), 'utf8');
  const pilotDoc = fs.readFileSync(path.join(ROOT, 'docs/PILOT_TESTING_PROCEDURE.md'), 'utf8');
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');

  assert.match(syncPageSrc, /next_retry_at:\s*undefined/);
  assert.match(syncPageSrc, /item\.error_kind/);
  assert.match(dashSrc, /computeOperationalAlerts/);

  assert.match(pilotDoc, /todavía no se han ejecutado/i);
  assert.match(pilotDoc, /Escenarios de prueba piloto obligatorios/);
  assert.match(pilotDoc, /Registro de incidencias/);
  assert.match(pilotDoc, /Criterios de aceptación/);
  assert.match(pilotDoc, /Protocolo rápido de recuperación/);

  assert.match(idbSrc, /DB_VERSION\s*=\s*4\b/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
});
