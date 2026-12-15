import { AiAssistantCard } from '../components/AiAssistantCard';
import React, { useMemo, useState } from 'react';
import { ArrowDownCircle, ArrowUpCircle, SlidersHorizontal, AlertTriangle } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { INVENTORY_TYPE_LABELS, InventoryMovementType } from '../types';
import { registerInventoryMovement } from '../db/repository';
import { formatARS, formatDateTimeAR } from '../utils/format';

export const InventoryPage: React.FC = () => {
  const {
    products,
    inventoryMovements,
    currentUser,
    permissions,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  const [selectedProductId, setSelectedProductId] = useState('');
  const [movementType, setMovementType] = useState<InventoryMovementType>('purchase');
  const [quantity, setQuantity] = useState<string>('1');
  const [countedStock, setCountedStock] = useState<string>('');
  const [unitCost, setUnitCost] = useState<string>('');
  const [supplier, setSupplier] = useState('');
  const [reason, setReason] = useState('');
  const [authorizedNegative, setAuthorizedNegative] = useState(false);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const lowStock = useMemo(
    () => products.filter((p) => p.active && p.stock <= p.min_stock),
    [products]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canAdjustStock) {
      notify('Tu rol no tiene permiso para modificar inventario.', 'error');
      return;
    }
    if (!selectedProduct) {
      notify('Seleccioná un producto.', 'error');
      return;
    }

    const qtyNum = Number(quantity.replace(',', '.')) || 0;
    const countedNum = Number(countedStock.replace(',', '.')) || 0;
    const costNum = Number(unitCost.replace(',', '.')) || 0;

    let delta = qtyNum;
    let finalReason = reason.trim();

    if (movementType === 'exit') {
      delta = -Math.abs(qtyNum);
      if (!finalReason) {
        notify('Debe indicar el motivo obligatorio para salidas o mermas.', 'error');
        return;
      }
    } else if (movementType === 'adjustment') {
      delta = Number((countedNum - selectedProduct.stock).toFixed(3));
      if (!finalReason) {
        notify('Debe indicar el motivo obligatorio para ajustes de inventario.', 'error');
        return;
      }
    } else if (movementType === 'purchase') {
      delta = Math.abs(qtyNum);
      if (!finalReason) finalReason = `Compra a proveedor ${supplier || ''}`.trim();
    } else {
      delta = Math.abs(qtyNum);
      if (!finalReason) finalReason = 'Entrada de mercadería';
    }

    try {
      await registerInventoryMovement({
        productId: selectedProduct.id,
        type: movementType,
        quantityDelta: delta,
        reason: finalReason,
        userName: currentUser?.full_name || 'Usuario',
        unitCost: movementType === 'purchase' && costNum > 0 ? costNum : undefined,
        supplier: supplier.trim() || undefined,
        authorizedNegative: permissions.canAuthorizeNegativeStock && authorizedNegative,
      });

      setQuantity('1');
      setReason('');
      setUnitCost('');
      setAuthorizedNegative(false);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Movimiento de inventario registrado.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al registrar movimiento.', 'error');
    }
  };

  const countedNumPreview = Number(countedStock.replace(',', '.')) || 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <AiAssistantCard role="repositor" />
      {lowStock.length > 0 && (
        <div className="alert alert-warning" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={18} /> Alerta de stock mínimo ({lowStock.length} productos)
          </strong>
          <div style={{ fontSize: '0.86rem' }}>
            {lowStock.map((p) => `${p.name} (${p.stock}/${p.min_stock})`).join(' • ')}
          </div>
        </div>
      )}

      <div className="grid-2">
        <form className="card" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Registrar Movimiento de Inventario</h3>

          <div>
            <label className="label">Tipo de operación</label>
            <select
              className="select"
              value={movementType}
              onChange={(e) => setMovementType(e.target.value as InventoryMovementType)}
            >
              <option value="purchase">Compra a proveedor (Entrada + Costo)</option>
              <option value="entry">Entrada de mercadería</option>
              <option value="exit">Salida / Merma / Rotura</option>
              <option value="adjustment">Ajuste de inventario (Control de diferencias)</option>
            </select>
          </div>

          <div>
            <label className="label">Producto</label>
            <select
              className="select"
              value={selectedProductId}
              onChange={(e) => {
                setSelectedProductId(e.target.value);
                const found = products.find((p) => p.id === e.target.value);
                if (found) {
                  setCountedStock(found.stock ? String(found.stock) : '');
                  setUnitCost(found.cost_price ? String(found.cost_price) : '');
                  setSupplier(found.supplier);
                }
              }}
              required
            >
              <option value="">-- Seleccionar producto --</option>
              {products.filter((p) => p.active).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (Stock actual: {p.stock})
                </option>
              ))}
            </select>
          </div>

          {movementType === 'adjustment' ? (
            <div>
              <label className="label">
                Stock físico contado (Sistema actual: {selectedProduct?.stock ?? 0})
              </label>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                className="input"
                placeholder="0"
                value={countedStock}
                onChange={(e) => setCountedStock(e.target.value)}
              />
              {selectedProduct && (
                <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 4 }}>
                  Diferencia calculada: <strong>{(countedNumPreview - selectedProduct.stock).toFixed(3)}</strong>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="label">Cantidad</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min={0.001}
                className="input"
                placeholder="Ej: 10"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
            </div>
          )}

          {movementType === 'purchase' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <label className="label">Costo unitario ($ ARS)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min={0}
                  className="input"
                  placeholder="0.00"
                  value={unitCost}
                  onChange={(e) => setUnitCost(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Proveedor</label>
                <input
                  className="input"
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                />
              </div>
            </div>
          )}

          <div>
            <label className="label">
              {movementType === 'exit' || movementType === 'adjustment'
                ? 'Motivo obligatorio *'
                : 'Motivo / Observación'}
            </label>
            <input
              className="input"
              required={movementType === 'exit' || movementType === 'adjustment'}
              placeholder="Ej: Factura remito #123, rotura en depósito, conteo semanal..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          {permissions.canAuthorizeNegativeStock && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem' }}>
              <input
                type="checkbox"
                checked={authorizedNegative}
                onChange={(e) => setAuthorizedNegative(e.target.checked)}
              />
              Autorizar stock negativo excepcionalmente (Admin)
            </label>
          )}

          <button type="submit" className="btn btn-primary btn-lg">
            {movementType === 'exit' ? (
              <ArrowUpCircle size={19} />
            ) : movementType === 'adjustment' ? (
              <SlidersHorizontal size={19} />
            ) : (
              <ArrowDownCircle size={19} />
            )}
            Confirmar Movimiento
          </button>
        </form>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Historial de Movimientos</h3>
          <div className="table-wrap" style={{ maxHeight: 440, overflowY: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Producto</th>
                  <th>Tipo</th>
                  <th className="text-right">Cant.</th>
                  <th className="text-right">Nuevo Stock</th>
                </tr>
              </thead>
              <tbody>
                {inventoryMovements.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
                      Sin movimientos registrados.
                    </td>
                  </tr>
                ) : (
                  inventoryMovements.slice(0, 60).map((m) => (
                    <tr key={m.id}>
                      <td style={{ fontSize: '0.8rem' }}>{formatDateTimeAR(m.created_at)}</td>
                      <td>
                        <strong>{m.product_name}</strong>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                          {m.reason} {m.unit_cost ? `• Costo: ${formatARS(m.unit_cost)}` : ''}
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-neutral">
                          {INVENTORY_TYPE_LABELS[m.type]}
                        </span>
                      </td>
                      <td className="text-right" style={{ fontWeight: 700, color: m.quantity_delta >= 0 ? 'var(--accent)' : 'var(--danger)' }}>
                        {m.quantity_delta >= 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                      </td>
                      <td className="text-right">{m.new_stock}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
