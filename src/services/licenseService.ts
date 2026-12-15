export interface LicenseRecord {
  nombre: string;
  activo: boolean;
  plan: 'standard' | 'ai';
  vence: string; // YYYY-MM-DD
}

export interface LicenseState {
  code: string;
  record: LicenseRecord;
  lastChecked: string;
}

// Reemplaza esta URL por la URL "Raw" de tu GitHub Gist cuando lo crees
export const LICENSE_REMOTE_URL = import.meta.env.VITE_LICENSE_URL || '';

// Códigos integrados para probar sin internet o antes de crear tu Gist
const BUILTIN_LICENSES: Record<string, LicenseRecord> = {
  'DEMO-AI': { nombre: 'Almacén Demo AI', activo: true, plan: 'ai', vence: '2027-12-31' },
  'DEMO-STD': { nombre: 'Almacén Demo Estándar', activo: true, plan: 'standard', vence: '2027-12-31' },
  'DEMO-VENCIDO': { nombre: 'Comercio Suspendido Demo', activo: false, plan: 'standard', vence: '2026-01-01' },
};

const STORAGE_KEY = 'gaevo_license_state';

export function getSavedLicense(): LicenseState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLicense(state: LicenseState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  localStorage.setItem('gaevo_edition', state.record.plan === 'ai' ? 'ai' : 'standard');
}

export function isLicenseExpiredOrBlocked(record: LicenseRecord): boolean {
  if (!record.activo) return true;
  const hoy = new Date().toISOString().slice(0, 10);
  return hoy > record.vence;
}

export async function verifyLicenseCode(rawCode: string): Promise<{ ok: boolean; error?: string; state?: LicenseState }> {
  const code = rawCode.trim().toUpperCase();
  if (!code) return { ok: false, error: 'Ingresá un código de licencia.' };

  let table: Record<string, LicenseRecord> = { ...BUILTIN_LICENSES };

  if (LICENSE_REMOTE_URL) {
    try {
      const res = await fetch(`${LICENSE_REMOTE_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const remoteJson = await res.json();
        table = { ...table, ...remoteJson };
      }
    } catch {
      // Si no hay internet, intenta validar contra caché local si coincide el código
      const cached = getSavedLicense();
      if (cached && cached.code === code) {
        return { ok: true, state: cached };
      }
      return { ok: false, error: 'Sin conexión a internet para validar el código.' };
    }
  }

  const record = table[code];
  if (!record) {
    return { ok: false, error: 'Código de licencia no encontrado.' };
  }

  const state: LicenseState = {
    code,
    record,
    lastChecked: new Date().toISOString(),
  };
  saveLicense(state);
  return { ok: true, state };
}

export async function refreshSavedLicense(): Promise<LicenseState | null> {
  const saved = getSavedLicense();
  if (!saved) return null;
  const res = await verifyLicenseCode(saved.code);
  return res.ok && res.state ? res.state : saved;
}
