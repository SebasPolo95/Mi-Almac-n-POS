import React, { useMemo, useState } from 'react';
import { Receipt, RotateCcw, Ban, Search } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PAYMENT_METHOD_LABELS, Sale } from '../types';
import { registerPartialReturn, voidOrReturnSale } from '../db/repository';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { TicketModal } from '../components/TicketModal';

export const SalesHistoryPage: React.FC = () => {
  const { sales, saleReturns, openCashSession, settings, currentUser, permissions, refreshData, triggerSync, notify } = useApp();
  const [search, setSearch] = useState('');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [returnTarget, setReturnTarget] = useState<Sale | null>(null);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const returnsBySale = useMemo(() => {
    const map = new Map<string, { totalRefund: number; byItem: Record<string, number> }>();
    for (const r of saleReturns) {
      const entry = map.get(r.sale_id) || { totalRefund: 0, byItem: {} };
      entry.totalRefund = Number((entry.totalRefund + r.total_refund).toFixed(2));
      for (const it of r.items) {
        entry.byItem[it.sale_item_id] = Number(((entry.byItem[it.sale_item_id] || 0) + it.quantity).toFixed(3));
      }
      map.set(r.sale_id, entry);
    }
    return map;
  }, [saleReturns]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sales;
    return sales.filter(
      (s) =>
        s.receipt_number.toLowerCase().includes(q) ||
        s.user_name.toLowerCase().includes(q) ||
        s.items.some((i) => i.product_name.toLowerCase().includes(q))
    );
  }, [sales, search]);

  const openPartialReturnModal = (sale: Sale) => {
    const init: Record<string, string> = {};
    for (const it of sale.items) {
      init[it.id || it.product_id] = '';
    }
    setReturnQuantities(init);
    setReason('');
    setReturnTarget(sale);
  };

  const partialReturnPreview = useMemo(() => {
    if (!returnTarget) return { items: [] as { saleItemId: string; quantity: number }[], totalRefund: 0 };
    const alreadyMap = returnsBySale.get(returnTarget.id)?.byItem || {};
    const grossSubtotal = returnTarget.items.reduce(
      (acc, it) => acc + Math.max(0, it.quantity * it.unit_price - (it.discount || 0)),
      0
    );
    const globalDiscount = Math.max(0, grossSubtotal - returnTarget.total);

    const items: { saleItemId: string; quantity: number }[] = [];
    let totalRefund = 0;

    for (const it of returnTarget.items) {
      const key = it.id || it.product_id;
      const qty = Number((returnQuantities[key] || '').replace(',', '.')) || 0;
      const avail = Number((it.quantity - (alreadyMap[key] || 0)).toFixed(3));
      if (qty > 0 && qty <= avail + 0.0001) {
        const soldQty = it.quantity || 1;
        const itemNetLine = Math.max(0, soldQty * it.unit_price - (it.discount || 0));
        const itemGlobalShare = grossSubtotal > 0 ? (itemNetLine / grossSubtotal) * globalDiscount : 0;
        const effectiveNet = Math.max(0, itemNetLine - itemGlobalShare);
        const refund = Number(((effectiveNet / soldQty) * qty).toFixed(2));
        totalRefund = Number((totalRefund + refund).toFixed(2));
        items.push({ saleItemId: key, quantity: qty });
      }
    }

    return { items, totalRefund };
  }, [returnTarget, returnQuantities, returnsBySale]);

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openCashSession) {
      notify('Abrí la caja antes de anular una venta.', 'error');
      return;
    }
    if (!voidTarget || submitting) return;
    setSubmitting(true);
    try {
      const hadCash = voidTarget.payments.some((p) => p.method === 'efectivo') && !openCashSession;
      await voidOrReturnSale(
        voidTarget.id,
        'voided',
        reason,
        currentUser?.full_name || 'Admin'
      );
      setVoidTarget(null);
      setReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify(
        hadCash
          ? 'Anulación registrada. Sin caja abierta: el egreso de efectivo quedó en auditoría sin alterar cierres históricos.'
          : 'Anulación registrada en auditoría, stock y cuentas actualizadas.',
        'success'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo procesar.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPartialReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTarget || submitting) return;
    if (partialReturnPreview.items.length === 0) {
      notify('Ingresá al menos una cantidad válida a devolver.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const ret = await registerPartialReturn({
        saleId: returnTarget.id,
        items: partialReturnPreview.items,
        reason,
        userName: currentUser?.full_name || 'Admin',
      });
      setReturnTarget(null);
      setReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify(`Devolución parcial registrada (${formatARS(ret.total_refund)}) y stock reintegrado.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo registrar la devolución.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={18} style={{ position: 'absolute', left: 12, top: 13, color: 'var(--text-muted)' }} />
          <input
            className="input"
            style={{ paddingLeft: 38 }}
            placeholder="Buscar por N° de comprobante, cajero o producto..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      <div className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Comprobante</th>
                <th>Fecha</th>
                <th>Medios de pago</th>
                <th>Estado</th>
                <th>Sync</th>
                <th className="text-right">Total</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                    No hay comprobantes registrados.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const retSummary = returnsBySale.get(s.id);
                  return (
                    <tr key={s.id}>
                      <td><strong>{s.receipt_number}</strong></td>
                      <td>{formatDateTimeAR(s.created_at)}</td>
                      <td style={{ fontSize: '0.82rem' }}>
                        {s.payments.map((p) => `${PAYMENT_METHOD_LABELS[p.method]} (${formatARS(p.amount)})`).join(', ')}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            s.status === 'completed'
                              ? retSummary
                                ? 'badge-warning'
                                : 'badge-success'
                              : s.status === 'voided'
                              ? 'badge-danger'
                              : 'badge-warning'
                          }`}
                        >
                          {s.status === 'completed'
                            ? retSummary
                              ? `Dev. parcial (-${formatARS(retSummary.totalRefund)})`
                              : 'Confirmada'
                            : s.status === 'voided'
                            ? 'Anulada'
                            : 'Devuelta'}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${s.synced ? 'badge-success' : 'badge-warning'}`}>
                          {s.synced ? 'Sincronizada' : 'Local'}
                        </span>
                      </td>
                      <td className="text-right"><strong>{formatARS(s.total)}</strong></td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 34, padding: '4px 10px' }}
                            onClick={() => setSelectedSale(s)}
                            title="Ver / Imprimir Comprobante"
                          >
                            <Receipt size={15} />
                          </button>
                          {s.status === 'completed' && permissions.canVoidSales && (
                            <>
                              <button
                                className="btn btn-outline"
                                style={{ minHeight: 34, padding: '4px 10px', color: 'var(--warning)' }}
                                onClick={() => openPartialReturnModal(s)}
                                title="Devolución parcial por producto"
                              >
                                <RotateCcw size={15} />
                              </button>
                              {!retSummary && (
                                <button
                                  className="btn btn-outline"
                                  style={{ minHeight: 34, padding: '4px 10px', color: 'var(--danger)' }}
                                  onClick={() => {
                                    setReason('');
                                    setVoidTarget(s);
                                  }}
                                  disabled={!openCashSession}
                                  title={openCashSession ? "Anular Venta" : "Abrí la caja para anular"}
                                >
                                  <Ban size={15} />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedSale && (
        <TicketModal
          sale={selectedSale}
          settings={settings}
          onClose={() => setSelectedSale(null)}
        />
      )}

      {returnTarget && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmPartialReturn} style={{ maxWidth: 620 }}>
            <h3 style={{ marginTop: 0 }}>
              Devolución Parcial ({returnTarget.receipt_number})
            </h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)', marginTop: 0 }}>
              La venta original se conserva intacta. Se calculará el reintegro según el precio y descuento originales de cada ítem y se reintegrará el stock por movimiento de inventario.
            </p>

            <div className="table-wrap" style={{ marginBottom: 14 }}>
              <table>
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className="text-right">Vendido</th>
                    <th className="text-right">Disponible</th>
                    <th className="text-right">Precio orig.</th>
                    <th className="text-right">Devolver</th>
                  </tr>
                </thead>
                <tbody>
                  {returnTarget.items.map((it) => {
                    const key = it.id || it.product_id;
                    const already = returnsBySale.get(returnTarget.id)?.byItem[key] || 0;
                    const available = Number((it.quantity - already).toFixed(3));
                    return (
                      <tr key={key}>
                        <td>
                          <strong>{it.product_name}</strong>
                          {it.discount > 0 && (
                            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                              Desc. ítem: {formatARS(it.discount)}
                            </div>
                          )}
                        </td>
                        <td className="text-right">{it.quantity}</td>
                        <td className="text-right">{available}</td>
                        <td className="text-right">{formatARS(it.unit_price)}</td>
                        <td className="text-right" style={{ width: 100 }}>
                          <input
                            type="number"
                            step="0.001"
                            min={0}
                            max={available}
                            disabled={available <= 0}
                            className="input"
                            style={{ minHeight: 34, padding: '4px 8px', textAlign: 'right' }}
                            placeholder="0"
                            value={returnQuantities[key] || ''}
                            onChange={(e) =>
                              setReturnQuantities((prev) => ({ ...prev, [key]: e.target.value }))
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 8, background: 'var(--surface-alt)', marginBottom: 12 }}>
              <span>Reintegro calculado:</span>
              <strong style={{ fontSize: '1.05rem', color: 'var(--warning)' }}>{formatARS(partialReturnPreview.totalRefund)}</strong>
            </div>

            <label className="label">Motivo obligatorio *</label>
            <input
              className="input"
              required
              placeholder="Ej: Producto vencido, cambio por otro artículo..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              autoFocus
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <button type="button" className="btn btn-outline" onClick={() => setReturnTarget(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Registrando...' : 'Confirmar Devolución'}
              </button>
            </div>
          </form>
        </div>
      )}

      {voidTarget && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmVoid} style={{ maxWidth: 440 }}>
            <h3 style={{ marginTop: 0 }}>
              Anular Venta ({voidTarget.receipt_number})
            </h3>
            <p style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
              Las ventas confirmadas nunca se eliminan del historial. Al confirmar, se reintegrará el stock de los productos y quedará registro en auditoría.
            </p>
            <label className="label">Motivo obligatorio *</label>
            <input
              className="input"
              required
              placeholder="Ej: Error de cobro..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <button type="button" className="btn btn-outline" onClick={() => setVoidTarget(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-danger" disabled={submitting}>
                {submitting ? 'Procesando...' : 'Confirmar Anulación'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
