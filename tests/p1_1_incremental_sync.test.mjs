import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function loadSyncMerge() {
  const fullPath = path.resolve(process.cwd(), 'src/sync/syncMerge.ts');
  let code = fs.readFileSync(fullPath, 'utf8');
  code = code.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?/g, '');
  code = code.replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/export\s+const\s+(\w+)\s*:\s*[^=]+=/g, 'export const $1 =');
  code = code.replace(
    /function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\{/g,
    (_, fn, args) => {
      const cleanArgs = args
        .split(',')
        .map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim())
        .filter(Boolean)
        .join(', ');
      return `function ${fn}(${cleanArgs}) {`;
    }
  );
  code = code.replace(/\s+as\s+(?:Sale|InventoryMovement|Product)\b/g, '');
  const tmpFile = path.resolve(process.cwd(), 'tests/.tmp_p1_1_syncMerge.mjs');
  fs.writeFileSync(tmpFile, code, 'utf8');
  return { tmpFile, promise: import(pathToFileURL(tmpFile).href) };
}

const { tmpFile, promise } = loadSyncMerge();
const merge = await promise;

test.after(() => {
  if (fs.existsSync(tmpFile)) {
    fs.unlinkSync(tmpFile);
  }
});

test('P1.1 Merge Customer: preserva edición local pendiente y ajusta saldo por pagos y fiados en cola', () => {
  const remoteCustomer = {
    id: 'cust-1',
    name: 'Juan Pérez (Servidor)',
    phone: '351000111',
    address: 'Calle Vieja 10',
    credit_limit: 50000,
    balance: 10000,
    active: true,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-10T10:00:00Z',
  };

  const localCustomer = {
    ...remoteCustomer,
    name: 'Juan Pérez (Editado Offline)',
    address: 'Av. Nueva 250',
    balance: 12500,
  };

  const queue = [
    {
      id: 'q-upsert',
      client_tx_id: 'q-upsert',
      entity_type: 'customer_upsert',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:00:00Z',
      updated_at: '2026-12-10T11:00:00Z',
      payload: { id: 'cust-1' },
    },
    {
      id: 'q-pay',
      client_tx_id: 'q-pay',
      entity_type: 'customer_payment',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:05:00Z',
      updated_at: '2026-12-10T11:05:00Z',
      payload: { customer_id: 'cust-1', amount: 2500 },
    },
    {
      id: 'q-sale',
      client_tx_id: 'q-sale',
      entity_type: 'sale',
      status: 'failed',
      attempts: 1,
      created_at: '2026-12-10T11:10:00Z',
      updated_at: '2026-12-10T11:10:00Z',
      payload: {
        customer_id: 'cust-1',
        payments: [
          { method: 'cash', amount: 1000 },
          { method: 'cuenta_corriente', amount: 4000 },
        ],
      },
    },
  ];

  const mergedWithUpsert = merge.mergeRemoteCustomerWithLocal(remoteCustomer, localCustomer, queue);
  assert.equal(mergedWithUpsert.name, 'Juan Pérez (Editado Offline)');
  assert.equal(mergedWithUpsert.address, 'Av. Nueva 250');
  // 10000 - 2500 + 4000 = 11500
  assert.equal(mergedWithUpsert.balance, 11500);

  const mergedNoUpsert = merge.mergeRemoteCustomerWithLocal(
    remoteCustomer,
    localCustomer,
    queue.slice(1)
  );
  assert.equal(mergedNoUpsert.name, 'Juan Pérez (Servidor)');
  assert.equal(mergedNoUpsert.balance, 11500);
});

test('P1.1 Merge Supplier: preserva edición local pendiente y ajusta saldo por pagos y compras en cola', () => {
  const remoteSupplier = {
    id: 'sup-1',
    name: 'Distribuidora Central',
    phone: '351222333',
    cuit: '30-11111111-9',
    notes: 'Remoto',
    balance: 20000,
    active: true,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-10T10:00:00Z',
  };

  const localSupplier = {
    ...remoteSupplier,
    notes: 'Editado offline',
  };

  const queue = [
    {
      id: 'q-sup-upsert',
      client_tx_id: 'q-sup-upsert',
      entity_type: 'supplier_upsert',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:00:00Z',
      updated_at: '2026-12-10T11:00:00Z',
      payload: { id: 'sup-1' },
    },
    {
      id: 'q-sup-pay',
      client_tx_id: 'q-sup-pay',
      entity_type: 'supplier_payment',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:05:00Z',
      updated_at: '2026-12-10T11:05:00Z',
      payload: { supplier_id: 'sup-1', amount: 5000 },
    },
    {
      id: 'q-purchase',
      client_tx_id: 'q-purchase',
      entity_type: 'purchase',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:10:00Z',
      updated_at: '2026-12-10T11:10:00Z',
      payload: { supplier_id: 'sup-1', total: 12000, initial_payment: 2000 },
    },
  ];

  const merged = merge.mergeRemoteSupplierWithLocal(remoteSupplier, localSupplier, queue);
  assert.equal(merged.notes, 'Editado offline');
  // 20000 - 5000 + (12000 - 2000) = 25000
  assert.equal(merged.balance, 25000);
});

test('P1.1 Merge Sale: protege ventas o anulaciones locales pendientes y actualiza estado remoto si ya sincronizó', () => {
  const remoteVoided = {
    id: 'sale-1',
    client_tx_id: 'tx-sale-1',
    receipt_number: 'T-0001',
    total: 5000,
    total_cost: 0, // sanitizado para rol sin permisos de costo
    status: 'voided',
    void_reason: 'Error de cobro en otra caja',
    synced: true,
  };

  const localUnsyncedVoid = {
    ...remoteVoided,
    status: 'completed',
    total_cost: 3200,
    synced: false,
  };

  // Si local tiene synced: false, no debe ser pisada por el pull remoto
  const keptUnsynced = merge.mergeRemoteSaleWithLocal(remoteVoided, localUnsyncedVoid, []);
  assert.equal(keptUnsynced.status, 'completed');
  assert.equal(keptUnsynced.synced, false);

  // Si local tiene devolución parcial pendiente en cola, tampoco se pisa
  const localSynced = { ...remoteVoided, status: 'completed', total_cost: 3200, synced: true };
  const pendingReturnQueue = [
    {
      id: 'q-ret',
      client_tx_id: 'q-ret',
      entity_type: 'sale_return',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T11:00:00Z',
      updated_at: '2026-12-10T11:00:00Z',
      payload: { sale_id: 'sale-1' },
    },
  ];
  const keptPendingReturn = merge.mergeRemoteSaleWithLocal(remoteVoided, localSynced, pendingReturnQueue);
  assert.equal(keptPendingReturn.status, 'completed');

  // Si local ya sincronizó y no hay mutaciones pendientes, adopta el estado remoto y preserva total_cost local
  const updated = merge.mergeRemoteSaleWithLocal(remoteVoided, localSynced, []);
  assert.equal(updated.status, 'voided');
  assert.equal(updated.void_reason, 'Error de cobro en otra caja');
  assert.equal(updated.total_cost, 3200);
  assert.equal(updated.synced, true);
});

test('P1.1 Merge CashSession: protege cierre local no sincronizado y preserva close_snapshot', () => {
  const remoteOpen = {
    id: 'cs-1',
    client_tx_id: 'tx-cs-1',
    status: 'open',
    opening_amount: 10000,
    synced: true,
  };

  const localClosedUnsynced = {
    id: 'cs-1',
    client_tx_id: 'tx-cs-1',
    status: 'closed',
    opening_amount: 10000,
    counted_cash: 25000,
    close_snapshot: { total_sales: 15000 },
    synced: false,
  };

  const protectedSession = merge.mergeRemoteCashSessionWithLocal(remoteOpen, localClosedUnsynced, []);
  assert.equal(protectedSession.status, 'closed');
  assert.equal(protectedSession.synced, false);

  const remoteClosedNoSnapshot = {
    id: 'cs-1',
    client_tx_id: 'tx-cs-1',
    status: 'closed',
    opening_amount: 10000,
    counted_cash: 25000,
    synced: true,
  };
  const localSyncedWithSnapshot = {
    ...remoteClosedNoSnapshot,
    close_snapshot: { total_sales: 15000 },
  };
  const mergedClosed = merge.mergeRemoteCashSessionWithLocal(
    remoteClosedNoSnapshot,
    localSyncedWithSnapshot,
    []
  );
  assert.equal(mergedClosed.status, 'closed');
  assert.deepEqual(mergedClosed.close_snapshot, { total_sales: 15000 });
  assert.equal(mergedClosed.synced, true);
});

test('P1.1 Merge Customer: contempla sale_void y sale_return pendientes en cola', () => {
  const remoteCustomer = {
    id: 'cust-2',
    name: 'María Gómez',
    balance: 15000,
    credit_limit: 50000,
    active: true,
  };
  const localSales = [
    { id: 'sale-orig', customer_id: 'cust-2' },
  ];
  const queue = [
    {
      id: 'q-void',
      client_tx_id: 'q-void',
      entity_type: 'sale_void',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T12:00:00Z',
      updated_at: '2026-12-10T12:00:00Z',
      payload: {
        id: 'sale-voided',
        customer_id: 'cust-2',
        payments: [
          { method: 'efectivo', amount: 1000 },
          { method: 'cuenta_corriente', amount: 3000 },
        ],
      },
    },
    {
      id: 'q-ret',
      client_tx_id: 'q-ret',
      entity_type: 'sale_return',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-10T12:05:00Z',
      updated_at: '2026-12-10T12:05:00Z',
      payload: {
        sale_id: 'sale-orig',
        credit_refund_amount: 2000,
      },
    },
  ];

  const merged = merge.mergeRemoteCustomerWithLocal(remoteCustomer, undefined, queue, localSales);
  // 15000 - 3000 (sale_void) - 2000 (sale_return) = 10000
  assert.equal(merged.balance, 10000);
});

test('P1.1 Merge CashMovement: protege movimientos pendientes y evita duplicación por id local vs auditoria.id', () => {
  const remoteMovement = {
    id: 'audit-uuid-999',
    client_tx_id: 'tx-cm-1',
    session_id: 'cs-1',
    type: 'withdrawal',
    amount: 5000,
    payment_method: 'efectivo',
    reason: 'Retiro a caja fuerte',
    user_name: 'Cajero 1',
    synced: true,
    created_at: '2026-12-10T12:00:00Z',
  };

  // Si existe un registro local con el mismo client_tx_id pero distinto id, conserva local.id
  const localSameTxDifferentId = {
    ...remoteMovement,
    id: 'local-uuid-111',
    synced: true,
  };
  const deduped = merge.mergeRemoteCashMovementWithLocal(remoteMovement, localSameTxDifferentId, []);
  assert.equal(deduped.id, 'local-uuid-111');
  assert.equal(deduped.synced, true);

  // Si está pendiente offline (synced: false), no es sobrescrito
  const localPending = {
    ...localSameTxDifferentId,
    amount: 6000,
    synced: false,
  };
  const keptPending = merge.mergeRemoteCashMovementWithLocal(remoteMovement, localPending, []);
  assert.equal(keptPending.amount, 6000);
  assert.equal(keptPending.synced, false);
});

test('P1.1 Backend routes: RBAC, solapamiento 5s, movimientos de caja y sincronizado_en en todas las devoluciones', () => {
  const routes = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  assert.match(routes, /router\.get\(['"]\/clientes\/sync['"],\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'cajero',\s*'auditor'\)/);
  assert.match(routes, /router\.get\(['"]\/proveedores\/sync['"],\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'auditor'\)/);
  assert.match(routes, /router\.get\(['"]\/ventas\/sync['"],\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'cajero',\s*'auditor'\)/);
  assert.match(routes, /router\.get\(['"]\/caja\/sesiones\/sync['"],\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'cajero',\s*'auditor'\)/);
  assert.match(routes, /router\.get\(['"]\/caja\/movimientos\/sync['"],\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'cajero',\s*'auditor'\)/);
  assert.match(routes, /canReadCostPrice/);

  // Solapamiento de 5 segundos en los 6 endpoints /sync
  const overlapMatches = routes.match(/interval '5 seconds'/g) || [];
  assert.equal(overlapMatches.length, 6);

  // Toda devolución parcial (incluso allReturned === false) actualiza ventas.sincronizado_en
  assert.match(routes, /SET\s+estado\s*=\s*\$1,\s*motivo_anulacion\s*=\s*\$2,\s*sincronizado_en\s*=\s*now\(\)/);
  assert.match(routes, /SET\s+estado\s*=\s*'returned',\s*sincronizado_en\s*=\s*now\(\)/);
  assert.match(routes, /else\s*\{\s*await client\.query\(`UPDATE ventas SET sincronizado_en = now\(\) WHERE id = \$1::uuid`/);
});

test('P1.1 Frontend syncEngine y posBackendClient: cursores con solapamiento, relectura post-await, caja y deduplicación', () => {
  const client = fs.readFileSync(path.resolve(process.cwd(), 'src/services/posBackendClient.ts'), 'utf8');
  assert.match(client, /export async function backendPullCustomers\(/);
  assert.match(client, /export async function backendPullSuppliers\(/);
  assert.match(client, /export async function backendPullSales\(/);
  assert.match(client, /export async function backendPullCashSessions\(/);
  assert.match(client, /export async function backendPullCashMovements\(/);
  assert.match(client, /\/api\/clientes\/sync/);
  assert.match(client, /\/api\/proveedores\/sync/);
  assert.match(client, /\/api\/ventas\/sync/);
  assert.match(client, /\/api\/caja\/sesiones\/sync/);
  assert.match(client, /\/api\/caja\/movimientos\/sync/);

  const engine = fs.readFileSync(path.resolve(process.cwd(), 'src/sync/syncEngine.ts'), 'utf8');
  assert.match(engine, /export async function pullIncrementalMultiTerminal\(/);
  assert.match(engine, /export function withCursorOverlap\(/);
  assert.match(engine, /last_catalog_sync_at/);
  assert.match(engine, /last_customers_sync_at/);
  assert.match(engine, /last_suppliers_sync_at/);
  assert.match(engine, /last_sales_sync_at/);
  assert.match(engine, /last_cash_sessions_sync_at/);
  assert.match(engine, /last_cash_movements_sync_at/);
  assert.match(engine, /pulledCashMovements:\s*number/);
  assert.match(engine, /err\.status === 403/);
  assert.match(engine, /localByTx\.get\(remote\.client_tx_id\)/);

  // Verificar que sync_queue se relee después de backendPullCustomers (no antes)
  const pullCustIdx = engine.indexOf('await backendPullCustomers(updatedSince)');
  const readQueueAfterCustIdx = engine.indexOf("idbGetAll<SyncQueueItem>('sync_queue')", pullCustIdx);
  assert.ok(pullCustIdx > 0 && readQueueAfterCustIdx > pullCustIdx);
});

test('P1.1 Invariantes intactas: IndexedDB v4 y appId ar.mialmacen.pos', () => {
  const idb = fs.readFileSync(path.resolve(process.cwd(), 'src/db/indexedDb.ts'), 'utf8');
  assert.match(idb, /const DB_VERSION\s*=\s*4;/);
  const cap = fs.readFileSync(path.resolve(process.cwd(), 'capacitor.config.ts'), 'utf8');
  assert.match(cap, /appId:\s*['"]ar\.mialmacen\.pos['"]/);
});
