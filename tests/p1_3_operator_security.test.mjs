import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const scryptAsync = promisify(crypto.scrypt);

// Mock global localStorage & WebCrypto if needed
const lsMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
  clear: () => lsMap.clear(),
};

if (!globalThis.crypto?.subtle && crypto.webcrypto) {
  globalThis.crypto = crypto.webcrypto;
}

// In-memory IndexedDB store
const idbStores = {
  users: new Map(),
  audit_logs: new Map(),
  sync_queue: new Map(),
  settings: new Map(),
};

function resetLocalStores() {
  lsMap.clear();
  for (const s of Object.values(idbStores)) s.clear();
}

function buildTranspiledLocalModules() {
  const idbMock = `
const stores = globalThis.__P1_3_IDB_STORES__;
export async function idbGet(store, key) {
  return stores[store]?.get(key);
}
export async function idbGetAll(store) {
  return Array.from(stores[store]?.values() || []);
}
export async function idbPut(store, value) {
  stores[store].set(value.id, structuredClone(value));
  return value.id;
}
`;
  globalThis.__P1_3_IDB_STORES__ = idbStores;
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_idb.mjs'), idbMock, 'utf8');

  const formatMock = `
import crypto from 'node:crypto';
export function generateUUID() { return crypto.randomUUID(); }
export function getDeviceId() { return 'dev-p13-test'; }
export function generateReceiptNumber() { return '0001'; }
export function calculateGrossMarginPercent() { return 0; }
export function calculateMarkupPercent() { return 0; }
`;
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_format.mjs'), formatMock, 'utf8');

  const supaMock = `
export const isSupabaseConfigured = false;
export const supabase = null;
`;
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_supa.mjs'), supaMock, 'utf8');

  const permSrc = fs
    .readFileSync(path.join(ROOT, 'src/services/authPermissions.ts'), 'utf8')
    .replace(/import\s+\{[^}]*\}\s+from\s+'\.\.\/types';\n?/g, '')
    .replace(/export interface RolePermissions\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export const NO_PERMISSIONS:\s*RolePermissions\s*=/g, 'export const NO_PERMISSIONS =')
    .replace(/export const ROLE_PERMISSIONS:\s*Record<UserRole,\s*RolePermissions>\s*=/g, 'export const ROLE_PERMISSIONS =')
    .replace(/export function isValidUserRole\(role:\s*unknown\):\s*role is UserRole/g, 'export function isValidUserRole(role)')
    .replace(/export function getPermissionsForRole\(role\?:\s*string \| null\):\s*RolePermissions/g, 'export function getPermissionsForRole(role)');
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_perms.mjs'), permSrc, 'utf8');

  let posCalcSrc = fs
    .readFileSync(path.join(ROOT, 'src/utils/posCalculations.ts'), 'utf8')
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\.\/types';\n?/g, '')
    .replace(/export interface \w+(?:\s+extends\s+\w+)?\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export function (\w+)\(([^)]*)\):\s*[^{]+\{/g, (_, fn, args) => {
      const cleanArgs = args
        .replace(/:\s*\{[\s\S]*?\}/g, '')
        .replace(/:\s*[A-Za-z0-9_<>\[\]|&\s]+/g, '')
        .replace(/\?/g, '');
      return `export function ${fn}(${cleanArgs}) {`;
    })
    .replace(/as\s+Record<string,\s*number>/g, '')
    .replace(/as\s+PaymentMethod/g, '');
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_posCalc.mjs'), posCalcSrc, 'utf8');

  let repoSrc = fs
    .readFileSync(path.join(ROOT, 'src/db/repository.ts'), 'utf8')
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\.\/types';\n?/g, '')
    .replace("'../utils/format'", "'./.tmp_p1_3_format.mjs'")
    .replace("'../utils/posCalculations'", "'./.tmp_p1_3_posCalc.mjs'")
    .replace("'./indexedDb'", "'./.tmp_p1_3_idb.mjs'")
    .replace(/const DEFAULT_SETTINGS:\s*StoreSettings\s*=/g, 'const DEFAULT_SETTINGS =')
    .replace(/const cashCloseInFlight\s*=\s*new Set<string>\(\);/g, 'const cashCloseInFlight = new Set();')
    .replace(/const partialReturnInFlight\s*=\s*new Set<string>\(\);/g, 'const partialReturnInFlight = new Set();')
    .replace(/const saleVoidInFlight\s*=\s*new Set<string>\(\);/g, 'const saleVoidInFlight = new Set();')
    .replace(/const supplierPayInFlight\s*=\s*new Set<string>\(\);/g, 'const supplierPayInFlight = new Set();')
    .replace(/const customerPayInFlight\s*=\s*new Set<string>\(\);/g, 'const customerPayInFlight = new Set();')
    .replace(/idbGet<[^>]+>/g, 'idbGet')
    .replace(/idbGetAll<[^>]+>/g, 'idbGetAll')
    .replace(/export async function addAuditLog\([\s\S]*?\): Promise<AuditLog>/g, 'export async function addAuditLog(action, entityType, entityId, details, userName)')
    .replace(/export async function enqueueSync\([\s\S]*?\): Promise<SyncQueueItem>/g, 'export async function enqueueSync(entityType, payload, clientTxId)')
    .replace(/const item:\s*SyncQueueItem\s*=/g, 'const item =')
    .replace(/const log:\s*AuditLog\s*=/g, 'const log =')
    .replace(/:\s*StoreSettings/g, '')
    .replace(/:\s*Record<string,\s*unknown>/g, '')
    .replace(/:\s*string\b/g, '')
    .replace(/:\s*number\b/g, '')
    .replace(/:\s*boolean\b/g, '')
    .replace(/:\s*unknown\b/g, '')
    .replace(/:\s*Promise<[^>]+>/g, '')
    .replace(/export async function (\w+)\(([\s\S]*?)\)\s*\{/g, (_, fn, args) => {
      const cleanArgs = args.replace(/\?/g, '').replace(/:\s*\{[\s\S]*?\}/g, '').replace(/:\s*[A-Za-z0-9_<>\[\]|&\s']+/g, '');
      return `export async function ${fn}(${cleanArgs}) {`;
    });
  // Keep only addAuditLog & enqueueSync dependencies intact by extracting minimal repository functions if needed,
  // or write a clean full-repo transpile check: let's extract from start through addAuditLog since authService only imports addAuditLog!
  const repoFull = fs.readFileSync(path.join(ROOT, 'src/db/repository.ts'), 'utf8');
  const idxAddAuditEnd = repoFull.indexOf('export async function addAuditLog');
  const idxAfterAddAudit = repoFull.indexOf('export async function getAllProducts');
  const minimalRepo = `
import { generateUUID, getDeviceId } from './.tmp_p1_3_format.mjs';
import { idbPut } from './.tmp_p1_3_idb.mjs';

export async function enqueueSync(entityType, payload, clientTxId) {
  const now = new Date().toISOString();
  const txId = clientTxId || generateUUID();
  const item = {
    id: txId,
    client_tx_id: txId,
    entity_type: entityType,
    payload,
    status: 'pending',
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
  await idbPut('sync_queue', item);
  return item;
}

export async function addAuditLog(action, entityType, entityId, details, userName) {
  const log = {
    id: generateUUID(),
    client_tx_id: generateUUID(),
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
    device_id: getDeviceId(),
    user_name: userName,
    synced: false,
    created_at: new Date().toISOString(),
  };
  await idbPut('audit_logs', log);
  await enqueueSync('audit_log', log, log.client_tx_id);
  return log;
}
`;
  void repoSrc;
  void idxAddAuditEnd;
  void idxAfterAddAudit;
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_repo.mjs'), minimalRepo, 'utf8');

  let authSrc = fs
    .readFileSync(path.join(ROOT, 'src/services/authService.ts'), 'utf8')
    .replace(/import\s+\{[^}]*\}\s+from\s+'\.\.\/types';\n?/g, '')
    .replace("'./supabaseClient'", "'./.tmp_p1_3_supa.mjs'")
    .replace("'../db/indexedDb'", "'./.tmp_p1_3_idb.mjs'")
    .replace("'../db/repository'", "'./.tmp_p1_3_repo.mjs'")
    .replace("'../utils/format'", "'./.tmp_p1_3_format.mjs'")
    .replace("'./authPermissions'", "'./.tmp_p1_3_perms.mjs'")
    .replace(/type LegacyUserRecord = [^;]+;/g, '')
    .replace(/export interface LocalActorContext\s*\{[\s\S]*?\n\}/g, '')
    .replace(/idbGet<[^>]+>/g, 'idbGet')
    .replace(/idbGetAll<[^>]+>/g, 'idbGetAll')
    .replace(/as BufferSource/g, '')
    .replace(/: LegacyUserRecord\[\]/g, '')
    .replace(/: LegacyUserRecord/g, '')
    .replace(/: SafeUserProfile\[\]/g, '')
    .replace(/: SafeUserProfile/g, '')
    .replace(/: UserProfile/g, '')
    .replace(/: UserRole/g, '')
    .replace(/: Uint8Array/g, '')
    .replace(/: string\s*\|\s*undefined/g, '').replace(/: string/g, '')
    .replace(/: boolean/g, '')
    .replace(/: number/g, '')
    .replace(/export function validateLocalPinFormat\([^)]*\)\s*:\s*\{[\s\S]*?\}\s*\{/g, 'export function validateLocalPinFormat(pin) {')
    .replace(/export function canModifyLocalUserTarget\([\s\S]*?\)\s*:\s*\{[\s\S]*?\}\s*\{/g, 'export function canModifyLocalUserTarget(params) {')
    .replace(/function toHex\([^)]*\)\s*\{/g, 'function toHex(bytes) {')
    .replace(/function fromHex\([^)]*\)\s*\{/g, 'function fromHex(hex) {')
    .replace(/function timingSafeEqualHex\([^)]*\)\s*\{/g, 'function timingSafeEqualHex(a, b) {')
    .replace(/function generateSaltHex\(\)\s*\{/g, 'function generateSaltHex() {')
    .replace(/export async function hashPinWebCrypto\([^)]*\):\s*Promise<[^>]+>\s*\{/g, 'export async function hashPinWebCrypto(plainPin, saltHex) {')
    .replace(/export async function verifyPinWebCrypto\([^)]*\):\s*Promise<[^>]+>\s*\{/g, 'export async function verifyPinWebCrypto(plainPin, storedHash, saltHex) {')
    .replace(/let localPinWriteQueue:\s*Promise<void>\s*=/g, 'let localPinWriteQueue =')
    .replace(/function serializeLocalPinWrite<T>\(task:\s*\(\)\s*=>\s*Promise<T>\):\s*Promise<T>\s*\{/g, 'function serializeLocalPinWrite(task) {')
    .replace(/export async function assertUniqueLocalPin\([^)]*\):\s*Promise<void>\s*\{/g, 'export async function assertUniqueLocalPin(plainPin, excludeUserId) {')
    .replace(/export function sanitizeUserProfile\([^)]*\)\s*\{/g, 'export function sanitizeUserProfile(u) {')
    .replace(/async function resolveActor\([\s\S]*?\):\s*Promise<\{[\s\S]*?\}>\s*\{/g, 'async function resolveActor(explicitActor) {')
    .replace(/async function migrateLegacyPins\([^)]*\):\s*Promise<[^>]+>\s*\{/g, 'async function migrateLegacyPins(users) {')
    .replace(/export async function ensureInitialLocalUsers\(\):\s*Promise<[^>]+>\s*\{/g, 'export async function ensureInitialLocalUsers() {')
    .replace(/export async function listSafeLocalUsers\(\):\s*Promise<[^>]+>\s*\{/g, 'export async function listSafeLocalUsers() {')
    .replace(/export async function getCurrentUser\(\):\s*Promise<[^>]+>\s*\{/g, 'export async function getCurrentUser() {')
    .replace(/export async function switchLocalUser\([\s\S]*?\):\s*Promise<[^>]+>\s*\{/g, 'export async function switchLocalUser(userId, options) {')
    .replace(/export async function verifyLocalUserPin\([^)]*\):\s*Promise<[^>]+>\s*\{/g, 'export async function verifyLocalUserPin(userId, plainPin) {')
    .replace(/export async function setupInitialAdminPin\([\s\S]*?\):\s*Promise<[^>]+>\s*\{/g, 'export async function setupInitialAdminPin(adminUserId, newPin, actor) {')
    .replace(/export async function createLocalEmployee\([\s\S]*?\):\s*Promise<[^>]+>\s*\{/g, 'export async function createLocalEmployee(fullName, email, role, plainPin = \'\', actor) {')
    .replace(/export async function updateLocalUser\([\s\S]*?\):\s*Promise<[^>]+>\s*\{/g, 'export async function updateLocalUser(updated, options) {')
    .replace(/export async function signInWithSupabase\([^)]*\):\s*Promise<[^>]+>\s*\{/g, 'export async function signInWithSupabase(email, password) {')
    .replace(/export async function signOutSupabase\(\):\s*Promise<[^>]+>\s*\{/g, 'export async function signOutSupabase() {');

  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_authService.mjs'), authSrc, 'utf8');

  // Backend adminService + pinAuthService
  let adminSrc = fs
    .readFileSync(path.join(ROOT, 'backend/src/adminService.ts'), 'utf8')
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
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_adminService.mjs'), adminSrc, 'utf8');

  let pinAuthSrc = fs
    .readFileSync(path.join(ROOT, 'backend/src/pinAuthService.ts'), 'utf8')
    .replace(/import\s+\{[^}]*\}\s+from\s+'\.\/auth\.js';\n?/g, '')
    .replace("'./adminService.js'", "'./.tmp_p1_3_adminService.mjs'")
    .replace(/export interface \w+(?:\s+extends\s+\w+)?\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export async function isPinInUseByAnotherUser\([\s\S]*?\):\s*Promise<boolean>\s*\{/g, 'export async function isPinInUseByAnotherUser(deps, plainPin, excludeUserId) {')
    .replace(/export async function withPinUniquenessTransaction<T>\([\s\S]*?\):\s*Promise<T>\s*\{/g, 'export async function withPinUniquenessTransaction(connect, fn) {')
    .replace(/export async function authenticateUserByPin\([\s\S]*?\):\s*Promise<PinAuthResult>\s*\{/g, 'export async function authenticateUserByPin(deps, payload) {')
    .replace(/as\s+PinAuthUserRow\s*\|\s*undefined/g, '')
    .replace(/as\s+PosRole/g, '')
    .replace(/:\s*PosRole/g, '');
  fs.writeFileSync(path.join(ROOT, 'tests/.tmp_p1_3_pinAuth.mjs'), pinAuthSrc, 'utf8');
}

buildTranspiledLocalModules();

const auth = await import(pathToFileURL(path.join(ROOT, 'tests/.tmp_p1_3_authService.mjs')).href);
const pinAuth = await import(pathToFileURL(path.join(ROOT, 'tests/.tmp_p1_3_pinAuth.mjs')).href);

test.after(() => {
  for (const tmp of [
    '.tmp_p1_3_idb.mjs',
    '.tmp_p1_3_format.mjs',
    '.tmp_p1_3_supa.mjs',
    '.tmp_p1_3_perms.mjs',
    '.tmp_p1_3_posCalc.mjs',
    '.tmp_p1_3_repo.mjs',
    '.tmp_p1_3_authService.mjs',
    '.tmp_p1_3_adminService.mjs',
    '.tmp_p1_3_pinAuth.mjs',
  ]) {
    const p = path.join(ROOT, 'tests', tmp);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
});

async function seedLocalAdminAndCashier() {
  resetLocalStores();
  await auth.ensureInitialLocalUsers(); // local-admin-1 sin PIN aún
  const admin = await auth.getCurrentUser();
  const cajero = await auth.createLocalEmployee('Lucía Cajera', 'lucia@almacen.local', 'cajero', '2468', admin);
  return { admin, cajero };
}

test('1-3: Un cajero no puede escalar su rol, modificar roles de terceros ni quitar PIN de otro usuario', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();

  // Admin configura su PIN
  const adminWithPin = await auth.setupInitialAdminPin(admin.id, '9988', admin);

  // 1. Cajero intenta cambiar su propio rol a admin
  await assert.rejects(
    () =>
      auth.updateLocalUser(
        { ...cajero, role: 'admin' },
        { actor: { id: cajero.id, role: 'cajero' } }
      ),
    /permisos/i
  );

  // 2. Cajero intenta cambiar el rol de un tercero
  await assert.rejects(
    () =>
      auth.updateLocalUser(
        { ...adminWithPin, role: 'cajero' },
        { actor: { id: cajero.id, role: 'cajero' } }
      ),
    /permisos/i
  );

  // 3. Cajero intenta quitar el PIN de otro usuario
  await assert.rejects(
    () =>
      auth.updateLocalUser(
        adminWithPin,
        { clearPin: true, actor: { id: cajero.id, role: 'cajero' } }
      ),
    /permisos/i
  );
});

test('4-5: Cambiar o quitar el propio PIN requiere el PIN actual válido y protege cuentas administrativas', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();
  const adminWithPin = await auth.setupInitialAdminPin(admin.id, '5566', admin);

  // 4. Cambiar PIN propio sin PIN actual o con PIN actual inválido falla
  await assert.rejects(
    () =>
      auth.updateLocalUser(cajero, {
        newPin: '1357',
        actor: { id: cajero.id, role: 'cajero' },
      }),
    /PIN actual/i
  );
  await assert.rejects(
    () =>
      auth.updateLocalUser(cajero, {
        currentPin: '0000',
        newPin: '1357',
        actor: { id: cajero.id, role: 'cajero' },
      }),
    /PIN actual/i
  );

  // Con PIN actual válido sí permite cambiar
  const updatedCajero = await auth.updateLocalUser(cajero, {
    currentPin: '2468',
    newPin: '1357',
    actor: { id: cajero.id, role: 'cajero' },
  });
  assert.equal(updatedCajero.has_pin, true);

  // 5a. Quitar PIN propio sin PIN actual falla
  await assert.rejects(
    () =>
      auth.updateLocalUser(updatedCajero, {
        clearPin: true,
        actor: { id: updatedCajero.id, role: 'cajero' },
      }),
    /PIN actual/i
  );

  // 5b. Admin no puede quedar sin PIN mediante clearPin una vez configurado
  await assert.rejects(
    () =>
      auth.updateLocalUser(adminWithPin, {
        currentPin: '5566',
        clearPin: true,
        actor: { id: adminWithPin.id, role: 'admin' },
      }),
    /no pueden quedar sin PIN/i
  );

  // 5c. Cajero sí puede quitar su propio PIN si verifica el actual
  const clearedCajero = await auth.updateLocalUser(updatedCajero, {
    currentPin: '1357',
    clearPin: true,
    actor: { id: updatedCajero.id, role: 'cajero' },
  });
  assert.equal(clearedCajero.has_pin, false);
});

test('6-9: Validación estricta de PIN (4 a 6 dígitos numéricos)', async () => {
  const { admin } = await seedLocalAdminAndCashier();

  for (const invalidPin of ['123', '1234567', '12ab', 'abcd', '12 3', '****']) {
    assert.equal(auth.validateLocalPinFormat(invalidPin).valid, false);
    await assert.rejects(
      () => auth.createLocalEmployee('Test', `test_${invalidPin}@local`, 'cajero', invalidPin, admin),
      /4 y 6 dígitos numéricos/i
    );
  }

  for (const validPin of ['1234', '04569', '987654']) {
    assert.equal(auth.validateLocalPinFormat(validPin).valid, true);
    const created = await auth.createLocalEmployee('Válido', `ok_${validPin}@local`, 'cajero', validPin, admin);
    assert.equal(created.has_pin, true);
  }
});

test('10-11: Editar nombre/email conserva bloqueos y protege al último administrador activo', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();

  // Provocar 5 fallos para bloquear a lucía
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => auth.verifyLocalUserPin(cajero.id, '0000'));
  }

  const lockedUsers = await auth.listSafeLocalUsers();
  const lockedCajero = lockedUsers.find((u) => u.id === cajero.id);
  assert.equal(lockedCajero.failed_pin_attempts, 5);
  assert.ok(lockedCajero.pin_locked_until);

  // 10. Editar nombre/email NO elimina el bloqueo
  const editedCajero = await auth.updateLocalUser(
    { ...lockedCajero, full_name: 'Lucía Editada' },
    { actor: { id: lockedCajero.id, role: 'cajero' } }
  );
  assert.equal(editedCajero.failed_pin_attempts, 5);
  assert.ok(editedCajero.pin_locked_until);

  // Tampoco puede cambiar su propio PIN mientras está bloqueada
  await assert.rejects(
    () =>
      auth.updateLocalUser(editedCajero, {
        currentPin: '2468',
        newPin: '9999',
        actor: { id: editedCajero.id, role: 'cajero' },
      }),
    /bloquead[oa] temporalmente/i
  );

  // Admin sí puede desbloquear explícitamente
  const unlocked = await auth.updateLocalUser(editedCajero, {
    unlockPin: true,
    actor: admin,
  });
  assert.equal(unlocked.failed_pin_attempts, 0);
  assert.equal(unlocked.pin_locked_until, null);

  // 11. El último administrador activo no puede ser degradado ni desactivado
  await assert.rejects(
    () =>
      auth.updateLocalUser(
        { ...admin, role: 'cajero' },
        { actor: admin }
      ),
    /último|al menos un administrador activo/i
  );
  await assert.rejects(
    () =>
      auth.updateLocalUser(
        { ...admin, active: false },
        { actor: admin }
      ),
    /desactivar tu propia cuenta|al menos un administrador activo/i
  );
});

test('12-13: Transición asistida del Administrador Principal y bloqueo de cambio de turno sin autenticación', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();
  assert.equal(admin.has_pin, false);

  // Cajero activo en la terminal
  await auth.switchLocalUser(cajero.id, { pin: '2468', actor: admin });

  // 12. Cajero NO puede cambiar de turno al admin sin PIN
  await assert.rejects(
    () => auth.switchLocalUser(admin.id, { actor: { id: cajero.id, role: 'cajero' } }),
    /No podés ingresar a una cuenta administrativa sin PIN/i
  );

  // 13a. Un cajero tampoco puede usar setupInitialAdminPin
  await assert.rejects(
    () => auth.setupInitialAdminPin(admin.id, '4321', { id: cajero.id, role: 'cajero' }),
    /Administrador Principal/i
  );

  // 13b. El Administrador Principal inicial sí puede configurar su primer PIN mediante el asistente
  const configuredAdmin = await auth.setupInitialAdminPin(admin.id, '4321', admin);
  assert.equal(configuredAdmin.has_pin, true);

  // 13c. No puede usarse el asistente para pisar un PIN ya configurado
  await assert.rejects(
    () => auth.setupInitialAdminPin(admin.id, '9999', configuredAdmin),
    /ya tiene un PIN configurado/i
  );

  // 13d. Una vez configurado el PIN, cambiar al admin exige PIN válido
  await assert.rejects(
    () => auth.switchLocalUser(admin.id, { actor: { id: cajero.id, role: 'cajero' } }),
    /ingresar el PIN/i
  );
  const switched = await auth.switchLocalUser(admin.id, {
    pin: '4321',
    actor: { id: cajero.id, role: 'cajero' },
  });
  assert.equal(switched.id, admin.id);
});

test('14-16: Backend /auth/pin persiste bloqueos tras reinicio, impide evadir sin email y evita PINs ambiguos', async () => {
  async function hashScrypt(plain) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = await scryptAsync(plain, salt, 64);
    return `${salt}:${derived.toString('hex')}`;
  }
  async function verifyScrypt(plain, stored) {
    if (!stored || !stored.includes(':')) return false;
    const [salt, hash] = stored.split(':');
    const derived = await scryptAsync(plain, salt, 64);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), derived);
  }

  // Base PostgreSQL simulada persistente entre reinicios del backend
  const pgUsers = [
    {
      id: 'u-admin',
      nombre_completo: 'Admin Central',
      email: 'admin@pos.ar',
      rol: 'admin',
      pin_hash: await hashScrypt('1122'),
      failed_pin_attempts: 0,
      pin_locked_until: null,
      token_version: 1,
      activo: true,
    },
    {
      id: 'u-cajero',
      nombre_completo: 'Cajero Dos',
      email: 'cajero2@pos.ar',
      rol: 'cajero',
      pin_hash: await hashScrypt('1122'), // mismo PIN que admin
      failed_pin_attempts: 0,
      pin_locked_until: null,
      token_version: 1,
      activo: true,
    },
  ];
  const pgAudit = [];

  function makeBackendQuery() {
    return async (sql, params = []) => {
      if (sql.includes('FROM perfiles_usuario WHERE email = $1')) {
        const u = pgUsers.find((r) => r.email === params[0] && r.activo);
        return { rows: u ? [{ ...u }] : [] };
      }
      if (sql.includes('FROM perfiles_usuario WHERE id = $1')) {
        const u = pgUsers.find((r) => r.id === params[0] && r.activo);
        return { rows: u ? [{ ...u }] : [] };
      }
      if (sql.startsWith('UPDATE perfiles_usuario SET failed_pin_attempts = $1, pin_locked_until = $2')) {
        const u = pgUsers.find((r) => r.id === params[2]);
        if (u) {
          u.failed_pin_attempts = params[0];
          u.pin_locked_until = params[1];
        }
        return { rows: [] };
      }
      if (sql.startsWith('UPDATE perfiles_usuario SET failed_pin_attempts = 0')) {
        const u = pgUsers.find((r) => r.id === params[0]);
        if (u) {
          u.failed_pin_attempts = 0;
          u.pin_locked_until = null;
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO auditoria')) {
        pgAudit.push({ sql, params });
        return { rows: [] };
      }
      return { rows: [] };
    };
  }

  let fixedNow = Date.parse('2026-12-11T04:00:00Z');
  const depsInstance1 = {
    query: makeBackendQuery(),
    verifySecret: verifyScrypt,
    now: () => fixedNow,
  };

  // 15. Omitir email/user_id es rechazado y no evade bloqueo
  const noEmailRes = await pinAuth.authenticateUserByPin(depsInstance1, { pin: '1122' });
  assert.equal(noEmailRes.ok, false);
  assert.equal(noEmailRes.status, 400);

  // 16. PINs duplicados entre usuarios no generan ambigüedad al identificar operador
  const loginAdmin = await pinAuth.authenticateUserByPin(depsInstance1, { pin: '1122', email: 'admin@pos.ar' });
  const loginCajero = await pinAuth.authenticateUserByPin(depsInstance1, { pin: '1122', email: 'cajero2@pos.ar' });
  assert.equal(loginAdmin.ok, true);
  assert.equal(loginAdmin.user.id, 'u-admin');
  assert.equal(loginCajero.ok, true);
  assert.equal(loginCajero.user.id, 'u-cajero');

  // 14. Bloqueo tras 5 intentos fallidos persiste tras "reinicio" del backend (nueva instancia depsInstance2)
  for (let i = 0; i < 4; i++) {
    const r = await pinAuth.authenticateUserByPin(depsInstance1, { pin: '9999', email: 'cajero2@pos.ar' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 401);
  }
  const fifth = await pinAuth.authenticateUserByPin(depsInstance1, { pin: '9999', email: 'cajero2@pos.ar' });
  assert.equal(fifth.ok, false);
  assert.equal(fifth.status, 423);
  assert.equal(fifth.lockedNow, true);

  // Simular reinicio del proceso Node (nueva instancia sin estado en memoria)
  const depsInstance2 = {
    query: makeBackendQuery(),
    verifySecret: verifyScrypt,
    now: () => fixedNow + 60_000, // 1 minuto después
  };
  const evenWithCorrectPin = await pinAuth.authenticateUserByPin(depsInstance2, {
    pin: '1122',
    email: 'cajero2@pos.ar',
  });
  assert.equal(evenWithCorrectPin.ok, false);
  assert.equal(evenWithCorrectPin.status, 423);
  assert.ok(pgAudit.some((a) => a.sql.includes('PIN_BLOQUEADO')));
});

test('17-18: Se mantienen protecciones RBAC y los registros de auditoría nunca exponen credenciales', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();
  await auth.setupInitialAdminPin(admin.id, '7410', admin);
  await auth.updateLocalUser(cajero, { currentPin: '2468', newPin: '8520', actor: { id: cajero.id, role: 'cajero' } });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => auth.verifyLocalUserPin(cajero.id, '0000'));
  }

  // 18. Verificar auditoría local sin PINs en texto plano ni hashes
  const logs = Array.from(idbStores.audit_logs.values());
  assert.ok(logs.some((l) => l.action === 'OPERADOR_CREADO'));
  assert.ok(logs.some((l) => l.action === 'ADMIN_PIN_INICIAL_CONFIGURADO'));
  assert.ok(logs.some((l) => l.action === 'OPERADOR_PIN_ACTUALIZADO'));
  assert.ok(logs.some((l) => l.action === 'OPERADOR_PIN_BLOQUEADO'));

  const serializedLogs = JSON.stringify(logs);
  for (const secret of ['7410', '2468', '8520', 'pin_hash', 'pin_salt', 'password_hash']) {
    assert.equal(serializedLogs.includes(secret), false, `El registro de auditoría expuso: ${secret}`);
  }

  // 17. RBAC en backend routes sigue protegido
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /router\.get\('\/studio\/users',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.post\('\/studio\/users',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /router\.patch\('\/studio\/users\/:id',\s*requireAuth,\s*requireRoles\('admin'\)/);
  assert.match(routesSrc, /authenticateUserByPin/);
});

test('19: AuditLog acepta la categoría user y registra eventos de gestión de operadores', async () => {
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src/types/index.ts'), 'utf8');
  const match = typesSrc.match(/interface AuditLog\s*\{[\s\S]*?entity_type:\s*([^;]+);/);
  assert.ok(match, 'Debe existir AuditLog.entity_type en src/types/index.ts');
  assert.match(match[1], /'user'/);

  const { admin, cajero } = await seedLocalAdminAndCashier();
  const cajeroUpdated = await auth.updateLocalUser(
    { ...cajero, role: 'encargado', active: false },
    { unlockPin: true, actor: admin }
  );
  assert.equal(cajeroUpdated.role, 'encargado');
  assert.equal(cajeroUpdated.active, false);

  const userLogs = Array.from(idbStores.audit_logs.values()).filter((l) => l.entity_type === 'user');
  assert.ok(userLogs.some((l) => l.action === 'OPERADOR_CREADO'));
  assert.ok(userLogs.some((l) => l.action === 'OPERADOR_ROL_ACTUALIZADO'));
  assert.ok(userLogs.some((l) => l.action === 'OPERADOR_ESTADO_ACTUALIZADO'));
});

test('20: Modo local impide PIN duplicado al crear, editar, cambiar PIN propio o en setup inicial y permite conservar el propio', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier(); // cajero tiene PIN '2468'

  // 1. Setup inicial del admin rechaza el PIN ya usado por el cajero ('2468')
  await assert.rejects(
    () => auth.setupInitialAdminPin(admin.id, '2468', admin),
    /ya está asignado a otro operador/i
  );

  // Setup inicial con PIN diferente sí se permite
  const adminWithPin = await auth.setupInitialAdminPin(admin.id, '9988', admin);
  assert.equal(adminWithPin.has_pin, true);

  // 2. Crear nuevo empleado con PIN ya usado por admin ('9988') o cajero ('2468') falla
  await assert.rejects(
    () => auth.createLocalEmployee('Pedro Dup', 'pedro@almacen.local', 'repositor', '2468', adminWithPin),
    /ya está asignado a otro operador/i
  );
  await assert.rejects(
    () => auth.createLocalEmployee('Pedro Dup', 'pedro@almacen.local', 'repositor', '9988', adminWithPin),
    /ya está asignado a otro operador/i
  );

  // Crear con PIN diferente sí se permite
  const repo = await auth.createLocalEmployee('Pedro Único', 'pedro@almacen.local', 'repositor', '3579', adminWithPin);
  assert.equal(repo.has_pin, true);

  // 3. Editar usuario intentando asignar PIN de otro operador falla
  await assert.rejects(
    () => auth.updateLocalUser(repo, { newPin: '2468', actor: adminWithPin }),
    /ya está asignado a otro operador/i
  );

  // 4. Cambiar PIN propio intentando usar el PIN de otro usuario falla
  await assert.rejects(
    () => auth.updateLocalUser(cajero, { currentPin: '2468', newPin: '9988', actor: { id: cajero.id, role: 'cajero' } }),
    /ya está asignado a otro operador/i
  );

  // 5. Conservar el propio PIN (sin modificar PIN al editar perfil, o reingresando el propio) está permitido
  const editedKeepPin = await auth.updateLocalUser(
    { ...cajero, full_name: 'Lucía Misma' },
    { actor: adminWithPin }
  );
  assert.equal(editedKeepPin.has_pin, true);
  const verifiedSamePin = await auth.verifyLocalUserPin(cajero.id, '2468');
  assert.equal(verifiedSamePin.id, cajero.id);

  const reappliedOwnPin = await auth.updateLocalUser(editedKeepPin, {
    currentPin: '2468',
    newPin: '2468',
    actor: { id: cajero.id, role: 'cajero' },
  });
  assert.equal(reappliedOwnPin.has_pin, true);
});

test('21: Backend unicidad de PIN con advisory lock serializa solicitudes concurrentes y excluye al propio usuario', async () => {
  async function hashScrypt(plain) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = await scryptAsync(plain, salt, 64);
    return `${salt}:${derived.toString('hex')}`;
  }
  async function verifyScrypt(plain, stored) {
    if (!stored || !stored.includes(':')) return false;
    const [salt, hash] = stored.split(':');
    const derived = await scryptAsync(plain, salt, 64);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), derived);
  }

  const pgUsers = [
    { id: 'u-admin', email: 'admin@pos.ar', pin_hash: await hashScrypt('1122'), activo: true },
    { id: 'u-cajero', email: 'cajero@pos.ar', pin_hash: await hashScrypt('3344'), activo: true },
  ];

  // Simular pg_advisory_xact_lock en memoria para probar concurrencia real entre promesas
  let lockTail = Promise.resolve();
  let lockHolderRelease = null;

  async function connectMock() {
    let txRowsSnapshot = null;
    let released = false;
    return {
      async query(sql, params = []) {
        if (sql === 'BEGIN') {
          txRowsSnapshot = pgUsers.map((u) => ({ ...u }));
          return { rows: [] };
        }
        if (sql.includes('pg_advisory_xact_lock')) {
          let releaseFn;
          const prev = lockTail;
          lockTail = new Promise((res) => {
            releaseFn = res;
          });
          await prev;
          lockHolderRelease = releaseFn;
          // Refrescar snapshot tras adquirir el lock (simula READ COMMITTED después de COMMIT previo)
          txRowsSnapshot = pgUsers.map((u) => ({ ...u }));
          return { rows: [] };
        }
        if (sql === 'COMMIT') {
          if (txRowsSnapshot) {
            pgUsers.length = 0;
            pgUsers.push(...txRowsSnapshot);
          }
          if (lockHolderRelease) {
            const fn = lockHolderRelease;
            lockHolderRelease = null;
            fn();
          }
          return { rows: [] };
        }
        if (sql === 'ROLLBACK') {
          txRowsSnapshot = null;
          if (lockHolderRelease) {
            const fn = lockHolderRelease;
            lockHolderRelease = null;
            fn();
          }
          return { rows: [] };
        }
        if (sql.includes('SELECT id, pin_hash FROM perfiles_usuario WHERE pin_hash IS NOT NULL AND id <> $1')) {
          const list = (txRowsSnapshot || pgUsers).filter((u) => u.pin_hash && u.id !== params[0]);
          return { rows: list.map((u) => ({ id: u.id, pin_hash: u.pin_hash })) };
        }
        if (sql.includes('SELECT id, pin_hash FROM perfiles_usuario WHERE pin_hash IS NOT NULL')) {
          const list = (txRowsSnapshot || pgUsers).filter((u) => u.pin_hash);
          return { rows: list.map((u) => ({ id: u.id, pin_hash: u.pin_hash })) };
        }
        if (sql.startsWith('INSERT INTO perfiles_usuario')) {
          txRowsSnapshot.push({ id: params[0], email: params[1], pin_hash: params[2], activo: true });
          return { rows: [] };
        }
        if (sql.startsWith('UPDATE perfiles_usuario SET pin_hash = $1')) {
          const u = txRowsSnapshot.find((r) => r.id === params[1]);
          if (u) u.pin_hash = params[0];
          return { rows: [] };
        }
        return { rows: [] };
      },
      release() {
        released = true;
        void released;
      },
    };
  }

  // 1. Excluir al propio usuario permite conservar/reaplicar su propio PIN, pero rechaza el de otro
  const ownDup = await pinAuth.isPinInUseByAnotherUser(
    { query: async (s, p) => (await connectMock()).query(s, p), verifySecret: verifyScrypt },
    '3344',
    'u-cajero'
  );
  assert.equal(ownDup, false);

  const otherDup = await pinAuth.isPinInUseByAnotherUser(
    { query: async (s, p) => (await connectMock()).query(s, p), verifySecret: verifyScrypt },
    '1122',
    'u-cajero'
  );
  assert.equal(otherDup, true);

  // 2. Dos solicitudes concurrentes intentando asignar el mismo PIN '7788'
  async function tryAssignUserPin(userId, email, pin) {
    return pinAuth.withPinUniquenessTransaction(connectMock, async (client) => {
      const dup = await pinAuth.isPinInUseByAnotherUser(
        { query: (s, p) => client.query(s, p), verifySecret: verifyScrypt },
        pin,
        userId
      );
      if (dup) {
        return { status: 409, error: 'Ese PIN ya está asignado a otro operador.' };
      }
      const hashed = await hashScrypt(pin);
      await client.query('INSERT INTO perfiles_usuario (id, email, pin_hash) VALUES ($1, $2, $3)', [
        userId,
        email,
        hashed,
      ]);
      return { status: 201, userId };
    });
  }

  const [res1, res2] = await Promise.all([
    tryAssignUserPin('u-concurrent-1', 'c1@pos.ar', '7788'),
    tryAssignUserPin('u-concurrent-2', 'c2@pos.ar', '7788'),
  ]);

  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, [201, 409]);

  const errorMsg = (res1.error || res2.error || '');
  assert.equal(errorMsg.includes('7788'), false, 'El error nunca debe revelar el PIN');
  assert.equal(errorMsg.includes(':'), false, 'El error nunca debe revelar hashes');

  // 3. Verificar contrato en backend/src/routes.ts para las 4 rutas críticas
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  assert.match(routesSrc, /withPinUniquenessTransaction/);
  assert.match(routesSrc, /isPinInUseByAnotherUser/);
  assert.equal((routesSrc.match(/isPinInUseByAnotherUser\(/g) || []).length >= 4, true);
});

test('22: Política unificada de clear_pin impide quitar PIN a admin/encargado protegido en local y backend, pero permite en cajero y cambiar PIN', async () => {
  const { admin, cajero } = await seedLocalAdminAndCashier();
  const admin1 = await auth.setupInitialAdminPin(admin.id, '5566', admin);
  const admin2 = await auth.createLocalEmployee('Admin Dos', 'admin2@almacen.local', 'admin', '6677', admin1);
  const encargado = await auth.createLocalEmployee('Encargado Uno', 'enc@almacen.local', 'encargado', '7788', admin1);

  // 1. Admin no puede quitar PIN de otro admin protegido en modo local
  await assert.rejects(
    () => auth.updateLocalUser(admin2, { clearPin: true, actor: admin1 }),
    /cuentas administrativas con PIN configurado no pueden quedar sin PIN/i
  );

  // 2. Admin no puede quitar PIN de un encargado protegido en modo local
  await assert.rejects(
    () => auth.updateLocalUser(encargado, { clearPin: true, actor: admin1 }),
    /cuentas administrativas con PIN configurado no pueden quedar sin PIN/i
  );

  // 3. Usuario no protegido (cajero) conserva eliminación de PIN por admin y cambio normal sigue funcionando
  const cajeroCleared = await auth.updateLocalUser(cajero, { clearPin: true, actor: admin1 });
  assert.equal(cajeroCleared.has_pin, false);

  const admin2Changed = await auth.updateLocalUser(admin2, { newPin: '8899', actor: admin1 });
  assert.equal(admin2Changed.has_pin, true);
  const encChanged = await auth.updateLocalUser(encargado, { newPin: '9900', actor: admin1 });
  assert.equal(encChanged.has_pin, true);

  // 4. Verificación de política equivalente en backend/src/routes.ts (PATCH /studio/users/:id)
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const patchIdx = routesSrc.indexOf("router.patch('/studio/users/:id'");
  assert.notEqual(patchIdx, -1, 'Debe existir PATCH /studio/users/:id');
  const patchSection = routesSrc.slice(patchIdx, patchIdx + 4500);
  assert.match(
    patchSection,
    /if\s*\(body\.clear_pin\s*===\s*true\)\s*\{\s*if\s*\(\(nextRole\s*===\s*'admin'\s*\|\|\s*nextRole\s*===\s*'encargado'\)\s*&&\s*target\.pin_hash\)/
  );
  assert.match(
    patchSection,
    /Las cuentas administrativas con PIN configurado no pueden quedar sin PIN; asigná un PIN nuevo en su lugar\./
  );
});
