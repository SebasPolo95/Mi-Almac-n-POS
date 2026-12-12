-- ============================================================================
-- MI ALMACÉN POS - BACKEND AUTOALOJADO (PostgreSQL 16)
-- Esquema completo con sucursales, cajas, PIN rápido, triggers y LISTEN/NOTIFY
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. SUCURSALES
CREATE TABLE IF NOT EXISTS sucursales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre TEXT NOT NULL,
  direccion TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  activa BOOLEAN NOT NULL DEFAULT true,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. CAJAS (Múltiples puntos de cobro y estado online/offline)
CREATE TABLE IF NOT EXISTS cajas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sucursal_id UUID REFERENCES sucursales(id) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  device_id TEXT UNIQUE NOT NULL,
  estado_conexion TEXT NOT NULL DEFAULT 'offline',
  ultima_sincronizacion TIMESTAMPTZ,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. PERFILES DE USUARIO (JWT + PIN numérico rápido para cambio de turno)
CREATE TABLE IF NOT EXISTS perfiles_usuario (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sucursal_id UUID REFERENCES sucursales(id),
  nombre_completo TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  pin_hash TEXT,
  rol TEXT NOT NULL CHECK (rol IN ('admin', 'encargado', 'cajero', 'repositor', 'auditor')) DEFAULT 'cajero',
  failed_pin_attempts INT NOT NULL DEFAULT 0,
  pin_locked_until TIMESTAMPTZ,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  login_locked_until TIMESTAMPTZ,
  token_version INT NOT NULL DEFAULT 1,
  es_favorito BOOLEAN NOT NULL DEFAULT false,
  activo BOOLEAN NOT NULL DEFAULT true,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. PRODUCTOS
CREATE TABLE IF NOT EXISTS productos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sucursal_id UUID REFERENCES sucursales(id),
  nombre TEXT NOT NULL,
  codigo_barras TEXT,
  codigo_interno TEXT,
  categoria TEXT NOT NULL DEFAULT 'General',
  precio_costo NUMERIC(12,2) NOT NULL DEFAULT 0,
  precio_venta NUMERIC(12,2) NOT NULL DEFAULT 0,
  margen_porcentaje NUMERIC(8,2) NOT NULL DEFAULT 0,
  recargo_porcentaje NUMERIC(8,2) NOT NULL DEFAULT 0,
  version INT NOT NULL DEFAULT 1,
  stock_actual NUMERIC(12,3) NOT NULL DEFAULT 0,
  stock_minimo NUMERIC(12,3) NOT NULL DEFAULT 5,
  proveedor TEXT DEFAULT '',
  activo BOOLEAN NOT NULL DEFAULT true,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_productos_barras ON productos(codigo_barras);
CREATE INDEX IF NOT EXISTS idx_productos_nombre ON productos(nombre);
CREATE INDEX IF NOT EXISTS idx_productos_actualizado_en ON productos(actualizado_en);

-- 5. SESIONES DE CAJA (Apertura y Cierre)
CREATE TABLE IF NOT EXISTS sesiones_caja (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  caja_id UUID REFERENCES cajas(id),
  usuario_apertura TEXT NOT NULL,
  abierta_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  monto_inicial NUMERIC(12,2) NOT NULL DEFAULT 0,
  usuario_cierre TEXT,
  cerrada_en TIMESTAMPTZ,
  efectivo_esperado NUMERIC(12,2),
  efectivo_contado NUMERIC(12,2),
  diferencia NUMERIC(12,2),
  estado TEXT NOT NULL CHECK (estado IN ('open', 'closed')) DEFAULT 'open',
  device_id TEXT,
  resumen_cierre JSONB,
  notas TEXT DEFAULT ''
);

-- 6. VENTAS (Con id de cliente para idempotencia offline y marcas de tiempo)
CREATE TABLE IF NOT EXISTS ventas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  numero_comprobante TEXT NOT NULL,
  caja_id UUID REFERENCES cajas(id),
  sesion_caja_id UUID REFERENCES sesiones_caja(id),
  cliente_id UUID,
  device_id TEXT NOT NULL,
  usuario_nombre TEXT NOT NULL,
  subtotal NUMERIC(12,2) NOT NULL,
  descuento_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL,
  costo_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  vuelto_entregado NUMERIC(12,2) NOT NULL DEFAULT 0,
  estado TEXT NOT NULL CHECK (estado IN ('completed', 'voided', 'returned')) DEFAULT 'completed',
  motivo_anulacion TEXT,
  creado_en_cliente TIMESTAMPTZ NOT NULL,
  sincronizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS venta_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venta_id UUID NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  producto_id UUID NOT NULL REFERENCES productos(id),
  producto_nombre TEXT NOT NULL,
  cantidad NUMERIC(12,3) NOT NULL,
  precio_unitario NUMERIC(12,2) NOT NULL,
  costo_unitario NUMERIC(12,2) NOT NULL DEFAULT 0,
  descuento NUMERIC(12,2) NOT NULL DEFAULT 0,
  subtotal NUMERIC(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS venta_pagos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venta_id UUID NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  metodo TEXT NOT NULL CHECK (metodo IN ('efectivo', 'transferencia', 'mercadopago', 'debito', 'credito', 'cuenta_corriente')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto >= 0)
);

CREATE TABLE IF NOT EXISTS devoluciones_venta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  venta_id UUID NOT NULL REFERENCES ventas(id),
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  synced_by TEXT NOT NULL DEFAULT '',
  motivo TEXT NOT NULL,
  monto_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  monto_cta_cte NUMERIC(12,2) NOT NULL DEFAULT 0,
  monto_efectivo_otro NUMERIC(12,2) NOT NULL DEFAULT 0,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

-- 7. MOVIMIENTOS DE INVENTARIO
CREATE TABLE IF NOT EXISTS movimientos_inventario (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  producto_id UUID NOT NULL REFERENCES productos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('purchase', 'entry', 'exit', 'adjustment', 'sale', 'return')),
  cantidad_delta NUMERIC(12,3) NOT NULL,
  stock_anterior NUMERIC(12,3) NOT NULL,
  stock_nuevo NUMERIC(12,3) NOT NULL,
  costo_unitario NUMERIC(12,2),
  motivo TEXT NOT NULL,
  usuario_nombre TEXT NOT NULL,
  autorizado_negativo BOOLEAN NOT NULL DEFAULT false,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. AUDITORÍA INMUTABLE
CREATE TABLE IF NOT EXISTS auditoria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  accion TEXT NOT NULL,
  entidad TEXT NOT NULL,
  entidad_id TEXT NOT NULL,
  detalle JSONB NOT NULL DEFAULT '{}'::jsonb,
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- TRIGGERS AUTOMÁTICOS: STOCK, AUDITORÍA Y REALTIME (LISTEN/NOTIFY)
-- ============================================================================

-- Trigger 1: Notificar en tiempo real cambios de precios o stock a todas las cajas
CREATE OR REPLACE FUNCTION fn_notificar_cambio_producto()
RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify(
    'pos_realtime',
    json_build_object(
      'evento', 'producto_actualizado',
      'producto_id', NEW.id,
      'nombre', NEW.nombre,
      'precio_venta', NEW.precio_venta,
      'stock_actual', NEW.stock_actual,
      'stock_bajo', (NEW.stock_actual <= NEW.stock_minimo)
    )::text
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notificar_producto ON productos;
CREATE TRIGGER trg_notificar_producto
AFTER INSERT OR UPDATE ON productos
FOR EACH ROW EXECUTE FUNCTION fn_notificar_cambio_producto();

-- Trigger 2: Auditar cambios de precios automáticamente
CREATE OR REPLACE FUNCTION fn_auditar_precio_producto()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.precio_venta IS DISTINCT FROM NEW.precio_venta OR OLD.precio_costo IS DISTINCT FROM NEW.precio_costo THEN
    INSERT INTO auditoria (client_tx_id, accion, entidad, entidad_id, detalle, usuario_nombre)
    VALUES (
      'trg_precio_' || NEW.id || '_' || extract(epoch from clock_timestamp())::text,
      'CAMBIO_PRECIO_SERVIDOR',
      'productos',
      NEW.id::text,
      jsonb_build_object(
        'nombre', NEW.nombre,
        'costo_anterior', OLD.precio_costo,
        'costo_nuevo', NEW.precio_costo,
        'venta_anterior', OLD.precio_venta,
        'venta_nueva', NEW.precio_venta
      ),
      'sistema_db'
    ) ON CONFLICT (client_tx_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_auditar_precio ON productos;
CREATE TRIGGER trg_auditar_precio
AFTER UPDATE ON productos
FOR EACH ROW EXECUTE FUNCTION fn_auditar_precio_producto();

-- Trigger 3: Descontar stock automáticamente al insertar venta_items y registrar movimiento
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
  UPDATE productos SET stock_actual = v_stock_new, actualizado_en = now(), version = version + 1 WHERE id = NEW.producto_id;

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

DROP TRIGGER IF EXISTS trg_descontar_stock ON venta_items;
CREATE TRIGGER trg_descontar_stock
AFTER INSERT ON venta_items
FOR EACH ROW EXECUTE FUNCTION fn_descontar_stock_venta_item();

-- ============================================================================
-- DATOS INICIALES (Sucursal principal + Administrador por defecto)
-- ============================================================================
INSERT INTO sucursales (id, nombre, direccion)
VALUES ('00000000-0000-0000-0000-000000000001', 'Sucursal Principal', 'Casa Central')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_devoluciones_venta_id ON devoluciones_venta(venta_id);
CREATE INDEX IF NOT EXISTS idx_devolucion_items_venta ON devolucion_items(venta_id, venta_item_id);

CREATE TABLE IF NOT EXISTS configuracion_comercio (
  id TEXT PRIMARY KEY,
  datos JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 1,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- FASE 5: PROVEEDORES, COMPRAS, CLIENTES Y CUENTAS CORRIENTES
-- ============================================================================
CREATE TABLE IF NOT EXISTS proveedores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre TEXT NOT NULL,
  cuit TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  email TEXT DEFAULT '',
  direccion TEXT DEFAULT '',
  saldo_actual NUMERIC(12,2) NOT NULL DEFAULT 0,
  notas TEXT DEFAULT '',
  activo BOOLEAN NOT NULL DEFAULT true,
  version INT NOT NULL DEFAULT 1,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compras (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  proveedor_id UUID REFERENCES proveedores(id),
  proveedor_nombre TEXT NOT NULL,
  numero_comprobante TEXT NOT NULL DEFAULT '',
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  monto_pagado_inicial NUMERIC(12,2) NOT NULL DEFAULT 0,
  metodo_pago_inicial TEXT DEFAULT 'efectivo',
  notas TEXT DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_compras_proveedor ON compras(proveedor_id);

CREATE TABLE IF NOT EXISTS compra_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  compra_id UUID NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
  producto_id UUID NOT NULL REFERENCES productos(id),
  producto_nombre TEXT NOT NULL,
  cantidad NUMERIC(12,3) NOT NULL CHECK (cantidad > 0),
  costo_unitario NUMERIC(12,2) NOT NULL CHECK (costo_unitario >= 0),
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_compra_items_compra ON compra_items(compra_id);

CREATE TABLE IF NOT EXISTS movimientos_proveedor (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  proveedor_id UUID NOT NULL REFERENCES proveedores(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('charge', 'payment', 'adjustment')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0),
  saldo_anterior NUMERIC(12,2) NOT NULL DEFAULT 0,
  saldo_nuevo NUMERIC(12,2) NOT NULL DEFAULT 0,
  metodo_pago TEXT DEFAULT 'efectivo',
  compra_id UUID REFERENCES compras(id),
  sesion_caja_id UUID REFERENCES sesiones_caja(id),
  motivo TEXT NOT NULL DEFAULT '',
  fecha_vencimiento TIMESTAMPTZ,
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mov_proveedor_id ON movimientos_proveedor(proveedor_id, creado_en DESC);

CREATE TABLE IF NOT EXISTS clientes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre TEXT NOT NULL,
  dni_cuit TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  email TEXT DEFAULT '',
  direccion TEXT DEFAULT '',
  limite_credito NUMERIC(12,2) NOT NULL DEFAULT 0,
  dias_vencimiento INTEGER NOT NULL DEFAULT 30,
  saldo_actual NUMERIC(12,2) NOT NULL DEFAULT 0,
  notas TEXT DEFAULT '',
  activo BOOLEAN NOT NULL DEFAULT true,
  version INT NOT NULL DEFAULT 1,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS movimientos_cuenta_corriente (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  cliente_id UUID NOT NULL REFERENCES clientes(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('charge', 'payment', 'credit_return', 'adjustment')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0),
  saldo_anterior NUMERIC(12,2) NOT NULL DEFAULT 0,
  saldo_nuevo NUMERIC(12,2) NOT NULL DEFAULT 0,
  metodo_pago TEXT DEFAULT 'cuenta_corriente',
  venta_id UUID REFERENCES ventas(id),
  devolucion_id UUID REFERENCES devoluciones_venta(id),
  sesion_caja_id UUID REFERENCES sesiones_caja(id),
  motivo TEXT NOT NULL DEFAULT '',
  fecha_vencimiento TIMESTAMPTZ,
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_cliente ON movimientos_cuenta_corriente(cliente_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_venta ON movimientos_cuenta_corriente(venta_id);

-- FASE 6: ÍNDICES PARA INFORMES Y AUDITORÍA
CREATE INDEX IF NOT EXISTS idx_ventas_creado_estado ON ventas(creado_en_cliente DESC, estado);
CREATE INDEX IF NOT EXISTS idx_ventas_device ON ventas(device_id, creado_en_cliente DESC);
CREATE INDEX IF NOT EXISTS idx_venta_items_venta_prod ON venta_items(venta_id, producto_id);
CREATE INDEX IF NOT EXISTS idx_devoluciones_creado ON devoluciones_venta(creado_en_cliente DESC);
CREATE INDEX IF NOT EXISTS idx_mov_inv_fecha_tipo ON movimientos_inventario(creado_en DESC, tipo);
CREATE INDEX IF NOT EXISTS idx_mov_inv_producto ON movimientos_inventario(producto_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_sesiones_caja_abierta ON sesiones_caja(abierta_en DESC, device_id);
CREATE INDEX IF NOT EXISTS idx_compras_fecha ON compras(creado_en_cliente DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_fecha_entidad ON auditoria(creado_en DESC, entidad, accion);
CREATE INDEX IF NOT EXISTS idx_auditoria_usuario ON auditoria(usuario_nombre, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_vencimiento ON movimientos_cuenta_corriente(cliente_id, fecha_vencimiento);

-- FASE 9 (BLOQUE 1): RESPALDOS VERIFICADOS Y COLUMNAS DE ADMINISTRACIÓN
CREATE TABLE IF NOT EXISTS respaldos_sistema (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  archivo TEXT NOT NULL,
  ubicacion TEXT NOT NULL DEFAULT '',
  tamano_bytes BIGINT NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  tipo TEXT NOT NULL CHECK (tipo IN ('auto', 'manual')) DEFAULT 'auto',
  estado TEXT NOT NULL CHECK (estado IN ('success', 'failed')),
  verificado_integridad BOOLEAN NOT NULL DEFAULT false,
  detalle_error TEXT NOT NULL DEFAULT '',
  ejecutado_por TEXT NOT NULL DEFAULT 'sistema',
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_creado_en ON respaldos_sistema(creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_estado ON respaldos_sistema(estado, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_archivo ON respaldos_sistema(archivo);

ALTER TABLE cajas
  ADD COLUMN IF NOT EXISTS activa BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS app_version TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ultima_ip TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notas TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_cajas_activa ON cajas(activa, ultima_sincronizacion DESC);

ALTER TABLE perfiles_usuario
  ADD COLUMN IF NOT EXISTS pin_actualizado_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_auditoria_entidad_creado ON auditoria(entidad, creado_en DESC);
