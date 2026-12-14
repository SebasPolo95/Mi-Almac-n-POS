import { generateUUID, getDeviceId, roundMoney } from 'file:///data/data/com.termux/files/home/Mi-Almac-n-POS/tests/.tmp_p2_format.mjs';
import { calculateWeightedAverageCost, computeCashSessionSummary, computeSaleTotals, validateAndComputePayments } from 'file:///data/data/com.termux/files/home/Mi-Almac-n-POS/tests/.tmp_p2_calc.mjs';
import { idbGet, idbGetAll, idbPut } from 'file:///data/data/com.termux/files/home/Mi-Almac-n-POS/tests/.tmp_p2_idb.mjs';

const DEFAULT_SETTINGS = {
  id: 'default',
  store_name: 'GAEVO POS',
  address: '',
  phone: '',
  cuit_internal: '',
  ticket_footer: 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!',
  allow_negative_stock: false,
  ticket_width_mm: 80,
  updated_at: new Date().toISOString(),
};

let saleInFlight = false;
let cashOpenInFlight = false;
const cashCloseInFlight = new Set();
const partialReturnInFlight = new Set();
const saleVoidInFlight = new Set();
let purchaseInFlight = false;
const supplierPayInFlight = new Set();
const customerPayInFlight = new Set();

export async function getStoreSettings() {
  const existing = await idbGet('settings', 'default');
  if (existing) return existing;
  await idbPut('settings', DEFAULT_SETTINGS);
  return DEFAULT_SETTINGS;
}

export async function saveStoreSettings(settings, userName) {
  const cleanName = String(settings.store_name ?? '').trim();
  if (!cleanName) {
    throw new Error('El nombre comercial es obligatorio.');
  }
  const cleanCuit = String(settings.cuit_internal ?? '').trim();
  if (cleanCuit && !/^\d{2}-\d{8}-\d$/.test(cleanCuit)) {
    throw new Error('El CUIT debe respetar el formato argentino XX-XXXXXXXX-X.');
  }

  const existing = await idbGet('settings', 'default');
  const preservedVersion =
    typeof settings.version === 'number'
      ? settings.version
      : typeof existing?.version === 'number'
      ? existing.version
      : undefined;

  const updated = {
    ...settings,
    id: 'default',
    store_name: cleanName,
    address: String(settings.address ?? '').trim(),
    phone: String(settings.phone ?? '').trim(),
    cuit_internal: cleanCuit,
    ticket_footer: String(settings.ticket_footer ?? '').trim(),
    ...(typeof preservedVersion === 'number' ? { version: preservedVersion } : {}),
    updated_at: new Date().toISOString(),
  };
  await idbPut('settings', updated);

  // Evitar múltiples ítems store_settings apilados offline con la misma versión base
  const queue = await idbGetAll('sync_queue');
  const pendingSettings = queue.find((q) => q.entity_type === 'store_settings' && q.status !== 'conflict');
  if (pendingSettings) {
    await idbPut('sync_queue', {
      ...pendingSettings,
      payload: updated,
      status: 'pending',
      attempts: 0,
      last_error: undefined,
      updated_at: updated.updated_at,
    });
  } else {
    await enqueueSync('store_settings', updated);
  }

  await addAuditLog(
    'ACTUALIZAR_CONFIGURACION',
    'settings',
    'default',
    {
      store_name: updated.store_name,
      phone: updated.phone,
      cuit_internal: updated.cuit_internal,
    },
    userName
  );
  return updated;
}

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


export async function addAuditLog() {}
