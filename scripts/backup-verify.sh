#!/usr/bin/env bash
set -euo pipefail

# NEXORA POS — Verificación real de integridad de un archivo de respaldo (.dump.gz)
# Uso:
#   ./scripts/backup-verify.sh <ruta_archivo.dump.gz> [sha256_esperado]

if [ "$#" -lt 1 ]; then
  echo "Uso: $0 <archivo.dump.gz> [sha256_esperado]" >&2
  exit 2
fi

BACKUP_FILE="$1"
EXPECTED_SHA="${2:-}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "[ERROR] No existe el archivo: $BACKUP_FILE" >&2
  exit 1
fi

for cmd in sha256sum gzip gunzip pg_restore; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[ERROR] Comando requerido no disponible: $cmd" >&2
    exit 1
  fi
done

ACTUAL_SHA="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
echo "[INFO] SHA-256 calculado: $ACTUAL_SHA"

if [ -n "$EXPECTED_SHA" ]; then
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    echo "[ERROR] SHA-256 no coincide. Esperado=$EXPECTED_SHA Actual=$ACTUAL_SHA" >&2
    exit 1
  fi
  echo "[OK] SHA-256 verificado."
fi

echo "[INFO] Verificando integridad gzip..."
gzip -t "$BACKUP_FILE"
echo "[OK] Archivo gzip íntegro."

TMP_DUMP="$(mktemp /tmp/nexora_verify_XXXXXX.dump)"
cleanup() {
  rm -f "$TMP_DUMP"
}
trap cleanup EXIT

echo "[INFO] Descomprimiendo a temporal y verificando estructura con pg_restore --list..."
gunzip -c "$BACKUP_FILE" > "$TMP_DUMP"

TOC_LINES="$(pg_restore --list "$TMP_DUMP" | wc -l)"
if [ "$TOC_LINES" -le 0 ]; then
  echo "[ERROR] pg_restore --list devolvió un índice vacío." >&2
  exit 1
fi

echo "[OK] Estructura pg_restore válida ($TOC_LINES entradas en el índice)."
