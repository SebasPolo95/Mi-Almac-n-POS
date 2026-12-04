import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { CASH_MOVEMENT_LABELS, PAYMENT_METHOD_LABELS, PaymentMethod } from '../types';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { downloadCSV } from '../utils/csv';

type RangeFilter = 'daily' | 'weekly' | 'monthly';

export const ReportsPage: React.FC = () => {
  const { sales, products, cashMovements } = useApp();
  const [range, setRange] = useState<RangeFilter>('daily');

  const cutoffDate = useMemo(() => {
    const d = new Date();
    if (range === 'daily') {
      d.setHours(0, 0, 0, 0);
    } else if (range === 'weekly') {
      d.setDate(d.getDate() - 7);
      d.setHours(0, 0, 0, 0);
    } else {
      d.setDate(1);
      d.setHours(0, 0, 0, 0);
    }
    return d;
  }, [range]);

  const filteredSales = useMemo(
    () =>
      sales.filter(
        (s) => s.status === 'completed' && new Date(s.created_at) >= cutoffDate
      ),
    [sales, cutoffDate]
  );

  const totalRevenue = useMemo(
    () => filteredSales.reduce((acc, s) => acc + s.total, 0),
    [filteredSales]
  );
  const totalCost = useMemo(
    () => filteredSales.reduce((acc, s) => acc + s.total_cost, 0),
    [filteredSales]
  );
  const grossProfit = totalRevenue - totalCost;

  const paymentSummary = useMemo(() => {
    const map: Record<PaymentMethod, number> = {
      efectivo: 0,
      transferencia: 0,
      mercadopago: 0,
      debito: 0,
      credito: 0,
    };
    for (const s of filteredSales) {
      for (const p of s.payments) {
        if (p.method === 'efectivo') {
          map.efectivo += Math.max(0, p.amount - s.change_given);
        } else {
          map[p.method] += p.amount;
        }
      }
    }
    return map;
  }, [filteredSales]);

  const productRanking = useMemo(() => {
    const qtyMap = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const p of products.filter((pr) => pr.active)) {
      qtyMap.set(p.id, { name: p.name, qty: 0, revenue: 0 });
    }
    for (const s of filteredSales) {
      for (const it of s.items) {
        const cur = qtyMap.get(it.product_id) || { name: it.product_name, qty: 0, revenue: 0 };
        cur.qty += it.quantity;
        cur.revenue += it.subtotal;
        qtyMap.set(it.product_id, cur);
      }
    }
    const list = Array.from(qtyMap.values());
    const top = [...list].sort((a, b) => b.qty - a.qty).slice(0, 10);
    const bottom = [...list].sort((a, b) => a.qty - b.qty).slice(0, 10);
    return { top, bottom };
  }, [filteredSales, products]);

  const filteredCashMovs = useMemo(
    () => cashMovements.filter((m) => new Date(m.created_at) >= cutoffDate),
    [cashMovements, cutoffDate]
  );

  const handleExportReport = () => {
    const lines = [
      'fecha;comprobante;cajero;total;costo;ganancia_bruta',
      ...filteredSales.map(
        (s) =>
          `${formatDateTimeAR(s.created_at)};${s.receipt_number};${s.user_name};${s.total};${s.total_cost};${(s.total - s.total_cost).toFixed(2)}`
      ),
    ];
    downloadCSV(`reporte_ventas_${range}.csv`, '\uFEFF' + lines.join('\n'));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className={`btn ${range === 'daily' ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setRange('daily')}
          >
            Hoy (Diario)
          </button>
          <button
            className={`btn ${range === 'weekly' ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setRange('weekly')}
          >
            Últimos 7 días
          </button>
          <button
            className={`btn ${range === 'monthly' ? 'btn-primary' : 'btn-outline'}`}
            onClick={() => setRange('monthly')}
          >
            Mes actual
          </button>
        </div>
        <button className="btn btn-outline" onClick={handleExportReport}>
          <Download size={17} /> Exportar CSV
        </button>
      </div>

      <div className="grid-kpis">
        <div className="card">
          <div className="kpi-label">Ventas del período</div>
          <div className="kpi-value" style={{ color: 'var(--accent)' }}>{formatARS(totalRevenue)}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{filteredSales.length} operaciones</div>
        </div>
        <div className="card">
          <div className="kpi-label">Costos de mercadería</div>
          <div className="kpi-value">{formatARS(totalCost)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Ganancia bruta</div>
          <div className="kpi-value" style={{ color: 'var(--info)' }}>{formatARS(grossProfit)}</div>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            Margen real: {totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(1) : '0'}%
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Desglose por Medios de Pago</h3>
          <table>
            <thead>
              <tr>
                <th>Medio de pago</th>
                <th className="text-right">Total recaudado</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(paymentSummary) as PaymentMethod[]).map((m) => (
                <tr key={m}>
                  <td>{PAYMENT_METHOD_LABELS[m]}</td>
                  <td className="text-right"><strong>{formatARS(paymentSummary[m])}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Movimientos de Caja del Período</h3>
          <div className="table-wrap" style={{ maxHeight: 240, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tipo</th>
                  <th>Motivo</th>
                  <th className="text-right">Monto</th>
                </tr>
              </thead>
              <tbody>
                {filteredCashMovs.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                      Sin movimientos de caja en este período.
                    </td>
                  </tr>
                ) : (
                  filteredCashMovs.map((cm) => (
                    <tr key={cm.id}>
                      <td>{formatDateTimeAR(cm.created_at)}</td>
                      <td>{CASH_MOVEMENT_LABELS[cm.type]}</td>
                      <td>{cm.reason}</td>
                      <td className="text-right">{formatARS(cm.amount)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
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
              {productRanking.top.map((p, i) => (
                <tr key={i}>
                  <td>{p.name}</td>
                  <td className="text-right"><strong>{p.qty}</strong></td>
                  <td className="text-right">{formatARS(p.revenue)}</td>
                </tr>
              ))}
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
              {productRanking.bottom.map((p, i) => (
                <tr key={i}>
                  <td>{p.name}</td>
                  <td className="text-right">{p.qty}</td>
                  <td className="text-right">{formatARS(p.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
