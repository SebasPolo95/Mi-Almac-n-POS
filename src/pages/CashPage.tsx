import { AiAssistantCard } from '../components/AiAssistantCard';
import React, { useMemo, useState } from 'react';
import { LockOpen, Lock, PlusCircle, MinusCircle, Printer } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  CASH_MOVEMENT_LABELS,
  CashMovementType,
  CashSession,
  PaymentMethod,
} from '../types';
import { addCashMovement, closeCashSession, openCashSession } from '../db/repository';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { computeCashSessionSummary } from '../utils/posCalculations';
import { CashCloseModal } from '../components/CashCloseModal';

export const CashPage: React.FC = () => {
  const {
    openCashSession: currentSession,
    cashAvailableNow,
    cashSessions,
    cashMovements,
    sales,
    saleReturns,
    settings,
    currentUser,
    permissions,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  // Usamos strings para que nunca aparezca un "0" trabado adelante al escribir
  const [openingAmount, setOpeningAmount] = useState<string>('');
  const [countedCash, setCountedCash] = useState<string>('');
  const [closeNotes, setCloseNotes] = useState('');

  const [movType, setMovType] = useState<CashMovementType>('expense');
  const [movAmount, setMovAmount] = useState<string>('');
  const [movReason, setMovReason] = useState('');
  const [submittingOpen, setSubmittingOpen] = useState(false);
  const [submittingClose, setSubmittingClose] = useState(false);
  const [selectedClosedSession, setSelectedClosedSession] = useState<CashSession | null>(null);

  // Resumen centralizado de la sesión actual (ventas, devoluciones parciales en efectivo y movimientos)
  const sessionSummary = useMemo(() => {
    if (!currentSession) return null;
    return computeCashSessionSummary({
      session: currentSession,
      sales,
      saleReturns,
      cashMovements,
    });
  }, [currentSession, sales, saleReturns, cashMovements]);

  const sessionPaymentBreakdown: Record<PaymentMethod, number> = sessionSummary?.paymentsByMethod || {
    efectivo: 0,
    transferencia: 0,
    mercadopago: 0,
    debito: 0,
    credito: 0,
    cuenta_corriente: 0,
  };

  const electronicTotal = sessionSummary?.electronicTotal || 0;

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
    if (submittingOpen) return;
    if (!permissions.canManageCash) {
      notify('No tenés permisos para abrir caja.', 'error');
      return;
    }
    const parsed = Math.max(0, Number(openingAmount.replace(',', '.')) || 0);
    setSubmittingOpen(true);
    try {
      await openCashSession(parsed, currentUser?.full_name || 'Usuario');
      setOpeningAmount('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Caja abierta correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al abrir caja.', 'error');
    } finally {
      setSubmittingOpen(false);
    }
  };

  const handleAddMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentSession) return;
    const parsed = Number(movAmount.replace(',', '.')) || 0;
    try {
      await addCashMovement({
        sessionId: currentSession.id,
        type: movType,
        amount: parsed,
        reason: movReason,
        userName: currentUser?.full_name || 'Usuario',
      });
      setMovAmount('');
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
    if (!currentSession || submittingClose) return;
    const parsedCounted = Math.max(0, Number(countedCash.replace(',', '.')) || 0);
    setSubmittingClose(true);
    try {
      const closed = await closeCashSession({
        sessionId: currentSession.id,
        countedCash: parsedCounted,
        expectedCash: sessionSummary?.expectedCash ?? cashAvailableNow,
        userName: currentUser?.full_name || 'Usuario',
        notes: closeNotes,
      });
      setCountedCash('');
      setCloseNotes('');
      setSelectedClosedSession(closed);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Cierre de caja registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al cerrar caja.', 'error');
    } finally {
      setSubmittingClose(false);
    }
  };

  const numericCounted = Number(countedCash.replace(',', '.')) || 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <AiAssistantCard role="analista_caja" />
      {!currentSession ? (
        <form className="card" onSubmit={handleOpenCash} style={{ maxWidth: 480, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <LockOpen size={20} color="var(--accent)" /> Apertura de Caja
          </h3>
          <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
            Ingresá el monto inicial en efectivo (cambio en caja) para comenzar el turno.
          </p>
          <div>
            <label className="label">Monto inicial en efectivo ($ ARS)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min={0}
              className="input"
              placeholder="Ej: 10000"
              value={openingAmount}
              onChange={(e) => setOpeningAmount(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-accent btn-lg" disabled={submittingOpen}>
            {submittingOpen ? 'Abriendo...' : 'Abrir Caja'}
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
                {formatARS(sessionSummary?.cashSalesNet ?? sessionPaymentBreakdown.efectivo)}
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {(sessionSummary?.cashReturnsTotal || 0) > 0
                  ? `Bruto ${formatARS(sessionSummary?.cashSalesGross || 0)} − Dev. ${formatARS(sessionSummary?.cashReturnsTotal || 0)}`
                  : 'Ingresos físicos a cajón'}
              </div>
            </div>

            <div className="card">
              <div className="kpi-label">Efectivo esperado en caja</div>
              <div className="kpi-value">{formatARS(sessionSummary?.expectedCash ?? cashAvailableNow)}</div>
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
                  inputMode="decimal"
                  step="0.01"
                  min={0.01}
                  className="input"
                  placeholder="Ej: 2500"
                  value={movAmount}
                  onChange={(e) => setMovAmount(e.target.value)}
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
                <Lock size={19} color="var(--danger)" /> Cierre de Caja
              </h3>
              <div style={{ padding: 10, borderRadius: 8, background: 'var(--surface-alt)', fontSize: '0.9rem' }}>
                <div>Efectivo esperado en sistema: <strong>{formatARS(sessionSummary?.expectedCash ?? cashAvailableNow)}</strong></div>
                {(sessionSummary?.cashReturnsTotal || 0) > 0 && (
                  <div style={{ color: 'var(--danger)' }}>
                    Devoluciones en efectivo: <strong>-{formatARS(sessionSummary?.cashReturnsTotal || 0)}</strong>
                  </div>
                )}
                <div>Pagos electrónicos del turno: <strong>{formatARS(electronicTotal)}</strong></div>
              </div>
              <div>
                <label className="label">Efectivo contado físicamente ($ ARS)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min={0}
                  className="input"
                  placeholder="Contá los billetes e ingresá el total"
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  required
                />
                <div style={{ fontSize: '0.84rem', marginTop: 4, fontWeight: 700, color: numericCounted - cashAvailableNow === 0 ? 'var(--accent)' : 'var(--danger)' }}>
                  Diferencia: {formatARS(numericCounted - cashAvailableNow)}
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
              <button type="submit" className="btn btn-danger btn-lg" disabled={submittingClose}>
                {submittingClose ? 'Cerrando caja...' : 'Cerrar Caja y Guardar Arqueo'}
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
                <th className="text-right">Arqueo</th>
              </tr>
            </thead>
            <tbody>
              {closedSessions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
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
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: 32, padding: '4px 10px' }}
                        onClick={() => setSelectedClosedSession(s)}
                        title="Ver / Imprimir cierre de caja"
                      >
                        <Printer size={14} /> Imprimir
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedClosedSession && (
        <CashCloseModal
          session={selectedClosedSession}
          settings={settings}
          onClose={() => setSelectedClosedSession(null)}
        />
      )}
    </div>
  );
};

