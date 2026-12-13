import React, { useMemo } from 'react';
import {
  ShoppingCart,
  PackagePlus,
  Wallet,
  Boxes,
  AlertTriangle,
  TrendingUp,
  BarChart3,
  Users,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatARS, formatDateTimeAR, isSameLocalDay } from '../utils/format';
import { computeOperationalAlerts } from '../utils/posAlerts';

export const DashboardPage: React.FC = () => {
  const {
    sales,
    products,
    cashAvailableNow,
    openCashSession,
    setPage,
    permissions,
    settings,
    syncQueue,
    customers,
    customerMovements,
    suppliers,
    supplierMovements,
    cashSessions,
  } = useApp();

  const todaySales = useMemo(
    () => sales.filter((s) => s.status === 'completed' && isSameLocalDay(s.created_at)),
    [sales]
  );

  const todayRevenue = useMemo(
    () => todaySales.reduce((acc, s) => acc + s.total, 0),
    [todaySales]
  );

  const todayGrossProfit = useMemo(
    () => todaySales.reduce((acc, s) => acc + (s.total - s.total_cost), 0),
    [todaySales]
  );

  const operationalAlerts = useMemo(
    () =>
      computeOperationalAlerts({
        products,
        syncQueue,
        customers,
        customerMovements,
        suppliers,
        supplierMovements,
        cashSessions,
      }),
    [products, syncQueue, customers, customerMovements, suppliers, supplierMovements, cashSessions]
  );

  const lowStockProducts = useMemo(
    () => products.filter((p) => p.active && p.stock <= p.min_stock),
    [products]
  );

  // Gráfico de ventas de los últimos 7 días
  const last7Days = useMemo(() => {
    const days: { label: string; total: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const daySales = sales
        .filter((s) => s.status === 'completed' && isSameLocalDay(s.created_at, d))
        .reduce((acc, s) => acc + s.total, 0);
      const label = d.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric' });
      days.push({ label, total: daySales });
    }
    return days;
  }, [sales]);

  const maxChartVal = Math.max(1, ...last7Days.map((d) => d.total));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Encabezado y accesos directos filtrados por permisos */}
      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
        <div>
          <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--cyan)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            NEXORA POS — {settings?.store_name || 'Comercio'}
          </div>
          <h3 style={{ margin: '2px 0 0', fontSize: '1.15rem' }}>Resumen operativo del día</h3>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {permissions.canSell && (
            <button type="button" className="btn btn-accent btn-lg" onClick={() => setPage('pos')}>
              <ShoppingCart size={20} /> Nueva Venta
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => setPage('products')}>
            <PackagePlus size={18} /> Productos
          </button>
          {permissions.canAdjustStock && (
            <button type="button" className="btn btn-outline" onClick={() => setPage('inventory')}>
              <Boxes size={18} /> Mover Stock
            </button>
          )}
          {(permissions.canManageCash || permissions.canViewReports) && (
            <button type="button" className="btn btn-outline" onClick={() => setPage('cash')}>
              <Wallet size={18} /> {openCashSession ? 'Ver / Cerrar Caja' : 'Abrir Caja'}
            </button>
          )}
          {(permissions.canManageCustomers || permissions.canCollectCustomerDebt) && (
            <button type="button" className="btn btn-outline" onClick={() => setPage('customers')}>
              <Users size={18} /> Clientes
            </button>
          )}
          {permissions.canViewReports && (
            <button type="button" className="btn btn-outline" onClick={() => setPage('reports')}>
              <BarChart3 size={18} /> Reportes
            </button>
          )}
        </div>
      </div>

      {/* KPIs principales */}
      <div className="grid-kpis">
        <div className="card">
          <div className="kpi-label">Ventas del día</div>
          <div className="kpi-value" style={{ color: 'var(--accent)' }}>
            {formatARS(todayRevenue)}
          </div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Operaciones confirmadas hoy
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Cantidad de ventas</div>
          <div className="kpi-value" style={{ color: 'var(--cyan)' }}>{todaySales.length}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Ticket promedio: {todaySales.length > 0 ? formatARS(todayRevenue / todaySales.length) : formatARS(0)}
          </div>
        </div>

        {permissions.canViewCosts && (
          <div className="card">
            <div className="kpi-label">Ganancia bruta estimada</div>
            <div className="kpi-value" style={{ color: 'var(--info)' }}>
              {formatARS(todayGrossProfit)}
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
              Ventas menos costo de mercadería
            </div>
          </div>
        )}

        <div className="card">
          <div className="kpi-label">Efectivo disponible en caja</div>
          <div className="kpi-value" style={{ color: openCashSession ? 'var(--text)' : 'var(--warning)' }}>
            {openCashSession ? formatARS(cashAvailableNow) : 'Caja cerrada'}
          </div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {openCashSession ? `Abierta por ${openCashSession.opened_by}` : 'Abrí la caja para operar'}
          </div>
        </div>
      </div>

      {operationalAlerts.length > 0 && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: '1rem' }}>
            <AlertTriangle size={18} style={{ color: 'var(--warning)' }} /> Alertas operativas ({operationalAlerts.length})
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {operationalAlerts.map((al) => (
              <div
                key={al.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{al.title}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{al.detail}</div>
                </div>
                <button
                  className="btn btn-outline"
                  style={{ minHeight: 32, padding: '4px 10px', fontSize: '0.8rem' }}
                  onClick={() => setPage(al.targetPage)}
                >
                  Revisar
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Gráfico de ventas + Productos con stock bajo */}
      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <TrendingUp size={19} style={{ color: 'var(--cyan)' }} /> Ventas de los últimos 7 días
          </h3>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 190, paddingTop: 20 }}>
            {last7Days.map((day, idx) => {
              const heightPct = Math.round((day.total / maxChartVal) * 100);
              return (
                <div
                  key={idx}
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    height: '100%',
                    justifyContent: 'flex-end',
                    gap: 6,
                  }}
                >
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                    {day.total > 0 ? formatARS(day.total).replace(',00', '') : '$0'}
                  </span>
                  <div
                    style={{
                      width: '100%',
                      maxWidth: 42,
                      height: `${Math.max(4, heightPct)}%`,
                      background:
                        idx === 6
                          ? 'linear-gradient(180deg, var(--accent) 0%, var(--cyan) 100%)'
                          : 'var(--cyan)',
                      opacity: idx === 6 ? 1 : 0.65,
                      borderRadius: '8px 8px 3px 3px',
                      transition: 'height 0.3s ease',
                    }}
                  />
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', textTransform: 'capitalize' }}>
                    {day.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={19} style={{ color: 'var(--warning)' }} /> Productos con stock bajo ({lowStockProducts.length})
          </h3>
          {lowStockProducts.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>
              No hay productos por debajo del stock mínimo.
            </p>
          ) : (
            <div className="table-wrap" style={{ maxHeight: 210, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className="text-right">Actual</th>
                    <th className="text-right">Mínimo</th>
                  </tr>
                </thead>
                <tbody>
                  {lowStockProducts.slice(0, 8).map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td className="text-right">
                        <span className={`badge ${p.stock <= 0 ? 'badge-danger' : 'badge-warning'}`}>
                          {p.stock}
                        </span>
                      </td>
                      <td className="text-right">{p.min_stock}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Últimas operaciones */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Últimas operaciones</h3>
        {sales.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: 0 }}>
            Todavía no se registraron ventas reales. Usá el Punto de Venta para realizar la primera operación.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Comprobante</th>
                  <th>Fecha</th>
                  <th>Cajero</th>
                  <th>Estado</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {sales.slice(0, 8).map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.receipt_number}</strong></td>
                    <td>{formatDateTimeAR(s.created_at)}</td>
                    <td>{s.user_name}</td>
                    <td>
                      <span
                        className={`badge ${
                          s.status === 'completed'
                            ? 'badge-success'
                            : s.status === 'voided'
                            ? 'badge-danger'
                            : 'badge-warning'
                        }`}
                      >
                        {s.status === 'completed' ? 'Confirmada' : s.status === 'voided' ? 'Anulada' : 'Devuelta'}
                      </span>
                    </td>
                    <td className="text-right"><strong>{formatARS(s.total)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
