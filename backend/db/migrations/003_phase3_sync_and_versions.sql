-- ============================================================================
-- MIGRACIÓN 003 (FASE 3): Control de versiones, Idempotencia y Conflictos
-- Compatible con datos existentes en PostgreSQL 16 (no destructiva)
-- ============================================================================

-- 1. Control de versiones para catálogo y configuración
ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE configuracion_comercio
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_productos_actualizado_en ON productos(actualizado_en);

-- 2. Trigger de descuento de stock idempotente por línea de venta (NEW.id)
CREATE OR REPLACE FUNCTION fn_descontar_stock_venta_item()
RETURNS TRIGGER AS $$
DECLARE
  v_stock_prev NUMERIC(12,3);
  v_stock_new NUMERIC(12,3);
  v_comp TEXT;
  v_user TEXT;
  v_tx TEXT;
BEGIN
  SELECT stock_actual INTO v_stock_prev FROM productos WHERE id = NEW.producto_id FOR UPDATE;
  IF v_stock_prev IS NULL THEN
    RETURN NEW;
  END IF;

  v_stock_new := v_stock_prev - NEW.cantidad;
  UPDATE productos
  SET stock_actual = v_stock_new,
      actualizado_en = now(),
      version = version + 1
  WHERE id = NEW.producto_id;

  SELECT numero_comprobante, usuario_nombre, client_tx_id
  INTO v_comp, v_user, v_tx
  FROM ventas WHERE id = NEW.venta_id;

  INSERT INTO movimientos_inventario (
    client_tx_id, producto_id, tipo, cantidad_delta, stock_anterior, stock_nuevo, motivo, usuario_nombre, autorizado_negativo
  ) VALUES (
    v_tx || '_item_' || NEW.id::text,
    NEW.producto_id,
    'sale',
    -NEW.cantidad,
    v_stock_prev,
    v_stock_new,
    'Venta ' || COALESCE(v_comp, ''),
    COALESCE(v_user, 'cajero'),
    v_stock_new < 0
  ) ON CONFLICT (client_tx_id) DO NOTHING;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
