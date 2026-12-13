export type AdminPosRole = 'admin' | 'encargado' | 'cajero' | 'repositor' | 'auditor';

export const ADMIN_VALID_ROLES: AdminPosRole[] = ['admin', 'encargado', 'cajero', 'repositor', 'auditor'];

export interface RawUserRow {
  id: string;
  sucursal_id?: string | null;
  nombre_completo: string;
  email: string;
  password_hash?: string | null;
  pin_hash?: string | null;
  rol: string;
  failed_pin_attempts?: number | null;
  pin_locked_until?: string | Date | null;
  token_version?: number | null;
  es_favorito?: boolean | null;
  activo: boolean;
  creado_en?: string | Date | null;
  pin_actualizado_en?: string | Date | null;
  actualizado_en?: string | Date | null;
}

export interface SafeBackendUser {
  id: string;
  sucursal_id: string | null;
  nombre_completo: string;
  email: string;
  rol: AdminPosRole;
  has_pin: boolean;
  failed_pin_attempts: number;
  pin_locked_until: string | null;
  token_version: number;
  es_favorito: boolean;
  activo: boolean;
  creado_en: string | null;
  pin_actualizado_en: string | null;
  actualizado_en: string | null;
}

export function validatePinFormat(pin: unknown): { valid: boolean; clean: string; error?: string } {
  const clean = String(pin ?? '').trim();
  if (!/^\d{4,6}$/.test(clean)) {
    return {
      valid: false,
      clean,
      error: 'El PIN debe contener entre 4 y 6 dígitos numéricos.',
    };
  }
  return { valid: true, clean };
}

export function validatePasswordStrength(password: unknown): { valid: boolean; error?: string } {
  const raw = String(password ?? '');
  if (raw.length < 8) {
    return {
      valid: false,
      error: 'La contraseña debe tener al menos 8 caracteres.',
    };
  }
  return { valid: true };
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const s = String(value).trim();
  return s || null;
}

export function sanitizeUserRow(row: RawUserRow): SafeBackendUser {
  const role: AdminPosRole = ADMIN_VALID_ROLES.includes(row.rol as AdminPosRole)
    ? (row.rol as AdminPosRole)
    : 'cajero';
  return {
    id: row.id,
    sucursal_id: row.sucursal_id ?? null,
    nombre_completo: row.nombre_completo,
    email: row.email,
    rol: role,
    has_pin: Boolean(row.pin_hash),
    failed_pin_attempts: Number(row.failed_pin_attempts || 0),
    pin_locked_until: toIsoOrNull(row.pin_locked_until),
    token_version: Number(row.token_version || 1),
    es_favorito: Boolean(row.es_favorito),
    activo: Boolean(row.activo),
    creado_en: toIsoOrNull(row.creado_en),
    pin_actualizado_en: toIsoOrNull(row.pin_actualizado_en),
    actualizado_en: toIsoOrNull(row.actualizado_en),
  };
}

export function canModifyUserTarget(params: {
  actorId: string;
  targetId: string;
  targetCurrentRole: string;
  targetCurrentActive: boolean;
  nextRole: string;
  nextActive: boolean;
  activeAdminCount: number;
}): { allowed: boolean; error?: string } {
  if (params.actorId === params.targetId && !params.nextActive) {
    return {
      allowed: false,
      error: 'No podés desactivar tu propia cuenta mientras estás conectado.',
    };
  }

  const isTargetCurrentlyActiveAdmin =
    params.targetCurrentRole === 'admin' && params.targetCurrentActive;
  const willRemainActiveAdmin = params.nextRole === 'admin' && params.nextActive;

  if (isTargetCurrentlyActiveAdmin && !willRemainActiveAdmin && params.activeAdminCount <= 1) {
    return {
      allowed: false,
      error: 'Debe quedar al menos un administrador activo en el sistema.',
    };
  }

  return { allowed: true };
}

export interface NormalizedStoreConfig {
  id: 'default';
  store_name: string;
  address: string;
  phone: string;
  cuit_internal: string;
  ticket_footer: string;
  allow_negative_stock: boolean;
  ticket_width_mm: 58 | 80;
  updated_at: string;
}

export const ARG_CUIT_REGEX = /^\d{2}-\d{8}-\d$/;

export function validateStoreConfigInput(raw: Record<string, unknown> | null | undefined): {
  valid: boolean;
  error?: string;
} {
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

export function normalizeStoreConfigPayload(raw: Record<string, unknown> | null | undefined): NormalizedStoreConfig {
  const src = raw || {};
  const storeName = String(src.store_name ?? 'NEXORA POS').trim() || 'NEXORA POS';
  const widthRaw = Number(src.ticket_width_mm);
  const ticketWidth: 58 | 80 = widthRaw === 58 ? 58 : 80;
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

export function sanitizeCajaPatch(raw: Record<string, unknown> | null | undefined): {
  valid: boolean;
  error?: string;
  nombre?: string;
  activa?: boolean;
  notas?: string;
} {
  const src = raw || {};
  const out: { nombre?: string; activa?: boolean; notas?: string } = {};

  if (src.nombre !== undefined) {
    const cleanName = String(src.nombre).trim();
    if (!cleanName) {
      return { valid: false, error: 'El nombre de la caja/terminal no puede estar vacío.' };
    }
    out.nombre = cleanName.slice(0, 80);
  }

  if (src.activa !== undefined) {
    if (typeof src.activa !== 'boolean') {
      return { valid: false, error: 'El estado activa debe ser booleano.' };
    }
    out.activa = src.activa;
  }

  if (src.notas !== undefined) {
    out.notas = String(src.notas ?? '').trim().slice(0, 300);
  }

  if (out.nombre === undefined && out.activa === undefined && out.notas === undefined) {
    return { valid: false, error: 'No se enviaron campos válidos para actualizar la caja.' };
  }

  return { valid: true, ...out };
}
