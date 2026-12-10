-- ============================================================================
-- FASE 4: Ventas, Caja e Inventario (Favoritos, Cierre congelado, Devoluciones parciales)
-- Migración compatible con datos existentes (idempotente)
-- ============================================================================

ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS es_favorito BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE sesiones_caja
  ADD COLUMN IF NOT EXISTS device_id TEXT,
  ADD COLUMN IF NOT EXISTS resumen_cierre JSONB;

CREATE TABLE IF NOT EXISTS devoluciones_venta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  venta_id UUID NOT NULL REFERENCES ventas(id),
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  motivo TEXT NOT NULL,
  monto_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_devoluciones_venta_id ON devoluciones_venta(venta_id);

CREATE TABLE IF NOT EXISTS devolucion_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  devolucion_id UUID NOT NULL REFERENCES devoluciones_venta(id) ON DELETE CASCADE,
  venta_item_id UUID NOT NULL REFERENCES venta_items(id),
  venta_id UUID NOT NULL REFERENCES ventas(id),
  producto_id UUID NOT NULL REFERENCES productos(id),
  producto_nombre TEXT NOT NULL,
  cantidad NUMERIC(12,3) NOT NULL CHECK (cantidad > 0),
  precio_unitario NUMERIC(12,2) NOT NULL,
  costo_unitario NUMERIC(12,2) NOT NULL DEFAULT 0,
  descuento_original NUMERIC(12,2) NOT NULL DEFAULT 0,
  monto_reintegro NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_devolucion_items_venta ON devolucion_items(venta_id, venta_item_id);
