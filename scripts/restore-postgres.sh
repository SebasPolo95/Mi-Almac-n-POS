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
PROD_DB="${POSTGRES_DB:-mi_almacen_pos}"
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

if [ "$TARGET_DB" = "$PROD_DB" ] && [ "$ALLOW_PROD_OVERWRITE" != "true" ]; then
  echo "[BLOQUEADO] Se rechazó restaurar directamente sobre la base de producción ($PROD_DB)." >&2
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

if [ "$TARGET_DB" = "$PROD_DB" ]; then
  echo "[ADVERTENCIA] Vas a sobrescribir la base de producción: $PROD_DB"
  printf "Escribí RESTAURAR para continuar: "
  read -r CONFIRM
  if [ "$CONFIRM" != "RESTAURAR" ]; then
    echo "[CANCELADO] Restauración cancelada por el operador."
    exit 4
  fi
fi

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

echo "[4/4] Ejecutando pg_restore en '$TARGET_DB'..."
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
