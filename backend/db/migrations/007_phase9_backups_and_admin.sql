-- ============================================================================
-- MIGRACIÓN 007 (FASE 9 - BLOQUE 1): RESPALDOS VERIFICADOS Y BASE DE ADMINISTRACIÓN
-- Idempotente, retrocompatible y no destructiva sobre bases existentes (PostgreSQL 16).
-- ============================================================================

-- 1. Historial y verificación de copias de seguridad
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

CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_creado_en
  ON respaldos_sistema(creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_estado
  ON respaldos_sistema(estado, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_respaldos_sistema_archivo
  ON respaldos_sistema(archivo);

-- 2. Columnas incrementales en cajas (terminales)
ALTER TABLE cajas
  ADD COLUMN IF NOT EXISTS activa BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS app_version TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS ultima_ip TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notas TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_cajas_activa
  ON cajas(activa, ultima_sincronizacion DESC);

-- 3. Columnas incrementales en perfiles_usuario (trazabilidad de PIN y edición)
ALTER TABLE perfiles_usuario
  ADD COLUMN IF NOT EXISTS pin_actualizado_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now();

-- 4. Índice adicional en auditoría por entidad y fecha
CREATE INDEX IF NOT EXISTS idx_auditoria_entidad_creado
  ON auditoria(entidad, creado_en DESC);
