import React, { useMemo, useState } from 'react';
import { Truck, Plus, ShoppingBag, DollarSign, History } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { PAYMENT_METHOD_LABELS, PaymentMethod, Supplier } from '../types';
import { registerPurchase, registerSupplierPayment, upsertSupplier } from '../db/repository';
import { formatARS, formatDateTimeAR, generateUUID } from '../utils/format';
import { calculateWeightedAverageCost } from '../utils/posCalculations';

const CASH_METHODS: Exclude<PaymentMethod, 'cuenta_corriente'>[] = [
  'efectivo',
  'transferencia',
  'mercadopago',
  'debito',
  'credito',
];

export const SuppliersPurchasesPage: React.FC = () => {
  const {
    suppliers,
    purchases,
    supplierMovements,
    products,
    openCashSession,
    currentUser,
    permissions,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  const [tab, setTab] = useState<'purchases' | 'suppliers' | 'ledger'>('purchases');
  const [editingSupplier, setEditingSupplier] = useState<Omit<Supplier, 'balance' | 'created_at' | 'updated_at'> | null>(null);
  const [payTarget, setPayTarget] = useState<Supplier | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<Exclude<PaymentMethod, 'cuenta_corriente'>>('efectivo');
  const [payReason, setPayReason] = useState('');

  // Estado de nueva compra multi-ítem
  const [supplierId, setSupplierId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [itemProdId, setItemProdId] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemCost, setItemCost] = useState('');
  const [cartItems, setCartItems] = useState<{ productId: string; name: string; quantity: number; unitCost: number }[]>([]);
  const [initialPayment, setInitialPayment] = useState('');
  const [initialPayMethod, setInitialPayMethod] = useState<Exclude<PaymentMethod, 'cuenta_corriente'>>('efectivo');
  const [purchaseNotes, setPurchaseNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [selectedSupplierLedgerId, setSelectedSupplierLedgerId] = useState('');

  const purchaseTotal = useMemo(
    () => Number(cartItems.reduce((acc, it) => acc + it.quantity * it.unitCost, 0).toFixed(2)),
    [cartItems]
  );

  const ledgerMovements = useMemo(() => {
    if (!selectedSupplierLedgerId) return supplierMovements;
    return supplierMovements.filter((m) => m.supplier_id === selectedSupplierLedgerId);
  }, [supplierMovements, selectedSupplierLedgerId]);

  const handleAddPurchaseItem = () => {
    const prod = products.find((p) => p.id === itemProdId);
    const qty = Number(itemQty.replace(',', '.')) || 0;
    const cost = Number(itemCost.replace(',', '.')) || 0;
    if (!prod || qty <= 0) {
      notify('Seleccioná un producto y una cantidad válida.', 'error');
      return;
    }
    setCartItems((prev) => [
      ...prev,
      { productId: prod.id, name: prod.name, quantity: qty, unitCost: Math.max(0, cost) },
    ]);
    setItemProdId('');
    setItemQty('1');
    setItemCost('');
  };

  const handleConfirmPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!permissions.canManagePurchases) {
      notify('Tu rol no tiene permiso para registrar compras.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const initPay = Math.max(0, Number(initialPayment.replace(',', '.')) || 0);
      await registerPurchase({
        supplierId,
        invoiceNumber,
        items: cartItems.map((c) => ({ productId: c.productId, quantity: c.quantity, unitCost: c.unitCost })),
        initialPayment: initPay,
        initialPaymentMethod: initialPayMethod,
        cashSessionId: openCashSession?.id || null,
        notes: purchaseNotes,
        userName: currentUser?.full_name || 'Admin',
      });
      setCartItems([]);
      setInvoiceNumber('');
      setInitialPayment('');
      setPurchaseNotes('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Compra registrada, stock y costo promedio actualizados.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al registrar compra.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSupplier || submitting) return;
    setSubmitting(true);
    try {
      await upsertSupplier(editingSupplier, currentUser?.full_name || 'Admin');
      setEditingSupplier(null);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Proveedor guardado correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al guardar proveedor.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSupplierPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget || submitting) return;
    setSubmitting(true);
    try {
      const amount = Number(payAmount.replace(',', '.')) || 0;
      await registerSupplierPayment({
        supplierId: payTarget.id,
        amount,
        paymentMethod: payMethod,
        cashSessionId: openCashSession?.id || null,
        reason: payReason,
        userName: currentUser?.full_name || 'Admin',
      });
      setPayTarget(null);
      setPayAmount('');
      setPayReason('');
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Pago a proveedor registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al registrar pago.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={`btn ${tab === 'purchases' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab('purchases')}>
            <ShoppingBag size={17} /> Compras
          </button>
          <button className={`btn ${tab === 'suppliers' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab('suppliers')}>
            <Truck size={17} /> Proveedores ({suppliers.length})
          </button>
          <button className={`btn ${tab === 'ledger' ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab('ledger')}>
            <History size={17} /> Cta. Cte. Proveedores
          </button>
        </div>

        {permissions.canManageSuppliers && (
          <button
            className="btn btn-accent"
            onClick={() =>
              setEditingSupplier({
                id: generateUUID(),
                name: '',
                cuit: '',
                phone: '',
                email: '',
                address: '',
                notes: '',
                active: true,
              })
            }
          >
            <Plus size={17} /> Nuevo Proveedor
          </button>
        )}
      </div>

      {tab === 'purchases' && (
        <div className="grid-2">
          <form className="card" onSubmit={handleConfirmPurchase} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Registrar Compra a Proveedor</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="label">Proveedor *</label>
                <select className="select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
                  <option value="">-- Seleccionar --</option>
                  {suppliers.filter((s) => s.active).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} (Saldo: {formatARS(s.balance)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">N° Remito / Factura</label>
                <input className="input" placeholder="Ej: FC-0001-1234" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
              </div>
            </div>

            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ fontSize: '0.88rem' }}>Agregar producto</strong>
              <select
                className="select"
                value={itemProdId}
                onChange={(e) => {
                  setItemProdId(e.target.value);
                  const found = products.find((p) => p.id === e.target.value);
                  if (found) setItemCost(String(found.cost_price || ''));
                }}
              >
                <option value="">-- Producto --</option>
                {products.filter((p) => p.active).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (Stock: {p.stock} | Costo act: {formatARS(p.cost_price)})
                  </option>
                ))}
              </select>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8 }}>
                <input type="number" step="0.001" min={0.001} className="input" placeholder="Cant." value={itemQty} onChange={(e) => setItemQty(e.target.value)} />
                <input type="number" step="0.01" min={0} className="input" placeholder="Costo unit." value={itemCost} onChange={(e) => setItemCost(e.target.value)} />
                <button type="button" className="btn btn-outline" onClick={handleAddPurchaseItem}>Agregar</button>
              </div>
              {itemProdId && (
                (() => {
                  const p = products.find((x) => x.id === itemProdId);
                  if (!p) return null;
                  const q = Number(itemQty.replace(',', '.')) || 0;
                  const c = Number(itemCost.replace(',', '.')) || 0;
                  const nextCost = calculateWeightedAverageCost(p.stock, p.cost_price, q, c);
                  return (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      Costo promedio ponderado resultante: <strong>{formatARS(nextCost)}</strong>
                    </div>
                  );
                })()
              )}
            </div>

            {cartItems.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className="text-right">Cant.</th>
                      <th className="text-right">Costo</th>
                      <th className="text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cartItems.map((it, idx) => (
                      <tr key={idx}>
                        <td>{it.name}</td>
                        <td className="text-right">{it.quantity}</td>
                        <td className="text-right">{formatARS(it.unitCost)}</td>
                        <td className="text-right">{formatARS(it.quantity * it.unitCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="label">Pago inicial ($ ARS)</label>
                <input type="number" step="0.01" min={0} className="input" placeholder="0 (a cuenta cte.)" value={initialPayment} onChange={(e) => setInitialPayment(e.target.value)} />
              </div>
              <div>
                <label className="label">Medio de pago inicial</label>
                <select className="select" value={initialPayMethod} onChange={(e) => setInitialPayMethod(e.target.value as Exclude<PaymentMethod, 'cuenta_corriente'>)}>
                  {CASH_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                  ))}
                </select>
              </div>
            </div>

            {initialPayMethod === 'efectivo' && Number(initialPayment) > 0 && !openCashSession && (
              <div className="alert alert-warning" style={{ fontSize: '0.8rem', padding: 8 }}>
                No hay caja abierta: el pago se registrará en cuenta corriente del proveedor sin generar egreso en arqueo de turno.
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: '1.05rem' }}>
              <span>Total Compra:</span>
              <span>{formatARS(purchaseTotal)}</span>
            </div>

            <button type="submit" className="btn btn-primary btn-lg" disabled={submitting || !permissions.canManagePurchases || cartItems.length === 0}>
              {submitting ? 'Guardando...' : 'Confirmar Compra e Ingresar Stock'}
            </button>
          </form>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Últimas Compras</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Proveedor</th>
                    <th>Comprobante</th>
                    <th className="text-right">Total</th>
                    <th className="text-right">Pago inic.</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.length === 0 ? (
                    <tr><td colSpan={5} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>Sin compras registradas.</td></tr>
                  ) : (
                    purchases.slice(0, 30).map((p) => (
                      <tr key={p.id}>
                        <td>{formatDateTimeAR(p.created_at)}</td>
                        <td><strong>{p.supplier_name}</strong></td>
                        <td>{p.invoice_number || '—'}</td>
                        <td className="text-right"><strong>{formatARS(p.total)}</strong></td>
                        <td className="text-right">{formatARS(p.initial_payment)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'suppliers' && (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Proveedor</th>
                  <th>CUIT / Tel.</th>
                  <th className="text-right">Saldo Pendiente</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {suppliers.length === 0 ? (
                  <tr><td colSpan={4} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>No hay proveedores cargados.</td></tr>
                ) : (
                  suppliers.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.name}</strong></td>
                      <td style={{ fontSize: '0.84rem' }}>{[s.cuit, s.phone].filter(Boolean).join(' • ') || '—'}</td>
                      <td className="text-right">
                        <span className={`badge ${s.balance > 0 ? 'badge-warning' : 'badge-success'}`}>
                          {formatARS(s.balance)}
                        </span>
                      </td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {permissions.canManageSuppliers && (
                            <button
                              className="btn btn-outline"
                              style={{ minHeight: 32, padding: '4px 10px' }}
                              onClick={() => {
                                setPayTarget(s);
                                setPayAmount('');
                                setPayReason('');
                              }}
                            >
                              <DollarSign size={14} /> Pagar
                            </button>
                          )}
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 32, padding: '4px 10px' }}
                            onClick={() => {
                              setSelectedSupplierLedgerId(s.id);
                              setTab('ledger');
                            }}
                          >
                            Movimientos
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'ledger' && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <label className="label" style={{ margin: 0 }}>Filtrar proveedor:</label>
            <select className="select" style={{ maxWidth: 280 }} value={selectedSupplierLedgerId} onChange={(e) => setSelectedSupplierLedgerId(e.target.value)}>
              <option value="">Todos los proveedores</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({formatARS(s.balance)})</option>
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
                {ledgerMovements.map((m) => (
                  <tr key={m.id}>
                    <td>{formatDateTimeAR(m.created_at)}</td>
                    <td>
                      <span className={`badge ${m.type === 'charge' ? 'badge-warning' : 'badge-success'}`}>
                        {m.type === 'charge' ? 'Compra / Cargo' : 'Pago'}
                      </span>
                    </td>
                    <td>{m.reason}</td>
                    <td>{PAYMENT_METHOD_LABELS[m.payment_method]}</td>
                    <td className="text-right">{formatARS(m.amount)}</td>
                    <td className="text-right"><strong>{formatARS(m.new_balance)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editingSupplier && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveSupplier} style={{ maxWidth: 480 }}>
            <h3 style={{ marginTop: 0 }}>Proveedor</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label className="label">Nombre *</label>
                <input className="input" required value={editingSupplier.name} onChange={(e) => setEditingSupplier({ ...editingSupplier, name: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="label">CUIT</label>
                  <input className="input" value={editingSupplier.cuit} onChange={(e) => setEditingSupplier({ ...editingSupplier, cuit: e.target.value })} />
                </div>
                <div>
                  <label className="label">Teléfono</label>
                  <input className="input" value={editingSupplier.phone} onChange={(e) => setEditingSupplier({ ...editingSupplier, phone: e.target.value })} />
                </div>
              </div>
              <div>
                <label className="label">Dirección</label>
                <input className="input" value={editingSupplier.address} onChange={(e) => setEditingSupplier({ ...editingSupplier, address: e.target.value })} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="btn btn-outline" onClick={() => setEditingSupplier(null)}>Cancelar</button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>Guardar</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {payTarget && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmSupplierPayment} style={{ maxWidth: 440 }}>
            <h3 style={{ marginTop: 0 }}>Pago a {payTarget.name}</h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
              Saldo actual pendiente: <strong>{formatARS(payTarget.balance)}</strong>
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label className="label">Monto ($ ARS) *</label>
                <input type="number" step="0.01" min={0.01} className="input" required value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
              </div>
              <div>
                <label className="label">Medio de pago</label>
                <select className="select" value={payMethod} onChange={(e) => setPayMethod(e.target.value as Exclude<PaymentMethod, 'cuenta_corriente'>)}>
                  {CASH_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              {payMethod === 'efectivo' && !openCashSession && (
                <div className="alert alert-warning" style={{ fontSize: '0.8rem', padding: 8 }}>
                  No hay caja abierta: el pago se registrará en la cuenta del proveedor sin generar movimiento en caja.
                </div>
              )}
              <div>
                <label className="label">Motivo / Comprobante *</label>
                <input className="input" required placeholder="Ej: Transferencia #458, pago parcial..." value={payReason} onChange={(e) => setPayReason(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                <button type="button" className="btn btn-outline" onClick={() => setPayTarget(null)}>Cancelar</button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>Confirmar Pago</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
