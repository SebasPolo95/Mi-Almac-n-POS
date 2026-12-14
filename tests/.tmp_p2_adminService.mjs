export const ARG_CUIT_REGEX = /^\d{2}-\d{8}-\d$/;

export function validateStoreConfigInput(raw) {
  const src = raw || {};
  if (Object.prototype.hasOwnProperty.call(src, 'store_name')) {
    const storeName = String(src.store_name ?? '').trim();
    if (!storeName) {
      return { valid: false, error: 'El nombre comercial es obligatorio.' };
    }
  }
  const cuit = String(src.cuit_internal ?? '').trim();
  if (cuit && !ARG_CUIT_REGEX.test(cuit)) {
    return {
      valid: false,
      error: 'El CUIT debe respetar el formato argentino XX-XXXXXXXX-X (ej: 20-12345678-9).',
    };
  }
  return { valid: true };
}

export function normalizeStoreConfigPayload(raw) {
  const src = raw || {};
  const storeName = String(src.store_name ?? 'GAEVO POS').trim() || 'GAEVO POS';
  const widthRaw = Number(src.ticket_width_mm);
  const ticketWidth = widthRaw === 58 ? 58 : 80;
  const updatedAtRaw = typeof src.updated_at === 'string' && src.updated_at.trim()
    ? src.updated_at.trim()
    : new Date().toISOString();

  return {
    id: 'default',
    store_name: storeName,
    address: String(src.address ?? '').trim(),
    phone: String(src.phone ?? '').trim(),
    cuit_internal: String(src.cuit_internal ?? '').trim(),
    ticket_footer: String(
      src.ticket_footer ?? 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!'
    ).trim(),
    allow_negative_stock: Boolean(src.allow_negative_stock),
    ticket_width_mm: ticketWidth,
    updated_at: updatedAtRaw,
  };
}

