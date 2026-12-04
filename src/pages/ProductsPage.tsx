import React, { useMemo, useRef, useState } from 'react';
import { Plus, Download, Upload, Edit2, Power, Search } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Product } from '../types';
import { toggleProductActive, upsertProduct } from '../db/repository';
import {
  calculateMarginPercent,
  calculateSalePriceFromMargin,
  formatARS,
  generateUUID,
} from '../utils/format';
import { downloadCSV, exportProductsToCSV, parseProductsCSV } from '../utils/csv';

const EMPTY_FORM = {
  id: '',
  name: '',
  barcode: '',
  internal_code: '',
  category: 'Almacén',
  cost_price: 0,
  sale_price: 0,
  margin_percent: 30,
  stock: 0,
  min_stock: 5,
  supplier: '',
  active: true,
};

export const ProductsPage: React.FC = () => {
  const { products, currentUser, permissions, refreshData, triggerSync, notify } = useApp();
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<typeof EMPTY_FORM | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (!showInactive && !p.active) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.barcode.toLowerCase().includes(q) ||
        p.internal_code.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.supplier.toLowerCase().includes(q)
      );
    });
  }, [products, search, showInactive]);

  const handleOpenNew = () => {
    setEditing({ ...EMPTY_FORM, id: generateUUID() });
  };

  const handleOpenEdit = (p: Product) => {
    setEditing({ ...p });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    if (!editing.name.trim()) {
      notify('El nombre del producto es obligatorio.', 'error');
      return;
    }

    try {
      await upsertProduct(
        {
          id: editing.id,
          name: editing.name.trim(),
          barcode: editing.barcode.trim(),
          internal_code: editing.internal_code.trim(),
          category: editing.category.trim() || 'General',
          cost_price: Number(editing.cost_price) || 0,
          sale_price: Number(editing.sale_price) || 0,
          stock: Number(editing.stock) || 0,
          min_stock: Number(editing.min_stock) || 0,
          supplier: editing.supplier.trim(),
          active: editing.active,
        },
        currentUser?.full_name || 'Admin'
      );
      setEditing(null);
      await refreshData();
      if (navigator.onLine) triggerSync();
      notify('Producto guardado correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al guardar.', 'error');
    }
  };

  const handleExportCSV = () => {
    const csv = exportProductsToCSV(products);
    downloadCSV(`productos_mi_almacen_${new Date().toISOString().slice(0, 10)}.csv`, csv);
    notify('Catálogo exportado a CSV.', 'success');
  };

  const handleImportCSV = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const { products: parsed, errors } = parseProductsCSV(text);
    if (errors.length > 0) {
      notify(`Importación con advertencias: ${errors[0]}`, 'error');
    }
    for (const prod of parsed) {
      await upsertProduct(prod, currentUser?.full_name || 'Admin');
    }
    await refreshData();
    if (navigator.onLine) triggerSync();
    notify(`Se importaron ${parsed.length} producto(s).`, 'success');
    e.target.value = '';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 10, flex: 1, minWidth: 240 }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={18} style={{ position: 'absolute', left: 12, top: 13, color: '#64748b' }} />
            <input
              className="input"
              style={{ paddingLeft: 38 }}
              placeholder="Buscar producto, código, categoría o proveedor..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Ver inactivos
          </label>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-outline" onClick={handleExportCSV}>
            <Download size={17} /> Exportar CSV
          </button>
          <button
            className="btn btn-outline"
            disabled={!permissions.canEditPrices}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={17} /> Importar CSV
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={handleImportCSV}
          />
          <button
            className="btn btn-accent"
            disabled={!permissions.canEditPrices}
            onClick={handleOpenNew}
          >
            <Plus size={18} /> Nuevo Producto
          </button>
        </div>
      </div>

      <div className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Producto</th>
                <th>Cód. Barras / Int.</th>
                <th>Categoría</th>
                <th className="text-right">Costo</th>
                <th className="text-right">Margen</th>
                <th className="text-right">Venta</th>
                <th className="text-right">Stock</th>
                <th>Estado</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                    No se encontraron productos.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      {p.supplier && (
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                          Prov: {p.supplier}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{p.barcode || '—'}</div>
                      {p.internal_code && (
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                          Int: {p.internal_code}
                        </div>
                      )}
                    </td>
                    <td>{p.category}</td>
                    <td className="text-right">{formatARS(p.cost_price)}</td>
                    <td className="text-right">{p.margin_percent}%</td>
                    <td className="text-right"><strong>{formatARS(p.sale_price)}</strong></td>
                    <td className="text-right">
                      <span
                        className={`badge ${
                          p.stock <= 0
                            ? 'badge-danger'
                            : p.stock <= p.min_stock
                            ? 'badge-warning'
                            : 'badge-success'
                        }`}
                      >
                        {p.stock}
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${p.active ? 'badge-success' : 'badge-neutral'}`}>
                        {p.active ? 'Activo' : 'Inactivo'}
                      </span>
                    </td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button
                          className="btn btn-outline"
                          style={{ minHeight: 34, padding: '4px 10px' }}
                          disabled={!permissions.canEditPrices}
                          onClick={() => handleOpenEdit(p)}
                        >
                          <Edit2 size={14} />
                        </button>
                        <button
                          className="btn btn-outline"
                          style={{ minHeight: 34, padding: '4px 10px' }}
                          disabled={!permissions.canEditPrices}
                          onClick={async () => {
                            await toggleProductActive(p.id, !p.active, currentUser?.full_name || 'Admin');
                            await refreshData();
                            if (navigator.onLine) triggerSync();
                          }}
                          title={p.active ? 'Desactivar' : 'Reactivar'}
                        >
                          <Power size={14} />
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

      {editing && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSave}>
            <h3 style={{ marginTop: 0 }}>
              {products.some((p) => p.id === editing.id) ? 'Editar Producto' : 'Nuevo Producto'}
            </h3>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="label">Nombre *</label>
                <input
                  className="input"
                  required
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </div>

              <div>
                <label className="label">Código de barras</label>
                <input
                  className="input"
                  value={editing.barcode}
                  onChange={(e) => setEditing({ ...editing, barcode: e.target.value })}
                />
              </div>

              <div>
                <label className="label">Código interno (SKU)</label>
                <input
                  className="input"
                  value={editing.internal_code}
                  onChange={(e) => setEditing({ ...editing, internal_code: e.target.value })}
                />
              </div>

              <div>
                <label className="label">Categoría</label>
                <input
                  className="input"
                  value={editing.category}
                  onChange={(e) => setEditing({ ...editing, category: e.target.value })}
                />
              </div>

              <div>
                <label className="label">Proveedor</label>
                <input
                  className="input"
                  value={editing.supplier}
                  onChange={(e) => setEditing({ ...editing, supplier: e.target.value })}
                />
              </div>

              <div>
                <label className="label">Precio de costo ($ ARS)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  className="input"
                  value={editing.cost_price}
                  onChange={(e) => {
                    const cost = Number(e.target.value) || 0;
                    const sale = calculateSalePriceFromMargin(cost, editing.margin_percent);
                    setEditing({ ...editing, cost_price: cost, sale_price: sale });
                  }}
                />
              </div>

              <div>
                <label className="label">Margen de ganancia (%)</label>
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  value={editing.margin_percent}
                  onChange={(e) => {
                    const margin = Number(e.target.value) || 0;
                    const sale = calculateSalePriceFromMargin(editing.cost_price, margin);
                    setEditing({ ...editing, margin_percent: margin, sale_price: sale });
                  }}
                />
              </div>

              <div>
                <label className="label">Precio de venta ($ ARS)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  className="input"
                  value={editing.sale_price}
                  onChange={(e) => {
                    const sale = Number(e.target.value) || 0;
                    const margin = calculateMarginPercent(editing.cost_price, sale);
                    setEditing({ ...editing, sale_price: sale, margin_percent: margin });
                  }}
                />
              </div>

              <div>
                <label className="label">Stock actual</label>
                <input
                  type="number"
                  step="0.001"
                  className="input"
                  value={editing.stock}
                  onChange={(e) => setEditing({ ...editing, stock: Number(e.target.value) || 0 })}
                />
              </div>

              <div>
                <label className="label">Stock mínimo (alerta)</label>
                <input
                  type="number"
                  step="0.001"
                  min={0}
                  className="input"
                  value={editing.min_stock}
                  onChange={(e) => setEditing({ ...editing, min_stock: Number(e.target.value) || 0 })}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
              <button type="button" className="btn btn-outline" onClick={() => setEditing(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-accent">
                Guardar Producto
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
