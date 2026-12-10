#!/usr/bin/env bash
set -euo pipefail

# NEXORA POS — Restauración segura de respaldo PostgreSQL 16
# Por defecto restaura únicamente en una base aislada/temporal para evitar sobrescribir producción.
#
# Uso:
#   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=pos_admin PGPASSWORD=... \
#     ./scripts/restore-postgres.sh --file <archivo.dump.gz> --target-db nexora_restore_test [--sha256 <hash>]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_FILE=""
TARGET_DB=""
EXPECTED_SHA=""
ALLOW_PROD_OVERWRITE="false"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --file)
      BACKUP_FILE="${2:-}"
      shift 2
      ;;
    --target-db)
      TARGET_DB="${2:-}"
      shift 2
      ;;
    --sha256)
      EXPECTED_SHA="${2:-}"
      shift 2
      ;;
    --allow-production-overwrite)
      ALLOW_PROD_OVERWRITE="true"
      shift 1
      ;;
    *)
      echo "[ERROR] Parámetro desconocido: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$BACKUP_FILE" ] || [ -z "$TARGET_DB" ]; then
  echo "Uso: $0 --file <archivo.dump.gz> --target-db <base_destino> [--sha256 <hash>]" >&2
  exit 2
fi

if ! echo "$TARGET_DB" | grep -Eq '^[a-zA-Z0-9_]+$'; then
  echo "[ERROR] Nombre de base de datos inválido: $TARGET_DB" >&2
  exit 2
fi

# Bloquear siempre bases de sistema de PostgreSQL
case "$TARGET_DB" in
  postgres|template0|template1)
    echo "[BLOQUEADO] No está permitido restaurar sobre la base de sistema '$TARGET_DB'." >&2
    exit 3
    ;;
esac

# Extraer nombre de base desde URL de conexión sin exponer credenciales
extract_db_from_url() {
  local url="${1:-}"
  if [ -z "$url" ]; then
    return 0
  fi
  printf '%s' "$url" | sed -E 's#^[^:]+://([^/@]+@)?[^/]+/([^?]+).*#\2#'
}

DB_FROM_URL="$(extract_db_from_url "${DATABASE_URL:-}")"
DB_FROM_DIRECT_URL="$(extract_db_from_url "${DIRECT_DATABASE_URL:-}")"

# Identificar todas las posibles bases de producción desde variables reales de conexión
PROD_CANDIDATES=()
for cand in "${PGDATABASE:-}" "${POSTGRES_DB:-}" "$DB_FROM_URL" "$DB_FROM_DIRECT_URL" "mi_almacen_pos"; do
  if [ -n "$cand" ]; then
    PROD_CANDIDATES+=("$cand")
  fi
done

IS_PROD_TARGET="false"
for prod_name in "${PROD_CANDIDATES[@]}"; do
  if [ "$TARGET_DB" = "$prod_name" ]; then
    IS_PROD_TARGET="true"
    break
  fi
done

if [ "$IS_PROD_TARGET" = "true" ] && [ "$ALLOW_PROD_OVERWRITE" != "true" ]; then
  echo "[BLOQUEADO] Se rechazó restaurar directamente sobre la base de producción detectada ('$TARGET_DB')." >&2
  echo "            Usá una base aislada (ej: --target-db nexora_restore_test) o pasá --allow-production-overwrite." >&2
  exit 3
fi

for cmd in psql pg_restore gunzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[ERROR] Comando requerido no disponible: $cmd" >&2
    exit 1
  fi
done

echo "[1/4] Verificando respaldo previo a restaurar..."
if [ -n "$EXPECTED_SHA" ]; then
  "$SCRIPT_DIR/backup-verify.sh" "$BACKUP_FILE" "$EXPECTED_SHA"
else
  "$SCRIPT_DIR/backup-verify.sh" "$BACKUP_FILE"
fi

if [ "$IS_PROD_TARGET" = "true" ]; then
  echo "[ADVERTENCIA] Vas a sobrescribir la base de producción: $TARGET_DB"
  printf "Escribí RESTAURAR para continuar: "
  read -r CONFIRM
  if [ "$CONFIRM" != "RESTAURAR" ]; then
    echo "[CANCELADO] Restauración cancelada por el operador."
    exit 4
  fi
fi

# Evitar que PGDATABASE heredada desvíe comandos psql/pg_restore hacia producción
unset PGDATABASE

TMP_DUMP="$(mktemp /tmp/nexora_restore_XXXXXX.dump)"
cleanup() {
  rm -f "$TMP_DUMP"
}
trap cleanup EXIT

echo "[2/4] Descomprimiendo respaldo..."
gunzip -c "$BACKUP_FILE" > "$TMP_DUMP"

echo "[3/4] Creando base destino '$TARGET_DB' si no existe..."
DB_EXISTS="$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$TARGET_DB'")"
if [ "$DB_EXISTS" != "1" ]; then
  psql -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$TARGET_DB\";"
fi

echo "[4/4] Ejecutando pg_restore exclusivamente sobre '$TARGET_DB'..."
pg_restore \
  --dbname="$TARGET_DB" \
  --no-owner \
  --no-privileges \
  --clean \
  --if-exists \
  --exit-on-error \
  "$TMP_DUMP"

echo "[VERIFICACIÓN] Conteo rápido de tablas clave en '$TARGET_DB':"
psql -d "$TARGET_DB" -v ON_ERROR_STOP=1 -c "
  SELECT 'perfiles_usuario' AS tabla, COUNT(*) AS filas FROM perfiles_usuario
  UNION ALL SELECT 'productos', COUNT(*) FROM productos
  UNION ALL SELECT 'ventas', COUNT(*) FROM ventas
  UNION ALL SELECT 'sesiones_caja', COUNT(*) FROM sesiones_caja
  UNION ALL SELECT 'clientes', COUNT(*) FROM clientes
  UNION ALL SELECT 'auditoria', COUNT(*) FROM auditoria
  UNION ALL SELECT 'respaldos_sistema', COUNT(*) FROM respaldos_sistema;
"

echo "[OK] Restauración completada en '$TARGET_DB'."
