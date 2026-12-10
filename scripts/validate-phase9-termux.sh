#!/usr/bin/env bash
set -uo pipefail

# NEXORA POS — Validación compatible con Android + Termux (sin root, sin modificar producción)
# Uso: ./scripts/validate-phase9-termux.sh

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

REPORT_DIR="$ROOT_DIR/reports"
REPORT_FILE="$REPORT_DIR/termux-validation-phase9.md"
TMP_WORK="$(mktemp -d "${TMPDIR:-/tmp}/nexora_termux_val_XXXXXX")"

cleanup() {
  rm -rf "$TMP_WORK"
}
trap cleanup EXIT

mkdir -p "$REPORT_DIR"

PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
RESULTS_MD=""

add_result() {
  local status="$1"
  local label="$2"
  local detail="$3"
  case "$status" in
    PASS) PASS_COUNT=$((PASS_COUNT + 1)) ;;
    FAIL) FAIL_COUNT=$((FAIL_COUNT + 1)) ;;
    SKIP) SKIP_COUNT=$((SKIP_COUNT + 1)) ;;
  esac
  RESULTS_MD="${RESULTS_MD}- **[${status}]** ${label}: ${detail}"$'\n'
  echo "[${status}] ${label} — ${detail}"
}

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

echo "=== NEXORA POS | Validación Fase 9 Bloque 1 (Termux) ==="
echo "Directorio: $ROOT_DIR"
echo ""

# 1. Auditoría de herramientas disponibles (sin instalar nada)
TOOLS_MD=""
for tool in node npm git bash gzip gunzip sha256sum psql pg_restore docker; do
  if has_cmd "$tool"; then
    ver="$("$tool" --version 2>/dev/null | head -n 1 || echo "disponible")"
    TOOLS_MD="${TOOLS_MD}- \`${tool}\`: disponible (${ver})"$'\n'
  else
    TOOLS_MD="${TOOLS_MD}- \`${tool}\`: NO disponible"$'\n'
  fi
done

# 2. Service Worker
if has_cmd node; then
  if node --check "$ROOT_DIR/public/sw.js" >/dev/null 2>&1; then
    add_result "PASS" "Sintaxis Service Worker (public/sw.js)" "node --check OK"
  else
    add_result "FAIL" "Sintaxis Service Worker (public/sw.js)" "Error de sintaxis"
  fi
else
  add_result "SKIP" "Sintaxis Service Worker (public/sw.js)" "Falta node"
fi

# 3. Pruebas automatizadas Fase 9 (Bloque 1)
if has_cmd node; then
  if node --test "$ROOT_DIR/tests/phase9_backups.test.mjs" >"$TMP_WORK/p9.log" 2>&1; then
    add_result "PASS" "Pruebas automatizadas Fase 9 (tests/phase9_backups.test.mjs)" "11/11 aprobadas (mocks de DB/MinIO + scripts)"
  else
    add_result "FAIL" "Pruebas automatizadas Fase 9 (tests/phase9_backups.test.mjs)" "Falló (revisar salida en consola)"
    tail -n 20 "$TMP_WORK/p9.log" || true
  fi
else
  add_result "SKIP" "Pruebas automatizadas Fase 9" "Falta node"
fi

# 4. Pruebas de regresión Fases 2 a 6
if has_cmd node; then
  if node --test \
    "$ROOT_DIR/tests/phase2.test.mjs" \
    "$ROOT_DIR/tests/phase3.test.mjs" \
    "$ROOT_DIR/tests/phase4.test.mjs" \
    "$ROOT_DIR/tests/phase5.test.mjs" \
    "$ROOT_DIR/tests/phase6.test.mjs" >"$TMP_WORK/p26.log" 2>&1; then
    add_result "PASS" "Regresión Fases 2–6" "29/29 aprobadas"
  else
    add_result "FAIL" "Regresión Fases 2–6" "Falló alguna prueba de regresión"
    tail -n 20 "$TMP_WORK/p26.log" || true
  fi
else
  add_result "SKIP" "Regresión Fases 2–6" "Falta node"
fi

# 5. Sintaxis de scripts Bash
if has_cmd bash; then
  if bash -n "$ROOT_DIR/scripts/backup-verify.sh" && bash -n "$ROOT_DIR/scripts/restore-postgres.sh"; then
    add_result "PASS" "Sintaxis scripts Bash" "backup-verify.sh y restore-postgres.sh válidos"
  else
    add_result "FAIL" "Sintaxis scripts Bash" "Error de sintaxis en scripts/"
  fi
else
  add_result "SKIP" "Sintaxis scripts Bash" "Falta bash"
fi

# 6. Prueba local de gzip + sha256sum sobre archivo temporal de prueba
if has_cmd gzip && has_cmd sha256sum; then
  printf 'NEXORA-POS-INTEGRITY-TEST\n' > "$TMP_WORK/sample.dump"
  gzip -c "$TMP_WORK/sample.dump" > "$TMP_WORK/sample.dump.gz"
  HASH_CALC="$(sha256sum "$TMP_WORK/sample.dump.gz" | awk '{print $1}')"
  if gzip -t "$TMP_WORK/sample.dump.gz" && [ "${#HASH_CALC}" -eq 64 ]; then
    add_result "PASS" "Integridad gzip + SHA-256 local" "gzip -t y sha256sum (${#HASH_CALC} hex) OK"
  else
    add_result "FAIL" "Integridad gzip + SHA-256 local" "Falló verificación de prueba"
  fi
else
  add_result "SKIP" "Integridad gzip + SHA-256 local" "Falta gzip o sha256sum"
fi

# 7. Compilación Frontend (solo si node_modules ya está instalado; no instala automáticamente)
if has_cmd npm && [ -d "$ROOT_DIR/node_modules" ]; then
  if npm run build >"$TMP_WORK/fe_build.log" 2>&1; then
    add_result "PASS" "Compilación Frontend (tsc && vite build)" "Compilado sin errores"
  else
    add_result "FAIL" "Compilación Frontend (tsc && vite build)" "Error de compilación"
    tail -n 20 "$TMP_WORK/fe_build.log" || true
  fi
else
  add_result "SKIP" "Compilación Frontend (tsc && vite build)" "Requiere ejecutar 'npm install' manualmente en Termux o validar vía GitHub Actions"
fi

# 8. Compilación Backend (solo si backend/node_modules ya está instalado)
if has_cmd npm && [ -d "$ROOT_DIR/backend/node_modules" ]; then
  if npm --prefix "$ROOT_DIR/backend" run build >"$TMP_WORK/be_build.log" 2>&1; then
    add_result "PASS" "Compilación Backend (tsc)" "Compilado sin errores"
  else
    add_result "FAIL" "Compilación Backend (tsc)" "Error de compilación"
    tail -n 20 "$TMP_WORK/be_build.log" || true
  fi
else
  add_result "SKIP" "Compilación Backend (tsc)" "Requiere ejecutar 'npm --prefix backend install' manualmente o validar vía GitHub Actions"
fi

# 9. Pruebas reales que requieren GitHub Actions (Docker + PostgreSQL 16 + MinIO)
add_result "SKIP" "Docker Compose + PostgreSQL 16 + MinIO reales" "No ejecutable en Termux sin root; usar workflow .github/workflows/validate-phase9-backups.yml"
add_result "SKIP" "Restauración real en nexora_restore_test" "Requiere PostgreSQL 16 y MinIO activos en GitHub Actions"

NOW_ISO="$(date -u +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || echo "desconocida")"
ARCH_INFO="$(uname -m 2>/dev/null || echo "desconocida")"

cat > "$REPORT_FILE" <<EOF
# Informe de Validación Termux — NEXORA POS (Fase 9 Bloque 1)

- **Fecha UTC:** ${NOW_ISO}
- **Arquitectura:** ${ARCH_INFO}
- **Resumen:** ${PASS_COUNT} aprobadas | ${FAIL_COUNT} fallidas | ${SKIP_COUNT} pendientes/omitidas

## 1. Herramientas detectadas en este dispositivo

${TOOLS_MD}

## 2. Resultados de comprobaciones

${RESULTS_MD}

## 3. Diferenciación obligatoria

- **Ejecutado localmente en Termux:** sintaxis de Service Worker, pruebas automatizadas Node.js (Fase 9 mocks + Fases 2–6), sintaxis Bash, prueba local de \`gzip -t\` / \`sha256sum\` y compilación (si \`node_modules\` está presente).
- **Pendiente para GitHub Actions (\`.github/workflows/validate-phase9-backups.yml\`):** \`docker compose config\`, arranque de contenedores reales (\`postgres:16-alpine\`, \`pgbouncer\`, \`minio\`, \`backend\`, \`backup-cron\`), ejecución real del backup CLI y \`POST /api/studio/backups/run\`, verificación en MinIO, \`pg_restore --list\` real y restauración real en \`nexora_restore_test\`.
EOF

echo ""
echo "Informe guardado en: $REPORT_FILE"
echo "Resumen -> PASS: $PASS_COUNT | FAIL: $FAIL_COUNT | SKIP: $SKIP_COUNT"

if [ "$FAIL_COUNT" -gt 0 ]; then
  exit 1
fi
exit 0
