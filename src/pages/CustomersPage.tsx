import React, { useMemo, useState } from 'react';
import { Users, Plus, DollarSign, History, Edit2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Customer, PAYMENT_METHOD_LABELS, PaymentMethod } from '../types';
import { registerCustomerPayment, upsertCustomer } from '../db/repository';
import { formatARS, formatDateTimeAR, generateUUID } from '../utils/format';

const PAY_METHODS: Exclude<PaymentMethod, 'cuenta_corriente'>[] = [
  'efectivo',
  'transferencia',
  'mercadopago',
  'debito',
  'credito',
];

export const CustomersPage: React.FC = () => {
  const {
    customers,
    customerMovements,
    openCashSession,
    currentUser,
    permissions,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  const [editing, setEditing] = useState<Omit<Customer, 'balance' | 'created_at' | 'updated_at'> | null>(null);
  const [payTarget, setPayTarget] = useState<Customer | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<Exclude<PaymentMethod, 'cuenta_corriente'>>('efectivo');
  const [payReason, setPayReason] = useState('');
  const [ledgerCustomerId, setLedgerCustomerId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  const selectedLedger = useMemo(() => {
    if (!ledgerCustomerId) return customerMovements;
    return customerMovements.filter((m) => m.customer_id === ledgerCustomerId);
  }, [customerMovements, ledgerCustomerId]);

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || submitting) return;
    setSubmitting(true);
    try {
      await upsertCustomer(editing, currentUser?.full_name || 'Admin');
      setEditing(null);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Cliente guardado correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al guardar cliente.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget || submitting) return;
    setSubmitting(true);
    try {
      const amount = Number(payAmount.replace(',', '.')) || 0;
      await registerCustomerPayment({
        customerId: payTarget.id,
        amount,
        paymentMethod: payMethod,
        cashSessionId: openCashSession?.id || null,
        reason: payReason,
        userName: currentUser?.full_name || 'Cajero',
      });
      setPayTarget(null);
      setPayAmount('');
      setPayReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Cobro de cuenta corriente registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al registrar cobro.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Users size={20} /> Clientes y Cuentas Corrientes
        </h3>
        {permissions.canManageCustomers && (
          <button
            className="btn btn-accent"
            onClick={() =>
              setEditing({
                id: generateUUID(),
                name: '',
                dni_cuit: '',
                phone: '',
                email: '',
                address: '',
                credit_limit: 0,
                notes: '',
                active: true,
              })
            }
          >
            <Plus size={17} /> Nuevo Cliente
          </button>
        )}
      </div>

      <div className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Cliente</th>
                <th>DNI / Tel.</th>
                <th className="text-right">Límite Crédito</th>
                <th className="text-right">Saldo Deuda</th>
                <th className="text-right">Disponible</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {customers.length === 0 ? (
                <tr><td colSpan={6} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>No hay clientes cargados.</td></tr>
              ) : (
                customers.map((c) => {
                  const avail = Number((c.credit_limit - c.balance).toFixed(2));
                  return (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.name}</strong>
                        {!c.active && <span className="badge badge-neutral" style={{ marginLeft: 6 }}>Inactivo</span>}
                      </td>
                      <td style={{ fontSize: '0.84rem' }}>{[c.dni_cuit, c.phone].filter(Boolean).join(' • ') || '—'}</td>
                      <td className="text-right">{formatARS(c.credit_limit)}</td>
                      <td className="text-right">
                        <span className={`badge ${c.balance > 0 ? 'badge-warning' : 'badge-success'}`}>
                          {formatARS(c.balance)}
                        </span>
                      </td>
                      <td className="text-right">{formatARS(Math.max(0, avail))}</td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {permissions.canCollectCustomerDebt && (
                            <button
                              className="btn btn-outline"
                              style={{ minHeight: 32, padding: '4px 10px' }}
                              onClick={() => {
                                setPayTarget(c);
                                setPayAmount('');
                                setPayReason('');
                              }}
                            >
                              <DollarSign size={14} /> Cobrar
                            </button>
                          )}
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 32, padding: '4px 10px' }}
                            onClick={() => setLedgerCustomerId(c.id)}
                          >
                            <History size={14} />
                          </button>
                          {permissions.canManageCustomers && (
                            <button
                              className="btn btn-outline"
                              style={{ minHeight: 32, padding: '4px 10px' }}
                              onClick={() =>
                                setEditing({
                                  id: c.id,
                                  name: c.name,
                                  dni_cuit: c.dni_cuit,
                                  phone: c.phone,
                                  email: c.email,
                                  address: c.address,
                                  credit_limit: c.credit_limit,
                                  notes: c.notes,
                                  active: c.active,
                                })
                              }
                            >
                              <Edit2 size={14} />
                            </button>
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

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0 }}>Movimientos de Cuenta Corriente</h3>
          <select className="select" style={{ maxWidth: 280 }} value={ledgerCustomerId} onChange={(e) => setLedgerCustomerId(e.target.value)}>
            <option value="">Todos los clientes</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.name} (Saldo: {formatARS(c.balance)})</option>
            ))}
          </select>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Motivo</th>
                <th>Medio</th>
                <th className="text-right">Monto</th>
                <th className="text-right">Saldo Nuevo</th>
              </tr>
            </thead>
            <tbody>
              {selectedLedger.length === 0 ? (
                <tr><td colSpan={6} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>Sin movimientos registrados.</td></tr>
              ) : (
                selectedLedger.map((m) => (
                  <tr key={m.id}>
                    <td>{formatDateTimeAR(m.created_at)}</td>
                    <td>
                      <span className={`badge ${m.type === 'charge' ? 'badge-warning' : 'badge-success'}`}>
                        {m.type === 'charge' ? 'Fiado' : m.type === 'credit_return' ? 'Devolución' : 'Cobro'}
                      </span>
                    </td>
                    <td>{m.reason}</td>
                    <td>{PAYMENT_METHOD_LABELS[m.payment_method]}</td>
                    <td className="text-right">{formatARS(m.amount)}</td>
                    <td className="text-right"><strong>{formatARS(m.new_balance)}</strong></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveCustomer} style={{ maxWidth: 480 }}>
            <h3 style={{ marginTop: 0 }}>Cliente</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label className="label">Nombre completo *</label>
                <input className="input" required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="label">DNI / CUIT</label>
                  <input className="input" value={editing.dni_cuit} onChange={(e) => setEditing({ ...editing, dni_cuit: e.target.value })} />
                </div>
                <div>
                  <label className="label">Teléfono</label>
                  <input className="input" value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
                </div>
              </div>
              <div>
                <label className="label">Límite de crédito ($ ARS)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  className="input"
                  disabled={!permissions.canEditCreditLimit}
                  value={editing.credit_limit}
                  onChange={(e) => setEditing({ ...editing, credit_limit: Number(e.target.value) || 0 })}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.86rem' }}>
                <input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} />
                Cliente activo para cuenta corriente
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="btn btn-outline" onClick={() => setEditing(null)}>Cancelar</button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>Guardar</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {payTarget && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmPayment} style={{ maxWidth: 440 }}>
            <h3 style={{ marginTop: 0 }}>Cobrar Cuenta Corriente: {payTarget.name}</h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
              Saldo actual adeudado: <strong>{formatARS(payTarget.balance)}</strong>
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label className="label">Monto cobrado ($ ARS) *</label>
                <input type="number" step="0.01" min={0.01} className="input" required value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
              </div>
              <div>
                <label className="label">Medio de pago</label>
                <select className="select" value={payMethod} onChange={(e) => setPayMethod(e.target.value as Exclude<PaymentMethod, 'cuenta_corriente'>)}>
                  {PAY_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              {payMethod === 'efectivo' && !openCashSession && (
                <div className="alert alert-warning" style={{ fontSize: '0.8rem', padding: 8 }}>
                  No hay caja abierta: el cobro se registrará en cuenta corriente sin generar un ingreso en arqueo de turno.
                </div>
              )}
              <div>
                <label className="label">Motivo / Referencia *</label>
                <input className="input" required placeholder="Ej: Entrega parcial efectivo, cancelación total..." value={payReason} onChange={(e) => setPayReason(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="btn btn-outline" onClick={() => setPayTarget(null)}>Cancelar</button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>Confirmar Cobro</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
