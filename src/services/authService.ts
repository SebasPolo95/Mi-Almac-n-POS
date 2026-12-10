import { SafeUserProfile, UserProfile, UserRole } from '../types';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { idbGet, idbGetAll, idbPut } from '../db/indexedDb';
import { generateUUID } from '../utils/format';
import { getPermissionsForRole, isValidUserRole, ROLE_PERMISSIONS } from './authPermissions';

export { getPermissionsForRole, isValidUserRole, ROLE_PERMISSIONS };

const CURRENT_USER_KEY = 'mi_almacen_current_user';
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 5;

type LegacyUserRecord = UserProfile & { pin?: string };

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function generateSaltHex(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return toHex(bytes);
}

/**
 * Deriva un hash seguro con PBKDF2-SHA256 (100.000 iteraciones) usando WebCrypto.
 * Nunca almacena PINs en texto plano.
 */
export async function hashPinWebCrypto(plainPin: string, saltHex?: string): Promise<{ hash: string; salt: string }> {
  const clean = plainPin.trim();
  const salt = saltHex || generateSaltHex();

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(clean),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: fromHex(salt) as BufferSource,
        iterations: 100_000,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return { hash: toHex(new Uint8Array(derivedBits)), salt };
  }

  // Fallback determinístico únicamente si el entorno no expone crypto.subtle (contexto no seguro)
  throw new Error('WebCrypto no está disponible en este entorno para proteger el PIN.');
}

export async function verifyPinWebCrypto(plainPin: string, storedHash: string, saltHex: string): Promise<boolean> {
  if (!storedHash || !saltHex) return false;
  const { hash } = await hashPinWebCrypto(plainPin, saltHex);
  return timingSafeEqualHex(hash, storedHash);
}

export function sanitizeUserProfile(u: LegacyUserRecord): SafeUserProfile {
  return {
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    role: isValidUserRole(u.role) ? u.role : 'cajero',
    has_pin: Boolean(u.pin_hash || u.has_pin),
    failed_pin_attempts: u.failed_pin_attempts || 0,
    pin_locked_until: u.pin_locked_until || null,
    active: u.active,
  };
}

/**
 * Migra de forma segura cualquier cuenta local que tuviera un PIN en texto plano
 * a pin_hash + pin_salt sin perder usuarios ni permisos.
 */
async function migrateLegacyPins(users: LegacyUserRecord[]): Promise<LegacyUserRecord[]> {
  const migrated: LegacyUserRecord[] = [];
  for (const raw of users) {
    if (typeof raw.pin === 'string') {
      const cleanPin = raw.pin.trim();
      const copy: LegacyUserRecord = { ...raw };
      delete copy.pin;
      if (cleanPin.length > 0 && !copy.pin_hash) {
        const { hash, salt } = await hashPinWebCrypto(cleanPin);
        copy.pin_hash = hash;
        copy.pin_salt = salt;
        copy.has_pin = true;
      } else {
        copy.has_pin = Boolean(copy.pin_hash);
      }
      await idbPut('users', copy);
      migrated.push(copy);
    } else {
      migrated.push(raw);
    }
  }
  return migrated;
}

export async function ensureInitialLocalUsers(): Promise<SafeUserProfile[]> {
  const rawUsers = await idbGetAll<LegacyUserRecord>('users');
  if (rawUsers.length === 0) {
    const admin: UserProfile = {
      id: 'local-admin-1',
      full_name: 'Administrador Principal',
      email: 'admin@mialmacen.local',
      role: 'admin',
      has_pin: false,
      failed_pin_attempts: 0,
      pin_locked_until: null,
      active: true,
    };
    await idbPut('users', admin);
    return [sanitizeUserProfile(admin)];
  }
  const migrated = await migrateLegacyPins(rawUsers);
  return migrated.map(sanitizeUserProfile);
}

export async function listSafeLocalUsers(): Promise<SafeUserProfile[]> {
  return ensureInitialLocalUsers();
}

export async function getCurrentUser(): Promise<SafeUserProfile> {
  const users = await ensureInitialLocalUsers();
  const savedId = localStorage.getItem(CURRENT_USER_KEY);
  const found = users.find((u) => u.id === savedId && u.active);
  if (found) return found;
  const firstActive = users.find((u) => u.active) || users[0];
  localStorage.setItem(CURRENT_USER_KEY, firstActive.id);
  return firstActive;
}

export function switchLocalUser(userId: string): void {
  localStorage.setItem(CURRENT_USER_KEY, userId);
}

export async function verifyLocalUserPin(userId: string, plainPin: string): Promise<SafeUserProfile> {
  const user = await idbGet<LegacyUserRecord>('users', userId);
  if (!user || !user.active) {
    throw new Error('Operador no encontrado o inactivo.');
  }

  if (user.pin_locked_until) {
    const lockUntil = new Date(user.pin_locked_until).getTime();
    if (Number.isFinite(lockUntil) && lockUntil > Date.now()) {
      const secs = Math.ceil((lockUntil - Date.now()) / 1000);
      const mins = Math.ceil(secs / 60);
      throw new Error(`Operador bloqueado temporalmente por intentos fallidos. Esperá ${mins} min.`);
    }
  }

  if (!user.pin_hash || !user.pin_salt) {
    throw new Error('Este operador no tiene PIN configurado.');
  }

  const ok = await verifyPinWebCrypto(plainPin, user.pin_hash, user.pin_salt);
  if (!ok) {
    const attempts = (user.failed_pin_attempts || 0) + 1;
    const lockedUntil =
      attempts >= MAX_PIN_ATTEMPTS
        ? new Date(Date.now() + PIN_LOCK_MINUTES * 60 * 1000).toISOString()
        : null;
    await idbPut('users', {
      ...user,
      failed_pin_attempts: attempts,
      pin_locked_until: lockedUntil,
    });
    if (lockedUntil) {
      throw new Error(`Demasiados intentos fallidos. Bloqueado por ${PIN_LOCK_MINUTES} minutos.`);
    }
    throw new Error(`PIN incorrecto. Te quedan ${MAX_PIN_ATTEMPTS - attempts} intento(s).`);
  }

  const resetUser: UserProfile = {
    ...user,
    failed_pin_attempts: 0,
    pin_locked_until: null,
  };
  await idbPut('users', resetUser);
  return sanitizeUserProfile(resetUser);
}

export async function createLocalEmployee(
  fullName: string,
  email: string,
  role: UserRole,
  plainPin = ''
): Promise<SafeUserProfile> {
  const cleanPin = plainPin.trim();
  let pin_hash: string | undefined;
  let pin_salt: string | undefined;
  if (cleanPin.length > 0) {
    if (cleanPin.length < 4) {
      throw new Error('El PIN debe tener al menos 4 dígitos.');
    }
    const derived = await hashPinWebCrypto(cleanPin);
    pin_hash = derived.hash;
    pin_salt = derived.salt;
  }

  const user: UserProfile = {
    id: generateUUID(),
    full_name: fullName.trim(),
    email: email.trim().toLowerCase(),
    role: isValidUserRole(role) ? role : 'cajero',
    has_pin: Boolean(pin_hash),
    pin_hash,
    pin_salt,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    active: true,
  };
  await idbPut('users', user);
  return sanitizeUserProfile(user);
}

export async function updateLocalUser(
  updated: SafeUserProfile,
  options?: { newPin?: string; clearPin?: boolean }
): Promise<SafeUserProfile> {
  const existing = await idbGet<LegacyUserRecord>('users', updated.id);
  let pin_hash = existing?.pin_hash;
  let pin_salt = existing?.pin_salt;
  let has_pin = Boolean(pin_hash);

  const cleanNewPin = (options?.newPin || '').trim();
  if (options?.clearPin) {
    pin_hash = undefined;
    pin_salt = undefined;
    has_pin = false;
  } else if (cleanNewPin.length > 0) {
    if (cleanNewPin.length < 4) {
      throw new Error('El PIN debe tener al menos 4 dígitos.');
    }
    const derived = await hashPinWebCrypto(cleanNewPin);
    pin_hash = derived.hash;
    pin_salt = derived.salt;
    has_pin = true;
  }

  const clean: UserProfile = {
    id: updated.id,
    full_name: updated.full_name.trim() || 'Usuario',
    email: updated.email.trim().toLowerCase(),
    role: isValidUserRole(updated.role) ? updated.role : 'cajero',
    active: updated.active,
    has_pin,
    pin_hash,
    pin_salt,
    failed_pin_attempts: 0,
    pin_locked_until: null,
  };
  await idbPut('users', clean);
  return sanitizeUserProfile(clean);
}

export async function signInWithSupabase(email: string, password: string): Promise<SafeUserProfile> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase no está configurado en las variables de entorno (.env).');
  }
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    throw new Error(error?.message || 'No se pudo iniciar sesión.');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .maybeSingle();

  const resolvedRole: UserRole = isValidUserRole(profile?.role) ? profile.role : 'cajero';

  const userProfile: UserProfile = {
    id: data.user.id,
    full_name: profile?.full_name || data.user.email || 'Usuario',
    email: data.user.email || email,
    role: resolvedRole,
    has_pin: false,
    active: profile?.active ?? true,
  };

  await idbPut('users', userProfile);
  localStorage.setItem(CURRENT_USER_KEY, userProfile.id);
  return sanitizeUserProfile(userProfile);
}

export async function signOutSupabase(): Promise<void> {
  if (supabase) {
    await supabase.auth.signOut();
  }
}
