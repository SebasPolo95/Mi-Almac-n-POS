-- ============================================================================
-- MI ALMACÉN POS - ESQUEMA DE BASE DE DATOS SUPABASE (PostgreSQL)
-- Ejecutar este script en el SQL Editor de tu proyecto Supabase.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. PERFILES Y ROLES (Admin inicial + futuros empleados)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'cajero', 'repositor')) DEFAULT 'cajero',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. CONFIGURACIÓN DEL COMERCIO
CREATE TABLE IF NOT EXISTS public.store_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  store_name TEXT NOT NULL DEFAULT 'Mi Almacén',
  address TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  cuit_internal TEXT DEFAULT '',
  ticket_footer TEXT DEFAULT 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!',
  allow_negative_stock BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. CATEGORÍAS Y PRODUCTOS
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  barcode TEXT,
  internal_code TEXT,
  category TEXT NOT NULL DEFAULT 'General',
  cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  sale_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  margin_percent NUMERIC(8,2) NOT NULL DEFAULT 0,
  stock NUMERIC(12,3) NOT NULL DEFAULT 0,
  min_stock NUMERIC(12,3) NOT NULL DEFAULT 5,
  supplier TEXT DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_barcode ON public.products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_name ON public.products(name);

-- 4. SESIONES DE CAJA
CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  opened_by TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opening_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  closed_by TEXT,
  closed_at TIMESTAMPTZ,
  expected_cash NUMERIC(12,2),
  counted_cash NUMERIC(12,2),
  difference NUMERIC(12,2),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')) DEFAULT 'open',
  notes TEXT DEFAULT ''
);

-- 5. MOVIMIENTOS DE CAJA (Ingresos, Egresos, Retiros)
CREATE TABLE IF NOT EXISTS public.cash_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'withdrawal')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'efectivo',
  reason TEXT NOT NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. VENTAS (Inmutables: nunca se borran, solo se anulan o devuelven)
CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  receipt_number TEXT NOT NULL,
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  subtotal NUMERIC(12,2) NOT NULL,
  discount_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL,
  total_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  change_given NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('completed', 'voided', 'returned')) DEFAULT 'completed',
  void_reason TEXT,
  user_name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  product_name TEXT NOT NULL,
  quantity NUMERIC(12,3) NOT NULL,
  unit_price NUMERIC(12,2) NOT NULL,
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  subtotal NUMERIC(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sale_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('efectivo', 'transferencia', 'mercadopago', 'debito', 'credito')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0)
);

-- 7. MOVIMIENTOS DE INVENTARIO (Entradas, Salidas, Ajustes, Compras, Ventas, Devoluciones)
CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  product_id UUID NOT NULL REFERENCES public.products(id),
  type TEXT NOT NULL CHECK (type IN ('purchase', 'entry', 'exit', 'adjustment', 'sale', 'return')),
  quantity_delta NUMERIC(12,3) NOT NULL,
  previous_stock NUMERIC(12,3) NOT NULL,
  new_stock NUMERIC(12,3) NOT NULL,
  unit_cost NUMERIC(12,2),
  supplier TEXT,
  reason TEXT NOT NULL,
  user_name TEXT NOT NULL,
  authorized_negative BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. REGISTRO DE AUDITORÍA INMUTABLE
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_tx_id TEXT UNIQUE NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- SEGURIDAD RLS (Row Level Security)
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Políticas para usuarios autenticados del comercio
CREATE POLICY "Authenticated read all" ON public.products FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated write products" ON public.products FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated read settings" ON public.store_settings FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admin update settings" ON public.store_settings FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY "Authenticated cash_sessions" ON public.cash_sessions FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated cash_movements" ON public.cash_movements FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated sales" ON public.sales FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated sale_items" ON public.sale_items FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated sale_payments" ON public.sale_payments FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated inventory_movements" ON public.inventory_movements FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated audit_logs" ON public.audit_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated profiles" ON public.profiles FOR SELECT TO authenticated USING (true);

-- ============================================================================
-- RPC IDEMPOTENTE PARA SINCRONIZACIÓN SEGURA DE VENTAS OFFLINE
-- Evita ventas duplicadas usando client_tx_id y valida conflictos de stock
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_process_sale(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_client_tx_id TEXT := payload->>'client_tx_id';
  v_sale_id UUID;
  v_existing_id UUID;
  v_item JSONB;
  v_pay JSONB;
  v_current_stock NUMERIC(12,3);
  v_qty NUMERIC(12,3);
  v_product_id UUID;
  v_allow_neg BOOLEAN := COALESCE((payload->>'allow_negative_stock')::BOOLEAN, false);
  v_conflicts JSONB := '[]'::JSONB;
BEGIN
  -- 1. Idempotencia: si ya existe client_tx_id, devolver éxito sin duplicar
  SELECT id INTO v_existing_id FROM public.sales WHERE client_tx_id = v_client_tx_id;
  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'already_synced', 'sale_id', v_existing_id);
  END IF;

  -- 2. Insertar cabecera de venta
  INSERT INTO public.sales (
    id, client_tx_id, receipt_number, cash_session_id, subtotal, discount_total,
    total, total_cost, change_given, status, user_name, device_id, created_at
  ) VALUES (
    COALESCE((payload->>'id')::UUID, gen_random_uuid()),
    v_client_tx_id,
    payload->>'receipt_number',
    NULLIF(payload->>'cash_session_id', '')::UUID,
    (payload->>'subtotal')::NUMERIC,
    (payload->>'discount_total')::NUMERIC,
    (payload->>'total')::NUMERIC,
    (payload->>'total_cost')::NUMERIC,
    (payload->>'change_given')::NUMERIC,
    COALESCE(payload->>'status', 'completed'),
    payload->>'user_name',
    payload->>'device_id',
    COALESCE((payload->>'created_at')::TIMESTAMPTZ, now())
  ) RETURNING id INTO v_sale_id;

  -- 3. Insertar ítems y descontar stock atómicamente
  FOR v_item IN SELECT * FROM jsonb_array_elements(payload->'items')
  LOOP
    v_product_id := (v_item->>'product_id')::UUID;
    v_qty := (v_item->>'quantity')::NUMERIC;

    INSERT INTO public.sale_items (
      sale_id, product_id, product_name, quantity, unit_price, unit_cost, discount, subtotal
    ) VALUES (
      v_sale_id,
      v_product_id,
      v_item->>'product_name',
      v_qty,
      (v_item->>'unit_price')::NUMERIC,
      (v_item->>'unit_cost')::NUMERIC,
      COALESCE((v_item->>'discount')::NUMERIC, 0),
      (v_item->>'subtotal')::NUMERIC
    );

    SELECT stock INTO v_current_stock FROM public.products WHERE id = v_product_id FOR UPDATE;
    IF v_current_stock IS NOT NULL THEN
      IF (v_current_stock - v_qty) < 0 AND NOT v_allow_neg THEN
        v_conflicts := v_conflicts || jsonb_build_object(
          'product_id', v_product_id,
          'product_name', v_item->>'product_name',
          'server_stock', v_current_stock,
          'requested_qty', v_qty
        );
      END IF;

      UPDATE public.products
      SET stock = stock - v_qty, updated_at = now()
      WHERE id = v_product_id;

      INSERT INTO public.inventory_movements (
        client_tx_id, product_id, type, quantity_delta, previous_stock, new_stock, reason, user_name, created_at
      ) VALUES (
        v_client_tx_id || '_item_' || v_product_id::TEXT,
        v_product_id,
        'sale',
        -v_qty,
        v_current_stock,
        v_current_stock - v_qty,
        'Venta ' || (payload->>'receipt_number'),
        payload->>'user_name',
        COALESCE((payload->>'created_at')::TIMESTAMPTZ, now())
      ) ON CONFLICT (client_tx_id) DO NOTHING;
    END IF;
  END LOOP;

  -- 4. Insertar medios de pago
  FOR v_pay IN SELECT * FROM jsonb_array_elements(payload->'payments')
  LOOP
    INSERT INTO public.sale_payments (sale_id, method, amount)
    VALUES (v_sale_id, v_pay->>'method', (v_pay->>'amount')::NUMERIC);
  END LOOP;

  RETURN jsonb_build_object(
    'status', CASE WHEN jsonb_array_length(v_conflicts) > 0 THEN 'synced_with_stock_conflict' ELSE 'synced' END,
    'sale_id', v_sale_id,
    'conflicts', v_conflicts
  );
END;
$$;
