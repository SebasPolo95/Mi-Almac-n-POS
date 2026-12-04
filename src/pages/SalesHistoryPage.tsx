import React, { useMemo, useState } from 'react';
import { Receipt, RotateCcw, Ban, Search } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PAYMENT_METHOD_LABELS, Sale } from '../types';
import { voidOrReturnSale } from '../db/repository';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { TicketModal } from '../components/TicketModal';

export const SalesHistoryPage: React.FC = () => {
  const { sales, settings, currentUser, permissions, refreshData, triggerSync, notify } = useApp();
  const [search, setSearch] = useState('');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [voidTarget, setVoidTarget] = useState<{ sale: Sale; mode: 'voided' | 'returned' } | null>(null);
  const [reason, setReason] = useState('');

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

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    try {
      await voidOrReturnSale(
        voidTarget.sale.id,
        voidTarget.mode,
        reason,
        currentUser?.full_name || 'Admin'
      );
      setVoidTarget(null);
      setReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Operación registrada en auditoría y stock reintegrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo procesar.', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={18} style={{ position: 'absolute', left: 12, top: 13, color: '#64748b' }} />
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
                filtered.map((s) => (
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
                            ? 'badge-success'
                            : s.status === 'voided'
                            ? 'badge-danger'
                            : 'badge-warning'
                        }`}
                      >
                        {s.status === 'completed' ? 'Confirmada' : s.status === 'voided' ? 'Anulada' : 'Devuelta'}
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
                              style={{ minHeight: 34, padding: '4px 10px', color: '#d97706' }}
                              onClick={() => setVoidTarget({ sale: s, mode: 'returned' })}
                              title="Registrar Devolución"
                            >
                              <RotateCcw size={15} />
                            </button>
                            <button
                              className="btn btn-outline"
                              style={{ minHeight: 34, padding: '4px 10px', color: '#dc2626' }}
                              onClick={() => setVoidTarget({ sale: s, mode: 'voided' })}
                              title="Anular Venta"
                            >
                              <Ban size={15} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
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

      {voidTarget && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmVoid} style={{ maxWidth: 440 }}>
            <h3 style={{ marginTop: 0 }}>
              {voidTarget.mode === 'voided' ? 'Anular Venta' : 'Registrar Devolución'} ({voidTarget.sale.receipt_number})
            </h3>
            <p style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
              Las ventas confirmadas nunca se eliminan del historial. Al confirmar, se reintegrará el stock de los productos y quedará registro en auditoría.
            </p>
            <label className="label">Motivo obligatorio</label>
            <input
              className="input"
              required
              placeholder="Ej: Error de cobro, producto devuelto por cliente..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <button type="button" className="btn btn-outline" onClick={() => setVoidTarget(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-danger">
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
