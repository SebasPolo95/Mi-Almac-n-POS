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
import { SettingsPage } from './pages/SettingsPage';

const MainRouter: React.FC = () => {
  const { page, loading } = useApp();

  if (loading) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>
        Cargando MI ALMACÉN POS...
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
      {page === 'sales' && <SalesHistoryPage />}
      {page === 'reports' && <ReportsPage />}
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
