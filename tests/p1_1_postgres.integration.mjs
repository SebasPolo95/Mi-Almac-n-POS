import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_URL = (process.env.P11_INTEGRATION_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
const RUN_ID = `p11_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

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
  const tmpFile = path.resolve(process.cwd(), `tests/.tmp_p11_int_syncMerge_${RUN_ID}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  return { tmpFile, promise: import(pathToFileURL(tmpFile).href) };
}

const { tmpFile: mergeTmpFile, promise: mergePromise } = loadSyncMerge();
const merge = await mergePromise;

async function api(route, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, data: json };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const tokens = {};
const state = {
  productId: crypto.randomUUID(),
  customerId: crypto.randomUUID(),
  supplierId: crypto.randomUUID(),
  sale1Id: crypto.randomUUID(),
  sale1TxId: `${RUN_ID}_sale1`,
  sale2Id: crypto.randomUUID(),
  sale2TxId: `${RUN_ID}_sale2`,
  sessionId: crypto.randomUUID(),
  sessionTxId: `${RUN_ID}_cs1`,
  cashMovId: crypto.randomUUID(),
  cashMovTxId: `${RUN_ID}_cm1`,
};

test.before(async () => {
  const health = await api('/health');
  assert.equal(health.status, 200, `Backend /health debe responder 200, recibió ${health.status}`);

  const adminEmail = `admin_${RUN_ID}@ci.local`;
  const adminPass = `Admin_${crypto.randomBytes(8).toString('hex')}!1`;

  const setupRes = await api('/api/auth/setup', {
    method: 'POST',
    body: {
      nombre_completo: 'Admin Integración P1.1',
      email: adminEmail,
      password: adminPass,
      pin: '1234',
    },
  });
  assert.equal(setupRes.status, 200, `Setup admin falló: ${JSON.stringify(setupRes.data)}`);
  tokens.admin = setupRes.data.token;

  for (const role of ['encargado', 'cajero', 'auditor', 'repositor']) {
    const email = `${role}_${RUN_ID}@ci.local`;
    const password = `${role}_${crypto.randomBytes(8).toString('hex')}!1`;
    const createRes = await api('/api/studio/users', {
      method: 'POST',
      token: tokens.admin,
      body: {
        nombre_completo: `Test ${role}`,
        email,
        password,
        rol: role,
      },
    });
    assert.equal(createRes.status, 201, `Creación de ${role} falló: ${JSON.stringify(createRes.data)}`);

    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(loginRes.status, 200, `Login de ${role} falló: ${JSON.stringify(loginRes.data)}`);
    tokens[role] = loginRes.data.token;
  }

  // Crear producto de prueba para ventas y compras
  const prodRes = await api('/api/productos', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: state.productId,
      nombre: `Producto P1.1 ${RUN_ID}`,
      codigo_barras: `779${Date.now().toString().slice(-8)}`,
      codigo_interno: `INT-${RUN_ID}`,
      categoria: 'Almacén',
      precio_costo: 1000,
      precio_venta: 1500,
      margen_porcentaje: 33.33,
      recargo_porcentaje: 50,
      stock_actual: 20,
      stock_minimo: 5,
      activo: true,
    },
  });
  assert.equal(prodRes.status, 200, `Creación de producto falló: ${JSON.stringify(prodRes.data)}`);
});

test.after(() => {
  if (fs.existsSync(mergeTmpFile)) {
    fs.unlinkSync(mergeTmpFile);
  }
});

test('A. Clientes y proveedores: creación, modificación, compras/pagos y pull incremental por cursor', async () => {
  // 1) Crear cliente
  const cCreate = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: state.customerId,
      nombre: `Cliente P1.1 ${RUN_ID}`,
      dni_cuit: '20334455667',
      limite_credito: 50000,
      notas: 'Inicial',
    },
  });
  assert.equal(cCreate.status, 200);

  const cPull1 = await api('/api/clientes/sync', { token: tokens.cajero });
  assert.equal(cPull1.status, 200);
  const foundC1 = cPull1.data.customers.find((c) => c.id === state.customerId);
  assert.ok(foundC1, 'Cliente recién creado debe aparecer en /api/clientes/sync');
  const custCursor1 = cPull1.data.server_time;

  await sleep(6000);

  // Modificar cliente después de esperar >5s
  const cUpdate = await api('/api/clientes', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      id: state.customerId,
      nombre: `Cliente Editado ${RUN_ID}`,
      limite_credito: 75000,
      notas: 'Actualizado',
      expected_version: 1,
    },
  });
  assert.equal(cUpdate.status, 200);

  const cPull2 = await api(`/api/clientes/sync?updated_since=${encodeURIComponent(custCursor1)}`, {
    token: tokens.cajero,
  });
  assert.equal(cPull2.status, 200);
  const foundC2 = cPull2.data.customers.find((c) => c.id === state.customerId);
  assert.ok(foundC2, 'Cliente modificado debe aparecer en pull incremental posterior');
  assert.equal(foundC2.nombre, `Cliente Editado ${RUN_ID}`);
  assert.equal(Number(foundC2.limite_credito), 75000);

  // 2) Crear proveedor y actualizar saldo mediante compra + pago
  const sCreate = await api('/api/proveedores', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: state.supplierId,
      nombre: `Proveedor P1.1 ${RUN_ID}`,
      cuit: '30778899001',
    },
  });
  assert.equal(sCreate.status, 200);

  const sPull1 = await api('/api/proveedores/sync', { token: tokens.encargado });
  assert.equal(sPull1.status, 200);
  assert.ok(sPull1.data.suppliers.some((s) => s.id === state.supplierId));
  const supCursor1 = sPull1.data.server_time;

  await sleep(6000);

  const compraRes = await api('/api/rpc/sync_compra', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: `${RUN_ID}_compra1`,
      proveedor_id: state.supplierId,
      proveedor_nombre: `Proveedor P1.1 ${RUN_ID}`,
      numero_comprobante: 'FC-0001',
      total: 10000,
      monto_pagado_inicial: 2000,
      metodo_pago_inicial: 'efectivo',
      device_id: 'term-ci-1',
      usuario_nombre: 'Test encargado',
      items: [
        {
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 5,
          costo_unitario: 2000,
        },
      ],
    },
  });
  assert.equal(compraRes.status, 200);

  const pagoProvRes = await api('/api/rpc/sync_pago_proveedor', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: `${RUN_ID}_pagoprov1`,
      proveedor_id: state.supplierId,
      monto: 3000,
      metodo_pago: 'efectivo',
      motivo: 'Pago parcial CI',
      device_id: 'term-ci-1',
      usuario_nombre: 'Test encargado',
    },
  });
  assert.equal(pagoProvRes.status, 200);

  const sPull2 = await api(`/api/proveedores/sync?updated_since=${encodeURIComponent(supCursor1)}`, {
    token: tokens.encargado,
  });
  assert.equal(sPull2.status, 200);
  const updatedSup = sPull2.data.suppliers.find((s) => s.id === state.supplierId);
  assert.ok(updatedSup, 'Proveedor con compra y pago debe aparecer en pull incremental');
  // 10000 - 2000 - 3000 = 5000
  assert.equal(Number(updatedSup.saldo_actual), 5000);
});

test('B. Ventas: descarga incremental, devolución parcial (allReturned=false) y anulación total', async () => {
  // Abrir sesión de caja primero
  const csRes = await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: state.sessionId,
      client_tx_id: state.sessionTxId,
      usuario_apertura: 'Test cajero',
      monto_inicial: 10000,
      estado: 'open',
      device_id: 'term-ci-1',
    },
  });
  assert.equal(csRes.status, 200);

  const saleItem1Id = crypto.randomUUID();
  const s1Res = await api('/api/rpc/sync_venta', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: state.sale1Id,
      client_tx_id: state.sale1TxId,
      numero_comprobante: `T-${RUN_ID}-1`,
      sesion_caja_id: state.sessionId,
      cliente_id: state.customerId,
      device_id: 'term-ci-1',
      usuario_nombre: 'Test cajero',
      subtotal: 4500,
      descuento_total: 0,
      total: 4500,
      costo_total: 3000,
      vuelto_entregado: 0,
      estado: 'completed',
      items: [
        {
          id: saleItem1Id,
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 3,
          precio_unitario: 1500,
          costo_unitario: 1000,
          descuento: 0,
          subtotal: 4500,
        },
      ],
      pagos: [{ metodo: 'cuenta_corriente', monto: 4500 }],
    },
  });
  assert.equal(s1Res.status, 200);

  const vPull1 = await api('/api/ventas/sync', { token: tokens.admin });
  assert.equal(vPull1.status, 200);
  const foundSale1 = vPull1.data.sales.find((v) => v.id === state.sale1Id);
  assert.ok(foundSale1, 'Venta 1 debe descargarse en /api/ventas/sync');
  assert.equal(foundSale1.estado, 'completed');
  const salesCursorAfterSale1 = vPull1.data.server_time;

  // Esperar >5s para que Sale 1 quede fuera de la ventana de solapamiento de salesCursorAfterSale1
  await sleep(6000);

  // Devolución parcial de 1 de 3 unidades (allReturned === false -> estado sigue 'completed')
  const retRes = await api('/api/rpc/sync_devolucion_parcial', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: `${RUN_ID}_ret1`,
      venta_id: state.sale1Id,
      device_id: 'term-ci-2',
      usuario_nombre: 'Test encargado',
      motivo: 'Devolución parcial P1.1',
      items: [
        {
          sale_item_id: saleItem1Id,
          producto_id: state.productId,
          cantidad: 1,
        },
      ],
    },
  });
  assert.equal(retRes.status, 200);
  assert.equal(retRes.data.fully_returned, false);

  const vPullAfterRet = await api(`/api/ventas/sync?updated_since=${encodeURIComponent(salesCursorAfterSale1)}`, {
    token: tokens.admin,
  });
  assert.equal(vPullAfterRet.status, 200);
  const rePulledSale1 = vPullAfterRet.data.sales.find((v) => v.id === state.sale1Id);
  assert.ok(
    rePulledSale1,
    'Devolución parcial con allReturned=false debe actualizar sincronizado_en y devolver la venta'
  );

  // Crear Venta 2, esperar >5s y anularla
  const s2Res = await api('/api/rpc/sync_venta', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: state.sale2Id,
      client_tx_id: state.sale2TxId,
      numero_comprobante: `T-${RUN_ID}-2`,
      sesion_caja_id: state.sessionId,
      device_id: 'term-ci-1',
      usuario_nombre: 'Test cajero',
      subtotal: 1500,
      descuento_total: 0,
      total: 1500,
      costo_total: 1000,
      vuelto_entregado: 0,
      estado: 'completed',
      items: [
        {
          id: crypto.randomUUID(),
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 1,
          precio_unitario: 1500,
          costo_unitario: 1000,
          descuento: 0,
          subtotal: 1500,
        },
      ],
      pagos: [{ metodo: 'efectivo', monto: 1500 }],
    },
  });
  assert.equal(s2Res.status, 200);

  const vPullBeforeVoid = await api('/api/ventas/sync', { token: tokens.admin });
  const salesCursorBeforeVoid = vPullBeforeVoid.data.server_time;
  await sleep(6000);

  const voidRes = await api('/api/rpc/sync_venta_anulacion', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: state.sale2TxId,
      estado: 'voided',
      motivo_anulacion: 'Anulación de prueba P1.1',
      usuario_nombre: 'Test encargado',
      device_id: 'term-ci-2',
      cash_session_id: state.sessionId,
    },
  });
  assert.equal(voidRes.status, 200);

  const vPullAfterVoid = await api(`/api/ventas/sync?updated_since=${encodeURIComponent(salesCursorBeforeVoid)}`, {
    token: tokens.admin,
  });
  assert.equal(vPullAfterVoid.status, 200);
  const voidedSale2 = vPullAfterVoid.data.sales.find((v) => v.id === state.sale2Id);
  assert.ok(voidedSale2, 'Venta anulada debe aparecer en el pull incremental');
  assert.equal(voidedSale2.estado, 'voided');
  assert.equal(voidedSale2.motivo_anulacion, 'Anulación de prueba P1.1');
});

test('C. Caja: sesiones y movimientos posteriores a la apertura se descargan incrementalmente', async () => {
  const csPull = await api('/api/caja/sesiones/sync', { token: tokens.cajero });
  assert.equal(csPull.status, 200);
  assert.ok(csPull.data.cash_sessions.some((cs) => cs.id === state.sessionId));

  const cmPull1 = await api('/api/caja/movimientos/sync', { token: tokens.cajero });
  assert.equal(cmPull1.status, 200);
  const movCursor1 = cmPull1.data.server_time;

  await sleep(6000);

  // Registrar movimiento de caja mientras la sesión sigue abierta
  const cmCreate = await api('/api/caja/movimientos', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: state.cashMovId,
      client_tx_id: state.cashMovTxId,
      sesion_id: state.sessionId,
      tipo: 'withdrawal',
      monto: 2500,
      metodo_pago: 'efectivo',
      motivo: 'Retiro prueba P1.1',
      usuario_nombre: 'Test cajero',
    },
  });
  assert.equal(cmCreate.status, 200);

  const cmPull2 = await api(`/api/caja/movimientos/sync?updated_since=${encodeURIComponent(movCursor1)}`, {
    token: tokens.cajero,
  });
  assert.equal(cmPull2.status, 200);
  const foundMov = cmPull2.data.cash_movements.find((m) => m.client_tx_id === state.cashMovTxId);
  assert.ok(foundMov, 'Movimiento de caja posterior a la apertura debe descargarse incrementalmente');
  assert.equal(foundMov.entidad_id, state.sessionId);
});

test('D. Cursores: solapamiento de 5 segundos y no duplicación en consultas repetidas', async () => {
  // 1) Obtener cursor base previo al cambio
  const basePull = await api('/api/productos/sync', { token: tokens.admin });
  assert.equal(basePull.status, 200);

  // 2) Crear/actualizar un producto dentro de una ventana temporal controlada
  const overlapProdId = crypto.randomUUID();
  const createOverlapRes = await api('/api/productos', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: overlapProdId,
      nombre: `Producto Solapamiento ${RUN_ID}`,
      codigo_barras: `7799${Date.now().toString().slice(-7)}`,
      codigo_interno: `OVL-${RUN_ID}`,
      categoria: 'Almacén',
      precio_costo: 500,
      precio_venta: 800,
      stock_actual: 10,
      stock_minimo: 2,
      activo: true,
    },
  });
  assert.equal(createOverlapRes.status, 200);

  // 3) Obtener cursor inmediatamente posterior al cambio (actualizado_en <= server_time)
  const afterCreatePull = await api('/api/productos/sync', { token: tokens.admin });
  assert.equal(afterCreatePull.status, 200);
  const prodRow = afterCreatePull.data.products.find((p) => p.id === overlapProdId);
  assert.ok(prodRow, 'Producto de solapamiento debe existir en /api/productos/sync');

  // 4) Consultar con cursor adelantado 3s (sin solapamiento no lo traería; con -5s sí lo recupera)
  const future3s = new Date(Date.parse(afterCreatePull.data.server_time) + 3000).toISOString();
  const overlapPull = await api(`/api/productos/sync?updated_since=${encodeURIComponent(future3s)}`, {
    token: tokens.admin,
  });
  assert.equal(overlapPull.status, 200);
  assert.ok(
    overlapPull.data.products.some((p) => p.id === overlapProdId),
    'Solapamiento de 5 segundos debe recuperar registros dentro de la ventana'
  );

  // 5) Control negativo: cursor adelantado 10s (fuera de la ventana de 5s) no debe devolverlo
  const future10s = new Date(Date.parse(afterCreatePull.data.server_time) + 10000).toISOString();
  const outsidePull = await api(`/api/productos/sync?updated_since=${encodeURIComponent(future10s)}`, {
    token: tokens.admin,
  });
  assert.equal(outsidePull.status, 200);
  assert.ok(
    !outsidePull.data.products.some((p) => p.id === overlapProdId),
    'Fuera de la ventana de 5 segundos no debe recuperar el registro'
  );

  // Consultas repetidas con el mismo cursor no duplican al hacer merge por id / client_tx_id
  const cmPullRepeat1 = await api('/api/caja/movimientos/sync', { token: tokens.admin });
  const cmPullRepeat2 = await api('/api/caja/movimientos/sync', { token: tokens.admin });
  const byTx1 = new Set(cmPullRepeat1.data.cash_movements.map((m) => m.client_tx_id));
  const byTx2 = new Set(cmPullRepeat2.data.cash_movements.map((m) => m.client_tx_id));
  assert.equal(byTx1.size, cmPullRepeat1.data.cash_movements.length);
  assert.equal(byTx2.size, cmPullRepeat2.data.cash_movements.length);
});

test('E. Seguridad RBAC y sanitización de costos para los 5 roles reales', async () => {
  // 1) Repositor: solo /productos/sync (200 con costos ocultos), 403 en el resto
  const repProd = await api('/api/productos/sync', { token: tokens.repositor });
  assert.equal(repProd.status, 200);
  const repProdRow = repProd.data.products.find((p) => p.id === state.productId);
  assert.equal(repProdRow.precio_costo, null);
  assert.equal(repProdRow.margen_porcentaje, null);
  assert.equal(repProdRow.recargo_porcentaje, null);

  for (const route of [
    '/api/clientes/sync',
    '/api/proveedores/sync',
    '/api/ventas/sync',
    '/api/caja/sesiones/sync',
    '/api/caja/movimientos/sync',
  ]) {
    const res = await api(route, { token: tokens.repositor });
    assert.equal(res.status, 403, `Repositor debe recibir 403 en ${route}, recibió ${res.status}`);
  }

  // 2) Cajero: 403 en proveedores, 200 en ventas/productos con costos en null
  const cajProv = await api('/api/proveedores/sync', { token: tokens.cajero });
  assert.equal(cajProv.status, 403);

  const cajVentas = await api('/api/ventas/sync', { token: tokens.cajero });
  assert.equal(cajVentas.status, 200);
  const cajSale1 = cajVentas.data.sales.find((v) => v.id === state.sale1Id);
  assert.ok(cajSale1);
  assert.equal(cajSale1.costo_total, null);
  assert.ok(cajSale1.items.every((it) => it.costo_unitario === null));

  // 3) Admin, Encargado y Auditor: 200 en todos y ven costos reales
  for (const role of ['admin', 'encargado', 'auditor']) {
    for (const route of [
      '/api/productos/sync',
      '/api/clientes/sync',
      '/api/proveedores/sync',
      '/api/ventas/sync',
      '/api/caja/sesiones/sync',
      '/api/caja/movimientos/sync',
    ]) {
      const res = await api(route, { token: tokens[role] });
      assert.equal(res.status, 200, `${role} debe recibir 200 en ${route}, recibió ${res.status}`);
      if (route === '/api/ventas/sync') {
        const sale = res.data.sales.find((v) => v.id === state.sale1Id);
        assert.equal(Number(sale.costo_total), 3000);
      }
      if (route === '/api/productos/sync') {
        const prod = res.data.products.find((p) => p.id === state.productId);
        assert.ok(Number(prod.precio_costo) > 0);
      }
    }
  }
});

test('F. Consistencia: idempotencia de devoluciones/anulaciones, deduplicación y protección offline', async () => {
  // 1) Reenviar la misma anulación con mismo client_tx_id -> already_synced sin duplicar efectos
  const voidAgain = await api('/api/rpc/sync_venta_anulacion', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: state.sale2TxId,
      estado: 'voided',
      motivo_anulacion: 'Anulación de prueba P1.1',
      usuario_nombre: 'Test encargado',
      device_id: 'term-ci-2',
      cash_session_id: state.sessionId,
    },
  });
  assert.equal(voidAgain.status, 200);
  assert.equal(voidAgain.data.status, 'already_synced');

  // 2) Reenviar la misma devolución parcial con mismo client_tx_id -> already_synced
  const retAgain = await api('/api/rpc/sync_devolucion_parcial', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: `${RUN_ID}_ret1`,
      venta_id: state.sale1Id,
      device_id: 'term-ci-2',
      usuario_nombre: 'Test encargado',
      motivo: 'Devolución parcial P1.1',
      items: [{ sale_item_id: crypto.randomUUID(), producto_id: state.productId, cantidad: 1 }],
    },
  });
  assert.equal(retAgain.status, 200);
  assert.equal(retAgain.data.status, 'already_synced');

  // 3) Protección offline con payload real del servidor
  const vPull = await api('/api/ventas/sync', { token: tokens.admin });
  const remoteSale1Row = vPull.data.sales.find((v) => v.id === state.sale1Id);
  const localUnsyncedSale = {
    id: remoteSale1Row.id,
    client_tx_id: remoteSale1Row.client_tx_id,
    status: 'voided',
    total_cost: Number(remoteSale1Row.costo_total),
    synced: false,
  };
  const mergedSale = merge.mergeRemoteSaleWithLocal(
    {
      id: remoteSale1Row.id,
      client_tx_id: remoteSale1Row.client_tx_id,
      status: remoteSale1Row.estado,
      total_cost: Number(remoteSale1Row.costo_total),
      synced: true,
    },
    localUnsyncedSale,
    []
  );
  assert.equal(mergedSale.status, 'voided');
  assert.equal(mergedSale.synced, false);

  // 4) Deduplicación de movimiento de caja remoto vs local por client_tx_id
  const cmPull = await api('/api/caja/movimientos/sync', { token: tokens.admin });
  const remoteCmRow = cmPull.data.cash_movements.find((m) => m.client_tx_id === state.cashMovTxId);
  const mergedCm = merge.mergeRemoteCashMovementWithLocal(
    {
      id: remoteCmRow.id,
      client_tx_id: remoteCmRow.client_tx_id,
      session_id: remoteCmRow.entidad_id,
      type: 'withdrawal',
      amount: 2500,
      payment_method: 'efectivo',
      reason: 'Retiro prueba P1.1',
      user_name: remoteCmRow.usuario_nombre,
      synced: true,
      created_at: remoteCmRow.creado_en,
    },
    {
      id: state.cashMovId,
      client_tx_id: state.cashMovTxId,
      session_id: state.sessionId,
      type: 'withdrawal',
      amount: 2500,
      payment_method: 'efectivo',
      reason: 'Retiro prueba P1.1',
      user_name: 'Test cajero',
      synced: true,
      created_at: remoteCmRow.creado_en,
    },
    []
  );
  assert.equal(mergedCm.id, state.cashMovId);
});

test('8. P2.1: Concurrencia optimista 409 en proveedores/clientes y limpieza segura de revoked_tokens en PostgreSQL 16', async () => {
  // 1) Proveedor con expected_version obsoleto -> 409 SUPPLIER_VERSION_CONFLICT
  const supConflictId = crypto.randomUUID();
  const s1 = await api('/api/proveedores', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: supConflictId,
      nombre: `Proveedor Conflict ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(s1.status, 200);
  const s2 = await api('/api/proveedores', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: supConflictId,
      nombre: `Proveedor Conflict V2 ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(s2.status, 200);
  assert.equal(s2.data.version, 2);

  const sStale = await api('/api/proveedores', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: supConflictId,
      nombre: `Proveedor Stale ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(sStale.status, 409);
  assert.equal(sStale.data.code, 'SUPPLIER_VERSION_CONFLICT');
  assert.equal(sStale.data.server_supplier.version, 2);

  // 2) Cliente con expected_version obsoleto -> 409 CUSTOMER_VERSION_CONFLICT
  const cliConflictId = crypto.randomUUID();
  const c1 = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: cliConflictId,
      nombre: `Cliente Conflict ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(c1.status, 200);
  const c2 = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: cliConflictId,
      nombre: `Cliente Conflict V2 ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(c2.status, 200);
  assert.equal(c2.data.version, 2);

  const cStale = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: cliConflictId,
      nombre: `Cliente Stale ${RUN_ID}`,
      expected_version: 1,
    },
  });
  assert.equal(cStale.status, 409);
  assert.equal(cStale.data.code, 'CUSTOMER_VERSION_CONFLICT');
  assert.equal(cStale.data.server_customer.version, 2);

  // 3) Limpieza segura de revoked_tokens: cajero rechazado (403), admin autorizado (200)
  const forbiddenCleanup = await api('/api/admin/maintenance/cleanup-tokens', {
    method: 'POST',
    token: tokens.cajero,
    body: { grace_minutes: 60 },
  });
  assert.equal(forbiddenCleanup.status, 403);

  const adminCleanup = await api('/api/admin/maintenance/cleanup-tokens', {
    method: 'POST',
    token: tokens.admin,
    body: { grace_minutes: 60, batch_size: 1000 },
  });
  assert.equal(adminCleanup.status, 200);
  assert.equal(adminCleanup.data.ok, true);
  assert.equal(adminCleanup.data.grace_minutes, 60);
});

test('9. P2.2: Emisión segura de tickets WebSocket de un solo uso contra backend real', async () => {
  const unauth = await api('/api/auth/ws-ticket', { method: 'POST' });
  assert.equal(unauth.status, 401);

  const t1 = await api('/api/auth/ws-ticket', { method: 'POST', token: tokens.cajero });
  const t2 = await api('/api/auth/ws-ticket', { method: 'POST', token: tokens.cajero });
  assert.equal(t1.status, 200);
  assert.equal(t2.status, 200);
  assert.ok(t1.data.ticket && t2.data.ticket);
  assert.notEqual(t1.data.ticket, t2.data.ticket);
  assert.equal(t1.data.expires_in_ms, 30000);
});


test('10. Remediación H-02, H-03, H-04 y H-05 en PostgreSQL 16 real', async () => {
  // H-05: Update de cliente y proveedor sin expected_version debe devolver 400 EXPECTED_VERSION_REQUIRED
  const cliNoVer = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: state.customerId,
      nombre: `Cliente Sin Version ${RUN_ID}`,
      limite_credito: 75000,
    },
  });
  assert.equal(cliNoVer.status, 400);
  assert.equal(cliNoVer.data.code, 'EXPECTED_VERSION_REQUIRED');

  const supNoVer = await api('/api/proveedores', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: state.supplierId,
      nombre: `Proveedor Sin Version ${RUN_ID}`,
    },
  });
  assert.equal(supNoVer.status, 400);
  assert.equal(supNoVer.data.code, 'EXPECTED_VERSION_REQUIRED');

  // H-02: dias_vencimiento=15 calcula fecha_vencimiento = creado_en_cliente + 15 días en sync_venta
  const cliDue15Id = crypto.randomUUID();
  const c15 = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: cliDue15Id,
      nombre: `Cliente Vencimiento 15 ${RUN_ID}`,
      limite_credito: 100000,
      dias_vencimiento: 15,
    },
  });
  assert.equal(c15.status, 200);
  assert.equal(Number(c15.data.dias_vencimiento), 15);

  const sale15ClientTime = '2026-12-10T15:00:00.000-03:00';
  const sale15TxId = `${RUN_ID}_cc_due15`;
  const s15 = await api('/api/rpc/sync_venta', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: crypto.randomUUID(),
      client_tx_id: sale15TxId,
      numero_comprobante: `V-DUE15-${RUN_ID}`,
      cliente_id: cliDue15Id,
      subtotal: 1500,
      descuento: 0,
      total: 1500,
      costo_total: 900,
      estado: 'completed',
      device_id: 'term-ci-1',
      usuario_nombre: 'Test cajero',
      creado_en_cliente: sale15ClientTime,
      items: [
        {
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 1,
          precio_unitario: 1500,
          costo_unitario: 900,
          subtotal: 1500,
        },
      ],
      pagos: [{ metodo: 'cuenta_corriente', monto: 1500 }],
    },
  });
  assert.equal(s15.status, 200);

  // H-02: dias_vencimiento=0 deja fecha_vencimiento en NULL
  const cliDue0Id = crypto.randomUUID();
  const c0 = await api('/api/clientes', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: cliDue0Id,
      nombre: `Cliente Sin Vencimiento ${RUN_ID}`,
      limite_credito: 100000,
      dias_vencimiento: 0,
    },
  });
  assert.equal(c0.status, 200);
  assert.equal(Number(c0.data.dias_vencimiento), 0);

  const s0 = await api('/api/rpc/sync_venta', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: crypto.randomUUID(),
      client_tx_id: `${RUN_ID}_cc_due0`,
      numero_comprobante: `V-DUE0-${RUN_ID}`,
      cliente_id: cliDue0Id,
      subtotal: 1500,
      descuento: 0,
      total: 1500,
      costo_total: 900,
      estado: 'completed',
      device_id: 'term-ci-1',
      usuario_nombre: 'Test cajero',
      creado_en_cliente: sale15ClientTime,
      items: [
        {
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 1,
          precio_unitario: 1500,
          costo_unitario: 900,
          subtotal: 1500,
        },
      ],
      pagos: [{ metodo: 'cuenta_corriente', monto: 1500 }],
    },
  });
  assert.equal(s0.status, 200);

  // H-04: Venta a las 22:30 hora Argentina (-03:00, es decir 01:30Z del día siguiente UTC) debe aparecer en el reporte del 2026-12-10
  const saleLateArtTxId = `${RUN_ID}_late_art`;
  const saleLateArt = await api('/api/rpc/sync_venta', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: crypto.randomUUID(),
      client_tx_id: saleLateArtTxId,
      numero_comprobante: `V-ART-${RUN_ID}`,
      subtotal: 500,
      descuento: 0,
      total: 500,
      costo_total: 300,
      estado: 'completed',
      device_id: 'term-ci-1',
      usuario_nombre: 'Test cajero',
      creado_en_cliente: '2026-12-10T22:30:00.000-03:00',
      items: [
        {
          producto_id: state.productId,
          producto_nombre: `Producto P1.1 ${RUN_ID}`,
          cantidad: 1,
          precio_unitario: 500,
          costo_unitario: 300,
          subtotal: 500,
        },
      ],
      pagos: [{ metodo: 'efectivo', monto: 500 }],
    },
  });
  assert.equal(saleLateArt.status, 200);

  const rep = await api('/api/reportes/consolidado?desde=2026-12-10&hasta=2026-12-10', {
    token: tokens.admin,
  });
  assert.equal(rep.status, 200);
  const mov15 = rep.data.movimientos_cuenta_corriente.find((m) => m.client_tx_id === `${sale15TxId}_cc_charge`);
  assert.ok(mov15, 'Debe existir movimiento cc_charge con dias_vencimiento=15');
  assert.ok(mov15.fecha_vencimiento, 'fecha_vencimiento no debe ser null cuando dias_vencimiento=15');
  const diffDays = Math.round((new Date(mov15.fecha_vencimiento).getTime() - new Date(sale15ClientTime).getTime()) / 86400000);
  assert.equal(diffDays, 15);

  const mov0 = rep.data.movimientos_cuenta_corriente.find((m) => m.client_tx_id === `${RUN_ID}_cc_due0_cc_charge`);
  assert.ok(mov0, 'Debe existir movimiento cc_charge con dias_vencimiento=0');
  assert.equal(mov0.fecha_vencimiento, null);

  assert.ok(
    rep.data.ventas.some((v) => v.client_tx_id === saleLateArtTxId),
    'Venta de las 22:30 -03:00 debe figurar en el día argentino 2026-12-10'
  );

  // H-04: fechas inválidas y rango invertido -> 400
  const repInvalidDate = await api('/api/reportes/consolidado?desde=2026-02-30', { token: tokens.admin });
  assert.equal(repInvalidDate.status, 400);
  const repReversed = await api('/api/reportes/consolidado?desde=2026-12-11&hasta=2026-12-10', { token: tokens.admin });
  assert.equal(repReversed.status, 400);

  // H-03: updated_since inválido -> 400 y paginación determinística en /productos/sync
  const badSince = await api('/api/productos/sync?updated_since=fecha-invalida', { token: tokens.cajero });
  assert.equal(badSince.status, 400);

  const badSinceType = await api('/api/productos/sync?updated_since=2026-12-10T00:00:00Z&updated_since=2026-12-11T00:00:00Z', {
    token: tokens.cajero,
  });
  assert.equal(badSinceType.status, 400);

  // H-03: /reportes/consolidado expone pagination y permite paginar por entidad sin truncamiento silencioso
  assert.ok(rep.data.pagination, 'Debe incluir metadatos pagination en /reportes/consolidado');
  assert.equal(typeof rep.data.pagination.any_has_more, 'boolean');
  const repPaged = await api('/api/reportes/consolidado?desde=2026-12-10&hasta=2026-12-10&limit=1&offset=0&entidad=ventas', {
    token: tokens.admin,
  });
  assert.equal(repPaged.status, 200);
  assert.equal(repPaged.data.ventas.length, 1);
  assert.equal(repPaged.data.pagination.has_more.ventas, true);
  assert.equal(repPaged.data.pagination.any_has_more, true);
  assert.ok(repPaged.data.pagination.next_cursor?.ventas?.cursor_ts, 'Debe incluir cursor_ts en next_cursor.ventas');
  assert.ok(repPaged.data.pagination.next_cursor?.ventas?.cursor_id, 'Debe incluir cursor_id en next_cursor.ventas');

  const repCursorPage2 = await api(
    `/api/reportes/consolidado?desde=2026-12-10&hasta=2026-12-10&limit=1&entidad=ventas&cursor_ts=${encodeURIComponent(repPaged.data.pagination.next_cursor.ventas.cursor_ts)}&cursor_id=${encodeURIComponent(repPaged.data.pagination.next_cursor.ventas.cursor_id)}`,
    { token: tokens.admin }
  );
  assert.equal(repCursorPage2.status, 200);
  assert.equal(repCursorPage2.data.ventas.length, 1);
  assert.notEqual(repCursorPage2.data.ventas[0].id, repPaged.data.ventas[0].id, 'La página 2 por cursor keyset no debe repetir la venta de página 1');

  const repBadCursor = await api(
    `/api/reportes/consolidado?limit=1&cursor_ts=${encodeURIComponent(repPaged.data.pagination.next_cursor.ventas.cursor_ts)}&cursor_id=${encodeURIComponent(repPaged.data.pagination.next_cursor.ventas.cursor_id)}`,
    { token: tokens.admin }
  );
  assert.equal(repBadCursor.status, 400);

  const prod2Id = crypto.randomUUID();
  const p2Create = await api('/api/productos', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: prod2Id,
      codigo: `COD2-${RUN_ID}`,
      nombre: `Producto Paginado ${RUN_ID}`,
      precio_costo: 100,
      precio_venta: 200,
      stock_actual: 5,
    },
  });
  assert.equal(p2Create.status, 200);

  const page1 = await api('/api/productos/sync?limit=1&offset=0', { token: tokens.cajero });
  assert.equal(page1.status, 200);
  assert.equal(page1.data.products.length, 1);
  assert.equal(page1.data.has_more, true);
  assert.equal(page1.data.next_offset, 1);

  const page2 = await api('/api/productos/sync?limit=1&offset=1', { token: tokens.cajero });
  assert.equal(page2.status, 200);
  assert.equal(page2.data.products.length, 1);
  assert.notEqual(page1.data.products[0].id, page2.data.products[0].id);
});
