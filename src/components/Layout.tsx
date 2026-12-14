import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  Boxes,
  Wallet,
  Receipt,
  BarChart3,
  Server,
  Settings,
  Wifi,
  WifiOff,
  RefreshCw,
  AlertTriangle,
  UserCheck,
  Truck,
  Users,
  Sun,
  Moon,
  LayoutGrid,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { AppPage } from '../types';

const NAV_ITEMS: { id: AppPage; label: string; shortLabel: string; icon: React.ReactNode }[] = [
  { id: 'dashboard', label: 'Panel Principal', shortLabel: 'Inicio', icon: <LayoutDashboard size={20} /> },
  { id: 'pos', label: 'Punto de Venta', shortLabel: 'Vender', icon: <ShoppingCart size={20} /> },
  { id: 'products', label: 'Productos', shortLabel: 'Productos', icon: <Package size={20} /> },
  { id: 'inventory', label: 'Inventario', shortLabel: 'Stock', icon: <Boxes size={20} /> },
  { id: 'cash', label: 'Caja', shortLabel: 'Caja', icon: <Wallet size={20} /> },
  { id: 'suppliers', label: 'Proveedores', shortLabel: 'Proveed.', icon: <Truck size={20} /> },
  { id: 'customers', label: 'Clientes / Fiado', shortLabel: 'Clientes', icon: <Users size={20} /> },
  { id: 'sales', label: 'Comprobantes', shortLabel: 'Ventas', icon: <Receipt size={20} /> },
  { id: 'reports', label: 'Reportes', shortLabel: 'Reportes', icon: <BarChart3 size={20} /> },
  { id: 'sync', label: 'Sincronización', shortLabel: 'Sync', icon: <RefreshCw size={20} /> },
  { id: 'studio', label: 'Studio Servidor', shortLabel: 'Studio', icon: <Server size={20} /> },
  { id: 'settings', label: 'Configuración', shortLabel: 'Ajustes', icon: <Settings size={20} /> },
];

type ThemeMode = 'light' | 'dark';

function getInitialTheme(): ThemeMode {
  try {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    const saved = localStorage.getItem('nexora_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // Fallback silencioso
  }
  return 'light';
}

function applyTheme(next: ThemeMode) {
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem('nexora_theme', next);
  } catch {
    // Ignorar error de almacenamiento en modo privado
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', next === 'dark' ? '#071324' : '#0b1f3a');
  }
}

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { page, setPage, isOnline, isSyncing, syncQueue, triggerSync, settings, currentUser, permissions } = useApp();
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.id === 'reports') return permissions.canViewReports;
    if (item.id === 'suppliers') return permissions.canManageSuppliers || permissions.canManagePurchases;
    if (item.id === 'customers') return permissions.canManageCustomers || permissions.canCollectCustomerDebt;
    if (item.id === 'inventory') return permissions.canAdjustStock || permissions.canViewReports;
    if (item.id === 'cash') return permissions.canManageCash || permissions.canViewReports;
    if (item.id === 'pos') return permissions.canSell;
    if (item.id === 'studio') return permissions.canManageSettings || permissions.canManageBackups;
    return true;
  });

  const pendingCount = syncQueue.filter(
    (q) =>
      q.status === 'pending' ||
      q.status === 'processing' ||
      (q.status as string) === 'failed' ||
      (q.status as string) === 'error'
  ).length;
  const conflictCount = syncQueue.filter((q) => q.status === 'conflict').length;
  const activeTitle = NAV_ITEMS.find((n) => n.id === page)?.label || 'GAEVO POS';

  const primaryMobileItems = visibleNavItems.slice(0, 4);
  const primaryMobileIds = new Set(primaryMobileItems.map((i) => i.id));
  const isOverflowActive = !primaryMobileIds.has(page);

  const navigateTo = (target: AppPage) => {
    setPage(target);
    setMobileMenuOpen(false);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar no-print">
        <div className="sidebar-brand">
          <img src={`${import.meta.env.BASE_URL}brand/gaevo-icono-app.png`} alt="GAEVO POS" className="brand-mark" style={{ background: 'transparent', padding: 0 }} />
          <div style={{ minWidth: 0 }}>
            <h1>GAEVO POS</h1>
            <span>Tu comercio, más simple</span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Navegación principal">
          {visibleNavItems.map((item) => (
            <button
              key={item.id}
              className={`nav-btn ${page === item.id ? 'active' : ''}`}
              onClick={() => navigateTo(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="nav-btn"
            onClick={toggleTheme}
            style={{ background: 'rgba(255, 255, 255, 0.05)' }}
            title={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          >
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            <span>{theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}</span>
          </button>

          <button
            type="button"
            onClick={() => navigateTo('settings')}
            style={{
              padding: '10px 12px',
              border: '1px solid var(--sidebar-border)',
              borderRadius: 10,
              background: 'rgba(255, 255, 255, 0.03)',
              textAlign: 'left',
              cursor: 'pointer',
              fontSize: '0.8rem',
              color: '#94a3b8',
              width: '100%',
            }}
            title="Cambiar de operador o editar perfil"
          >
            <div style={{ fontWeight: 700, color: '#f8fafc' }}>{currentUser?.full_name}</div>
            <div style={{ textTransform: 'capitalize' }}>Rol: {currentUser?.role} (Cambiar)</div>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar no-print">
          <div style={{ minWidth: 0 }}>
            <h2 className="topbar-title">{activeTitle}</h2>
            <div className="topbar-subtitle">
              {settings?.store_name || 'GAEVO POS — Tu comercio, más simple'}
            </div>
          </div>
          <div className="topbar-status">
            <button
              type="button"
              className="btn btn-outline"
              style={{ minHeight: 36, padding: '4px 10px', fontSize: '0.82rem' }}
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            <button
              type="button"
              className="badge badge-neutral"
              style={{ cursor: 'pointer', minHeight: 34 }}
              onClick={() => navigateTo('settings')}
              title="Cambiar operador de turno"
            >
              <UserCheck size={14} />
              {currentUser?.full_name || 'Operador'}
            </button>

            {conflictCount > 0 && (
              <button
                type="button"
                className="badge badge-danger"
                style={{ border: 'none', cursor: 'pointer', minHeight: 34 }}
                onClick={() => navigateTo('sync')}
              >
                <AlertTriangle size={14} />
                {conflictCount} conflicto(s)
              </button>
            )}

            {pendingCount > 0 && (
              <button
                type="button"
                className="badge badge-warning"
                style={{ border: 'none', cursor: 'pointer', minHeight: 34 }}
                onClick={() => navigateTo('sync')}
              >
                {pendingCount} pendiente(s) de sync
              </button>
            )}

            <span className={`badge ${isOnline ? 'badge-success' : 'badge-danger'}`}>
              {isOnline ? <Wifi size={14} /> : <WifiOff size={14} />}
              {isOnline ? 'En línea' : 'Sin internet (Offline)'}
            </span>

            <button
              type="button"
              className="btn btn-outline"
              style={{ minHeight: 36, padding: '4px 12px', fontSize: '0.82rem' }}
              onClick={() => triggerSync()}
              disabled={isSyncing || !isOnline}
              title="Sincronizar ahora"
            >
              <RefreshCw size={14} />
              {isSyncing ? 'Sincronizando...' : 'Sincronizar'}
            </button>
          </div>
        </header>

        {!isOnline && (
          <div className="no-print" style={{ padding: '10px 20px 0' }}>
            <div className="alert alert-warning">
              <WifiOff size={16} style={{ flexShrink: 0 }} />
              <span>
                Modo sin internet activo: podés seguir vendiendo con normalidad. Si hay varios dispositivos operando offline en simultáneo, recordá que las existencias locales pueden estar desactualizadas hasta sincronizar.
              </span>
            </div>
          </div>
        )}

        <main className="page-content">{children}</main>
      </div>

      {/* Navegación inferior para celulares */}
      <nav className="bottom-nav no-print" aria-label="Navegación móvil">
        {primaryMobileItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`bottom-nav-btn ${page === item.id ? 'active' : ''}`}
            onClick={() => navigateTo(item.id)}
          >
            {item.icon}
            <span>{item.shortLabel}</span>
          </button>
        ))}
        <button
          type="button"
          className={`bottom-nav-btn ${mobileMenuOpen || isOverflowActive ? 'active' : ''}`}
          onClick={() => setMobileMenuOpen((v) => !v)}
        >
          <LayoutGrid size={20} />
          <span>Más</span>
        </button>
      </nav>

      {/* Cajón móvil con todos los módulos permitidos */}
      {mobileMenuOpen && (
        <div
          className="mobile-drawer-backdrop no-print"
          onClick={() => setMobileMenuOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Más módulos"
        >
          <div className="mobile-drawer" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <img src={`${import.meta.env.BASE_URL}brand/gaevo-icono-app.png`} alt="GAEVO POS" style={{ width: 32, height: 32, borderRadius: 8, flexShrink: 0 }} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.95rem' }}>GAEVO POS</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Tu comercio, más simple</div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-outline"
                style={{ minHeight: 38, padding: '6px 10px' }}
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Cerrar menú"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mobile-drawer-grid">
              {visibleNavItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`btn ${page === item.id ? 'btn-cyan' : 'btn-outline'}`}
                  style={{ justifyContent: 'flex-start' }}
                  onClick={() => navigateTo(item.id)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn btn-outline" style={{ flex: 1 }} onClick={toggleTheme}>
                {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                {theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ flex: 1 }}
                onClick={() => navigateTo('settings')}
              >
                {currentUser?.avatar_url ? <img src={currentUser.avatar_url} alt={currentUser.full_name} style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover' }} /> : <UserCheck size={16} />}
                {currentUser?.full_name || 'Operador'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
