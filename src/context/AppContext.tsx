import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  AppPage,
  AuditLog,
  CashMovement,
  CashSession,
  InventoryMovement,
  Product,
  Sale,
  StoreSettings,
  SyncQueueItem,
  UserProfile,
} from '../types';
import { idbGetAll } from '../db/indexedDb';
import { getStoreSettings } from '../db/repository';
import { getCurrentUser, ROLE_PERMISSIONS } from '../services/authService';
import { runSyncQueue, SyncRunResult } from '../sync/syncEngine';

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
  lastSyncResult: SyncRunResult | null;
  currentUser: UserProfile | null;
  permissions: typeof ROLE_PERMISSIONS['admin'];
  settings: StoreSettings | null;
  products: Product[];
  sales: Sale[];
  inventoryMovements: InventoryMovement[];
  cashSessions: CashSession[];
  cashMovements: CashMovement[];
  auditLogs: AuditLog[];
  syncQueue: SyncQueueItem[];
  openCashSession: CashSession | null;
  cashAvailableNow: number;
  refreshData: () => Promise<void>;
  triggerSync: () => Promise<void>;
  notify: (text: string, type?: ToastMessage['type']) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [page, setPage] = useState<AppPage>('dashboard');
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncResult, setLastSyncResult] = useState<SyncRunResult | null>(null);

  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<InventoryMovement[]>([]);
  const [cashSessions, setCashSessions] = useState<CashSession[]>([]);
  const [cashMovements, setCashMovements] = useState<CashMovement[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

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
      invMovs,
      cSessions,
      cMovs,
      logs,
      queue,
    ] = await Promise.all([
      getCurrentUser(),
      getStoreSettings(),
      idbGetAll<Product>('products'),
      idbGetAll<Sale>('sales'),
      idbGetAll<InventoryMovement>('inventory_movements'),
      idbGetAll<CashSession>('cash_sessions'),
      idbGetAll<CashMovement>('cash_movements'),
      idbGetAll<AuditLog>('audit_logs'),
      idbGetAll<SyncQueueItem>('sync_queue'),
    ]);

    setCurrentUser(user);
    setSettings(st);
    setProducts(prods.sort((a, b) => a.name.localeCompare(b.name)));
    setSales(sls.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setInventoryMovements(invMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setCashSessions(cSessions.sort((a, b) => b.opened_at.localeCompare(a.opened_at)));
    setCashMovements(cMovs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setAuditLogs(logs.sort((a, b) => b.created_at.localeCompare(a.created_at)));
    setSyncQueue(queue);
    setLoading(false);
  }, []);

  const triggerSync = useCallback(async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      const res = await runSyncQueue();
      setLastSyncResult(res);
      await refreshData();
    } finally {
      setIsSyncing(false);
    }
  }, [isSyncing, refreshData]);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      notify('Conexión recuperada. Sincronizando operaciones pendientes...', 'info');
      triggerSync();
    };
    const onOffline = () => {
      setIsOnline(false);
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
    const cashSales = sales
      .filter((s) => s.status === 'completed' && s.cash_session_id === openCashSession.id)
      .reduce((acc, s) => {
        const cashPaid = s.payments
          .filter((p) => p.method === 'efectivo')
          .reduce((pAcc, p) => pAcc + p.amount, 0);
        // El vuelto se entrega en efectivo
        return acc + Math.max(0, cashPaid - s.change_given);
      }, 0);

    const movDelta = cashMovements
      .filter((m) => m.session_id === openCashSession.id && m.payment_method === 'efectivo')
      .reduce((acc, m) => (m.type === 'income' ? acc + m.amount : acc - m.amount), 0);

    return Number((openCashSession.opening_amount + cashSales + movDelta).toFixed(2));
  }, [openCashSession, sales, cashMovements]);

  const permissions = useMemo(
    () => ROLE_PERMISSIONS[currentUser?.role || 'cajero'],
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
        lastSyncResult,
        currentUser,
        permissions,
        settings,
        products,
        sales,
        inventoryMovements,
        cashSessions,
        cashMovements,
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
