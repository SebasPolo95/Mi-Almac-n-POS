import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppPage,
  AuditLog,
  CashMovement,
  CashSession,
  Customer,
  CustomerAccountMovement,
  InventoryMovement,
  Product,
  Purchase,
  SafeUserProfile,
  Sale,
  SaleReturn,
  StoreSettings,
  Supplier,
  SupplierAccountMovement,
  SyncQueueItem,
} from '../types';
import { idbGetAll } from '../db/indexedDb';
import { getStoreSettings } from '../db/repository';
import { getCurrentUser, getPermissionsForRole, ROLE_PERMISSIONS } from '../services/authService';
import { getBackendToken, isSelfHostedBackendConfigured, subscribePosRealtime } from '../services/posBackendClient';
import { getSyncMetaMap, pullCatalogIncremental, runSyncQueue, SyncRunResult } from '../sync/syncEngine';
import { computeCashSessionSummary } from '../utils/posCalculations';

interface ToastMessage {
  id: number;
  text: string;
  type: 'success' | 'error' | 'info';
}

interface AppContextValue {
  page: AppPage;
  setPage: (p: AppPage) => void;
  loading: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  realtimeConnected: boolean;
  syncMeta: Record<string, string>;
  lastSyncResult: SyncRunResult | null;
  currentUser: SafeUserProfile | null;
  permissions: typeof ROLE_PERMISSIONS['admin'];
  settings: StoreSettings | null;
  products: Product[];
  sales: Sale[];
  saleReturns: SaleReturn[];
  inventoryMovements: InventoryMovement[];
  cashSessions: CashSession[];
  cashMovements: CashMovement[];
  suppliers: Supplier[];
  purchases: Purchase[];
  supplierMovements: SupplierAccountMovement[];
  customers: Customer[];
  customerMovements: CustomerAccountMovement[];
  auditLogs: AuditLog[];
  syncQueue: SyncQueueItem[];
  openCashSession: CashSession | null;
  cashAvailableNow: number;
  refreshData: () => Promise<void>;
  triggerSync: (options?: { forceFullPull?: boolean }) => Promise<void>;
  notify: (text: string, type?: ToastMessage['type']) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [page, setPage] = useState<AppPage>('dashboard');
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [syncMeta, setSyncMeta] = useState<Record<string, string>>({});
  const [lastSyncResult, setLastSyncResult] = useState<SyncRunResult | null>(null);

  const [currentUser, setCurrentUser] = useState<SafeUserProfile | null>(null);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [saleReturns, setSaleReturns] = useState<SaleReturn[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<InventoryMovement[]>([]);
  const [cashSessions, setCashSessions] = useState<CashSession[]>([]);
  const [cashMovements, setCashMovements] = useState<CashMovement[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [supplierMovements, setSupplierMovements] = useState<SupplierAccountMovement[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerMovements, setCustomerMovements] = useState<CustomerAccountMovement[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const syncingRef = useRef(false);

  const notify = useCallback((text: string, type: ToastMessage['type'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, text, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const refreshData = useCallback(async () => {
    const [
      user,
      st,
      prods,
      sls,
      sReturns,
      invMovs,
      cSessions,
      cMovs,
      sups,
      purs,
      supMovs,
      custs,
      custMovs,
      logs,
      queue,
      meta,
    ] = await Promise.all([
      getCurrentUser(),
      getStoreSettings(),
      idbGetAll<Product>('products'),
      idbGetAll<Sale>('sales'),
      idbGetAll<SaleReturn>('sale_returns'),
      idbGetAll<InventoryMovement>('inventory_movements'),
      idbGetAll<CashSession>('cash_sessions'),
      idbGetAll<CashMovement>('cash_movements'),
      idbGetAll<Supplier>('suppliers'),
      idbGetAll<Purchase>('purchases'),
      idbGetAll<SupplierAccountMovement>('supplier_movements'),
      idbGetAll<Customer>('customers'),
      idbGetAll<CustomerAccountMovement>('customer_movements'),
      idbGetAll<AuditLog>('audit_logs'),
      idbGetAll<SyncQueueItem>('sync_queue'),
      getSyncMetaMap(),
    ]);

    setCurrentUser(user);
    setSettings(st);
    setProducts(prods.sort((a, b) => a.name.localeCompare(b.name)));
    setSales(sls.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setSaleReturns(sReturns.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setInventoryMovements(invMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setCashSessions(cSessions.sort((a, b) => b.opened_at.localeCompare(a.opened_at)));
    setCashMovements(cMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setSuppliers(sups.sort((a, b) => a.name.localeCompare(b.name)));
    setPurchases(purs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setSupplierMovements(supMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setCustomers(custs.sort((a, b) => a.name.localeCompare(b.name)));
    setCustomerMovements(custMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setAuditLogs(logs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setSyncQueue(queue);
    setSyncMeta(meta);
    setLoading(false);
  }, []);

  const triggerSync = useCallback(async (options?: { forceFullPull?: boolean }) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setIsSyncing(true);
    try {
      const res = await runSyncQueue(options);
      setLastSyncResult(res);
      await refreshData();
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [refreshData]);

  useEffect(() => {
    refreshData().then(() => {
      if (navigator.onLine) {
        triggerSync();
      }
    });
  }, [refreshData, triggerSync]);

  // Suscripción en tiempo real (WebSocket + LISTEN/NOTIFY) y respaldo por polling incremental
  useEffect(() => {
    let catalogDebounceTimer: number | null = null;
    let catalogPullInFlight = false;
    let catalogPullQueued = false;

    const runCoalescedCatalogPull = async () => {
      if (catalogPullInFlight) {
        catalogPullQueued = true;
        return;
      }
      catalogPullInFlight = true;
      try {
        await pullCatalogIncremental(false);
        await refreshData();
      } finally {
        catalogPullInFlight = false;
        if (catalogPullQueued) {
          catalogPullQueued = false;
          void runCoalescedCatalogPull();
        }
      }
    };

    const unsubscribe =
      isSelfHostedBackendConfigured && getBackendToken()
        ? subscribePosRealtime(
            (evt) => {
              const payload = evt as { evento?: string };
              if (payload?.evento === 'producto_actualizado') {
                if (catalogDebounceTimer !== null) {
                  window.clearTimeout(catalogDebounceTimer);
                }
                catalogDebounceTimer = window.setTimeout(() => {
                  catalogDebounceTimer = null;
                  void runCoalescedCatalogPull();
                }, 400);
              }
            },
            (connected) => setRealtimeConnected(connected),
            {
              onReconnect: () => {
                if (navigator.onLine) {
                  void triggerSync();
                }
              },
            }
          )
        : () => {};

    const timer = window.setInterval(() => {
      if (navigator.onLine) {
        triggerSync();
      }
    }, 45000);

    return () => {
      if (catalogDebounceTimer !== null) {
        window.clearTimeout(catalogDebounceTimer);
      }
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [currentUser?.id, refreshData, triggerSync]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      notify('Conexión recuperada. Sincronizando operaciones pendientes...', 'info');
      triggerSync();
    };
    const onOffline = () => {
      setIsOnline(false);
      setRealtimeConnected(false);
      notify('Sin conexión. El sistema continúa operando en modo offline.', 'info');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [notify, triggerSync]);

  const openCashSession = useMemo(
    () => cashSessions.find((s) => s.status === 'open') || null,
    [cashSessions]
  );

  const cashAvailableNow = useMemo(() => {
    if (!openCashSession) return 0;
    return computeCashSessionSummary({
      session: openCashSession,
      sales,
      saleReturns,
      cashMovements,
    }).expectedCash;
  }, [openCashSession, sales, saleReturns, cashMovements]);

  const permissions = useMemo(
    () => getPermissionsForRole(currentUser?.role),
    [currentUser]
  );

  return (
    <AppContext.Provider
      value={{
        page,
        setPage,
        loading,
        isOnline,
        isSyncing,
        realtimeConnected,
        syncMeta,
        lastSyncResult,
        currentUser,
        permissions,
        settings,
        products,
        sales,
        saleReturns,
        inventoryMovements,
        cashSessions,
        cashMovements,
        suppliers,
        purchases,
        supplierMovements,
        customers,
        customerMovements,
        auditLogs,
        syncQueue,
        openCashSession,
        cashAvailableNow,
        refreshData,
        triggerSync,
        notify,
      }}
    >
      {children}
      {toasts.length > 0 && (
        <div
          className="no-print"
          style={{
            position: 'fixed',
            top: 16,
            right: 16,
            zIndex: 100,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxWidth: 360,
          }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              style={{
                padding: '12px 16px',
                borderRadius: 10,
                color: '#fff',
                fontWeight: 600,
                fontSize: '0.9rem',
                boxShadow: '0 8px 20px rgba(0,0,0,0.18)',
                background:
                  t.type === 'success' ? '#059669' : t.type === 'error' ? '#dc2626' : '#1e293b',
              }}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp debe usarse dentro de AppProvider');
  return ctx;
}
