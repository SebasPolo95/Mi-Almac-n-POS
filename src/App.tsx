import { LicenseGate } from './components/LicenseGate';
import { GaevoBrandLogo } from './components/GaevoBrandLogo';
import React, { Suspense, lazy } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { DashboardPage } from './pages/DashboardPage';
import { PosPage } from './pages/PosPage';
import { ProductsPage } from './pages/ProductsPage';
import { InventoryPage } from './pages/InventoryPage';
import { CashPage } from './pages/CashPage';
import { SalesHistoryPage } from './pages/SalesHistoryPage';
import { SyncStatusPage } from './pages/SyncStatusPage';
import { SuppliersPurchasesPage } from './pages/SuppliersPurchasesPage';
import { CustomersPage } from './pages/CustomersPage';
import { SettingsPage } from './pages/SettingsPage';

const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const StudioAdminPage = lazy(() =>
  import('./pages/StudioAdminPage').then((m) => ({ default: m.StudioAdminPage }))
);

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
        <img src={`${import.meta.env.BASE_URL}brand/gaevo-icono-app.png`} alt="GAEVO POS" style={{ width: 56, height: 56, borderRadius: 14 }} />
        <div style={{ fontWeight: 800, fontSize: '1.15rem', letterSpacing: '0.03em' }}>GAEVO POS</div>
        <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
          Tu comercio, más simple — Cargando...
        </div>
      </div>
    );
  }

  return (
    <LicenseGate><Layout>
      {page === 'dashboard' && <DashboardPage />}
      {page === 'pos' && <PosPage />}
      {page === 'products' && <ProductsPage />}
      {page === 'inventory' && <InventoryPage />}
      {page === 'cash' && <CashPage />}
      {page === 'suppliers' && <SuppliersPurchasesPage />}
      {page === 'customers' && <CustomersPage />}
      {page === 'sales' && <SalesHistoryPage />}
      {page === 'reports' && (
        <Suspense fallback={<div className="card">Cargando informes...</div>}>
          <ReportsPage />
        </Suspense>
      )}
      {page === 'sync' && <SyncStatusPage />}
      {page === 'studio' && (
        permissions.canManageSettings || permissions.canManageBackups ? (
          <Suspense fallback={<div className="card">Cargando Studio Servidor...</div>}>
            <StudioAdminPage />
          </Suspense>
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
    </Layout></LicenseGate>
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
