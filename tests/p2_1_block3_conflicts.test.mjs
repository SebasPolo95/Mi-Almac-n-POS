import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('Bloque 3.1: Backend routes.ts protege POST /clientes y POST /proveedores con FOR UPDATE y expected_version -> 409', () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');

  assert.match(routesSrc, /SELECT \* FROM proveedores WHERE id = \$1::uuid FOR UPDATE/);
  assert.match(routesSrc, /SUPPLIER_VERSION_CONFLICT/);
  assert.match(routesSrc, /server_supplier:\s*curRows\[0\]/);

  assert.match(routesSrc, /SELECT \* FROM clientes WHERE id = \$1::uuid FOR UPDATE/);
  assert.match(routesSrc, /CUSTOMER_VERSION_CONFLICT/);
  assert.match(routesSrc, /server_customer:\s*curRows\[0\]/);

  // Simulación de concurrencia optimista entre Terminal A y Terminal B sobre cliente/proveedor
  let serverCustomer = { id: 'c-1', nombre: 'Juan Pérez', limite_credito: 50000, saldo_actual: 12000, version: 1 };
  function postCliente(body) {
    const hasVer = body.expected_version !== undefined && body.expected_version !== null;
    if (hasVer && Number(body.expected_version) !== serverCustomer.version) {
      return { status: 409, code: 'CUSTOMER_VERSION_CONFLICT', server_customer: serverCustomer };
    }
    // Nunca sobrescribe saldo_actual en actualización general
    serverCustomer = {
      ...serverCustomer,
      nombre: body.nombre,
      limite_credito: body.limite_credito ?? serverCustomer.limite_credito,
      version: serverCustomer.version + 1,
    };
    return { status: 200, row: serverCustomer };
  }

  // Terminal A actualiza (v1 -> v2)
  const resA = postCliente({ id: 'c-1', nombre: 'Juan Pérez (A)', limite_credito: 80000, expected_version: 1 });
  assert.equal(resA.status, 200);
  assert.equal(resA.row.version, 2);
  assert.equal(resA.row.saldo_actual, 12000);

  // Terminal B intenta sobrescribir con v1 -> 409 sin pisar a Terminal A
  const resB = postCliente({ id: 'c-1', nombre: 'Juan Pérez (B viejo)', limite_credito: 10000, expected_version: 1 });
  assert.equal(resB.status, 409);
  assert.equal(resB.code, 'CUSTOMER_VERSION_CONFLICT');
  assert.equal(serverCustomer.nombre, 'Juan Pérez (A)');
  assert.equal(serverCustomer.limite_credito, 80000);

  // Llamada legacy sin expected_version sigue permitida para compatibilidad P1.1
  const resLegacy = postCliente({ id: 'c-1', nombre: 'Juan Pérez (Legacy)' });
  assert.equal(resLegacy.status, 200);
  assert.equal(resLegacy.row.version, 3);
});

test('Bloque 3.2: posBackendClient envía expected_version y syncEngine maneja 409 + actualiza version en clientes/proveedores', () => {
  const clientSrc = fs.readFileSync(path.join(ROOT, 'src/services/posBackendClient.ts'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');

  assert.match(clientSrc, /backendUpsertSupplier[\s\S]*?expected_version:\s*s\.version \?\? 1/);
  assert.match(clientSrc, /backendUpsertCustomer[\s\S]*?expected_version:\s*c\.version \?\? 1/);

  assert.match(syncSrc, /entity_type === 'supplier_upsert'[\s\S]*?updatedRow\.version[\s\S]*?err instanceof BackendHttpError && err\.status === 409/);
  assert.match(syncSrc, /entity_type === 'customer_upsert'[\s\S]*?updatedRow\.version[\s\S]*?err instanceof BackendHttpError && err\.status === 409/);
});

test('Bloque 3.3: repository.ts consolida ediciones offline repetidas de maestros sin apilar conflictos ni tocar ventas', () => {
  const repoSrc = fs.readFileSync(path.join(ROOT, 'src/db/repository.ts'), 'utf8');

  assert.match(repoSrc, /async function coalescePendingEntityUpsert/);
  assert.match(repoSrc, /coalescePendingEntityUpsert\('product_upsert', product\.id, product\)/);
  assert.match(repoSrc, /coalescePendingEntityUpsert\('supplier_upsert', supplier\.id, supplier\)/);
  assert.match(repoSrc, /coalescePendingEntityUpsert\('customer_upsert', customer\.id, customer\)/);
});

test('Bloque 3.4: Invariantes intactas (DB_VERSION=4, appId y Bloque 4 aún sin tocar)', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');

  assert.match(idbSrc, /const DB_VERSION = 4;/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
  assert.doesNotMatch(routesSrc, /DELETE FROM revoked_tokens/);
});
