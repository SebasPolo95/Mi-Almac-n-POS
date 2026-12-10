import { UserRole } from '../types';

export interface RolePermissions {
  canSell: boolean;
  canEditPrices: boolean;
  canViewCosts: boolean;
  canAdjustStock: boolean;
  canAuthorizeNegativeStock: boolean;
  canVoidSales: boolean;
  canManageCash: boolean;
  canViewReports: boolean;
  canViewAudit: boolean;
  canManageSettings: boolean;
  canManageBackups: boolean;
  canManageSuppliers: boolean;
  canManagePurchases: boolean;
  canManageCustomers: boolean;
  canEditCreditLimit: boolean;
  canCollectCustomerDebt: boolean;
}

export const NO_PERMISSIONS: RolePermissions = {
  canSell: false,
  canEditPrices: false,
  canViewCosts: false,
  canAdjustStock: false,
  canAuthorizeNegativeStock: false,
  canVoidSales: false,
  canManageCash: false,
  canViewReports: false,
  canViewAudit: false,
  canManageSettings: false,
  canManageBackups: false,
  canManageSuppliers: false,
  canManagePurchases: false,
  canManageCustomers: false,
  canEditCreditLimit: false,
  canCollectCustomerDebt: false,
};

export const ROLE_PERMISSIONS: Record<UserRole, RolePermissions> = {
  admin: {
    canSell: true,
    canEditPrices: true,
    canViewCosts: true,
    canAdjustStock: true,
    canAuthorizeNegativeStock: true,
    canVoidSales: true,
    canManageCash: true,
    canViewReports: true,
    canViewAudit: true,
    canManageSettings: true,
    canManageBackups: true,
    canManageSuppliers: true,
    canManagePurchases: true,
    canManageCustomers: true,
    canEditCreditLimit: true,
    canCollectCustomerDebt: true,
  },
  encargado: {
    canSell: true,
    canEditPrices: true,
    canViewCosts: true,
    canAdjustStock: true,
    canAuthorizeNegativeStock: false,
    canVoidSales: true,
    canManageCash: true,
    canViewReports: true,
    canViewAudit: true,
    canManageSettings: false,
    canManageBackups: false,
    canManageSuppliers: true,
    canManagePurchases: true,
    canManageCustomers: true,
    canEditCreditLimit: true,
    canCollectCustomerDebt: true,
  },
  cajero: {
    canSell: true,
    canEditPrices: false,
    canViewCosts: false,
    canAdjustStock: false,
    canAuthorizeNegativeStock: false,
    canVoidSales: false,
    canManageCash: true,
    canViewReports: false,
    canViewAudit: false,
    canManageSettings: false,
    canManageBackups: false,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: true,
  },
  repositor: {
    canSell: false,
    canEditPrices: false,
    canViewCosts: false,
    canAdjustStock: true,
    canAuthorizeNegativeStock: false,
    canVoidSales: false,
    canManageCash: false,
    canViewReports: false,
    canViewAudit: false,
    canManageSettings: false,
    canManageBackups: false,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: false,
  },
  auditor: {
    canSell: false,
    canEditPrices: false,
    canViewCosts: true,
    canAdjustStock: false,
    canAuthorizeNegativeStock: false,
    canVoidSales: false,
    canManageCash: false,
    canViewReports: true,
    canViewAudit: true,
    canManageSettings: false,
    canManageBackups: true,
    canManageSuppliers: false,
    canManagePurchases: false,
    canManageCustomers: false,
    canEditCreditLimit: false,
    canCollectCustomerDebt: false,
  },
};

export function isValidUserRole(role: unknown): role is UserRole {
  return (
    role === 'admin' ||
    role === 'encargado' ||
    role === 'cajero' ||
    role === 'repositor' ||
    role === 'auditor'
  );
}

/**
 * Devuelve los permisos explícitos del rol.
 * Si el rol es desconocido o nulo, deniega todos los permisos por seguridad.
 */
export function getPermissionsForRole(role?: string | null): RolePermissions {
  if (!role || !isValidUserRole(role)) {
    return NO_PERMISSIONS;
  }
  return ROLE_PERMISSIONS[role];
}
