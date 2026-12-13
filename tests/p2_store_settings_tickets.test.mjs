import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function writeTmpModule(filename, code) {
  const outPath = path.join(ROOT, 'tests', filename);
  fs.writeFileSync(outPath, code, 'utf8');
  return outPath;
}

async function loadStoreSettingsUtils() {
  const formatPath = writeTmpModule('.tmp_p2_format.mjs', `
export function formatARS(value) {
  return '$' + Number(value || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function formatDateTimeAR(iso) {
  return new Date(iso).toLocaleString('es-AR');
}
export function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
export function generateUUID() {
  return globalThis.crypto.randomUUID();
}
export function getDeviceId() {
  return 'DEV-TEST-01';
}
`);

  const typesStub = `
export const PAYMENT_METHOD_LABELS = {
  efectivo: 'Efectivo',
  mercadopago: 'Mercado Pago',
  transferencia: 'Transferencia',
  debito: 'Tarjeta de Débito',
  credito: 'Tarjeta de Crédito',
  cuenta_corriente: 'Cuenta Corriente (Fiado)',
};
`;
  const typesPath = writeTmpModule('.tmp_p2_types.mjs', typesStub);

  const raw = fs.readFileSync(path.join(ROOT, 'src/utils/storeSettings.ts'), 'utf8');
  const transpiled = raw
    .replace(/import \{ PAYMENT_METHOD_LABELS, Sale, StoreSettings \} from '\.\.\/types';/, `import { PAYMENT_METHOD_LABELS } from '${pathToFileURL(typesPath).href}';`)
    .replace(/import \{ formatARS, formatDateTimeAR \} from '\.\/format';/, `import { formatARS, formatDateTimeAR } from '${pathToFileURL(formatPath).href}';`)
    .replace(/export interface StoreSettingsValidationErrors \{[\s\S]*?\n\}/g, '')
    .replace(/export interface StoreSettingsValidationResult \{[\s\S]*?\n\}/g, '')
    .replace(/export interface TicketHeaderData \{[\s\S]*?\n\}/g, '')
    .replace(/export function isValidArgentineCuitFormat\(raw: string \| null \| undefined\): boolean/g, 'export function isValidArgentineCuitFormat(raw)')
    .replace(/export function formatCuitInput\(raw: string\): string/g, 'export function formatCuitInput(raw)')
    .replace(/export function validateStoreSettingsInput\(input: \{[\s\S]*?\}\): StoreSettingsValidationResult/g, 'export function validateStoreSettingsInput(input)')
    .replace(/const errors: StoreSettingsValidationErrors = \{\};/g, 'const errors = {};')
    .replace(/export function buildTicketHeaderData\(settings\?: Partial<StoreSettings> \| null\): TicketHeaderData/g, 'export function buildTicketHeaderData(settings)')
    .replace(/export function buildDigitalTicketText\(sale: Sale, settings\?: Partial<StoreSettings> \| null\): string/g, 'export function buildDigitalTicketText(sale, settings)');

  const modPath = writeTmpModule('.tmp_p2_storeSettings.mjs', transpiled);
  return import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);
}

async function loadAdminService() {
  const rawFull = fs.readFileSync(path.join(ROOT, 'backend/src/adminService.ts'), 'utf8');
  const raw = ('export const ARG_CUIT_REGEX' + rawFull.split('export const ARG_CUIT_REGEX')[1]).split('export function sanitizeCajaPatch')[0];
  const transpiled = raw
    .replace(/export type AdminPosRole = [^;]+;/g, '')
    .replace(/export interface \w+\s*\{[\s\S]*?\n\}/g, '')
    .replace(/export interface NormalizedStoreConfig \{[\s\S]*?\n\}/g, '')
    .replace(/export const ADMIN_VALID_ROLES: AdminPosRole\[\] =/, 'export const ADMIN_VALID_ROLES =')
    .replace(/export function validatePinFormat\(pin: unknown\): \{ valid: boolean; clean: string; error\?: string \}/g, 'export function validatePinFormat(pin)')
    .replace(/export function validatePasswordStrength\(password: unknown\): \{ valid: boolean; clean: string; error\?: string \}/g, 'export function validatePasswordStrength(password)')
    .replace(/export function sanitizeUserRow\(row: Record<string, unknown>\): SanitizedUser/g, 'export function sanitizeUserRow(row)')
    .replace(/export function canModifyUserTarget\(params: \{[\s\S]*?\}\): \{ allowed: boolean; error\?: string \}/g, 'export function canModifyUserTarget(params)')
    .replace(/export function validateStoreConfigInput\(raw: Record<string, unknown> \| null \| undefined\): \{\s*valid: boolean;\s*error\?: string;\s*\}/g, 'export function validateStoreConfigInput(raw)')
    .replace(/export function normalizeStoreConfigPayload\(raw: Record<string, unknown> \| null \| undefined\): NormalizedStoreConfig/g, 'export function normalizeStoreConfigPayload(raw)')
    .replace(/const ticketWidth: 58 \| 80 = widthRaw === 58 \? 58 : 80;/g, 'const ticketWidth = widthRaw === 58 ? 58 : 80;')
    .replace(/export function sanitizeCajaPatch\(raw: Record<string, unknown> \| null \| undefined\): \{[\s\S]*?\}/g, 'export function sanitizeCajaPatch(raw)')
    .replace(/const result: \{ valid: boolean; error\?: string; nombre\?: string; activa\?: boolean; notas\?: string \} = \{ valid: true \};/g, 'const result = { valid: true };');

  const modPath = writeTmpModule('.tmp_p2_adminService.mjs', transpiled);
  return import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);
}

async function loadRepositoryWithPersistentStorage(backingStore) {
  if (!globalThis.localStorage) {
    const ls = new Map();
    globalThis.localStorage = {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
    };
  }
  if (!globalThis.crypto?.randomUUID) {
    const nodeCrypto = await import('node:crypto');
    globalThis.crypto = nodeCrypto.webcrypto;
  }

  const idbStub = `
const storeMap = globalThis.__P2_IDB_BACKING__;
function ensure(name) {
  if (!storeMap.has(name)) storeMap.set(name, new Map());
  return storeMap.get(name);
}
export async function idbGet(storeName, id) {
  const val = ensure(storeName).get(id);
  return val ? structuredClone(val) : undefined;
}
export async function idbGetAll(storeName) {
  return Array.from(ensure(storeName).values()).map((v) => structuredClone(v));
}
export async function idbPut(storeName, value) {
  ensure(storeName).set(value.id, structuredClone(value));
  return value;
}
export async function idbDelete(storeName, id) {
  ensure(storeName).delete(id);
}
`;
  globalThis.__P2_IDB_BACKING__ = backingStore;
  const idbPath = writeTmpModule('.tmp_p2_idb.mjs', idbStub);

  let calcSrc = fs.readFileSync(path.join(ROOT, 'src/utils/posCalculations.ts'), 'utf8');
  calcSrc = calcSrc.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?\n?/g, '');
  calcSrc = calcSrc.replace(/export\s+interface\s+\w+\s*\{[\s\S]*?\n\}/g, '');
  calcSrc = calcSrc.replace(/function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g, (_, fn, args) => {
    const clean = args.split(',').map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim()).filter(Boolean).join(', ');
    return `function ${fn}(${clean}) {`;
  });
  const calcPath = writeTmpModule('.tmp_p2_calc.mjs', calcSrc);

  const formatPath = writeTmpModule('.tmp_p2_format.mjs', `
export function formatARS(value) {
  return '$' + Number(value || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function formatDateTimeAR(iso) {
  return new Date(iso).toLocaleString('es-AR');
}
export function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
export function generateUUID() {
  return globalThis.crypto.randomUUID();
}
export function getDeviceId() {
  return 'DEV-TEST-01';
}
`);

  const repoRaw = fs.readFileSync(path.join(ROOT, 'src/db/repository.ts'), 'utf8');
  // Transpilar solo lo necesario del repository reutilizando el enfoque de p1_2/p0
  const tsStripped = repoRaw
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\.\/types';/, `import { generateUUID, getDeviceId, roundMoney } from '${'${pathToFileURL(formatPath).href}'}';`)
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\.\/utils\/format';/, `import { generateUUID, getDeviceId, roundMoney } from '${pathToFileURL(formatPath).href}';`)
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\.\/utils\/posCalculations';/, `import { calculateWeightedAverageCost, computeCashSessionSummary, computeSaleTotals, validateAndComputePayments } from '${pathToFileURL(calcPath).href}';`)
    .replace(/import\s+\{[^}]*\}\s+from\s+'\.\/indexedDb';/, `import { idbGet, idbGetAll, idbPut } from '${pathToFileURL(idbPath).href}';`)
    .replace(/const DEFAULT_SETTINGS: StoreSettings =/, 'const DEFAULT_SETTINGS =')
    .replace(/const cashCloseInFlight = new Set<string>\(\);/g, 'const cashCloseInFlight = new Set();')
    .replace(/const partialReturnInFlight = new Set<string>\(\);/g, 'const partialReturnInFlight = new Set();')
    .replace(/const saleVoidInFlight = new Set<string>\(\);/g, 'const saleVoidInFlight = new Set();')
    .replace(/const supplierPayInFlight = new Set<string>\(\);/g, 'const supplierPayInFlight = new Set();')
    .replace(/const customerPayInFlight = new Set<string>\(\);/g, 'const customerPayInFlight = new Set();')
    .replace(/export async function getStoreSettings\(\): Promise<StoreSettings>/g, 'export async function getStoreSettings()')
    .replace(/idbGet<StoreSettings>\(/g, 'idbGet(')
    .replace(/idbGetAll<SyncQueueItem>\(/g, 'idbGetAll(')
    .replace(/export async function saveStoreSettings\(\s*settings: StoreSettings,\s*userName: string\s*\): Promise<StoreSettings>/g, 'export async function saveStoreSettings(settings, userName)')
    .replace(/const updated: StoreSettings =/g, 'const updated =')
    .replace(/export async function enqueueSync\(\s*entityType: SyncEntityType,\s*payload: unknown,\s*clientTxId\?: string\s*\): Promise<SyncQueueItem>/g, 'export async function enqueueSync(entityType, payload, clientTxId)')
    .replace(/const item: SyncQueueItem =/g, 'const item =')
    .replace(/export async function addAuditLog\([\s\S]*?\): Promise<void>/g, 'export async function addAuditLog(action, entityType, entityId, details, userName)')
    .replace(/\n\s*action: string,[\s\S]*?userName: string\n\): Promise<void>/g, '(action, entityType, entityId, details, userName)')
    .replace(/export async function addAuditLog\([\s\S]*?userName: string\s*\)/g, 'export async function addAuditLog(action, entityType, entityId, details, userName)')
    .replace(/const log: AuditLog =/g, 'const log =')
    // Cortar el resto de funciones complejas que no se prueban aquí para evitar errores de tipos TS en funciones no usadas
    .split('export async function addAuditLog(')[0] + '\nexport async function addAuditLog() {}\n';

  const repoPath = writeTmpModule('.tmp_p2_repository.mjs', `import { generateUUID, getDeviceId, roundMoney } from '${pathToFileURL(formatPath).href}';\n` + tsStripped);
  return import(`${pathToFileURL(repoPath).href}?t=${Date.now()}`);
}

test('1 y 7: Validación estricta de Nombre comercial obligatorio y formato argentino de CUIT (XX-XXXXXXXX-X)', async () => {
  const utils = await loadStoreSettingsUtils();
  const admin = await loadAdminService();

  // Nombre comercial vacío rechazado
  const emptyName = utils.validateStoreSettingsInput({ store_name: '   ', phone: '351-555-1234', cuit_internal: '' });
  assert.equal(emptyName.valid, false);
  assert.ok(emptyName.errors.store_name);

  // CUIT inválido rechazado en frontend y backend
  for (const badCuit of ['12345678901', '20-1234567-9', 'AA-12345678-1', '20-123456789-0', '2012345678-9']) {
    const res = utils.validateStoreSettingsInput({ store_name: 'Almacén Don Julio', cuit_internal: badCuit });
    assert.equal(res.valid, false, `Debió rechazar CUIT ${badCuit}`);
    assert.ok(res.errors.cuit_internal);

    const beRes = admin.validateStoreConfigInput({ store_name: 'Almacén Don Julio', cuit_internal: badCuit });
    assert.equal(beRes.valid, false, `Backend debió rechazar CUIT ${badCuit}`);
  }

  // CUIT válido aceptado y opcional vacío aceptado
  const validWithAll = utils.validateStoreSettingsInput({
    store_name: '  Kiosco El Sol  ',
    phone: '  351-444-9988  ',
    cuit_internal: ' 20-12345678-9 ',
  });
  assert.equal(validWithAll.valid, true);
  assert.equal(validWithAll.normalized.store_name, 'Kiosco El Sol');
  assert.equal(validWithAll.normalized.phone, '351-444-9988');
  assert.equal(validWithAll.normalized.cuit_internal, '20-12345678-9');

  const validMinimal = utils.validateStoreSettingsInput({ store_name: 'Despensa Sur', phone: '', cuit_internal: '' });
  assert.equal(validMinimal.valid, true);
  assert.equal(admin.validateStoreConfigInput({ store_name: 'Despensa Sur', cuit_internal: '' }).valid, true);

  // Auto-formateo de 11 dígitos
  assert.equal(utils.formatCuitInput('20123456789'), '20-12345678-9');
});

test('2, 3, 4 y 9: Persistencia local en IndexedDB, modificación, reinicio simulado, modo offline y sin alterar sync_queue', async () => {
  const persistentBacking = new Map();
  // Pre-cargar una venta offline pendiente en sync_queue para verificar que NO se altera
  persistentBacking.set(
    'sync_queue',
    new Map([
      [
        'q-sale-1',
        {
          id: 'q-sale-1',
          entity_type: 'sale',
          payload: { id: 'sale-1', total: 1500 },
          client_tx_id: 'tx-sale-1',
          status: 'pending',
          attempts: 0,
          created_at: '2026-12-12T10:00:00.000Z',
          updated_at: '2026-12-12T10:00:00.000Z',
        },
      ],
    ])
  );

  // Sesión 1 (offline): guardar nombre, teléfono y CUIT
  const repo1 = await loadRepositoryWithPersistentStorage(persistentBacking);
  const initial = await repo1.getStoreSettings();
  const saved1 = await repo1.saveStoreSettings(
    {
      ...initial,
      store_name: 'Almacén La Esquina',
      phone: '351-111-2222',
      cuit_internal: '27-33445566-8',
      version: 1,
    },
    'Admin'
  );
  assert.equal(saved1.store_name, 'Almacén La Esquina');
  assert.equal(saved1.phone, '351-111-2222');
  assert.equal(saved1.cuit_internal, '27-33445566-8');

  // Modificar posteriormente offline (no debe apilar múltiples store_settings ni tocar la venta en cola)
  const saved2 = await repo1.saveStoreSettings(
    {
      ...saved1,
      store_name: 'Almacén La Esquina Renovado',
      phone: '351-999-8888',
      cuit_internal: '20-30405060-7',
    },
    'Admin'
  );
  assert.equal(saved2.store_name, 'Almacén La Esquina Renovado');

  // Simular reinicio completo recargando el módulo contra el mismo IndexedDB persistente
  const repo2 = await loadRepositoryWithPersistentStorage(persistentBacking);
  const afterRestart = await repo2.getStoreSettings();
  assert.equal(afterRestart.store_name, 'Almacén La Esquina Renovado');
  assert.equal(afterRestart.phone, '351-999-8888');
  assert.equal(afterRestart.cuit_internal, '20-30405060-7');
  assert.equal(afterRestart.version, 1);

  const queueMap = persistentBacking.get('sync_queue');
  const queueItems = Array.from(queueMap.values());
  assert.equal(queueItems.length, 2); // 1 venta intacta + 1 store_settings consolidado
  assert.equal(queueMap.get('q-sale-1').payload.total, 1500);
  const cfgItem = queueItems.find((q) => q.entity_type === 'store_settings');
  assert.equal(cfgItem.payload.store_name, 'Almacén La Esquina Renovado');
  assert.equal(cfgItem.payload.version, 1);
});

test('6 y 8: Tickets térmicos y digitales muestran datos configurados, leyenda no fiscal y omiten campos vacíos', async () => {
  const utils = await loadStoreSettingsUtils();
  const sampleSale = {
    receipt_number: 'INT-00042',
    created_at: '2026-12-12T15:30:00.000Z',
    items: [{ product_name: 'Yerba 1kg', quantity: 2, unit_price: 3500, subtotal: 7000 }],
    total: 7000,
    payments: [{ method: 'efectivo', amount: 10000 }],
    change_given: 3000,
  };

  // Con todos los datos configurados
  const fullHeader = utils.buildTicketHeaderData({
    store_name: 'Kiosco Central',
    phone: '351-555-0001',
    cuit_internal: '20-12345678-9',
    address: 'Bv. Illia 210',
  });
  assert.equal(fullHeader.storeName, 'Kiosco Central');
  assert.equal(fullHeader.phone, '351-555-0001');
  assert.equal(fullHeader.cuit, '20-12345678-9');
  assert.equal(fullHeader.legend, 'COMPROBANTE INTERNO NO FISCAL');

  const digitalFull = utils.buildDigitalTicketText(sampleSale, {
    store_name: 'Kiosco Central',
    phone: '351-555-0001',
    cuit_internal: '20-12345678-9',
  });
  assert.match(digitalFull, /\*Kiosco Central\*/);
  assert.match(digitalFull, /Tel: 351-555-0001/);
  assert.match(digitalFull, /CUIT: 20-12345678-9/);
  assert.match(digitalFull, /COMPROBANTE INTERNO NO FISCAL/);

  // Con campos opcionales vacíos: NO imprime "Tel:" ni "CUIT:" ni líneas vacías
  const minimalHeader = utils.buildTicketHeaderData({
    store_name: 'Despensa Barrio',
    phone: '   ',
    cuit_internal: '',
    address: '',
  });
  assert.equal(minimalHeader.phone, '');
  assert.equal(minimalHeader.cuit, '');

  const digitalMinimal = utils.buildDigitalTicketText(sampleSale, {
    store_name: 'Despensa Barrio',
    phone: '',
    cuit_internal: '',
  });
  assert.match(digitalMinimal, /\*Despensa Barrio\*/);
  assert.doesNotMatch(digitalMinimal, /Tel:/);
  assert.doesNotMatch(digitalMinimal, /CUIT:/);
  assert.doesNotMatch(digitalMinimal, /\n\n/);
  assert.match(digitalMinimal, /COMPROBANTE INTERNO NO FISCAL/);
});

test('5: Sincronización multi-terminal y protección contra sobrescritura accidental de datos más recientes', () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/sync/syncEngine.ts'), 'utf8');

  // Backend verifica expected_version y timestamp con FOR UPDATE y responde 409
  assert.match(routesSrc, /FROM configuracion_comercio[\s\S]*FOR UPDATE/);
  assert.match(routesSrc, /CONFIG_VERSION_CONFLICT/);
  assert.match(routesSrc, /CONFIG_STALE_TIMESTAMP/);
  assert.match(routesSrc, /res\.status\(409\)\.json/);

  // Frontend syncEngine maneja 409 convergiendo a server_config y compara remoteVersion > localVersion
  assert.match(syncSrc, /cfgErr instanceof BackendHttpError && cfgErr\.status === 409/);
  assert.match(syncSrc, /remoteVersion > localVersion/);

  // Simulación de protocolo de conflicto entre Terminal A (más reciente) y Terminal B (desactualizada)
  let serverRow = {
    id: 'default',
    version: 1,
    actualizado_en: '2026-12-12T10:00:00.000Z',
    datos: { store_name: 'Comercio Inicial', phone: '', cuit_internal: '' },
  };

  function simulateServerPost(body) {
    const hasVer = body.expected_version !== undefined && body.expected_version !== null;
    if (hasVer && Number(body.expected_version) !== serverRow.version) {
      return { status: 409, server_config: serverRow };
    }
    if (!hasVer && body.updated_at && new Date(body.updated_at).getTime() < new Date(serverRow.actualizado_en).getTime()) {
      return { status: 409, server_config: serverRow };
    }
    serverRow = {
      id: 'default',
      version: serverRow.version + 1,
      actualizado_en: '2026-12-12T12:00:00.000Z',
      datos: {
        store_name: body.store_name,
        phone: body.phone || '',
        cuit_internal: body.cuit_internal || '',
      },
    };
    return { status: 200, configuracion: serverRow };
  }

  // Terminal A sincroniza primero (v1 -> v2)
  const resA = simulateServerPost({
    store_name: 'Comercio Actualizado A',
    phone: '351-555-7777',
    cuit_internal: '20-11223344-5',
    expected_version: 1,
  });
  assert.equal(resA.status, 200);
  assert.equal(resA.configuracion.version, 2);

  // Terminal B estaba offline con base v1 e intenta enviar cambios más viejos -> 409 (no sobrescribe a A)
  const resB = simulateServerPost({
    store_name: 'Comercio Viejo B',
    phone: '351-000-0000',
    cuit_internal: '',
    expected_version: 1,
  });
  assert.equal(resB.status, 409);
  assert.equal(resB.server_config.datos.store_name, 'Comercio Actualizado A');
  assert.equal(resB.server_config.datos.cuit_internal, '20-11223344-5');
});

test('10: Invariantes arquitectónicas intactas (DB_VERSION=4, appId, sin sucursales, UI Datos del comercio)', () => {
  const idbSrc = fs.readFileSync(path.join(ROOT, 'src/db/indexedDb.ts'), 'utf8');
  const capSrc = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/SettingsPage.tsx'), 'utf8');
  const ticketSrc = fs.readFileSync(path.join(ROOT, 'src/components/TicketModal.tsx'), 'utf8');

  assert.match(idbSrc, /const DB_VERSION = 4;/);
  assert.match(capSrc, /appId:\s*'ar\.mialmacen\.pos'/);
  assert.match(settingsSrc, /Datos del comercio/);
  assert.match(settingsSrc, /Vista previa del encabezado del ticket/);
  assert.match(ticketSrc, /buildTicketHeaderData/);
  assert.match(ticketSrc, /buildDigitalTicketText/);
  assert.doesNotMatch(settingsSrc, /sucursal/i);
});
