import React, { useMemo, useState } from 'react';
import { LockOpen, Lock, PlusCircle, MinusCircle } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  CASH_MOVEMENT_LABELS,
  CashMovementType,
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
} from '../types';
import { addCashMovement, closeCashSession, openCashSession } from '../db/repository';
import { formatARS, formatDateTimeAR } from '../utils/format';

export const CashPage: React.FC = () => {
  const {
    openCashSession: currentSession,
    cashAvailableNow,
    cashSessions,
    cashMovements,
    sales,
    currentUser,
    permissions,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  const [openingAmount, setOpeningAmount] = useState<number>(0);
  const [countedCash, setCountedCash] = useState<number>(0);
  const [closeNotes, setCloseNotes] = useState('');

  const [movType, setMovType] = useState<CashMovementType>('expense');
  const [movAmount, setMovAmount] = useState<number>(0);
  const [movReason, setMovReason] = useState('');

  // Separación clara entre efectivo y pagos electrónicos en la sesión actual
  const sessionPaymentBreakdown = useMemo(() => {
    const totals: Record<PaymentMethod, number> = {
      efectivo: 0,
      transferencia: 0,
      mercadopago: 0,
      debito: 0,
      credito: 0,
    };
    if (!currentSession) return totals;

    for (const s of sales) {
      if (s.status !== 'completed' || s.cash_session_id !== currentSession.id) continue;
      for (const p of s.payments) {
        if (p.method === 'efectivo') {
          totals.efectivo += Math.max(0, p.amount - s.change_given);
        } else {
          totals[p.method] += p.amount;
        }
      }
    }
    return totals;
  }, [currentSession, sales]);

  const electronicTotal =
    sessionPaymentBreakdown.transferencia +
    sessionPaymentBreakdown.mercadopago +
    sessionPaymentBreakdown.debito +
    sessionPaymentBreakdown.credito;

  const currentMovements = useMemo(
    () => (currentSession ? cashMovements.filter((m) => m.session_id === currentSession.id) : []),
    [currentSession, cashMovements]
  );

  const closedSessions = useMemo(
    () => cashSessions.filter((s) => s.status === 'closed').slice().reverse(),
    [cashSessions]
  );

  const handleOpenCash = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canManageCash) {
      notify('No tenés permisos para abrir caja.', 'error');
      return;
    }
    try {
      await openCashSession(openingAmount, currentUser?.full_name || 'Usuario');
      setOpeningAmount(0);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Caja abierta correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al abrir caja.', 'error');
    }
  };

  const handleAddMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSession) return;
    try {
      await addCashMovement({
        sessionId: currentSession.id,
        type: movType,
        amount: movAmount,
        reason: movReason,
        userName: currentUser?.full_name || 'Usuario',
      });
      setMovAmount(0);
      setMovReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Movimiento de caja registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al registrar movimiento.', 'error');
    }
  };

  const handleCloseCash = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSession) return;
    try {
      await closeCashSession({
        sessionId: currentSession.id,
        countedCash,
        expectedCash: cashAvailableNow,
        userName: currentUser?.full_name || 'Usuario',
        notes: closeNotes,
      });
      setCountedCash(0);
      setCloseNotes('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Cierre de caja registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al cerrar caja.', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!currentSession ? (
        <form className="card" onSubmit={handleOpenCash} style={{ maxWidth: 480, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <LockOpen size={20} color="#059669" /> Apertura de Caja
          </h3>
          <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
            Ingresá el monto inicial en efectivo (cambio en caja) para comenzar el turno.
          </p>
          <div>
            <label className="label">Monto inicial en efectivo ($ ARS)</label>
            <input
              type="number"
              step="0.01"
              min={0}
              className="input"
              value={openingAmount}
              onChange={(e) => setOpeningAmount(Math.max(0, Number(e.target.value) || 0))}
              required
            />
          </div>
          <button type="submit" className="btn btn-accent btn-lg">
            Abrir Caja
          </button>
        </form>
      ) : (
        <>
          {/* Resumen separado: Efectivo vs Pagos electrónicos */}
          <div className="grid-kpis">
            <div className="card">
              <div className="kpi-label">Efectivo inicial</div>
              <div className="kpi-value">{formatARS(currentSession.opening_amount)}</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Abierta: {formatDateTimeAR(currentSession.opened_at)}
              </div>
            </div>

            <div className="card">
              <div className="kpi-label">Ventas en Efectivo (neto)</div>
              <div className="kpi-value" style={{ color: 'var(--accent)' }}>
                {formatARS(sessionPaymentBreakdown.efectivo)}
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Ingresos físicos a cajón
              </div>
            </div>

            <div className="card">
              <div className="kpi-label">Efectivo esperado en caja</div>
              <div className="kpi-value">{formatARS(cashAvailableNow)}</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Inicial + ventas efvo. + ingresos - egresos/retiros
              </div>
            </div>

            <div className="card">
              <div className="kpi-label">Pagos electrónicos (No en cajón)</div>
              <div className="kpi-value" style={{ color: 'var(--info)' }}>
                {formatARS(electronicTotal)}
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 4 }}>
                MP: {formatARS(sessionPaymentBreakdown.mercadopago)} • Transf: {formatARS(sessionPaymentBreakdown.transferencia)} • Tarj: {formatARS(sessionPaymentBreakdown.debito + sessionPaymentBreakdown.credito)}
              </div>
            </div>
          </div>

          <div className="grid-2">
            {/* Movimientos manuales */}
            <form className="card" onSubmit={handleAddMovement} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h3 style={{ margin: 0 }}>Ingresos, Egresos y Retiros</h3>
              <div>
                <label className="label">Tipo de movimiento</label>
                <select
                  className="select"
                  value={movType}
                  onChange={(e) => setMovType(e.target.value as CashMovementType)}
                >
                  <option value="income">Ingreso de efectivo</option>
                  <option value="expense">Egreso / Pago de gasto</option>
                  <option value="withdrawal">Retiro de caja</option>
                </select>
              </div>
              <div>
                <label className="label">Monto ($ ARS)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  className="input"
                  value={movAmount || ''}
                  onChange={(e) => setMovAmount(Number(e.target.value) || 0)}
                  required
                />
              </div>
              <div>
                <label className="label">Motivo</label>
                <input
                  className="input"
                  placeholder="Ej: Pago a proveedor de pan, retiro dueño, cambio..."
                  value={movReason}
                  onChange={(e) => setMovReason(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary">
                {movType === 'income' ? <PlusCircle size={18} /> : <MinusCircle size={18} />}
                Registrar {CASH_MOVEMENT_LABELS[movType]}
              </button>
            </form>

            {/* Cierre de caja */}
            <form className="card" onSubmit={handleCloseCash} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Lock size={19} color="#dc2626" /> Cierre de Caja
              </h3>
              <div style={{ padding: 10, borderRadius: 8, background: 'var(--surface-alt)', fontSize: '0.9rem' }}>
                <div>Efectivo esperado en sistema: <strong>{formatARS(cashAvailableNow)}</strong></div>
                <div>Pagos electrónicos del turno: <strong>{formatARS(electronicTotal)}</strong></div>
              </div>
              <div>
                <label className="label">Efectivo contado físicamente ($ ARS)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  className="input"
                  value={countedCash}
                  onChange={(e) => setCountedCash(Number(e.target.value) || 0)}
                  required
                />
                <div style={{ fontSize: '0.84rem', marginTop: 4, fontWeight: 700, color: countedCash - cashAvailableNow === 0 ? 'var(--accent)' : 'var(--danger)' }}>
                  Diferencia: {formatARS(countedCash - cashAvailableNow)}
                </div>
              </div>
              <div>
                <label className="label">Observaciones del cierre</label>
                <input
                  className="input"
                  placeholder="Opcional..."
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-danger btn-lg">
                Cerrar Caja y Guardar Arqueo
              </button>
            </form>
          </div>

          {currentMovements.length > 0 && (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Movimientos de la caja actual</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Tipo</th>
                      <th>Motivo</th>
                      <th>Usuario</th>
                      <th className="text-right">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentMovements.map((m) => (
                      <tr key={m.id}>
                        <td>{formatDateTimeAR(m.created_at)}</td>
                        <td>{CASH_MOVEMENT_LABELS[m.type]}</td>
                        <td>{m.reason}</td>
                        <td>{m.user_name}</td>
                        <td className="text-right" style={{ fontWeight: 700, color: m.type === 'income' ? 'var(--accent)' : 'var(--danger)' }}>
                          {m.type === 'income' ? '+' : '-'}{formatARS(m.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Historial de cierres */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Historial de Cierres de Caja</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Apertura</th>
                <th>Cierre</th>
                <th>Cajero</th>
                <th className="text-right">Esperado</th>
                <th className="text-right">Contado</th>
                <th className="text-right">Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {closedSessions.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                    Todavía no hay cierres de caja registrados.
                  </td>
                </tr>
              ) : (
                closedSessions.map((s) => (
                  <tr key={s.id}>
                    <td>{formatDateTimeAR(s.opened_at)}</td>
                    <td>{s.closed_at ? formatDateTimeAR(s.closed_at) : '—'}</td>
                    <td>{s.closed_by || s.opened_by}</td>
                    <td className="text-right">{formatARS(s.expected_cash || 0)}</td>
                    <td className="text-right">{formatARS(s.counted_cash || 0)}</td>
                    <td className="text-right">
                      <span className={`badge ${(s.difference || 0) === 0 ? 'badge-success' : 'badge-danger'}`}>
                        {formatARS(s.difference || 0)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
