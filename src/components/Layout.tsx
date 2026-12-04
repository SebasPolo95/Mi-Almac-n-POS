import React from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Package,
  Boxes,
  Wallet,
  Receipt,
  BarChart3,
  Settings,
  Wifi,
  WifiOff,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { AppPage } from '../types';

const NAV_ITEMS: { id: AppPage; label: string; shortLabel: string; icon: React.ReactNode }[] = [
  { id: 'dashboard', label: 'Panel Principal', shortLabel: 'Inicio', icon: <LayoutDashboard size={20} /> },
  { id: 'pos', label: 'Punto de Venta', shortLabel: 'Vender', icon: <ShoppingCart size={20} /> },
  { id: 'products', label: 'Productos', shortLabel: 'Productos', icon: <Package size={20} /> },
  { id: 'inventory', label: 'Inventario', shortLabel: 'Stock', icon: <Boxes size={20} /> },
  { id: 'cash', label: 'Caja', shortLabel: 'Caja', icon: <Wallet size={20} /> },
  { id: 'sales', label: 'Comprobantes', shortLabel: 'Ventas', icon: <Receipt size={20} /> },
  { id: 'reports', label: 'Reportes', shortLabel: 'Reportes', icon: <BarChart3 size={20} /> },
  { id: 'settings', label: 'Configuración', shortLabel: 'Ajustes', icon: <Settings size={20} /> },
];

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { page, setPage, isOnline, isSyncing, syncQueue, triggerSync, settings, currentUser } = useApp();

  const pendingCount = syncQueue.filter((q) => q.status === 'pending' || q.status === 'error').length;
  const conflictCount = syncQueue.filter((q) => q.status === 'conflict').length;
  const activeTitle = NAV_ITEMS.find((n) => n.id === page)?.label || 'MI ALMACÉN POS';

  return (
    <div className="app-shell">
      <aside className="sidebar no-print">
        <div className="sidebar-brand">
          <h1>MI ALMACÉN POS</h1>
          <span>{settings?.store_name || 'Almacén / Kiosco'}</span>
        </div>

        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`nav-btn ${page === item.id ? 'active' : ''}`}
              onClick={() => setPage(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div style={{ padding: '14px 16px', borderTop: '1px solid #1e293b', fontSize: '0.8rem', color: '#94a3b8' }}>
          <div style={{ fontWeight: 700, color: '#f8fafc' }}>{currentUser?.full_name}</div>
          <div style={{ textTransform: 'capitalize' }}>Rol: {currentUser?.role}</div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar no-print">
          <h2 className="topbar-title">{activeTitle}</h2>
          <div className="topbar-status">
            {conflictCount > 0 && (
              <button
                className="badge badge-danger"
                style={{ border: 'none', cursor: 'pointer' }}
                onClick={() => setPage('settings')}
              >
                <AlertTriangle size={14} />
                {conflictCount} conflicto(s)
              </button>
            )}

            {pendingCount > 0 && (
              <span className="badge badge-warning">
                {pendingCount} pendiente(s) de sync
              </span>
            )}

            <span className={`badge ${isOnline ? 'badge-success' : 'badge-danger'}`}>
              {isOnline ? <Wifi size={14} /> : <WifiOff size={14} />}
              {isOnline ? 'En línea' : 'Sin internet (Offline)'}
            </span>

            <button
              className="btn btn-outline"
              style={{ minHeight: 34, padding: '4px 10px', fontSize: '0.8rem' }}
              onClick={triggerSync}
              disabled={isSyncing || !isOnline}
              title="Sincronizar ahora"
            >
              <RefreshCw size={14} />
              {isSyncing ? 'Sincronizando...' : 'Sincronizar'}
            </button>
          </div>
        </header>

        {!isOnline && (
          <div
            className="no-print"
            style={{
              background: '#fef3c7',
              color: '#92400e',
              padding: '8px 20px',
              fontSize: '0.85rem',
              fontWeight: 600,
              borderBottom: '1px solid #fde68a',
            }}
          >
            Modo sin internet activo: podés seguir vendiendo con normalidad. Si hay varios dispositivos operando offline en simultáneo, recordá que las existencias locales pueden estar desactualizadas hasta sincronizar.
          </div>
        )}

        <main className="page-content">{children}</main>
      </div>

      {/* Navegación inferior para celulares Android */}
      <nav className="bottom-nav no-print">
        {NAV_ITEMS.slice(0, 5).map((item) => (
          <button
            key={item.id}
            className={`bottom-nav-btn ${page === item.id ? 'active' : ''}`}
            onClick={() => setPage(item.id)}
          >
            {item.icon}
            <span>{item.shortLabel}</span>
          </button>
        ))}
        <button
          className={`bottom-nav-btn ${['sales', 'reports', 'settings'].includes(page) ? 'active' : ''}`}
          onClick={() => setPage(page === 'sales' ? 'reports' : page === 'reports' ? 'settings' : 'sales')}
        >
          <Settings size={20} />
          <span>Más</span>
        </button>
      </nav>
    </div>
  );
};
