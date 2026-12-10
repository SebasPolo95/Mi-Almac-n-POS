-- ============================================================================
-- FASE 5: Compras, Proveedores (Cta. Cte.) y Clientes / Cuentas Corrientes
-- Migración no destructiva compatible con datos existentes (PostgreSQL 16)
-- ============================================================================

-- 1. PROVEEDORES Y LIBRO DE MOVIMIENTOS DE PROVEEDORES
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

-- 2. COMPRAS Y DETALLE DE COMPRAS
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
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mov_proveedor_id ON movimientos_proveedor(proveedor_id, creado_en DESC);

-- 3. CLIENTES Y LIBRO DE CUENTA CORRIENTE
CREATE TABLE IF NOT EXISTS clientes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre TEXT NOT NULL,
  dni_cuit TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  email TEXT DEFAULT '',
  direccion TEXT DEFAULT '',
  limite_credito NUMERIC(12,2) NOT NULL DEFAULT 0,
  saldo_actual NUMERIC(12,2) NOT NULL DEFAULT 0,
  notas TEXT DEFAULT '',
  activo BOOLEAN NOT NULL DEFAULT true,
  version INT NOT NULL DEFAULT 1,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ampliar ventas, devoluciones y pagos para soportar cliente y cuenta_corriente
ALTER TABLE ventas
  ADD COLUMN IF NOT EXISTS cliente_id UUID REFERENCES clientes(id);

ALTER TABLE venta_pagos
  DROP CONSTRAINT IF EXISTS venta_pagos_metodo_check;

ALTER TABLE venta_pagos
  ADD CONSTRAINT venta_pagos_metodo_check
  CHECK (metodo IN ('efectivo', 'transferencia', 'mercadopago', 'debito', 'credito', 'cuenta_corriente'));

ALTER TABLE devoluciones_venta
  ADD COLUMN IF NOT EXISTS monto_cta_cte NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monto_efectivo_otro NUMERIC(12,2) NOT NULL DEFAULT 0;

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
  device_id TEXT NOT NULL DEFAULT '',
  usuario_nombre TEXT NOT NULL,
  creado_en_cliente TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_cliente ON movimientos_cuenta_corriente(cliente_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_mov_cta_cte_venta ON movimientos_cuenta_corriente(venta_id);
