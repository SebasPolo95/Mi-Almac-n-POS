import { UserProfile, UserRole } from '../types';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { idbGetAll, idbPut } from '../db/indexedDb';
import { generateUUID } from '../utils/format';

const CURRENT_USER_KEY = 'mi_almacen_current_user';

export const ROLE_PERMISSIONS: Record<
  UserRole,
  {
    canSell: boolean;
    canEditPrices: boolean;
    canAdjustStock: boolean;
    canAuthorizeNegativeStock: boolean;
    canVoidSales: boolean;
    canManageCash: boolean;
    canViewReports: boolean;
    canManageSettings: boolean;
  }
> = {
  admin: {
    canSell: true,
    canEditPrices: true,
    canAdjustStock: true,
    canAuthorizeNegativeStock: true,
    canVoidSales: true,
    canManageCash: true,
    canViewReports: true,
    canManageSettings: true,
  },
  cajero: {
    canSell: true,
    canEditPrices: false,
    canAdjustStock: false,
    canAuthorizeNegativeStock: false,
    canVoidSales: false,
    canManageCash: true,
    canViewReports: false,
    canManageSettings: false,
  },
  repositor: {
    canSell: false,
    canEditPrices: false,
    canAdjustStock: true,
    canAuthorizeNegativeStock: false,
    canVoidSales: false,
    canManageCash: false,
    canViewReports: false,
    canManageSettings: false,
  },
};

export async function ensureInitialLocalUsers(): Promise<UserProfile[]> {
  const users = await idbGetAll<UserProfile>('users');
  if (users.length === 0) {
    const admin: UserProfile = {
      id: 'local-admin-1',
      full_name: 'Administrador Principal',
      email: 'admin@mialmacen.local',
      role: 'admin',
      active: true,
    };
    await idbPut('users', admin);
    return [admin];
  }
  return users;
}

export async function getCurrentUser(): Promise<UserProfile> {
  const users = await ensureInitialLocalUsers();
  const savedId = localStorage.getItem(CURRENT_USER_KEY);
  const found = users.find((u) => u.id === savedId && u.active);
  if (found) return found;
  localStorage.setItem(CURRENT_USER_KEY, users[0].id);
  return users[0];
}

export function switchLocalUser(userId: string): void {
  localStorage.setItem(CURRENT_USER_KEY, userId);
}

export async function createLocalEmployee(
  fullName: string,
  email: string,
  role: UserRole
): Promise<UserProfile> {
  const user: UserProfile = {
    id: generateUUID(),
    full_name: fullName.trim(),
    email: email.trim().toLowerCase(),
    role,
    active: true,
  };
  await idbPut('users', user);
  return user;
}

export async function signInWithSupabase(email: string, password: string): Promise<UserProfile> {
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

  const userProfile: UserProfile = {
    id: data.user.id,
    full_name: profile?.full_name || data.user.email || 'Usuario',
    email: data.user.email || email,
    role: (profile?.role as UserRole) || 'admin',
    active: profile?.active ?? true,
  };

  await idbPut('users', userProfile);
  localStorage.setItem(CURRENT_USER_KEY, userProfile.id);
  return userProfile;
}

export async function signOutSupabase(): Promise<void> {
  if (supabase) {
    await supabase.auth.signOut();
  }
}
