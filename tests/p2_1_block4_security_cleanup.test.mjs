import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();

async function loadMaintenanceWithMockPool(mockQueryImpl) {
  const maintSrc = fs.readFileSync(path.join(ROOT, 'backend/src/maintenanceService.ts'), 'utf8');
  const dbStubPath = path.join(ROOT, 'tests/.tmp_p21_b4_db.mjs');
  const backupStubPath = path.join(ROOT, 'tests/.tmp_p21_b4_backup.mjs');
  const maintTmpPath = path.join(ROOT, 'tests/.tmp_p21_b4_maint.mjs');

  fs.writeFileSync(
    dbStubPath,
    `export let lastQuery = null;\nexport const pool = {\n  async query(sql, params) {\n    lastQuery = { sql, params };\n    return globalThis.__p21B4MockQuery(sql, params);\n  }\n};\n`,
    'utf8'
  );
  fs.writeFileSync(
    backupStubPath,
    `export function sanitizeErrorMessage(err) { return String(err?.message || err || 'error'); }\n`,
    'utf8'
  );

  let js = maintSrc
    .replace(/from '\.\/db\.js'/g, `from '${pathToFileURL(dbStubPath).href}'`)
    .replace(/from '\.\/backupService\.js'/g, `from '${pathToFileURL(backupStubPath).href}'`)
    .replace(/export interface TokenCleanupOptions\s*\{[\s\S]*?\n\}\n?/g, '')
    .replace(/export interface TokenCleanupResult\s*\{[\s\S]*?\n\}\n?/g, '')
    .replace(/:\s*number\s*=/g, ' =')
    .replace(
      /export async function cleanupExpiredRevokedTokens\([\s\S]*?\):\s*Promise<TokenCleanupResult>\s*\{/,
      'export async function cleanupExpiredRevokedTokens(options = {}) {'
    )
    .replace(
      /export function startBackendMaintenanceScheduler\([\s\S]*?\):\s*\(\)\s*=>\s*void\s*\{/,
      'export function startBackendMaintenanceScheduler(intervalMs = DEFAULT_CLEANUP_INTERVAL_MS) {'
    );

  fs.writeFileSync(maintTmpPath, js, 'utf8');
  globalThis.__p21B4MockQuery = mockQueryImpl;
  const mod = await import(`${pathToFileURL(maintTmpPath).href}?t=${Date.now()}`);
  const dbMod = await import(`${pathToFileURL(dbStubPath).href}?t=${Date.now()}`);
  return { mod, dbMod, cleanupFiles: [dbStubPath, backupStubPath, maintTmpPath] };
}

test('Bloque 4.1: cleanupExpiredRevokedTokens usa ventana de gracia segura, límite por lote y mutex', async () => {
  let resolveFirst;
  let callCount = 0;
  let capturedQuery = null;
  const { mod, cleanupFiles } = await loadMaintenanceWithMockPool(async (sql, params) => {
    capturedQuery = { sql, params };
    callCount += 1;
    if (callCount === 1) {
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    }
    throw new Error('DB transient error');
  });

  try {
    // Llamada concurrente mientras la primera está en curso -> debe omitirse sin solapar
    const p1 = mod.cleanupExpiredRevokedTokens({ graceMinutes: 1, batchSize: 999999 });
    const p2 = mod.cleanupExpiredRevokedTokens();
    const res2 = await p2;
    assert.equal(res2.skippedBecauseInFlight, true);
    assert.equal(res2.deletedCount, 0);

    resolveFirst({ rowCount: 42 });
    const res1 = await p1;
    assert.equal(res1.deletedCount, 42);
    // Clamping de seguridad: mínimo 5 minutos de gracia y máximo 20000 por lote
    assert.equal(res1.graceMinutes, 5);
    assert.equal(res1.batchSize, 20000);
    assert.match(capturedQuery.sql, /DELETE FROM revoked_tokens/);
    assert.match(capturedQuery.sql, /expires_at < now\(\) - make_interval\(mins => \$1\)/);
    assert.match(capturedQuery.sql, /LIMIT \$2/);
    assert.deepEqual(capturedQuery.params, [5, 20000]);

    // Si falla la DB, el mutex debe liberarse en finally
    await assert.rejects(() => mod.cleanupExpiredRevokedTokens(), /DB transient error/);
    globalThis.__p21B4MockQuery = async () => ({ rowCount: 3 });
    const res3 = await mod.cleanupExpiredRevokedTokens();
    assert.equal(res3.deletedCount, 3);
    assert.equal(res3.graceMinutes, 60);
    assert.equal(res3.batchSize, 5000);
  } finally {
    for (const f of cleanupFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
});

test('Bloque 4.2: Política de limpieza nunca toca tablas históricas ni contables y routes/index integran el mantenimiento', () => {
  const maintSrc = fs.readFileSync(path.join(ROOT, 'backend/src/maintenanceService.ts'), 'utf8');
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'backend/src/index.ts'), 'utf8');
  const authSrc = fs.readFileSync(path.join(ROOT, 'backend/src/auth.ts'), 'utf8');

  // Ningún DELETE sobre tablas históricas/contables
  for (const protectedTable of [
    'auditoria',
    'ventas',
    'venta_items',
    'devoluciones_venta',
    'compras',
    'sesiones_caja',
    'movimientos_inventario',
    'movimientos_cuenta_corriente',
    'movimientos_proveedor',
    'respaldos_sistema',
  ]) {
    assert.doesNotMatch(maintSrc, new RegExp(`DELETE\\s+FROM\\s+${protectedTable}`, 'i'));
  }

  // routes.ts pasa exp real al revocar tokens y protege el endpoint admin con auditoría
  assert.match(authSrc, /exp\?: number;/);
  assert.match(routesSrc, /user\.exp \? new Date\(user\.exp \* 1000\)\.toISOString\(\) : undefined/);
  assert.match(routesSrc, /router\.post\('\/admin\/maintenance\/cleanup-tokens',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /LIMPIEZA_TOKENS_REVOCADOS/);

  // index.ts inicia y detiene el scheduler ordenadamente
  assert.match(indexSrc, /startBackendMaintenanceScheduler/);
  assert.match(indexSrc, /stopMaintenanceScheduler/);
});

test('Bloque 4.3: Compatibilidad PostgreSQL 16 e invariantes arquitectónicas (DB_VERSION=4, appId ar.mialmacen.pos)', () => {
  const initSql = fs.readFileSync(path.join(ROOT, 'backend/db/init.sql'), 'utf8');
  const mig002 = fs.readFileSync(path.join(ROOT, 'backend/db/migrations/002_phase2_security_and_roles.sql'), 'utf8');
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const pgIntSrc = fs.readFileSync(path.join(ROOT, 'tests/p1_1_postgres.integration.mjs'), 'utf8');

  assert.match(initSql, /CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens\(expires_at\)/);
  assert.match(mig002, /CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens\(expires_at\)/);
  assert.match(pgIntSrc, /SUPPLIER_VERSION_CONFLICT/);
  assert.match(pgIntSrc, /CUSTOMER_VERSION_CONFLICT/);
  assert.match(pgIntSrc, /\/api\/admin\/maintenance\/cleanup-tokens/);

  assert.match(idbSrc, /DB_VERSION\s*=\s*4\b/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
});
