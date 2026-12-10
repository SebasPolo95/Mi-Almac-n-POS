import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function loadTranspiledTs(relPath, tmpName) {
  const full = path.join(ROOT, relPath);
  let src = fs.readFileSync(full, 'utf8');

  // Transpilación mínima segura de tipos TS a ESM ejecutable en Node 20
  src = src
    .replace(/export\s+type\s+[^;]+;/gs, '')
    .replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '')
    .replace(/interface\s+\w+\s*\{[\s\S]*?\n\}/g, '')
    .replace(/:\s*AdminPosRole\[\]\s*=/g, ' =')
    .replace(/:\s*AdminPosRole\s*=/g, ' =')
    .replace(/:\s*58\s*\|\s*80\s*=/g, ' =')
    .replace(/:\s*\{[^}]+\}\s*=/g, ' =')
    .replace(/as\s+AdminPosRole/g, '')
    .replace(/export\s+function\s+(\w+)\s*\(([^)]*)\)\s*:\s*(?:\{[^}]+\}|[A-Za-z0-9_<>\[\]|\s]+)\s*\{/g, (_, fn, args) => {
      const cleanArgs = args
        .replace(/:\s*Record<string,\s*unknown>\s*\|\s*null\s*\|\s*undefined/g, '')
        .replace(/:\s*\{[\s\S]*?\}/g, '')
        .replace(/:\s*RawUserRow/g, '')
        .replace(/:\s*unknown/g, '')
        .replace(/:\s*string/g, '')
        .replace(/:\s*boolean/g, '')
        .replace(/:\s*number/g, '');
      return `export function ${fn}(${cleanArgs}) {`;
    })
    .replace(/(^|\n)function\s+(\w+)\s*\(([^)]*)\)\s*:\s*(?:\{[^}]+\}|[A-Za-z0-9_<>\[\]|\s]+)\s*\{/g, (_, prefix, fn, args) => {
      const cleanArgs = args.replace(/:\s*unknown/g, '');
      return `${prefix}function ${fn}(${cleanArgs}) {`;
    });

  const tmpPath = path.join(ROOT, 'tests', tmpName);
  fs.writeFileSync(tmpPath, src, 'utf8');
  return tmpPath;
}

const tmpAdminPath = loadTranspiledTs('backend/src/adminService.ts', '.tmp_adminService.mjs');
const admin = await import(pathToFileURL(tmpAdminPath).href);

test.after(() => {
  if (fs.existsSync(tmpAdminPath)) fs.unlinkSync(tmpAdminPath);
});

test('1. Validación de PIN y contraseña: solo 4 a 6 dígitos numéricos y mín. 8 caracteres', () => {
  assert.equal(admin.validatePinFormat('1234').valid, true);
  assert.equal(admin.validatePinFormat(' 045691 ').valid, true);
  assert.equal(admin.validatePinFormat('123').valid, false);
  assert.equal(admin.validatePinFormat('1234567').valid, false);
  assert.equal(admin.validatePinFormat('12ab').valid, false);
  assert.equal(admin.validatePinFormat('').valid, false);

  assert.equal(admin.validatePasswordStrength('1234567').valid, false);
  assert.equal(admin.validatePasswordStrength('ClaveSegura123').valid, true);
});

test('2. Sanitización de usuarios nunca expone password_hash ni pin_hash', () => {
  const safe = admin.sanitizeUserRow({
    id: 'u-1',
    sucursal_id: 's-1',
    nombre_completo: 'María Caja',
    email: 'maria@almacen.ar',
    password_hash: 'scrypt:secret_pass_hash',
    pin_hash: 'scrypt:secret_pin_hash',
    rol: 'cajero',
    failed_pin_attempts: 2,
    pin_locked_until: null,
    token_version: 3,
    es_favorito: false,
    activo: true,
    creado_en: '2026-12-10T10:00:00Z',
  });

  assert.equal('password_hash' in safe, false);
  assert.equal('pin_hash' in safe, false);
  assert.equal(safe.has_pin, true);
  assert.equal(safe.rol, 'cajero');
  assert.equal(safe.token_version, 3);
});

test('3. Protección contra auto-desactivación y degradación/baja del último admin activo', () => {
  const selfDeactivate = admin.canModifyUserTarget({
    actorId: 'admin-1',
    targetId: 'admin-1',
    targetCurrentRole: 'admin',
    targetCurrentActive: true,
    nextRole: 'admin',
    nextActive: false,
    activeAdminCount: 2,
  });
  assert.equal(selfDeactivate.allowed, false);

  const lastAdminDemote = admin.canModifyUserTarget({
    actorId: 'admin-2',
    targetId: 'admin-1',
    targetCurrentRole: 'admin',
    targetCurrentActive: true,
    nextRole: 'cajero',
    nextActive: true,
    activeAdminCount: 1,
  });
  assert.equal(lastAdminDemote.allowed, false);

  const validDemoteWithTwoAdmins = admin.canModifyUserTarget({
    actorId: 'admin-2',
    targetId: 'admin-1',
    targetCurrentRole: 'admin',
    targetCurrentActive: true,
    nextRole: 'encargado',
    nextActive: true,
    activeAdminCount: 2,
  });
  assert.equal(validDemoteWithTwoAdmins.allowed, true);
});

test('4. Normalización de configuración del comercio y edición segura de cajas/terminales', () => {
  const cfg = admin.normalizeStoreConfigPayload({
    store_name: '  Almacén Don Julio  ',
    ticket_width_mm: 58,
    allow_negative_stock: true,
  });
  assert.equal(cfg.id, 'default');
  assert.equal(cfg.store_name, 'Almacén Don Julio');
  assert.equal(cfg.ticket_width_mm, 58);
  assert.equal(cfg.allow_negative_stock, true);

  const cfgDefaultWidth = admin.normalizeStoreConfigPayload({ ticket_width_mm: 999 });
  assert.equal(cfgDefaultWidth.ticket_width_mm, 80);

  assert.equal(admin.sanitizeCajaPatch({}).valid, false);
  assert.equal(admin.sanitizeCajaPatch({ nombre: '   ' }).valid, false);
  assert.equal(admin.sanitizeCajaPatch({ activa: 'si' }).valid, false);
  const validPatch = admin.sanitizeCajaPatch({ nombre: 'Caja 2 Mostrador', activa: false, notas: 'Mantenimiento' });
  assert.equal(validPatch.valid, true);
  assert.equal(validPatch.nombre, 'Caja 2 Mostrador');
  assert.equal(validPatch.activa, false);
});

test('5. Backend routes: RBAC estricto, scrypt, token_version y continuidad offline de cajas', () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const authSrc = fs.readFileSync(path.join(ROOT, 'backend/src/auth.ts'), 'utf8');

  // Hashing seguro con scrypt
  assert.match(authSrc, /crypto\.scrypt/);
  assert.match(authSrc, /timingSafeEqual/);

  // Endpoints centralizados protegidos por rol
  assert.match(routesSrc, /router\.get\('\/studio\/users',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.post\('\/studio\/users',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.patch\('\/studio\/users\/:id',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.get\('\/studio\/cajas',\s*requireAuth,\s*requireRoles\('admin',\s*'encargado',\s*'auditor'\)/);
  assert.match(routesSrc, /router\.patch\('\/studio\/cajas\/:id',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.get\('\/configuracion',\s*requireAuth/);
  assert.match(routesSrc, /router\.post\('\/configuracion',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.post\('\/auth\/change-pin',\s*requireAuth/);
  assert.match(routesSrc, /router\.post\('\/auth\/change-password',\s*requireAuth/);

  // Invalidación de sesión al cambiar contraseña o rol/desactivar
  assert.match(routesSrc, /token_version = token_version \+ 1/);

  // Las operaciones comerciales offline (sync_venta, caja/sesiones) no rechazan ventas ya encoladas si caja.activa = false
  assert.doesNotMatch(routesSrc, /WHERE device_id = .* AND activa = false/);
});

test('6. Compatibilidad IndexedDB v4, appId, syncEngine offline-safe y gating de Studio en UI', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');
  const layoutSrc = fs.readFileSync(path.join(ROOT, 'src/components/Layout.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');

  assert.match(idbSrc, /const DB_VERSION = 4;/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);

  // No sobrescribir ediciones locales offline de store_settings pendientes en cola
  assert.match(syncSrc, /const hasPendingSettings = remainingQueue\.some\(\(q\) => q\.entity_type === 'store_settings'\)/);
  assert.match(syncSrc, /backendSendCajaHeartbeat/);

  // Gating de Studio en navegación y router
  assert.match(layoutSrc, /item\.id === 'studio'.*canManageSettings \|\| permissions\.canManageBackups/);
  assert.match(appSrc, /page === 'studio'.*canManageSettings \|\| permissions\.canManageBackups/s);
});
