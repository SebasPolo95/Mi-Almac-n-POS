import { PAYMENT_METHOD_LABELS, Sale, StoreSettings } from '../types';
import { formatARS, formatDateTimeAR } from './format';

export const ARG_CUIT_REGEX = /^\d{2}-\d{8}-\d$/;

export interface StoreSettingsValidationErrors {
  store_name?: string;
  cuit_internal?: string;
}

export interface StoreSettingsValidationResult {
  valid: boolean;
  errors: StoreSettingsValidationErrors;
  normalized: {
    store_name: string;
    phone: string;
    cuit_internal: string;
  };
}

/**
 * Valida el formato argentino de CUIT: XX-XXXXXXXX-X.
 * Si está vacío, se considera válido por ser un campo opcional.
 */
export function isValidArgentineCuitFormat(raw: string | null | undefined): boolean {
  const clean = String(raw ?? '').trim();
  if (!clean) return true;
  return ARG_CUIT_REGEX.test(clean);
}

/**
 * Formatea automáticamente 11 dígitos continuos a XX-XXXXXXXX-X mientras el usuario escribe,
 * preservando guiones si ya fueron ingresados.
 */
export function formatCuitInput(raw: string): string {
  const trimmed = raw.replace(/[^\d-]/g, '');
  const digits = trimmed.replace(/-/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 10) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10, 11)}`;
}

/**
 * Valida los campos obligatorios y opcionales de "Datos del comercio".
 */
export function validateStoreSettingsInput(input: {
  store_name?: string | null;
  phone?: string | null;
  cuit_internal?: string | null;
}): StoreSettingsValidationResult {
  const storeName = String(input.store_name ?? '').trim();
  const phone = String(input.phone ?? '').trim();
  const cuitInternal = String(input.cuit_internal ?? '').trim();

  const errors: StoreSettingsValidationErrors = {};

  if (!storeName) {
    errors.store_name = 'El nombre comercial es obligatorio.';
  }

  if (cuitInternal && !ARG_CUIT_REGEX.test(cuitInternal)) {
    errors.cuit_internal = 'El CUIT debe respetar el formato argentino XX-XXXXXXXX-X (ej: 20-12345678-9).';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized: {
      store_name: storeName,
      phone,
      cuit_internal: cuitInternal,
    },
  };
}

export interface TicketHeaderData {
  storeName: string;
  address: string;
  phone: string;
  cuit: string;
  legend: string;
}

/**
 * Construye los datos normalizados del encabezado de ticket (térmico y digital),
 * omitiendo campos opcionales vacíos para no imprimir etiquetas ni espacios innecesarios.
 */
export function buildTicketHeaderData(settings?: Partial<StoreSettings> | null): TicketHeaderData {
  const storeName = String(settings?.store_name ?? '').trim() || 'MI ALMACÉN';
  const address = String(settings?.address ?? '').trim();
  const phone = String(settings?.phone ?? '').trim();
  const cuit = String(settings?.cuit_internal ?? '').trim();

  return {
    storeName,
    address,
    phone,
    cuit,
    legend: 'COMPROBANTE INTERNO NO FISCAL',
  };
}

/**
 * Genera el texto del comprobante digital (WhatsApp / portapapeles)
 * incluyendo nombre comercial, teléfono y CUIT solo cuando están configurados.
 */
export function buildDigitalTicketText(sale: Sale, settings?: Partial<StoreSettings> | null): string {
  const header = buildTicketHeaderData(settings);
  const footer =
    String(settings?.ticket_footer ?? '').trim() ||
    'Comprobante interno no válido como factura fiscal.';

  const lines = [
    `*${header.storeName}*`,
    header.address || '',
    header.phone ? `Tel: ${header.phone}` : '',
    header.cuit ? `CUIT: ${header.cuit}` : '',
    header.legend,
    `Comprobante Interno N°: ${sale.receipt_number}`,
    `Fecha: ${formatDateTimeAR(sale.created_at)}`,
    sale.customer_name ? `Cliente: ${sale.customer_name}` : '',
    '--------------------------------',
    ...sale.items.map(
      (it) => `${it.quantity} x ${it.product_name} (${formatARS(it.unit_price)}) = ${formatARS(it.subtotal)}`
    ),
    '--------------------------------',
    sale.discount_total > 0 ? `Subtotal: ${formatARS(sale.subtotal)}` : '',
    sale.discount_total > 0 ? `Descuento: -${formatARS(sale.discount_total)}` : '',
    `TOTAL: ${formatARS(sale.total)}`,
    ...sale.payments.map((p) => `${PAYMENT_METHOD_LABELS[p.method]}: ${formatARS(p.amount)}`),
    sale.change_given > 0 ? `Vuelto: ${formatARS(sale.change_given)}` : '',
    footer,
  ].filter(Boolean);

  return lines.join('\n');
}
