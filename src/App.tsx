import React from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/DashboardPage';
import { PosPage } from './pages/PosPage';
import { ProductsPage } from './pages/ProductsPage';
import { InventoryPage } from './pages/InventoryPage';
import { CashPage } from './pages/CashPage';
import { SalesHistoryPage } from './pages/SalesHistoryPage';
import { ReportsPage } from './pages/ReportsPage';
import { StudioAdminPage } from './pages/StudioAdminPage';
import { SyncStatusPage } from './pages/SyncStatusPage';
import { SuppliersPurchasesPage } from './pages/SuppliersPurchasesPage';
import { CustomersPage } from './pages/CustomersPage';
import { SettingsPage } from './pages/SettingsPage';

const MainRouter: React.FC = () => {
  const { page, loading, permissions } = useApp();

  if (loading) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          minHeight: '100vh',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          color: 'var(--text)',
        }}
      >
        <img src={`${import.meta.env.BASE_URL}brand/nexora-symbol.svg`} alt="NEXORA POS" style={{ width: 56, height: 56, borderRadius: 14 }} />
        <div style={{ fontWeight: 800, fontSize: '1.15rem', letterSpacing: '0.03em' }}>NEXORA POS</div>
        <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
          Tu comercio, más simple — Cargando...
        </div>
      </div>
    );
  }

  return (
    <Layout>
      {page === 'dashboard' && <DashboardPage />}
      {page === 'pos' && <PosPage />}
      {page === 'products' && <ProductsPage />}
      {page === 'inventory' && <InventoryPage />}
      {page === 'cash' && <CashPage />}
      {page === 'suppliers' && <SuppliersPurchasesPage />}
      {page === 'customers' && <CustomersPage />}
      {page === 'sales' && <SalesHistoryPage />}
      {page === 'reports' && <ReportsPage />}
      {page === 'sync' && <SyncStatusPage />}
      {page === 'studio' && (
        permissions.canManageSettings || permissions.canManageBackups ? (
          <StudioAdminPage />
        ) : (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Acceso restringido</h3>
            <p style={{ marginBottom: 0, color: 'var(--text-muted)' }}>
              Solo Administradores o Auditores autorizados pueden acceder al panel de Studio Servidor.
            </p>
          </div>
        )
      )}
      {page === 'settings' && <SettingsPage />}
    </Layout>
  );
};

export const App: React.FC = () => {
  return (
    <AppProvider>
      <MainRouter />
    </AppProvider>
  );
};

export default App;
