-- ============================================================================
-- MIGRACIÓN 008 (P1.4): SEGURIDAD AVANZADA, INTEGRIDAD Y ESTABILIDAD
-- Idempotente, retrocompatible y no destructiva sobre bases existentes (PostgreSQL 16).
-- ============================================================================

-- 1. Bloqueo persistente ante intentos fallidos de login por email/contraseña (M1)
ALTER TABLE perfiles_usuario
  ADD COLUMN IF NOT EXISTS failed_login_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS login_locked_until TIMESTAMPTZ;

-- 2. Trazabilidad de identidad autenticada que sincroniza la auditoría (B1)
ALTER TABLE auditoria
  ADD COLUMN IF NOT EXISTS synced_by TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_auditoria_synced_by
  ON auditoria(synced_by, creado_en DESC);
