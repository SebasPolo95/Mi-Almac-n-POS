import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { Pool, Client } = require('pg');

const BASE_URL = (process.env.P14_INTEGRATION_URL || 'http://127.0.0.1:4000').replace(/\/$/, '');
const DATABASE_URL = process.env.DATABASE_URL || process.env.DIRECT_DATABASE_URL;
const RUN_ID = `p14_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

assert.ok(DATABASE_URL, 'DATABASE_URL debe estar definido para ejecutar p1_4_postgres.integration.mjs');

const pool = new Pool({ connectionString: DATABASE_URL, max: 15 });

async function api(route, { method = 'GET', token, body, headers: extraHeaders } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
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

const tokens = {};
const users = {};

test.before(async () => {
  const health = await api('/health');
  assert.equal(health.status, 200, `Backend /health debe responder 200, recibió ${health.status}`);
  assert.equal(health.data?.ok, true);

  const adminEmail = `admin_${RUN_ID}@ci.local`;
  const adminPass = `Admin_${crypto.randomBytes(10).toString('hex')}!1`;
  const setupRes = await api('/api/auth/setup', {
    method: 'POST',
    body: {
      nombre_completo: 'Admin P1.4 CI',
      email: adminEmail,
      password: adminPass,
      pin: '2468',
    },
  });
  assert.equal(setupRes.status, 200, `Setup admin falló: ${JSON.stringify(setupRes.data)}`);
  tokens.admin = setupRes.data.token;
  users.admin = { email: adminEmail, password: adminPass };

  for (const role of ['encargado', 'cajero']) {
    const email = `${role}_${RUN_ID}@ci.local`;
    const password = `${role}_${crypto.randomBytes(10).toString('hex')}!1`;
    const createRes = await api('/api/studio/users', {
      method: 'POST',
      token: tokens.admin,
      body: {
        nombre_completo: `Operador ${role} ${RUN_ID}`,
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
    users[role] = { id: loginRes.data.user.id, email, password };
  }
});

test.after(async () => {
  await pool.end();
});

test('1. Conexión real a PostgreSQL 16 y verificación de esquema de migración 008', async () => {
  const verRes = await pool.query("SELECT current_setting('server_version_num')::int AS ver");
  assert.ok(verRes.rows[0].ver >= 160000, `Se esperaba PostgreSQL >= 16, actual: ${verRes.rows[0].ver}`);

  const colsRes = await pool.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'perfiles_usuario' AND column_name IN ('failed_login_attempts', 'login_locked_until'))
        OR (table_name = 'auditoria' AND column_name = 'synced_by')
      )
  `);
  const found = new Set(colsRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
  assert.ok(found.has('perfiles_usuario.failed_login_attempts'));
  assert.ok(found.has('perfiles_usuario.login_locked_until'));
  assert.ok(found.has('auditoria.synced_by'));

  const idxRes = await pool.query(`
    SELECT indexname FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'auditoria' AND indexname = 'idx_auditoria_synced_by'
  `);
  assert.equal(idxRes.rows.length, 1, 'Debe existir el índice idx_auditoria_synced_by');
});

test('2. Concurrencia real de movimientos de caja y cierre + bloqueo directo PostgreSQL', async () => {
  const sesionId = crypto.randomUUID();
  const openRes = await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: sesionId,
      client_tx_id: `${RUN_ID}_ses_open`,
      usuario_apertura: users.cajero.email,
      monto_inicial: 10000,
      estado: 'open',
    },
  });
  assert.equal(openRes.status, 200);

  // Carrera real HTTP: 4 movimientos concurrentes + 1 cierre concurrente sobre la misma sesión
  const movPromises = [1, 2, 3, 4].map((n) =>
    api('/api/caja/movimientos', {
      method: 'POST',
      token: tokens.cajero,
      body: {
        client_tx_id: `${RUN_ID}_race_mov_${n}`,
        sesion_id: sesionId,
        tipo: 'income',
        monto: 500 * n,
        metodo_pago: 'efectivo',
        motivo: `Movimiento concurrente ${n}`,
      },
    })
  );
  const closePromise = api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: sesionId,
      client_tx_id: `${RUN_ID}_ses_close`,
      usuario_apertura: users.cajero.email,
      monto_inicial: 10000,
      usuario_cierre: users.cajero.email,
      cerrada_en: new Date().toISOString(),
      efectivo_esperado: 10000,
      efectivo_contado: 10000,
      diferencia: 0,
      estado: 'closed',
    },
  });

  const results = await Promise.all([...movPromises, closePromise]);
  const movResults = results.slice(0, 4);
  const closeResult = results[4];
  assert.equal(closeResult.status, 200, `El cierre de caja debe completarse: ${JSON.stringify(closeResult.data)}`);

  let acceptedCount = 0;
  for (const r of movResults) {
    assert.ok(r.status === 200 || r.status === 409, `Estado inesperado en carrera: ${r.status}`);
    if (r.status === 200) acceptedCount++;
  }

  const dbMovs = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM auditoria WHERE entidad = 'cash_movement' AND entidad_id = $1`,
    [sesionId]
  );
  assert.equal(dbMovs.rows[0].cnt, acceptedCount, 'Solo los movimientos aceptados antes del cierre deben persistirse');

  // Cualquier movimiento posterior al cierre debe rechazarse con 409 y no insertarse
  const afterClose = await api('/api/caja/movimientos', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      client_tx_id: `${RUN_ID}_after_close_mov`,
      sesion_id: sesionId,
      tipo: 'expense',
      monto: 200,
      motivo: 'Intento post-cierre',
    },
  });
  assert.equal(afterClose.status, 409);

  // Intento de reapertura de sesión cerrada debe rechazarse con 409
  const reopenRes = await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.admin,
    body: {
      id: sesionId,
      client_tx_id: `${RUN_ID}_reopen_attempt`,
      usuario_apertura: users.admin.email,
      monto_inicial: 99999,
      estado: 'open',
    },
  });
  assert.equal(reopenRes.status, 409);

  // Prueba directa con 2 conexiones PostgreSQL independientes (serialización por advisory lock + FOR UPDATE)
  const sesionLockId = crypto.randomUUID();
  await pool.query(
    `INSERT INTO sesiones_caja (id, client_tx_id, usuario_apertura, monto_inicial, estado)
     VALUES ($1::uuid, $2, $3, 1000, 'open')`,
    [sesionLockId, `${RUN_ID}_direct_lock`, users.admin.email]
  );

  const clientA = new Client({ connectionString: DATABASE_URL });
  const clientB = new Client({ connectionString: DATABASE_URL });
  await clientA.connect();
  await clientB.connect();

  try {
    await clientA.query('BEGIN');
    await clientA.query('SELECT pg_advisory_xact_lock(hashtext($1))', [sesionLockId]);
    await clientA.query('SELECT id, estado FROM sesiones_caja WHERE id = $1::uuid FOR UPDATE', [sesionLockId]);

    let clientBAcquiredAt = 0;
    const clientBPending = (async () => {
      await clientB.query('BEGIN');
      await clientB.query('SELECT pg_advisory_xact_lock(hashtext($1))', [sesionLockId]);
      const { rows } = await clientB.query('SELECT estado FROM sesiones_caja WHERE id = $1::uuid FOR UPDATE', [sesionLockId]);
      clientBAcquiredAt = Date.now();
      await clientB.query('ROLLBACK');
      return rows[0]?.estado;
    })();

    await new Promise((r) => setTimeout(r, 180));
    assert.equal(clientBAcquiredAt, 0, 'Client B debe permanecer bloqueado hasta que Client A libere la transacción');
    await clientA.query("UPDATE sesiones_caja SET estado = 'closed' WHERE id = $1::uuid", [sesionLockId]);
    const committedAt = Date.now();
    await clientA.query('COMMIT');

    const observedState = await clientBPending;
    assert.equal(observedState, 'closed');
    assert.ok(clientBAcquiredAt >= committedAt - 5, 'Client B debe observar estado closed inmediatamente tras COMMIT de Client A');
  } finally {
    await clientA.end().catch(() => {});
    await clientB.end().catch(() => {});
  }
});

test('3. Idempotencia real mediante client_tx_id en movimientos de caja', async () => {
  const sesionId = crypto.randomUUID();
  await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: sesionId,
      client_tx_id: `${RUN_ID}_idem_ses`,
      usuario_apertura: users.cajero.email,
      monto_inicial: 5000,
      estado: 'open',
    },
  });

  const txId = `${RUN_ID}_idem_mov_unique`;
  const payload = {
    client_tx_id: txId,
    sesion_id: sesionId,
    tipo: 'income',
    monto: 1250,
    metodo_pago: 'efectivo',
    motivo: 'Ingreso idempotente',
  };

  const [r1, r2] = await Promise.all([
    api('/api/caja/movimientos', { method: 'POST', token: tokens.cajero, body: payload }),
    api('/api/caja/movimientos', { method: 'POST', token: tokens.cajero, body: payload }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);

  const r3 = await api('/api/caja/movimientos', { method: 'POST', token: tokens.cajero, body: payload });
  assert.equal(r3.status, 200);
  assert.equal(r3.data.status, 'already_synced');

  const { rows } = await pool.query('SELECT COUNT(*)::int AS cnt FROM auditoria WHERE client_tx_id = $1', [txId]);
  assert.equal(rows[0].cnt, 1, 'Solo debe existir 1 fila en PostgreSQL para el mismo client_tx_id');
});

test('4. Rollback real del endpoint HTTP POST /api/caja/movimientos ante error transaccional', async () => {
  const sesionId = crypto.randomUUID();
  const openRes = await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      id: sesionId,
      client_tx_id: `${RUN_ID}_rb_ses_open`,
      usuario_apertura: users.cajero.email,
      monto_inicial: 7500,
      estado: 'open',
    },
  });
  assert.equal(openRes.status, 200);

  // Enviar creado_en inválido al endpoint real: supera validación previa, inicia BEGIN,
  // adquiere pg_advisory_xact_lock y SELECT ... FOR UPDATE, y falla dentro de la transacción
  // al castear $7::timestamptz en INSERT INTO auditoria -> el endpoint ejecuta ROLLBACK y responde 500.
  const failedMovTx = `${RUN_ID}_http_endpoint_rollback`;
  const errRes = await api('/api/caja/movimientos', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      client_tx_id: failedMovTx,
      sesion_id: sesionId,
      tipo: 'income',
      monto: 999,
      metodo_pago: 'efectivo',
      motivo: 'Error controlado post-BEGIN para verificar rollback HTTP',
      creado_en: 'invalid-timestamptz-force-rollback',
    },
  });
  assert.equal(errRes.status, 500, `El endpoint debe responder 500 ante error transaccional, recibió ${errRes.status}`);

  // Verificar desde una conexión PostgreSQL independiente que no quedaron registros ni estado inconsistente
  const verifyClient = new Client({ connectionString: DATABASE_URL });
  await verifyClient.connect();
  try {
    const movCount = await verifyClient.query(
      'SELECT COUNT(*)::int AS cnt FROM auditoria WHERE client_tx_id = $1 OR (entidad = $2 AND entidad_id = $3)',
      [failedMovTx, 'cash_movement', sesionId]
    );
    assert.equal(movCount.rows[0].cnt, 0, 'El rollback del endpoint no debe dejar movimientos ni registros parciales');

    const sesRow = await verifyClient.query(
      'SELECT estado, monto_inicial FROM sesiones_caja WHERE id = $1::uuid',
      [sesionId]
    );
    assert.equal(sesRow.rows.length, 1);
    assert.equal(sesRow.rows[0].estado, 'open', 'La sesión de caja debe conservar su estado coherente open');
    assert.equal(Number(sesRow.rows[0].monto_inicial), 7500);
  } finally {
    await verifyClient.end().catch(() => {});
  }

  // Confirmar que no quedó ningún bloqueo colgado: un movimiento válido posterior sobre la misma sesión funciona
  const recoveryTx = `${RUN_ID}_http_after_rollback_ok`;
  const okRes = await api('/api/caja/movimientos', {
    method: 'POST',
    token: tokens.cajero,
    body: {
      client_tx_id: recoveryTx,
      sesion_id: sesionId,
      tipo: 'income',
      monto: 500,
      metodo_pago: 'efectivo',
      motivo: 'Movimiento válido posterior al rollback',
    },
  });
  assert.equal(okRes.status, 200);
});

test('5. Incrementos concurrentes atómicos de intentos fallidos de login, 423 y persistencia del bloqueo', async () => {
  const lockEmail = `locktest_${RUN_ID}@ci.local`;
  const lockPassword = `Lock_${crypto.randomBytes(10).toString('hex')}!1`;

  const createRes = await api('/api/studio/users', {
    method: 'POST',
    token: tokens.admin,
    body: {
      nombre_completo: 'Usuario Bloqueo Concurrente',
      email: lockEmail,
      password: lockPassword,
      rol: 'cajero',
    },
  });
  assert.equal(createRes.status, 201);

  // 5 intentos fallidos concurrentes contra PostgreSQL 16 con IPs distintas
  const badLoginIps = ['10.20.30.51', '10.20.30.52', '10.20.30.53', '10.20.30.54', '10.20.30.55'];
  const badLogins = await Promise.all(
    badLoginIps.map((ip, idx) =>
      api('/api/auth/login', {
        method: 'POST',
        headers: { 'X-Forwarded-For': ip },
        body: { email: lockEmail, password: `WrongPass_${idx}` },
      })
    )
  );

  const statuses = badLogins.map((r) => r.status);
  assert.ok(
    statuses.every((s) => s === 401 || s === 423),
    `Todos los intentos deben devolver 401 o 423, recibió: ${JSON.stringify(statuses)}`
  );
  assert.ok(statuses.includes(423), `El 5to incremento concurrente debe devolver 423, recibió: ${JSON.stringify(statuses)}`);

  const { rows } = await pool.query(
    'SELECT failed_login_attempts, login_locked_until FROM perfiles_usuario WHERE email = $1',
    [lockEmail]
  );
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].failed_login_attempts), 5, 'Los 5 incrementos concurrentes deben sumarse atómicamente sin perder actualizaciones');
  assert.ok(rows[0].login_locked_until && new Date(rows[0].login_locked_until).getTime() > Date.now(), 'login_locked_until debe quedar activo en el futuro');

  // Persistencia del bloqueo: incluso con la contraseña correcta desde otra IP (evitando rate limiter en memoria),
  // PostgreSQL mantiene el bloqueo activo y /api/auth/login devuelve 423
  const persistentLockRes = await api('/api/auth/login', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '10.20.30.40' },
    body: { email: lockEmail, password: lockPassword },
  });
  assert.equal(persistentLockRes.status, 423, `El bloqueo persistente en PostgreSQL debe devolver 423 incluso con clave correcta, recibió ${persistentLockRes.status}`);
});

test('6. synced_by proviene de identidad autenticada y no de usuario_nombre + protecciones P1.4', async () => {
  const spoofAuditTx = `${RUN_ID}_audit_spoof`;
  const auditRes = await api('/api/auditoria', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: spoofAuditTx,
      accion: 'PRODUCT_PRICE_CHECK',
      entidad: 'product',
      entidad_id: 'prod-1',
      usuario_nombre: 'Impostor Admin Spoof',
      detalle: { nota: 'verificación P1.4' },
    },
  });
  assert.equal(auditRes.status, 200);

  const sesId = crypto.randomUUID();
  await api('/api/caja/sesiones', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      id: sesId,
      client_tx_id: `${RUN_ID}_synced_by_ses`,
      usuario_apertura: users.encargado.email,
      monto_inicial: 1000,
      estado: 'open',
    },
  });

  const spoofMovTx = `${RUN_ID}_mov_spoof`;
  const movRes = await api('/api/caja/movimientos', {
    method: 'POST',
    token: tokens.encargado,
    body: {
      client_tx_id: spoofMovTx,
      sesion_id: sesId,
      tipo: 'income',
      monto: 250,
      motivo: 'Prueba synced_by',
      usuario_nombre: 'Otro Impostor',
    },
  });
  assert.equal(movRes.status, 200);

  const { rows } = await pool.query(
    `SELECT client_tx_id, usuario_nombre, synced_by FROM auditoria WHERE client_tx_id = ANY($1::text[])`,
    [[spoofAuditTx, spoofMovTx]]
  );
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.synced_by, users.encargado.email, 'synced_by debe coincidir con la identidad autenticada del JWT');
    assert.notEqual(row.synced_by, row.usuario_nombre);
  }

  const getAudit = await api(`/api/auditoria?usuario=${encodeURIComponent(users.encargado.email)}`, {
    token: tokens.admin,
  });
  assert.equal(getAudit.status, 200);
  const returnedIds = new Set(getAudit.data.map((r) => r.client_tx_id));
  assert.ok(returnedIds.has(spoofAuditTx));
  assert.ok(returnedIds.has(spoofMovTx));

  // Bloqueo de entidades sensibles en POST /api/auditoria y RBAC
  const blockedCash = await api('/api/auditoria', {
    method: 'POST',
    token: tokens.admin,
    body: {
      client_tx_id: `${RUN_ID}_blocked_cash`,
      accion: 'CAJA_INCOME',
      entidad: 'cash_movement',
      entidad_id: sesId,
    },
  });
  assert.equal(blockedCash.status, 403);

  const provCajero = await api('/api/proveedores', { token: tokens.cajero });
  assert.equal(provCajero.status, 403);

  const provEncargado = await api('/api/proveedores', { token: tokens.encargado });
  assert.equal(provEncargado.status, 200);

  const wsTicket = await api('/api/auth/ws-ticket', { method: 'POST', token: tokens.encargado });
  assert.equal(wsTicket.status, 200);
  assert.ok(typeof wsTicket.data?.ticket === 'string' && wsTicket.data.ticket.length > 10);
});
