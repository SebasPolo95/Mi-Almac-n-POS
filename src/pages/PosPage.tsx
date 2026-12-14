import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Camera,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  CreditCard,
  Banknote,
  Star,
  Users,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  PAYMENT_METHOD_LABELS,
  PaymentMethod,
  Product,
  Sale,
  SaleItem,
  SalePayment,
} from '../types';
import { completeSale } from '../db/repository';
import { formatARS, generateUUID } from '../utils/format';
import { normalizeSearchText, searchProducts } from '../utils/search';
import { computeSaleTotals, previewPayments } from '../utils/posCalculations';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal';
import { TicketModal } from '../components/TicketModal';

const PAYMENT_OPTIONS: PaymentMethod[] = [
  'efectivo',
  'mercadopago',
  'transferencia',
  'debito',
  'credito',
  'cuenta_corriente',
];

export const PosPage: React.FC = () => {
  const {
    products,
    customers,
    openCashSession,
    currentUser,
    permissions,
    settings,
    refreshData,
    triggerSync,
    notify,
    setPage,
  } = useApp();

  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [cart, setCart] = useState<SaleItem[]>([]);
  const [globalDiscount, setGlobalDiscount] = useState<number>(0);
  const [payments, setPayments] = useState<SalePayment[]>([{ method: 'efectivo', amount: 0 }]);
  const [allowNegativeOverride, setAllowNegativeOverride] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');

  const activeCustomers = useMemo(
    () => customers.filter((c) => c.active).sort((a, b) => a.name.localeCompare(b.name)),
    [customers]
  );
  const selectedCustomer = useMemo(
    () => activeCustomers.find((c) => c.id === selectedCustomerId) || null,
    [activeCustomers, selectedCustomerId]
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeProducts = useMemo(
    () => products.filter((p) => p.active),
    [products]
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of activeProducts) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return ['Todas', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [activeProducts]);

  const filteredProducts = useMemo(
    () =>
      searchProducts(activeProducts, query, {
        category: selectedCategory,
        favoritesOnly,
        limit: 40,
      }),
    [activeProducts, query, selectedCategory, favoritesOnly]
  );

  const { subtotal, itemDiscounts, total } = useMemo(
    () => computeSaleTotals(cart, globalDiscount),
    [cart, globalDiscount]
  );
  const { electronicPaid, changeGiven, remaining, hasElectronicOverpay } = useMemo(
    () => previewPayments(total, payments),
    [total, payments]
  );

  const addToCart = (product: Product) => {
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product_id === product.id);
      if (idx >= 0) {
        const copy = [...prev];
        const nextQty = Number((copy[idx].quantity + 1).toFixed(3));
        copy[idx] = {
          ...copy[idx],
          quantity: nextQty,
          subtotal: Math.max(0, Number((nextQty * copy[idx].unit_price - copy[idx].discount).toFixed(2))),
        };
        return copy;
      }
      return [
        ...prev,
        {
          id: generateUUID(),
          product_id: product.id,
          product_name: product.name,
          barcode: product.barcode,
          quantity: 1,
          unit_price: product.sale_price,
          unit_cost: product.cost_price,
          discount: 0,
          subtotal: product.sale_price,
        },
      ];
    });
  };

  // Soporte automático para lectores de código de barras USB o Bluetooth (terminan en Enter)
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && query.trim()) {
      e.preventDefault();
      const q = normalizeSearchText(query);
      const exactMatch = activeProducts.find(
        (p) => normalizeSearchText(p.barcode) === q || normalizeSearchText(p.internal_code) === q
      );
      if (exactMatch) {
        addToCart(exactMatch);
        setQuery('');
        notify(`Agregado: ${exactMatch.name}`, 'success');
      } else if (filteredProducts.length === 1) {
        addToCart(filteredProducts[0]);
        setQuery('');
      } else {
        notify('No se encontró un producto exacto para ese código.', 'error');
      }
    }
  };

  const handleBarcodeDetected = (code: string) => {
    setShowScanner(false);
    const found = activeProducts.find(
      (p) => p.barcode.toLowerCase() === code.toLowerCase() || p.internal_code.toLowerCase() === code.toLowerCase()
    );
    if (found) {
      addToCart(found);
      notify(`Escaneado: ${found.name}`, 'success');
    } else {
      setQuery(code);
      notify(`Código ${code} no encontrado en el catálogo.`, 'error');
    }
  };

  const setExactQty = (productId: string, nextQty: number) => {
    setCart((prev) =>
      prev
        .map((it) => {
          if (it.product_id !== productId) return it;
          const safeQty = Number(nextQty.toFixed(3));
          if (safeQty <= 0) return null;
          return {
            ...it,
            quantity: safeQty,
            subtotal: Math.max(0, Number((safeQty * it.unit_price - it.discount).toFixed(2))),
          };
        })
        .filter(Boolean) as SaleItem[]
    );
  };

  const updateQty = (productId: string, delta: number) => {
    const found = cart.find((it) => it.product_id === productId);
    if (!found) return;
    setExactQty(productId, found.quantity + delta);
  };

  const updateItemDiscount = (productId: string, discount: number) => {
    setCart((prev) =>
      prev.map((it) => {
        if (it.product_id !== productId) return it;
        const safeDisc = Math.max(0, discount);
        return {
          ...it,
          discount: safeDisc,
          subtotal: Math.max(0, Number((it.quantity * it.unit_price - safeDisc).toFixed(2))),
        };
      })
    );
  };

  const setExactPayment = () => {
    if (payments.length === 1) {
      setPayments([{ ...payments[0], amount: total }]);
    } else {
      const otherSum = payments.slice(0, -1).reduce((a, p) => a + (p.amount || 0), 0);
      const last = payments[payments.length - 1];
      setPayments([...payments.slice(0, -1), { ...last, amount: Math.max(0, Number((total - otherSum).toFixed(2))) }]);
    }
  };

  const addPaymentLine = () => {
    setPayments((prev) => [...prev, { method: 'mercadopago', amount: remaining }]);
  };

  const handleConfirmSale = async () => {
    if (submitting) return;
    if (!permissions.canSell) {
      notify('Tu rol no tiene permiso para registrar ventas.', 'error');
      return;
    }
    if (cart.length === 0) {
      notify('Agregá al menos un producto al carrito.', 'error');
      return;
    }

    const validPayments = payments.filter((p) => p.amount > 0);
    if (validPayments.length === 0 && total > 0) {
      notify('Ingresá el monto abonado para confirmar la venta.', 'error');
      return;
    }

    const usesCredit = validPayments.some((p) => p.method === 'cuenta_corriente');
    if (usesCredit && !selectedCustomerId) {
      notify('Seleccioná un cliente activo para cobrar con Cuenta Corriente.', 'error');
      return;
    }

    if (electronicPaid > total + 0.01) {
      notify('El monto en pagos electrónicos (MP, Transferencia o Tarjeta) no puede superar el total.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const sale = await completeSale({
        items: cart,
        payments: validPayments.length > 0 ? validPayments : [{ method: 'efectivo', amount: 0 }],
        discountTotal: globalDiscount,
        cashSessionId: openCashSession?.id || null,
        customerId: selectedCustomerId || null,
        userName: currentUser?.full_name || 'Usuario',
        allowNegativeOverride: permissions.canAuthorizeNegativeStock && allowNegativeOverride,
      });

      setCart([]);
      setGlobalDiscount(0);
      setPayments([{ method: 'efectivo', amount: 0 }]);
      setAllowNegativeOverride(false);
      setSelectedCustomerId('');
      setLastSale(sale);
      await refreshData();
      if (navigator.onLine) {
        triggerSync();
      }
      notify(`Venta ${sale.receipt_number} confirmada.`, 'success');
      searchInputRef.current?.focus();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al confirmar la venta.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmRef = useRef(handleConfirmSale);
  confirmRef.current = handleConfirmSale;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (cart.length > 0 && !submitting) {
          confirmRef.current();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cart.length, submitting]);
  const usesCuentaCorriente = payments.some((p) => p.method === 'cuenta_corriente');
  const missingFiadoCustomer = usesCuentaCorriente && !selectedCustomerId;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {!openCashSession && (
        <div
          className="alert alert-warning"
          style={{
            justifyContent: 'space-between',
            flexWrap: 'wrap',
          }}
        >
          <span>
            La caja está cerrada. Podés abrirla ahora para vincular los cobros en efectivo.
          </span>
          {!openCashSession && <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.45)', color: '#fca5a5', fontSize: '0.85rem', marginBottom: 10 }}>La caja está cerrada. Abrí un turno en el módulo <strong>Caja</strong> para poder facturar.</div>}
          {!openCashSession && <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.45)', color: '#fca5a5', fontSize: '0.85rem', marginBottom: 10 }}>La caja está cerrada. Abrí un turno en el módulo <strong>Caja</strong> para poder facturar.</div>}
          <button type="button" className="btn btn-primary" onClick={() => setPage('cash')}>
            Ir a Abrir Caja
          </button>
        </div>
      )}

      <div className="pos-layout">
        {/* Columna izquierda: Buscador y grilla rápida */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <Search
                size={18}
                style={{ position: 'absolute', left: 12, top: 13, color: 'var(--text-muted)' }}
              />
              <input
                ref={searchInputRef}
                className="input"
                style={{ paddingLeft: 38 }}
                placeholder="Buscar por nombre o escanear código de barras (USB/Bluetooth)..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                autoFocus
              />
            </div>
            <button
              className="btn btn-primary"
              onClick={() => setShowScanner(true)}
              title="Escanear con cámara del celular"
            >
              <Camera size={20} />
              <span style={{ display: 'inline' }}>Cámara</span>
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className={`btn ${favoritesOnly ? 'btn-accent' : 'btn-outline'}`}
              style={{ minHeight: 44, padding: '6px 14px', fontSize: '0.84rem' }}
              onClick={() => setFavoritesOnly((v) => !v)}
            >
              <Star size={14} fill={favoritesOnly ? 'currentColor' : 'none'} />
              Favoritos
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`btn ${selectedCategory === cat ? 'btn-cyan' : 'btn-outline'}`}
                style={{ minHeight: 44, padding: '6px 14px', fontSize: '0.84rem' }}
                onClick={() => setSelectedCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          {activeProducts.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
              No hay productos cargados todavía. Cargalos desde la sección <strong>Productos</strong> o importá un CSV.
            </div>
          ) : (
            <div className="pos-products-grid">
              {filteredProducts.map((p) => (
                <button
                  key={p.id}
                  className="pos-product-card"
                  onClick={() => addToCart(p)}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.92rem', lineHeight: 1.25, display: 'flex', alignItems: 'center', gap: 4 }}>
                      {p.is_favorite && <Star size={13} color="var(--warning)" fill="var(--warning)" style={{ flexShrink: 0 }} />}
                      <span>{p.name}</span>
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 3 }}>
                      {p.category} • Stock: {p.stock}
                    </div>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: '1.08rem', color: 'var(--accent)' }}>
                    {formatARS(p.sale_price)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Columna derecha: Carrito y Cobro */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Carrito de Venta ({cart.length})</h3>

          {cart.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', margin: '8px 0' }}>
              Tocá un producto o escaneá un código de barras para comenzar.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
              {cart.map((item) => (
                <div
                  key={item.product_id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong style={{ fontSize: '0.92rem' }}>{item.product_name}</strong>
                    <button
                      style={{ border: 'none', background: 'transparent', color: 'var(--danger)', cursor: 'pointer' }}
                      onClick={() => updateQty(item.product_id, -item.quantity)}
                      title="Quitar"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button
                        className="btn btn-outline"
                        style={{ minHeight: 44, minWidth: 44, padding: '4px 10px' }}
                        onClick={() => updateQty(item.product_id, -1)}
                      >
                        <Minus size={14} />
                      </button>
                      <input
                        type="number"
                        step="0.001"
                        min={0.001}
                        className="input"
                        style={{ width: 68, minHeight: 44, padding: '4px 6px', textAlign: 'center', fontWeight: 700 }}
                        value={item.quantity}
                        onChange={(e) => setExactQty(item.product_id, Number(e.target.value) || 0)}
                      />
                      <button
                        className="btn btn-outline"
                        style={{ minHeight: 44, minWidth: 44, padding: '4px 10px' }}
                        onClick={() => updateQty(item.product_id, 1)}
                      >
                        <Plus size={14} />
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Desc $:</span>
                      <input
                        type="number"
                        min={0}
                        className="input"
                        style={{ width: 76, minHeight: 32, padding: '4px 6px', fontSize: '0.82rem' }}
                        value={item.discount || ''}
                        onChange={(e) => updateItemDiscount(item.product_id, Number(e.target.value) || 0)}
                      />
                    </div>

                    <strong style={{ fontSize: '0.98rem' }}>{formatARS(item.subtotal)}</strong>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Totales y descuento general */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>Descuento general ($ ARS):</span>
              <input
                type="number"
                min={0}
                className="input"
                style={{ width: 120, minHeight: 36, textAlign: 'right' }}
                value={globalDiscount || ''}
                onChange={(e) => setGlobalDiscount(Math.max(0, Number(e.target.value) || 0))}
              />
            </div>

            <div className="pos-total-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '1.4rem', fontWeight: 900, marginTop: 6 }}>
              <span>TOTAL A COBRAR</span>
              <span style={{ color: 'var(--accent)', fontSize: '1.55rem' }}>{formatARS(total)}</span>
            </div>
          </div>

          {/* Cliente / Cuenta Corriente */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Users size={15} /> Cliente (opcional / fiado)
              </strong>
              {selectedCustomer && (
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Saldo: <strong>{formatARS(selectedCustomer.balance)}</strong> / Límite:{' '}
                  <strong>{formatARS(selectedCustomer.credit_limit)}</strong>
                </span>
              )}
            </div>
            <select
              className="select"
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              style={missingFiadoCustomer ? { borderColor: 'var(--danger)', boxShadow: '0 0 0 1px var(--danger)' } : undefined}
            >
              <option value="">Consumidor Final (sin cuenta corriente)</option>
              {activeCustomers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} (Saldo: {formatARS(c.balance)})
                </option>
              ))}
            </select>
            {missingFiadoCustomer && <div style={{ color: 'var(--danger)', fontSize: '0.8rem', marginTop: 4 }}>Seleccioná el cliente al que se le fía esta venta.</div>}</div>

          {/* Medios de pago combinables */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <CreditCard size={16} /> Medios de Pago
              </strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ minHeight: 44, padding: '6px 12px', fontSize: '0.82rem' }}
                  onClick={setExactPayment}
                >
                  Monto exacto
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ minHeight: 44, padding: '6px 12px', fontSize: '0.82rem' }}
                  onClick={addPaymentLine}
                >
                  + Combinar pago
                </button>
              </div>
            </div>

            {payments.map((pay, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select
                  className="select"
                  value={pay.method}
                  onChange={(e) => {
                      const nextMethod = e.target.value as PaymentMethod;
                      setPayments((prev) =>
                        prev.map((item, i) =>
                          i !== idx
                            ? item
                            : {
                                ...item,
                                method: nextMethod,
                                amount:
                                  prev.length === 1 &&
                                  nextMethod === 'cuenta_corriente' &&
                                  (!item.amount || item.amount === 0)
                                    ? total
                                    : item.amount,
                              }
                        )
                      );
                    }}
                >
                  {PAYMENT_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="input"
                  style={{ width: 140, textAlign: 'right', fontWeight: 700 }}
                  placeholder="0.00"
                  value={pay.amount || ''}
                  onChange={(e) => {
                    const next = [...payments];
                    next[idx] = { ...next[idx], amount: Math.max(0, Number(e.target.value) || 0) };
                    setPayments(next);
                  }}
                />
                {payments.length > 1 && (
                  <button
                    className="btn btn-outline"
                    style={{ minHeight: 40, padding: '0 10px', color: 'var(--danger)' }}
                    onClick={() => setPayments(payments.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}

            {hasElectronicOverpay && (
              <div style={{ fontSize: '0.8rem', color: 'var(--danger)', fontWeight: 600 }}>
                Los medios electrónicos (MP, Transferencia o Tarjetas) no pueden superar el total de la venta.
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.92rem', marginTop: 4 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Banknote size={16} /> {remaining > 0 ? 'Falta abonar:' : 'Vuelto a entregar:'}
              </span>
              <strong style={{ color: remaining > 0 ? 'var(--danger)' : 'var(--accent)', fontSize: '1.05rem' }}>
                {remaining > 0 ? formatARS(remaining) : formatARS(changeGiven)}
              </strong>
            </div>
          </div>

          {permissions.canAuthorizeNegativeStock && !settings?.allow_negative_stock && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={allowNegativeOverride}
                onChange={(e) => setAllowNegativeOverride(e.target.checked)}
              />
              Autorizar venta con stock negativo (Admin)
            </label>
          )}

          <button
            className="btn btn-accent btn-lg"
            disabled={submitting || cart.length === 0}
            onClick={handleConfirmSale}
          >
            <CheckCircle2 size={22} />
            {submitting ? 'Confirmando...' : 'Confirmar Venta y Emitir Ticket'}
          </button>
        </div>
      </div>

      {showScanner && (
        <BarcodeScannerModal
          onDetected={handleBarcodeDetected}
          onClose={() => setShowScanner(false)}
        />
      )}

      {lastSale && (
        <TicketModal
          sale={lastSale}
          settings={settings}
          onClose={() => setLastSale(null)}
        />
      )}
    </div>
  );
};
