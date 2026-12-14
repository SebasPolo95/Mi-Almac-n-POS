import { triggerPrint } from '../utils/printHelper';
import React, { useEffect, useMemo, useState } from 'react';
import { Download, Printer, RefreshCw, ShieldAlert } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  AuditLog,
  CASH_MOVEMENT_LABELS,
  INVENTORY_TYPE_LABELS,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  InventoryMovement,
} from '../types';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { buildSafeCSV, downloadCSV } from '../utils/csv';
import {
  buildSalesReportCsvRows,
  computeCashReport,
  computeCustomersCreditReport,
  computeInventoryReport,
  computePurchasesAndSuppliersReport,
  computeSalesAndProfitabilityReport,
  consolidateByClientTxId,
  filterAuditLogs,
} from '../utils/reportCalculations';
import { ConsolidatedReportsData } from '../utils/reportMappers';
import {
  backendFetchAuditLogs,
  backendFetchConsolidatedReports,
  getBackendToken,
  isSelfHostedBackendConfigured,
} from '../services/posBackendClient';

type RangePreset = 'daily' | 'weekly' | 'monthly' | 'custom';
type ReportTab = 'sales' | 'cash' | 'purchases' | 'customers' | 'inventory' | 'audit';

function toLocalYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const ReportsPage: React.FC = () => {
  const {
    sales,
    saleReturns,
    products,
    cashSessions,
    cashMovements,
    inventoryMovements,
    purchases,
    suppliers,
    supplierMovements,
    customers,
    customerMovements,
    auditLogs,
    permissions,
    isOnline,
    settings,
    notify,
  } = useApp();

  const [tab, setTab] = useState<ReportTab>('sales');
  const [preset, setPreset] = useState<RangePreset>('monthly');
  const [fromDate, setFromDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(1);
    return toLocalYMD(d);
  });
  const [toDate, setToDate] = useState<string>(() => toLocalYMD(new Date()));

  // Datos consolidados opcionales desde PostgreSQL multi-terminal
  const [remoteData, setRemoteData] = useState<(ConsolidatedReportsData & { auditoria: AuditLog[] }) | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  // Filtros de Auditoría
  const [auditUser, setAuditUser] = useState('');
  const [auditDevice, setAuditDevice] = useState('');
  const [auditEntity, setAuditEntity] = useState('');
  const [auditSearch, setAuditSearch] = useState('');

  const applyPreset = (p: RangePreset) => {
    setPreset(p);
    if (p === 'custom') return;
    const now = new Date();
    const end = toLocalYMD(now);
    const start = new Date(now);
    if (p === 'weekly') start.setDate(start.getDate() - 7);
    else if (p === 'monthly') start.setDate(1);
    setFromDate(toLocalYMD(start));
    setToDate(end);
  };

  const loadRemoteConsolidated = async () => {
    if (!permissions.canViewReports) return;
    if (!isOnline || !isSelfHostedBackendConfigured || !getBackendToken()) {
      setRemoteData(null);
      return;
    }
    setLoadingRemote(true);
    setRemoteError(null);
    try {
      const [cons, aud] = await Promise.all([
        backendFetchConsolidatedReports(fromDate, toDate),
        permissions.canViewAudit ? backendFetchAuditLogs({ desde: fromDate, hasta: toDate }) : Promise.resolve([]),
      ]);
      setRemoteData({
        ...cons,
        auditoria: aud,
      });
    } catch (err) {
      setRemoteError(
        err instanceof Error
          ? `No se pudo completar el reporte remoto (${err.message}). Se muestran datos locales.`
          : 'No se pudo completar el reporte remoto. Se muestran datos locales.'
      );
    } finally {
      setLoadingRemote(false);
    }
  };

  useEffect(() => {
    loadRemoteConsolidated();
  }, [fromDate, toDate, isOnline, permissions.canViewReports]);

  // Consolidación local (IndexedDB) + remoto (PostgreSQL) sin duplicaciones
  const consolidatedSales = useMemo(
    () => consolidateByClientTxId(sales, remoteData?.ventas || []),
    [sales, remoteData]
  );
  const consolidatedReturns = useMemo(
    () => consolidateByClientTxId(saleReturns, remoteData?.devoluciones || []),
    [saleReturns, remoteData]
  );
  const consolidatedPurchases = useMemo(
    () => consolidateByClientTxId(purchases, remoteData?.compras || []),
    [purchases, remoteData]
  );
  const consolidatedSessions = useMemo(
    () => consolidateByClientTxId(cashSessions, remoteData?.sesiones_caja || []),
    [cashSessions, remoteData]
  );
  const consolidatedCashMovs = useMemo(
    () => consolidateByClientTxId(cashMovements, remoteData?.movimientos_caja || []),
    [cashMovements, remoteData]
  );
  const consolidatedInvMovs = useMemo(
    () => consolidateByClientTxId(inventoryMovements, remoteData?.movimientos_inventario || []),
    [inventoryMovements, remoteData]
  );
  const consolidatedSupMovs = useMemo(
    () => consolidateByClientTxId(supplierMovements, remoteData?.movimientos_proveedor || []),
    [supplierMovements, remoteData]
  );
  const consolidatedCustMovs = useMemo(
    () => consolidateByClientTxId(customerMovements, remoteData?.movimientos_cuenta_corriente || []),
    [customerMovements, remoteData]
  );
  const consolidatedAudit = useMemo(
    () =>
      consolidateByClientTxId(auditLogs, remoteData?.auditoria || []).items.sort((a, b) =>
        b.created_at.localeCompare(a.created_at)
      ),
    [auditLogs, remoteData]
  );

  const salesReport = useMemo(
    () =>
      computeSalesAndProfitabilityReport({
        sales: consolidatedSales.items,
        saleReturns: consolidatedReturns.items,
        products,
        fromDate,
        toDate,
      }),
    [consolidatedSales.items, consolidatedReturns.items, products, fromDate, toDate]
  );

  const cashReport = useMemo(
    () =>
      computeCashReport({
        cashSessions: consolidatedSessions.items,
        cashMovements: consolidatedCashMovs.items,
        fromDate,
        toDate,
      }),
    [consolidatedSessions.items, consolidatedCashMovs.items, fromDate, toDate]
  );

  const purchasesReport = useMemo(
    () =>
      computePurchasesAndSuppliersReport({
        purchases: consolidatedPurchases.items,
        suppliers,
        supplierMovements: consolidatedSupMovs.items,
        fromDate,
        toDate,
      }),
    [consolidatedPurchases.items, suppliers, consolidatedSupMovs.items, fromDate, toDate]
  );

  const customersReport = useMemo(
    () =>
      computeCustomersCreditReport({
        customers,
        customerMovements: consolidatedCustMovs.items,
        fromDate,
        toDate,
      }),
    [customers, consolidatedCustMovs.items, fromDate, toDate]
  );

  const inventoryReport = useMemo(
    () =>
      computeInventoryReport({
        products,
        inventoryMovements: consolidatedInvMovs.items,
        sales: consolidatedSales.items,
        fromDate,
        toDate,
      }),
    [products, consolidatedInvMovs.items, consolidatedSales.items, fromDate, toDate]
  );

  const filteredAudit = useMemo(
    () =>
      filterAuditLogs({
        auditLogs: consolidatedAudit,
        fromDate,
        toDate,
        userName: auditUser || undefined,
        deviceId: auditDevice || undefined,
        entityType: auditEntity || undefined,
        search: auditSearch,
      }),
    [consolidatedAudit, fromDate, toDate, auditUser, auditDevice, auditEntity, auditSearch]
  );

  const auditUsers = useMemo(
    () => Array.from(new Set(consolidatedAudit.map((a) => a.user_name).filter(Boolean))).sort(),
    [consolidatedAudit]
  );
  const auditDevices = useMemo(
    () => Array.from(new Set(consolidatedAudit.map((a) => a.device_id || '').filter(Boolean))).sort(),
    [consolidatedAudit]
  );

  if (!permissions.canViewReports) {
    return (
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <ShieldAlert size={24} color="var(--danger)" />
        <div>
          <strong>Acceso restringido</strong>
          <div style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>
            Tu rol no tiene permiso para consultar informes financieros, costos ni auditoría.
          </div>
        </div>
      </div>
    );
  }

  const handleExportCSV = () => {
    if (tab === 'sales') {
      const { headers, rows } = buildSalesReportCsvRows({
        sales: consolidatedSales.items,
        saleReturns: consolidatedReturns.items,
        fromDate,
        toDate,
        includeCosts: permissions.canViewCosts,
        formatDateFn: formatDateTimeAR,
      });
      downloadCSV(`informe_ventas_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    } else if (tab === 'cash') {
      const headers = ['fecha', 'tipo', 'metodo', 'motivo', 'usuario', 'monto'];
      const rows = cashReport.filteredMovements.map((m) => [
        formatDateTimeAR(m.created_at),
        CASH_MOVEMENT_LABELS[m.type],
        m.payment_method,
        m.reason,
        m.user_name,
        m.amount,
      ]);
      downloadCSV(`informe_caja_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    } else if (tab === 'purchases' && permissions.canViewCosts) {
      const headers = ['fecha', 'comprobante', 'proveedor', 'usuario', 'total', 'pago_inicial'];
      const rows = purchasesReport.filteredPurchases.map((p) => [
        formatDateTimeAR(p.created_at),
        p.invoice_number,
        p.supplier_name,
        p.user_name,
        p.total,
        p.initial_payment,
      ]);
      downloadCSV(`informe_compras_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    } else if (tab === 'customers') {
      const headers = ['cliente', 'saldo_actual', 'limite_credito', 'deuda_vencida', 'deuda_al_dia', 'max_dias_mora'];
      const rows = customersReport.customersBreakdown.map((c) => [
        c.name,
        c.balance,
        c.credit_limit,
        c.overdue_amount,
        c.current_amount,
        c.max_days_overdue,
      ]);
      downloadCSV(`informe_clientes_cta_cte_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    } else if (tab === 'inventory') {
      const headers = permissions.canViewCosts
        ? ['producto', 'categoria', 'stock_actual', 'stock_minimo', 'costo_unitario', 'precio_venta', 'valorizacion_costo', 'valorizacion_venta']
        : ['producto', 'categoria', 'stock_actual', 'stock_minimo', 'precio_venta'];
      const rows = products
        .filter((p) => p.active)
        .map((p) =>
          permissions.canViewCosts
            ? [
                p.name,
                p.category,
                p.stock,
                p.min_stock,
                p.cost_price,
                p.sale_price,
                (p.stock * p.cost_price).toFixed(2),
                (p.stock * p.sale_price).toFixed(2),
              ]
            : [p.name, p.category, p.stock, p.min_stock, p.sale_price]
        );
      downloadCSV(`informe_inventario_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    } else if (tab === 'audit' && permissions.canViewAudit) {
      const headers = ['fecha', 'terminal', 'usuario', 'entidad', 'accion', 'entidad_id', 'detalle'];
      const rows = filteredAudit.map((a) => [
        formatDateTimeAR(a.created_at),
        a.device_id || '',
        a.user_name,
        a.entity_type,
        a.action,
        a.entity_id,
        JSON.stringify(a.details),
      ]);
      downloadCSV(`auditoria_${fromDate}_${toDate}.csv`, buildSafeCSV(headers, rows));
    }
    notify('CSV exportado con protección de fórmulas.', 'success');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Barra de filtros y acciones */}
      <div className="card no-print" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className={`btn ${preset === 'daily' ? 'btn-primary' : 'btn-outline'}`} onClick={() => applyPreset('daily')}>
              Hoy
            </button>
            <button className={`btn ${preset === 'weekly' ? 'btn-primary' : 'btn-outline'}`} onClick={() => applyPreset('weekly')}>
              Últimos 7 días
            </button>
            <button className={`btn ${preset === 'monthly' ? 'btn-primary' : 'btn-outline'}`} onClick={() => applyPreset('monthly')}>
              Mes actual
            </button>
            <button className={`btn ${preset === 'custom' ? 'btn-primary' : 'btn-outline'}`} onClick={() => applyPreset('custom')}>
              Personalizado
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="date"
              className="input"
              value={fromDate}
              onChange={(e) => {
                setPreset('custom');
                setFromDate(e.target.value);
              }}
            />
            <span style={{ color: 'var(--text-muted)' }}>a</span>
            <input
              type="date"
              className="input"
              value={toDate}
              onChange={(e) => {
                setPreset('custom');
                setToDate(e.target.value);
              }}
            />
            <button className="btn btn-outline" onClick={loadRemoteConsolidated} disabled={loadingRemote}>
              <RefreshCw size={16} /> {loadingRemote ? 'Consolidando...' : 'Consolidar'}
            </button>
            <button className="btn btn-outline" onClick={handleExportCSV}>
              <Download size={16} /> Exportar CSV
            </button>
            <button className="btn btn-primary" onClick={() => triggerPrint()}>
              <Printer size={16} /> Imprimir / PDF
            </button>
          </div>
        </div>

        {/* Pestañas */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 10 }}>
          <button className={`btn ${tab === 'sales' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('sales')}>
            Ventas y Rentabilidad
          </button>
          <button className={`btn ${tab === 'cash' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('cash')}>
            Caja y Terminales
          </button>
          {permissions.canViewCosts && (
            <button className={`btn ${tab === 'purchases' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('purchases')}>
              Compras y Proveedores
            </button>
          )}
          <button className={`btn ${tab === 'customers' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('customers')}>
            Clientes / Cta. Cte.
          </button>
          <button className={`btn ${tab === 'inventory' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('inventory')}>
            Inventario
          </button>
          {permissions.canViewAudit && (
            <button className={`btn ${tab === 'audit' ? 'btn-cyan' : 'btn-outline'}`} onClick={() => setTab('audit')}>
              Auditoría ({filteredAudit.length})
            </button>
          )}
        </div>
      </div>

      {/* Área imprimible */}
      <div id="printable-report" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
          <span>
            <strong>{settings?.store_name || 'GAEVO POS'}</strong> — Período: {fromDate} al {toDate}
          </span>
          <span>
            Sincronizadas: <strong>{salesReport.syncedOperations}</strong> | Pendientes offline:{' '}
            <strong>{salesReport.pendingOperations}</strong>
          </span>
        </div>

        {tab === 'sales' && (
          <>
            <div className="grid-kpis">
              <div className="card">
                <div className="kpi-label">Facturación neta</div>
                <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(salesReport.netRevenue)}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  {salesReport.operationsCount} ops · Ticket prom: {formatARS(salesReport.averageTicket)}
                </div>
              </div>
              <div className="card">
                <div className="kpi-label">Descuentos y devoluciones</div>
                <div className="kpi-value">{formatARS(salesReport.discountsTotal + salesReport.returnsTotal)}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Desc: {formatARS(salesReport.discountsTotal)} · Dev ({salesReport.returnsCount}): {formatARS(salesReport.returnsTotal)}
                </div>
              </div>
              {permissions.canViewCosts && (
                <>
                  <div className="card">
                    <div className="kpi-label">Costo histórico mercadería</div>
                    <div className="kpi-value">{formatARS(salesReport.historicalCost)}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Recargo prom. est.: {salesReport.averageMarkupPercent.toFixed(1)}%
                    </div>
                  </div>
                  <div className="card">
                    <div className="kpi-label">Ganancia bruta estimada</div>
                    <div className="kpi-value" style={{ color: 'var(--info)' }}>{formatARS(salesReport.estimatedGrossProfit)}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Margen bruto est.: {salesReport.estimatedGrossMarginPercent.toFixed(1)}%
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="grid-2">
              <div className="card">
                <h3 style={{ marginTop: 0 }}>Medios de Pago (neto post-devoluciones)</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Medio de pago</th>
                      <th className="text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const methods = Object.keys(salesReport.paymentBreakdown) as PaymentMethod[];
                      const maxPay = Math.max(1, ...methods.map((k) => Math.max(0, salesReport.paymentBreakdown[k] || 0)));
                      return methods.map((m) => {
                        const val = salesReport.paymentBreakdown[m] || 0;
                        const pct = Math.max(0, Math.min(100, Math.round((val / maxPay) * 100)));
                        return (
                          <tr key={m}>
                            <td>
                              <div style={{ marginBottom: 4 }}>{PAYMENT_METHOD_LABELS[m]}</div>
                              <div className="chart-bar-track">
                                <div className="chart-bar-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </td>
                            <td className="text-right"><strong>{formatARS(val)}</strong></td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h3 style={{ marginTop: 0 }}>Ventas por Categoría</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Categoría</th>
                      <th className="text-right">Unidades</th>
                      <th className="text-right">Facturado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const maxCat = Math.max(1, ...salesReport.byCategory.map((x) => Math.max(0, x.revenue)));
                      return salesReport.byCategory.map((c) => {
                        const pct = Math.max(0, Math.min(100, Math.round((c.revenue / maxCat) * 100)));
                        return (
                          <tr key={c.category}>
                            <td>
                              <div style={{ marginBottom: 4 }}>{c.category}</div>
                              <div className="chart-bar-track">
                                <div className="chart-bar-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </td>
                            <td className="text-right">{c.units}</td>
                            <td className="text-right"><strong>{formatARS(c.revenue)}</strong></td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <h3 style={{ marginTop: 0 }}>Productos más vendidos</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className="text-right">Unidades</th>
                      <th className="text-right">Facturado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const maxTop = Math.max(1, ...salesReport.topProducts.map((x) => Math.max(0, x.revenue)));
                      return salesReport.topProducts.map((p) => {
                        const pct = Math.max(0, Math.min(100, Math.round((p.revenue / maxTop) * 100)));
                        return (
                          <tr key={p.product_id}>
                            <td>
                              <div style={{ marginBottom: 4 }}>{p.name}</div>
                              <div className="chart-bar-track">
                                <div className="chart-bar-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </td>
                            <td className="text-right"><strong>{p.qty}</strong></td>
                            <td className="text-right">{formatARS(p.revenue)}</td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h3 style={{ marginTop: 0 }}>Productos menos vendidos</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className="text-right">Unidades</th>
                      <th className="text-right">Facturado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {salesReport.bottomProducts.map((p) => (
                      <tr key={p.product_id}>
                        <td>{p.name}</td>
                        <td className="text-right">{p.qty}</td>
                        <td className="text-right">{formatARS(p.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {tab === 'cash' && (
          <>
            <div className="grid-kpis">
              <div className="card">
                <div className="kpi-label">Ingresos / Cobranzas Cta. Cte.</div>
                <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(cashReport.totalIncomes)}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Cobros cta. cte.: {formatARS(cashReport.customerCollectionsTotal)}
                </div>
              </div>
              <div className="card">
                <div className="kpi-label">Egresos y Retiros</div>
                <div className="kpi-value" style={{ color: 'var(--danger)' }}>
                  {formatARS(cashReport.totalExpenses + cashReport.totalWithdrawals)}
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Egresos: {formatARS(cashReport.totalExpenses)} · Retiros: {formatARS(cashReport.totalWithdrawals)}
                </div>
              </div>
              <div className="card">
                <div className="kpi-label">Diferencia total arqueos</div>
                <div className="kpi-value">{formatARS(cashReport.totalDifference)}</div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  {cashReport.closedSessionsCount} cierres de {cashReport.sessionsCount} sesiones
                </div>
              </div>
            </div>

            <div className="card">
              <h3 style={{ marginTop: 0 }}>Cierres y Arqueos por Terminal</h3>
              <table>
                <thead>
                  <tr>
                    <th>Terminal</th>
                    <th className="text-right">Sesiones</th>
                    <th className="text-right">Cierres</th>
                    <th className="text-right">Esperado</th>
                    <th className="text-right">Contado</th>
                    <th className="text-right">Diferencia</th>
                  </tr>
                </thead>
                <tbody>
                  {cashReport.byTerminal.map((t) => (
                    <tr key={t.device_id}>
                      <td><strong>{t.device_id}</strong></td>
                      <td className="text-right">{t.sessions}</td>
                      <td className="text-right">{t.closed_sessions}</td>
                      <td className="text-right">{formatARS(t.expected_cash)}</td>
                      <td className="text-right">{formatARS(t.counted_cash)}</td>
                      <td className="text-right"><strong>{formatARS(t.difference)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === 'purchases' && permissions.canViewCosts && (
          <>
            <div className="grid-kpis">
              <div className="card">
                <div className="kpi-label">Compras del período ({purchasesReport.purchasesCount})</div>
                <div className="kpi-value">{formatARS(purchasesReport.totalPurchased)}</div>
              </div>
              <div className="card">
                <div className="kpi-label">Pagos realizados</div>
                <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(purchasesReport.totalPaidInPeriod)}</div>
              </div>
              <div className="card">
                <div className="kpi-label">Deuda pendiente total</div>
                <div className="kpi-value" style={{ color: 'var(--danger)' }}>{formatARS(purchasesReport.totalPendingDebt)}</div>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <h3 style={{ marginTop: 0 }}>Resumen por Proveedor</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Proveedor</th>
                      <th className="text-right">Comprado</th>
                      <th className="text-right">Pagado</th>
                      <th className="text-right">Saldo Pendiente</th>
                    </tr>
                  </thead>
                  <tbody>
                    {purchasesReport.supplierSummary.map((s) => (
                      <tr key={s.id}>
                        <td>{s.name}</td>
                        <td className="text-right">{formatARS(s.purchases_total)}</td>
                        <td className="text-right">{formatARS(s.payments_total)}</td>
                        <td className="text-right"><strong>{formatARS(s.pending_debt)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h3 style={{ marginTop: 0 }}>Evolución de Costos de Compra</h3>
                <div className="table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Producto</th>
                        <th>Proveedor</th>
                        <th className="text-right">Cant.</th>
                        <th className="text-right">Costo Unit.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {purchasesReport.costEvolution.map((ce, i) => (
                        <tr key={i}>
                          <td>{formatDateTimeAR(ce.date)}</td>
                          <td>{ce.product_name}</td>
                          <td>{ce.supplier_name}</td>
                          <td className="text-right">{ce.quantity}</td>
                          <td className="text-right"><strong>{formatARS(ce.unit_cost)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        )}

        {tab === 'customers' && (
          <>
            <div className="grid-kpis">
              <div className="card">
                <div className="kpi-label">Deuda total a cobrar</div>
                <div className="kpi-value">{formatARS(customersReport.totalReceivable)}</div>
              </div>
              <div className="card">
                <div className="kpi-label">Deuda vencida (por movimiento)</div>
                <div className="kpi-value" style={{ color: 'var(--danger)' }}>{formatARS(customersReport.overdueReceivable)}</div>
              </div>
              <div className="card">
                <div className="kpi-label">Cobranzas del período</div>
                <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(customersReport.collectionsInPeriod)}</div>
              </div>
            </div>

            <div className="card">
              <h3 style={{ marginTop: 0 }}>Estado de Cuentas Corrientes y Vencimientos</h3>
              <table>
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th className="text-right">Saldo</th>
                    <th className="text-right">Límite</th>
                    <th className="text-right">Al día</th>
                    <th className="text-right">Vencido</th>
                    <th className="text-right">Mora máx.</th>
                  </tr>
                </thead>
                <tbody>
                  {customersReport.customersBreakdown.map((c) => (
                    <tr key={c.id}>
                      <td><strong>{c.name}</strong></td>
                      <td className="text-right">{formatARS(c.balance)}</td>
                      <td className="text-right">{formatARS(c.credit_limit)}</td>
                      <td className="text-right">{formatARS(c.current_amount)}</td>
                      <td className="text-right" style={{ color: c.overdue_amount > 0 ? 'var(--danger)' : undefined }}>
                        <strong>{formatARS(c.overdue_amount)}</strong>
                      </td>
                      <td className="text-right">{c.max_days_overdue > 0 ? `${c.max_days_overdue} días` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === 'inventory' && (
          <>
            <div className="grid-kpis">
              <div className="card">
                <div className="kpi-label">Unidades en stock</div>
                <div className="kpi-value">{inventoryReport.totalUnits}</div>
              </div>
              {permissions.canViewCosts && (
                <div className="card">
                  <div className="kpi-label">Valorización a costo</div>
                  <div className="kpi-value">{formatARS(inventoryReport.valuationAtCost)}</div>
                </div>
              )}
              <div className="card">
                <div className="kpi-label">Valorización a venta</div>
                <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(inventoryReport.valuationAtSale)}</div>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <h3 style={{ marginTop: 0 }}>Stock bajo ({inventoryReport.lowStockProducts.length})</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className="text-right">Stock</th>
                      <th className="text-right">Mínimo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventoryReport.lowStockProducts.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td className="text-right" style={{ color: 'var(--danger)' }}><strong>{p.stock}</strong></td>
                        <td className="text-right">{p.min_stock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h3 style={{ marginTop: 0 }}>Sin movimiento en el período ({inventoryReport.noMovementProducts.length})</h3>
                <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Categoría</th>
                        <th className="text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inventoryReport.noMovementProducts.map((p) => (
                        <tr key={p.id}>
                          <td>{p.name}</td>
                          <td>{p.category}</td>
                          <td className="text-right">{p.stock}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="card">
              <h3 style={{ marginTop: 0 }}>Movimientos de Inventario del Período</h3>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 10, fontSize: '0.85rem' }}>
                {(Object.keys(inventoryReport.movementsByType) as InventoryMovement['type'][]).map((tp) => (
                  <span key={tp} className="badge badge-neutral">
                    {INVENTORY_TYPE_LABELS[tp]}: {inventoryReport.movementsByType[tp].count} ({inventoryReport.movementsByType[tp].units} u.)
                  </span>
                ))}
              </div>
            </div>
          </>
        )}

        {tab === 'audit' && permissions.canViewAudit && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select className="select" value={auditUser} onChange={(e) => setAuditUser(e.target.value)}>
                <option value="">Todos los usuarios</option>
                {auditUsers.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
              <select className="select" value={auditDevice} onChange={(e) => setAuditDevice(e.target.value)}>
                <option value="">Todas las terminales</option>
                {auditDevices.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <select className="select" value={auditEntity} onChange={(e) => setAuditEntity(e.target.value)}>
                <option value="">Todas las operaciones</option>
                <option value="sale">Ventas / Devoluciones</option>
                <option value="purchase">Compras</option>
                <option value="supplier">Proveedores</option>
                <option value="customer">Clientes / Cta. Cte.</option>
                <option value="cash">Caja</option>
                <option value="inventory">Inventario</option>
                <option value="product">Productos</option>
                <option value="settings">Configuración</option>
              </select>
              <input
                type="text"
                className="input"
                placeholder="Buscar acción o detalle..."
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
              />
            </div>

            <div className="table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Terminal</th>
                    <th>Usuario</th>
                    <th>Entidad</th>
                    <th>Acción</th>
                    <th>Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAudit.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                        Sin registros de auditoría para los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    filteredAudit.map((a) => (
                      <tr key={a.id}>
                        <td>{formatDateTimeAR(a.created_at)}</td>
                        <td>{a.device_id || '—'}</td>
                        <td>{a.user_name}</td>
                        <td>{a.entity_type}</td>
                        <td><strong>{a.action}</strong></td>
                        <td style={{ fontSize: '0.8rem', maxWidth: 340, wordBreak: 'break-word' }}>
                          {JSON.stringify(a.details)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
