import { SafeUserProfile, UserProfile, UserRole } from '../types';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { idbGet, idbGetAll, idbPut } from '../db/indexedDb';
import { addAuditLog } from '../db/repository';
import { generateUUID } from '../utils/format';
import { getPermissionsForRole, isValidUserRole, ROLE_PERMISSIONS } from './authPermissions';

export { getPermissionsForRole, isValidUserRole, ROLE_PERMISSIONS };

const CURRENT_USER_KEY = 'mi_almacen_current_user';
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 5;

type LegacyUserRecord = UserProfile & { pin?: string };

export interface LocalActorContext {
  id?: string;
  role?: UserRole | string;
  full_name?: string;
}

export function validateLocalPinFormat(pin: unknown): {
  valid: boolean;
  clean: string;
  error?: string;
} {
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

export function canModifyLocalUserTarget(params: {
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

  throw new Error('WebCrypto no está disponible en este entorno para proteger el PIN.');
}

export async function verifyPinWebCrypto(plainPin: string, storedHash: string, saltHex: string): Promise<boolean> {
  if (!storedHash || !saltHex) return false;
  const { hash } = await hashPinWebCrypto(plainPin, saltHex);
  return timingSafeEqualHex(hash, storedHash);
}

let localPinWriteQueue: Promise<void> = Promise.resolve();

function serializeLocalPinWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = localPinWriteQueue.then(task, task);
  localPinWriteQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function assertUniqueLocalPin(plainPin: string, excludeUserId?: string): Promise<void> {
  const cleanPin = plainPin.trim();
  if (!cleanPin) return;
  const allUsers = await idbGetAll<LegacyUserRecord>('users');
  for (const user of allUsers) {
    if (excludeUserId && user.id === excludeUserId) continue;
    if (typeof user.pin === 'string' && user.pin.trim() === cleanPin) {
      throw new Error('Ese PIN ya está asignado a otro operador.');
    }
    if (user.pin_hash && user.pin_salt) {
      const matches = await verifyPinWebCrypto(cleanPin, user.pin_hash, user.pin_salt);
      if (matches) {
        throw new Error('Ese PIN ya está asignado a otro operador.');
      }
    }
  }
}

export function sanitizeUserProfile(u: LegacyUserRecord): SafeUserProfile {
  return {
    id: u.id,
    full_name: u.full_name,
    avatar_url: u.avatar_url,
    email: u.email,
    role: isValidUserRole(u.role) ? u.role : 'cajero',
    has_pin: Boolean(u.pin_hash || u.has_pin),
    failed_pin_attempts: u.failed_pin_attempts || 0,
    pin_locked_until: u.pin_locked_until || null,
    active: u.active,
  };
}

async function resolveActor(explicitActor?: LocalActorContext): Promise<{
  id: string;
  role: UserRole;
  full_name: string;
}> {
  if (explicitActor?.id) {
    const dbActor = await idbGet<LegacyUserRecord>('users', explicitActor.id);
    if (dbActor) {
      if (!dbActor.active) {
        throw new Error('El operador actual está inactivo.');
      }
      return {
        id: dbActor.id,
        role: isValidUserRole(dbActor.role) ? dbActor.role : 'cajero',
        full_name: dbActor.full_name || explicitActor.full_name || 'Operador',
      };
    }
    return {
      id: explicitActor.id,
      role: isValidUserRole(explicitActor.role) ? explicitActor.role : 'cajero',
      full_name: explicitActor.full_name || 'Operador',
    };
  }

  const current = await getCurrentUser();
  return {
    id: current.id,
    role: current.role,
    full_name: current.full_name,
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
  const savedId = typeof localStorage !== 'undefined' ? localStorage.getItem(CURRENT_USER_KEY) : null;
  const found = users.find((u) => u.id === savedId && u.active);
  if (found) return found;
  const firstActive = users.find((u) => u.active) || users[0];
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(CURRENT_USER_KEY, firstActive.id);
  }
  return firstActive;
}

export async function switchLocalUser(
  userId: string,
  options?: { pin?: string; actor?: LocalActorContext }
): Promise<SafeUserProfile> {
  const target = await idbGet<LegacyUserRecord>('users', userId);
  if (!target || !target.active) {
    throw new Error('Operador no encontrado o inactivo.');
  }

  const targetHasPin = Boolean(target.pin_hash || target.has_pin);
  if (targetHasPin) {
    if (!options?.pin || !String(options.pin).trim()) {
      throw new Error('Debés ingresar el PIN del operador para cambiar de turno.');
    }
    const verified = await verifyLocalUserPin(target.id, options.pin);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CURRENT_USER_KEY, verified.id);
    }
    return verified;
  }

  if (target.role === 'admin' || target.role === 'encargado') {
    const actor = await resolveActor(options?.actor);
    if (actor.id !== target.id && actor.role !== 'admin') {
      throw new Error(
        'No podés ingresar a una cuenta administrativa sin PIN configurado. Solicitá al administrador que configure su PIN.'
      );
    }
  }

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(CURRENT_USER_KEY, target.id);
  }
  return sanitizeUserProfile(target);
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
    const previousAttempts =
      user.pin_locked_until && new Date(user.pin_locked_until).getTime() <= Date.now()
        ? 0
        : user.failed_pin_attempts || 0;
    const attempts = previousAttempts + 1;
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
      await addAuditLog(
        'OPERADOR_PIN_BLOQUEADO',
        'user',
        user.id,
        { email: user.email, role: user.role, failed_attempts: attempts },
        user.full_name
      ).catch(() => {});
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

/**
 * Transición asistida para configurar el primer PIN del Administrador Principal
 * en instalaciones donde aún no tenía PIN configurado.
 * No permite reemplazar un PIN ya existente.
 */
export async function setupInitialAdminPin(
  adminUserId: string,
  newPin: string,
  actor?: LocalActorContext
): Promise<SafeUserProfile> {
  return serializeLocalPinWrite(async () => {
    const actorUser = await resolveActor(actor);
    if (actorUser.role !== 'admin' || actorUser.id !== adminUserId) {
      throw new Error('Solo el Administrador Principal activo puede completar la configuración inicial de su PIN.');
    }

    const target = await idbGet<LegacyUserRecord>('users', adminUserId);
    if (!target || !target.active || target.role !== 'admin') {
      throw new Error('Administrador no encontrado o inactivo.');
    }

    if (target.pin_hash || target.has_pin) {
      throw new Error('Esta cuenta ya tiene un PIN configurado. Usá el cambio de PIN verificando el PIN actual.');
    }

    const pinCheck = validateLocalPinFormat(newPin);
    if (!pinCheck.valid) {
      throw new Error(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.');
    }

    await assertUniqueLocalPin(pinCheck.clean, adminUserId);

    const derived = await hashPinWebCrypto(pinCheck.clean);
  const updated: UserProfile = {
    ...target,
    has_pin: true,
    pin_hash: derived.hash,
    pin_salt: derived.salt,
    failed_pin_attempts: 0,
    pin_locked_until: null,
  };
  await idbPut('users', updated);

    await addAuditLog(
      'ADMIN_PIN_INICIAL_CONFIGURADO',
      'user',
      updated.id,
      { email: updated.email, role: updated.role },
      actorUser.full_name
    ).catch(() => {});

    return sanitizeUserProfile(updated);
  });
}

export async function createLocalEmployee(
  fullName: string,
  email: string,
  role: UserRole,
  plainPin = '',
  actor?: LocalActorContext
): Promise<SafeUserProfile> {
  return serializeLocalPinWrite(async () => {
    const actorUser = await resolveActor(actor);
    const actorPerms = getPermissionsForRole(actorUser.role);
    if (!actorPerms.canManageSettings) {
      throw new Error('No tenés permisos para crear operadores.');
    }

    const cleanName = fullName.trim();
    if (!cleanName) {
      throw new Error('El nombre completo del operador es obligatorio.');
    }

    const cleanPin = plainPin.trim();
    let pin_hash: string | undefined;
    let pin_salt: string | undefined;
    if (cleanPin.length > 0) {
      const pinCheck = validateLocalPinFormat(cleanPin);
      if (!pinCheck.valid) {
        throw new Error(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.');
      }
      await assertUniqueLocalPin(pinCheck.clean);
      const derived = await hashPinWebCrypto(pinCheck.clean);
      pin_hash = derived.hash;
      pin_salt = derived.salt;
    }

  const safeRole: UserRole = isValidUserRole(role) ? role : 'cajero';
  const user: UserProfile = {
    id: generateUUID(),
    full_name: cleanName,
    email: email.trim().toLowerCase(),
    role: safeRole,
    has_pin: Boolean(pin_hash),
    pin_hash,
    pin_salt,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    active: true,
  };
  await idbPut('users', user);

    await addAuditLog(
      'OPERADOR_CREADO',
      'user',
      user.id,
      { email: user.email, role: user.role, has_pin: user.has_pin },
      actorUser.full_name
    ).catch(() => {});

    return sanitizeUserProfile(user);
  });
}

export async function updateLocalUser(
  updated: SafeUserProfile,
  options?: {
    newPin?: string;
    clearPin?: boolean;
    currentPin?: string;
    unlockPin?: boolean;
    actor?: LocalActorContext;
  }
): Promise<SafeUserProfile> {
  return serializeLocalPinWrite(async () => {
    const actorUser = await resolveActor(options?.actor);
  const actorPerms = getPermissionsForRole(actorUser.role);
  const canManage = actorPerms.canManageSettings;

  const existing = await idbGet<LegacyUserRecord>('users', updated.id);
  if (!existing) {
    throw new Error('Operador no encontrado.');
  }

  const isSelf = actorUser.id === existing.id;
  if (!canManage && !isSelf) {
    throw new Error('No tenés permisos para modificar a otro operador.');
  }

  const nextRole: UserRole = isValidUserRole(updated.role) ? updated.role : existing.role;
  const nextActive: boolean = Boolean(updated.active);

  if (!canManage && nextRole !== existing.role) {
    throw new Error('No tenés permisos para modificar roles.');
  }
  if (!canManage && nextActive !== existing.active) {
    throw new Error('No tenés permisos para cambiar el estado activo del operador.');
  }
  if (options?.unlockPin && !canManage) {
    throw new Error('Solo un administrador puede desbloquear operadores.');
  }

  const allUsers = await idbGetAll<LegacyUserRecord>('users');
  const activeAdminCount = allUsers.filter((u) => u.role === 'admin' && u.active).length;
  const guard = canModifyLocalUserTarget({
    actorId: actorUser.id,
    targetId: existing.id,
    targetCurrentRole: existing.role,
    targetCurrentActive: existing.active,
    nextRole,
    nextActive,
    activeAdminCount,
  });
  if (!guard.allowed) {
    throw new Error(guard.error || 'Operación no permitida sobre el administrador activo.');
  }

  let pin_hash = existing.pin_hash;
  let pin_salt = existing.pin_salt;
  let has_pin = Boolean(pin_hash);

  const cleanNewPin = (options?.newPin || '').trim();
  const isPinModification = Boolean(options?.clearPin) || cleanNewPin.length > 0;

  if (isPinModification) {
    if (isSelf && existing.pin_hash && existing.pin_salt) {
      if (existing.pin_locked_until && new Date(existing.pin_locked_until).getTime() > Date.now()) {
        throw new Error('Operador bloqueado temporalmente por intentos fallidos. Solicitá desbloqueo al administrador.');
      }
      const cleanCurrentPin = (options?.currentPin || '').trim();
      if (!cleanCurrentPin) {
        throw new Error('Debés ingresar tu PIN actual para modificar o quitar tu PIN.');
      }
      const validCurrent = await verifyPinWebCrypto(cleanCurrentPin, existing.pin_hash, existing.pin_salt);
      if (!validCurrent) {
        throw new Error('El PIN actual ingresado es incorrecto.');
      }
    }

    if (options?.clearPin) {
      if ((nextRole === 'admin' || nextRole === 'encargado') && existing.pin_hash) {
        throw new Error(
          'Las cuentas administrativas con PIN configurado no pueden quedar sin PIN; asigná un PIN nuevo en su lugar.'
        );
      }
      pin_hash = undefined;
      pin_salt = undefined;
      has_pin = false;
    } else if (cleanNewPin.length > 0) {
      const pinCheck = validateLocalPinFormat(cleanNewPin);
      if (!pinCheck.valid) {
        throw new Error(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.');
      }
      await assertUniqueLocalPin(pinCheck.clean, existing.id);
      const derived = await hashPinWebCrypto(pinCheck.clean);
      pin_hash = derived.hash;
      pin_salt = derived.salt;
      has_pin = true;
    }
  }

  const shouldResetLock = Boolean(canManage && (options?.unlockPin || (!isSelf && isPinModification)));
  const wasLocked = Boolean(
    existing.pin_locked_until && new Date(existing.pin_locked_until).getTime() > Date.now()
  );

  const clean: UserProfile = {
    id: existing.id,
    full_name: updated.full_name.trim() || existing.full_name || 'Usuario',
    avatar_url: updated.avatar_url,
    email: updated.email.trim().toLowerCase() || existing.email,
    role: nextRole,
    active: nextActive,
    has_pin,
    pin_hash,
    pin_salt,
    failed_pin_attempts: shouldResetLock ? 0 : existing.failed_pin_attempts || 0,
    pin_locked_until: shouldResetLock ? null : existing.pin_locked_until || null,
  };
  await idbPut('users', clean);

  if (nextRole !== existing.role) {
    await addAuditLog(
      'OPERADOR_ROL_ACTUALIZADO',
      'user',
      clean.id,
      { email: clean.email, previous_role: existing.role, new_role: nextRole },
      actorUser.full_name
    ).catch(() => {});
  }
  if (nextActive !== existing.active) {
    await addAuditLog(
      'OPERADOR_ESTADO_ACTUALIZADO',
      'user',
      clean.id,
      { email: clean.email, active: nextActive },
      actorUser.full_name
    ).catch(() => {});
  }
  if (options?.clearPin) {
    await addAuditLog(
      'OPERADOR_PIN_ELIMINADO',
      'user',
      clean.id,
      { email: clean.email, self_service: isSelf },
      actorUser.full_name
    ).catch(() => {});
  } else if (cleanNewPin.length > 0) {
    await addAuditLog(
      'OPERADOR_PIN_ACTUALIZADO',
      'user',
      clean.id,
      { email: clean.email, self_service: isSelf },
      actorUser.full_name
    ).catch(() => {});
  }
    if (options?.unlockPin && canManage && (wasLocked || (existing.failed_pin_attempts || 0) > 0)) {
      await addAuditLog(
        'OPERADOR_DESBLOQUEADO',
        'user',
        clean.id,
        { email: clean.email },
        actorUser.full_name
      ).catch(() => {});
    }

    return sanitizeUserProfile(clean);
  });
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
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(CURRENT_USER_KEY, userProfile.id);
  }
  return sanitizeUserProfile(userProfile);
}

export async function signOutSupabase(): Promise<void> {
  if (supabase) {
    await supabase.auth.signOut();
  }
}
