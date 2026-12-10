-- ============================================================================
-- MIGRACIÓN 002 (FASE 2): Seguridad, Roles Unificados, Bloqueo de PIN y Revocación
-- Compatible con datos existentes en PostgreSQL 16
-- ============================================================================

-- 1. Unificar roles permitidos (incluye 'repositor') y campos de bloqueo/versión de token
ALTER TABLE perfiles_usuario
  DROP CONSTRAINT IF EXISTS perfiles_usuario_rol_check;

ALTER TABLE perfiles_usuario
  ADD CONSTRAINT perfiles_usuario_rol_check
  CHECK (rol IN ('admin', 'encargado', 'cajero', 'repositor', 'auditor'));

ALTER TABLE perfiles_usuario
  ADD COLUMN IF NOT EXISTS failed_pin_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

-- 2. Diferenciar margen bruto sobre venta y recargo sobre costo en productos
ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS recargo_porcentaje NUMERIC(8,2) NOT NULL DEFAULT 0;

-- 3. Tabla de tokens revocados para logout seguro
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at);

-- 4. Tabla de configuración del comercio sincronizable
CREATE TABLE IF NOT EXISTS configuracion_comercio (
  id TEXT PRIMARY KEY,
  datos JSONB NOT NULL DEFAULT '{}'::jsonb,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
