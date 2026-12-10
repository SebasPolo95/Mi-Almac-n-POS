import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('1. Backend db.ts: manejo de error del pool y checkDatabaseHealth sanitizado', () => {
  const dbSrc = fs.readFileSync(path.join(ROOT, 'backend/src/db.ts'), 'utf8');
  assert.match(dbSrc, /pool\.on\('error'/);
  assert.match(dbSrc, /export async function checkDatabaseHealth/);
  assert.match(dbSrc, /SELECT 1/);
  assert.match(dbSrc, /postgres:\/\/\[REDACTED\]/);
});

test('2. Backend index.ts: /health real (200/503), CORS Capacitor/PWA, WS token_version/ping y shutdown ordenado', () => {
  const idxSrc = fs.readFileSync(path.join(ROOT, 'backend/src/index.ts'), 'utf8');
  assert.match(idxSrc, /checkDatabaseHealth\(\)/);
  assert.match(idxSrc, /res\.status\(503\)\.json/);
  assert.match(idxSrc, /capacitor:\/\/localhost/);
  assert.match(idxSrc, /https:\/\/localhost/);
  assert.match(idxSrc, /revoked_tokens/);
  assert.match(idxSrc, /token_version/);
  assert.match(idxSrc, /hbClient\.ping\(\)/);
  assert.match(idxSrc, /gracefulShutdown\('SIGTERM'\)/);
  assert.match(idxSrc, /gracefulShutdown\('SIGINT'\)/);
  // El middleware de error no debe exponer stack traces
  assert.doesNotMatch(idxSrc, /res\.status\(500\)\.json\(\{[^}]*stack/);
});

test('3. Service Worker sw.js: sintaxis válida, exclusión de /api/ y /realtime y precarga Vite', () => {
  const swPath = path.join(ROOT, 'public/sw.js');
  execFileSync(process.execPath, ['--check', swPath], { stdio: 'pipe' });
  const swSrc = fs.readFileSync(swPath, 'utf8');
  assert.match(swSrc, /const CACHE_NAME = 'nexora-pos-v5';/);
  assert.match(swSrc, /url\.pathname\.startsWith\('\/api\/'\)/);
  assert.match(swSrc, /url\.pathname\.startsWith\('\/realtime'\)/);
  assert.match(swSrc, /url\.pathname === '\/health'/);
  assert.match(swSrc, /extractViteBundleAssets/);
});

test('4. SyncStatusPage: observabilidad de terminal, aviso no bloqueante y diagnóstico sin secretos', () => {
  const syncPageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/SyncStatusPage.tsx'), 'utf8');
  assert.match(syncPageSrc, /getDeviceId\(\)/);
  assert.match(syncPageSrc, /terminal_activa === 'false'/);
  assert.match(syncPageSrc, /handleCopyDiagnostic/);
  // Nunca debe copiar tokens, contraseñas ni vaciar sync_queue en el diagnóstico
  const diagMatch = syncPageSrc.match(/const diagnostic = \{[\s\S]*?\};/);
  assert.ok(diagMatch, 'Debe existir objeto diagnostic');
  assert.doesNotMatch(diagMatch[0], /getBackendToken|password|pin_hash|secret/i);
  assert.doesNotMatch(syncPageSrc, /idbClear\(['"]sync_queue['"]\)/);
});

test('5. docker-compose.yml: healthcheck en backend y rotación de logs en los 5 servicios', () => {
  const dcSrc = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(dcSrc, /127\.0\.0\.1:4000\/health/);
  const loggingMatches = dcSrc.match(/driver:\s*"json-file"/g) || [];
  assert.equal(loggingMatches.length, 5);
  assert.match(dcSrc, /max-size:\s*"10m"/);
  assert.match(dcSrc, /max-file:\s*"3"/);
});

test('6. Invariantes comerciales intactas: IndexedDB v4 y appId ar.mialmacen.pos', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  assert.match(idbSrc, /const DB_VERSION = 4;/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
});
