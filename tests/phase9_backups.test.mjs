import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function buildBackupServiceTestModule() {
  let code = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/backupService.ts'), 'utf8');
  // Reemplazar imports externos no presentes en el sandbox por stubs mínimos
  code = code
    .replace(/import pg from 'pg';\n?/, 'const pg = { Client: class {} };\n')
    .replace(/import \{ pool \} from '\.\/db\.js';\n?/, 'const pool = { query: async () => ({ rows: [] }) };\n')
    .replace(/import \{\n[\s\S]*?\} from '\.\/storage\.js';\n?/, "const MINIO_BUCKET = 'pos-archivos';\nconst ensureBucket = async () => {};\nconst headObject = async () => ({ exists: false, contentLength: 0 });\nconst uploadObject = async () => '';\nconst verifyRemoteObjectSha256 = async () => ({ matches: false, remoteSha256: '', sizeBytes: 0 });\n")
    // Eliminar anotaciones de tipos TypeScript para ejecutar en Node ESM
    .replace(/export interface BackupRecord \{[\s\S]*?\n\}/g, '')
    .replace(/export interface BackupDependencies \{[\s\S]*?\n\}/g, '')
    .replace(/const execFileAsync = promisify\(execFile\);/, 'const execFileAsync = promisify(execFile);')
    .replace(/export function isValidBackupFilename\(filename: string\): boolean \{/, 'export function isValidBackupFilename(filename) {')
    .replace(/export function buildBackupFilename\(date = new Date\(\), tipo: 'auto' \| 'manual' = 'auto'\): string \{/, "export function buildBackupFilename(date = new Date(), tipo = 'auto') {")
    .replace(/export function computeBufferSha256\(buf: Buffer\): string \{/, 'export function computeBufferSha256(buf) {')
    .replace(/export async function computeFileSha256\(filePath: string\): Promise<string> \{/, 'export async function computeFileSha256(filePath) {')
    .replace(/export function sanitizeErrorMessage\(err: unknown, extraSecrets: string\[\] = \[\]\): string \{/, 'export function sanitizeErrorMessage(err, extraSecrets = []) {')
    .replace(/\.\s*filter\(\(s\): s is string => Boolean\(s && s\.length >= 4\)\)/g, '.filter((s) => Boolean(s && s.length >= 4))')
    .replace(/export function evaluateRetentionDeletions\([\s\S]*?\): BackupRecord\[\] \{/, "export function evaluateRetentionDeletions(records, nowMs = Date.now(), retentionDays = DEFAULT_RETENTION_DAYS) {")
    .replace(/function getDirectDbEnv\(\): NodeJS\.ProcessEnv \{/, 'function getDirectDbEnv() {')
    .replace(/function createDefaultDependencies\(\): BackupDependencies \{/, 'function createDefaultDependencies() {')
    .replace(/const \{ rows \} = await client\.query<\{ locked: boolean \}>\(/g, 'const { rows } = await client.query(')
    .replace(/const \{ rows \} = await pool\.query<BackupRecord>\(/g, 'const { rows } = await pool.query(')
    .replace(/async runPgDump\(outputDumpPath: string\)/g, 'async runPgDump(outputDumpPath)')
    .replace(/async compressGzip\(sourcePath: string, targetGzPath: string\)/g, 'async compressGzip(sourcePath, targetGzPath)')
    .replace(/async verifyGzip\(gzPath: string\)/g, 'async verifyGzip(gzPath)')
    .replace(/async decompressGzip\(sourceGzPath: string, targetDumpPath: string\)/g, 'async decompressGzip(sourceGzPath, targetDumpPath)')
    .replace(/async verifyPgRestoreList\(dumpPath: string\)/g, 'async verifyPgRestoreList(dumpPath)')
    .replace(/async uploadToMinio\(key: string, data: Buffer\)/g, 'async uploadToMinio(key, data)')
    .replace(/async verifyMinioSha256\(key: string, expectedSha256: string\)/g, 'async verifyMinioSha256(key, expectedSha256)')
    .replace(/async recordResult\(record\)/g, 'async recordResult(record)')
    .replace(/async listVerifiedRetentionCandidates\(cutoffIso: string\)/g, 'async listVerifiedRetentionCandidates(cutoffIso)')
    .replace(/deleteLocalFile\(filePath: string\)/g, 'deleteLocalFile(filePath)')
    .replace(/export async function runVerifiedBackup\(options: \{[\s\S]*?\}\): Promise<BackupRecord> \{/, 'export async function runVerifiedBackup(options) {')
    .replace(/let releaseAdvisoryLock: \(\(\) => Promise<void>\) \| null = null;/, 'let releaseAdvisoryLock = null;')
    .replace(/export async function listBackupHistory\(backupDir = DEFAULT_BACKUP_DIR\): Promise<BackupRecord\[\]> \{/, 'export async function listBackupHistory(backupDir = DEFAULT_BACKUP_DIR) {')
    .replace(/const records: BackupRecord\[\] = rows\.map/g, 'const records = rows.map')
    .replace(/const pad = \(n: number\)/g, 'const pad = (n)');

  const tmp = path.resolve(process.cwd(), 'tests/.tmp_p9_backupService.mjs');
  fs.writeFileSync(tmp, code, 'utf8');
  return tmp;
}

const svcMod = await import(pathToFileURL(buildBackupServiceTestModule()).href);

function createMockDeps(overrides = {}) {
  const recorded = [];
  const uploaded = new Map();
  const deletedFiles = [];
  let lockHeld = false;

  const base = {
    async acquireAdvisoryLock() {
      if (lockHeld) return null;
      lockHeld = true;
      return async () => {
        lockHeld = false;
      };
    },
    async runPgDump(outputDumpPath) {
      fs.writeFileSync(outputDumpPath, Buffer.from('PGDMP-TEST-PAYLOAD-NEXORA-POS'));
    },
    async compressGzip(sourcePath, targetGzPath) {
      const raw = fs.readFileSync(sourcePath);
      fs.writeFileSync(targetGzPath, zlib.gzipSync(raw));
    },
    async verifyGzip(gzPath) {
      const buf = fs.readFileSync(gzPath);
      zlib.gunzipSync(buf);
    },
    async decompressGzip(sourceGzPath, targetDumpPath) {
      const gz = fs.readFileSync(sourceGzPath);
      fs.writeFileSync(targetDumpPath, zlib.gunzipSync(gz));
    },
    async verifyPgRestoreList(dumpPath) {
      const content = fs.readFileSync(dumpPath, 'utf8');
      if (!content.startsWith('PGDMP-')) {
        throw new Error('pg_restore --list inválido');
      }
    },
    async uploadToMinio(key, data) {
      uploaded.set(key, Buffer.from(data));
    },
    async verifyMinioSha256(key, expectedSha256) {
      const remote = uploaded.get(key);
      if (!remote) return false;
      return svcMod.computeBufferSha256(remote) === expectedSha256;
    },
    async recordResult(record) {
      const saved = {
        ...record,
        id: `rec-${recorded.length + 1}`,
        creado_en: new Date().toISOString(),
      };
      recorded.push(saved);
      return saved;
    },
    async listVerifiedRetentionCandidates() {
      return [];
    },
    deleteLocalFile(filePath) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        deletedFiles.push(filePath);
      }
    },
  };

  return {
    deps: { ...base, ...overrides },
    recorded,
    uploaded,
    deletedFiles,
  };
}

test('1. Migración 007 e init.sql son idempotentes, no destructivos y compatibles con PostgreSQL 16', () => {
  const mig = fs.readFileSync('backend/db/migrations/007_phase9_backups_and_admin.sql', 'utf8');
  const init = fs.readFileSync('backend/db/init.sql', 'utf8');

  for (const sql of [mig, init]) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS respaldos_sistema/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS activa/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS pin_actualizado_en/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_creado_en/i);
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i);
  }
});

test('2. docker-compose.yml exige secretos sin fallbacks inseguros y restringe puertos a 127.0.0.1', () => {
  const yml = fs.readFileSync('docker-compose.yml', 'utf8');
  assert.doesNotMatch(yml, /cambiar_clave_segura_123|cambiar_minio_clave_123|cambia_este_secreto_jwt_largo_en_produccion/);
  assert.match(yml, /\$\{POSTGRES_PASSWORD:\?/);
  assert.match(yml, /\$\{JWT_SECRET:\?/);
  assert.match(yml, /\$\{MINIO_ROOT_USER:\?/);
  assert.match(yml, /\$\{MINIO_ROOT_PASSWORD:\?/);
  assert.match(yml, /"127\.0\.0\.1:5432:5432"/);
  assert.match(yml, /"127\.0\.0\.1:6432:5432"/);
  assert.match(yml, /"127\.0\.0\.1:9000:9000"/);
  assert.match(yml, /"127\.0\.0\.1:9001:9001"/);
  assert.match(yml, /backupCli\.js/);
});

test('3. Backup exitoso: SHA-256, gzip, pg_restore, subida y verificación en MinIO, registro y limpieza temporal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-bkp-ok-'));
  const { deps, recorded, uploaded } = createMockDeps();

  const res = await svcMod.runVerifiedBackup({
    tipo: 'manual',
    ejecutadoPor: 'admin@nexora.local',
    backupDir: tmpDir,
    deps,
  });

  assert.equal(res.estado, 'success');
  assert.equal(res.verificado_integridad, true);
  assert.equal(res.tipo, 'manual');
  assert.match(res.sha256, /^[a-f0-9]{64}$/);
  assert.ok(res.tamano_bytes > 0);
  assert.equal(recorded.length, 1);

  const gzPath = path.join(tmpDir, res.archivo);
  assert.ok(fs.existsSync(gzPath));
  assert.equal(svcMod.computeBufferSha256(fs.readFileSync(gzPath)), res.sha256);
  assert.ok(uploaded.has(`backups/${res.archivo}`));

  // No deben quedar archivos temporales .tmp.dump
  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.dump'));
  assert.equal(leftovers.length, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4. Manejo de errores y sanitización: falla gzip/pg_restore/MinIO registra failed y oculta secretos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-bkp-err-'));
  const { deps, recorded } = createMockDeps({
    async verifyMinioSha256() {
      throw new Error('Error conectando a postgresql://pos_admin:SuperSecretPass99@postgres:5432/mi_almacen_pos');
    },
  });

  await assert.rejects(
    () =>
      svcMod.runVerifiedBackup({
        tipo: 'auto',
        ejecutadoPor: 'cron_automatico',
        backupDir: tmpDir,
        deps,
      }),
    (err) => {
      assert.doesNotMatch(err.message, /SuperSecretPass99/);
      assert.match(err.message, /postgresql:\/\/\*\*\*:\*\*\*@/);
      return true;
    }
  );

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].estado, 'failed');
  assert.equal(recorded[0].verificado_integridad, false);
  assert.doesNotMatch(recorded[0].detalle_error, /SuperSecretPass99/);

  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes('.tmp.dump'));
  assert.equal(leftovers.length, 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('5. Bloqueo contra ejecuciones simultáneas (en proceso y advisory lock)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-bkp-lock-'));
  let releaseFirst;
  const firstGate = new Promise((r) => {
    releaseFirst = r;
  });

  const { deps } = createMockDeps({
    async runPgDump(outputDumpPath) {
      await firstGate;
      fs.writeFileSync(outputDumpPath, Buffer.from('PGDMP-LOCK-TEST'));
    },
  });

  const p1 = svcMod.runVerifiedBackup({
    tipo: 'manual',
    ejecutadoPor: 'admin',
    backupDir: tmpDir,
    deps,
  });

  await assert.rejects(
    () =>
      svcMod.runVerifiedBackup({
        tipo: 'manual',
        ejecutadoPor: 'admin',
        backupDir: tmpDir,
        deps,
      }),
    (err) => err instanceof svcMod.ConcurrentBackupError
  );

  releaseFirst();
  await p1;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('6. Retención de 30 días nunca borra copias fallidas o sin verificar', () => {
  const now = new Date('2026-12-10T12:00:00Z').getTime();
  const oldIso = '2026-10-01T03:00:00Z';
  const recentIso = '2026-12-01T03:00:00Z';

  const candidates = svcMod.evaluateRetentionDeletions(
    [
      { id: '1', archivo: 'respaldo_20261001_030000_auto.dump.gz', estado: 'success', verificado_integridad: true, creado_en: oldIso },
      { id: '2', archivo: 'respaldo_20261001_040000_auto.dump.gz', estado: 'failed', verificado_integridad: false, creado_en: oldIso },
      { id: '3', archivo: 'respaldo_20261001_050000_auto.dump.gz', estado: 'success', verificado_integridad: false, creado_en: oldIso },
      { id: '4', archivo: 'respaldo_20261201_030000_auto.dump.gz', estado: 'success', verificado_integridad: true, creado_en: recentIso },
    ],
    now,
    30
  );

  assert.deepEqual(
    candidates.map((c) => c.id),
    ['1']
  );
});

test('7. Validación estricta de nombres de archivo contra path traversal y rutas arbitrarias', () => {
  assert.equal(svcMod.isValidBackupFilename('respaldo_20261210_030000_auto.dump.gz'), true);
  assert.equal(svcMod.isValidBackupFilename('respaldo_20261210_030000_manual.dump.gz'), true);
  assert.equal(svcMod.isValidBackupFilename('respaldo_20261210_030000.dump.gz'), true);
  assert.equal(svcMod.isValidBackupFilename('../etc/passwd'), false);
  assert.equal(svcMod.isValidBackupFilename('backups/respaldo_20261210_030000.dump.gz'), false);
  assert.equal(svcMod.isValidBackupFilename('respaldo_20261210_030000.sql'), false);
});

test('8. Rutas del backend restringen permisos, auditan y no exponen secretos', () => {
  const routes = fs.readFileSync('backend/src/routes.ts', 'utf8');
  assert.match(routes, /router\.get\('\/studio\/backups',\s*requireAuth,\s*requireRoles\('admin',\s*'auditor'\)/);
  assert.match(routes, /router\.post\('\/studio\/backups\/run',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routes, /router\.get\('\/studio\/backups\/:filename\/download',\s*requireAuth,\s*requireRoles\('admin',\s*'auditor'\)/);
  assert.match(routes, /BACKUP_MANUAL_EJECUTADO/);
  assert.match(routes, /BACKUP_DESCARGA_SOLICITADA/);
  assert.match(routes, /isValidBackupFilename/);
});

test('9. Scripts de verificación y restauración pasan sintaxis bash -n y bloquean sobrescritura accidental', () => {
  execFileSync('bash', ['-n', 'scripts/backup-verify.sh']);
  execFileSync('bash', ['-n', path.resolve(process.cwd(), 'scripts/restore-postgres.sh')]);

  const restoreSh = fs.readFileSync(path.resolve(process.cwd(), 'scripts/restore-postgres.sh'), 'utf8');
  assert.match(restoreSh, /--allow-production-overwrite/);
  assert.match(restoreSh, /RESTAURAR/);
  assert.match(restoreSh, /pg_restore/);

  const doc = fs.readFileSync('docs/BACKUP_AND_RESTORE.md', 'utf8');
  assert.match(doc, /nexora_restore_test/);
  assert.match(doc, /SHA-256/);
});

test('10. restore-postgres.sh bloquea producción detectada por DATABASE_URL/PGDATABASE y bases de sistema', () => {
  execFileSync('bash', ['-n', path.resolve(process.cwd(), 'scripts/restore-postgres.sh')]);

  // Debe bloquear una base de producción personalizada detectada en DATABASE_URL
  assert.throws(
    () =>
      execFileSync('bash', [path.resolve(process.cwd(), 'scripts/restore-postgres.sh'), '--file', 'dummy.dump.gz', '--target-db', 'db_prod_real'], {
        env: { ...process.env, DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/db_prod_real' },
        stdio: 'pipe',
      }),
    (err) => err.status === 3
  );

  // Debe bloquear una base de producción detectada en PGDATABASE
  assert.throws(
    () =>
      execFileSync('bash', [path.resolve(process.cwd(), 'scripts/restore-postgres.sh'), '--file', 'dummy.dump.gz', '--target-db', 'otra_prod'], {
        env: { ...process.env, PGDATABASE: 'otra_prod' },
        stdio: 'pipe',
      }),
    (err) => err.status === 3
  );

  // Debe bloquear siempre bases de sistema
  for (const sysDb of ['postgres', 'template0', 'template1']) {
    assert.throws(
      () =>
        execFileSync('bash', [path.resolve(process.cwd(), 'scripts/restore-postgres.sh'), '--file', 'dummy.dump.gz', '--target-db', sysDb], {
          stdio: 'pipe',
        }),
      (err) => err.status === 3
    );
  }
});

test('11. Cron y retención: /usr/local/bin/node, exec crond, TZ, healthcheck y retención diferenciada', () => {
  const yml = fs.readFileSync('docker-compose.yml', 'utf8');
  assert.match(yml, /\/usr\/local\/bin\/node \/app\/dist\/backupCli\.js/);
  assert.match(yml, /exec crond -f -l 2/);
  assert.match(yml, /TZ: \$\{TZ:-America\/Argentina\/Cordoba\}/);
  assert.match(yml, /pgrep -x crond/);

  const doc = fs.readFileSync('docs/BACKUP_AND_RESTORE.md', 'utf8');
  assert.match(doc, /Almacenamiento local/);
  assert.match(doc, /Almacenamiento remoto en MinIO/);
  assert.match(doc, /indefinidamente/);
});
