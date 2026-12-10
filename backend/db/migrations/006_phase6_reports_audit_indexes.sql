-- ============================================================================
-- MIGRACIÓN 006 (FASE 6): INFORMES, ESTADÍSTICAS Y AUDITORÍA
-- Idempotente, retrocompatible y no destructiva sobre bases existentes.
-- ============================================================================

-- 1. Terminal de origen explícito en auditoría
ALTER TABLE auditoria
  ADD COLUMN IF NOT EXISTS device_id TEXT NOT NULL DEFAULT '';

-- 2. Vencimientos individuales por movimiento de cuenta corriente y plazo por defecto en clientes
ALTER TABLE clientes
  ADD COLUMN IF NOT EXISTS dias_vencimiento INTEGER NOT NULL DEFAULT 30;

ALTER TABLE movimientos_cuenta_corriente
  ADD COLUMN IF NOT EXISTS fecha_vencimiento TIMESTAMPTZ;

-- 3. Índices para acelerar informes por período, terminal, usuario y entidad
CREATE INDEX IF NOT EXISTS idx_ventas_creado_estado
  ON ventas(creado_en_cliente DESC, estado);

CREATE INDEX IF NOT EXISTS idx_ventas_device
  ON ventas(device_id, creado_en_cliente DESC);

CREATE INDEX IF NOT EXISTS idx_venta_items_venta_prod
  ON venta_items(venta_id, producto_id);

CREATE INDEX IF NOT EXISTS idx_devoluciones_creado
  ON devoluciones_venta(creado_en_cliente DESC);

CREATE INDEX IF NOT EXISTS idx_mov_inv_fecha_tipo
  ON movimientos_inventario(creado_en DESC, tipo);

CREATE INDEX IF NOT EXISTS idx_mov_inv_producto
  ON movimientos_inventario(producto_id, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_sesiones_caja_abierta
  ON sesiones_caja(abierta_en DESC, device_id);

CREATE INDEX IF NOT EXISTS idx_compras_fecha
  ON compras(creado_en_cliente DESC);

CREATE INDEX IF NOT EXISTS idx_auditoria_fecha_entidad
  ON auditoria(creado_en DESC, entidad, accion);

CREATE INDEX IF NOT EXISTS idx_auditoria_usuario
  ON auditoria(usuario_nombre, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_vencimiento
  ON movimientos_cuenta_corriente(cliente_id, fecha_vencimiento);
