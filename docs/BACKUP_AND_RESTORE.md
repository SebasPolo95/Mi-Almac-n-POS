# NEXORA POS — Copias de Seguridad y Restauración (PostgreSQL 16 + MinIO)

## 1. Arquitectura de Respaldos

NEXORA POS genera respaldos lógicos en formato custom (`pg_dump -Fc`) comprimidos con `gzip` (`.dump.gz`) y los almacena de forma redundante en:

1. **Volumen local Docker** (`/backups` dentro de `backend` y `backup-cron`).
2. **Almacenamiento S3 privado en MinIO** (`minio:<MINIO_BUCKET>/backups/<archivo>.dump.gz`).
3. **Historial en PostgreSQL** (tabla `respaldos_sistema` con `sha256`, tamaño, tipo `auto`/`manual`, estado `success`/`failed`, verificación de integridad y detalle de error sanitizado).

### Garantías implementadas

- **Sin secretos por defecto:** `docker-compose.yml` exige `POSTGRES_PASSWORD`, `JWT_SECRET`, `MINIO_ROOT_USER` y `MINIO_ROOT_PASSWORD` mediante `.env`.
- **Puertos cerrados al exterior:** PostgreSQL (`5432`), PgBouncer (`6432`) y MinIO (`9000`/`9001`) escuchan únicamente en `127.0.0.1`.
- **Bloqueo anti-concurrencia:** mutex en memoria + `pg_try_advisory_lock(9042026)` en PostgreSQL para impedir ejecuciones simultáneas entre `backup-cron` y `backend`.
- **Verificación real antes de dar por válido un respaldo:**
  1. `pg_dump -Fc` -> compresión `.dump.gz`.
  2. `gzip -t` sobre el archivo comprimido.
  3. Descompresión a temporal `.dump` + `pg_restore --list` (comprueba legibilidad real del índice).
  4. Cálculo `SHA-256` local.
  5. Subida a MinIO + descarga/lectura del objeto remoto para verificar que el `SHA-256` en MinIO coincide exactamente.
  6. Limpieza de archivos temporales (`.tmp.dump`, `.verify.tmp.dump`).
- **Política explícita de retención por ubicación:**
  - **Almacenamiento local (`/backups` en Docker):** se conservan durante **30 días** (`BACKUP_RETENTION_DAYS`). Pasado ese plazo, únicamente se eliminan archivos locales cuya fila en `respaldos_sistema` tenga `estado = 'success'` **y** `verificado_integridad = true`. Las copias con `estado = 'failed'`, sin verificar o legadas nunca se eliminan automáticamente.
  - **Almacenamiento remoto en MinIO (`minio:<MINIO_BUCKET>/backups/`):** se conservan **indefinidamente**. NEXORA POS **no elimina automáticamente** objetos remotos en MinIO; cualquier purga remota debe configurarse mediante una regla explícita de ciclo de vida (*ILM / Lifecycle*) en MinIO por el administrador.

---

## 2. Variables de entorno obligatorias (`.env`)

Antes de levantar `docker compose up -d`, definí en `.env` (sin comillas innecesarias y nunca subido a Git):

- `POSTGRES_DB=mi_almacen_pos`
- `POSTGRES_USER=pos_admin`
- `POSTGRES_PASSWORD=<clave_fuerte_unica>`
- `JWT_SECRET=<secreto_aleatorio_minimo_32_caracteres>`
- `MINIO_ROOT_USER=<usuario_minio>`
- `MINIO_ROOT_PASSWORD=<clave_minio_fuerte>`
- `MINIO_BUCKET=pos-archivos`
- `BACKUP_RETENTION_DAYS=30`

---

## 3. Verificación manual de un archivo `.dump.gz`

Permisos de ejecución (una sola vez):

```bash
chmod +x scripts/backup-verify.sh scripts/restore-postgres.sh
```

Verificar un archivo descargado desde MinIO o copiado desde `/backups`:

```bash
./scripts/backup-verify.sh /ruta/respaldo_20261210_030000_auto.dump.gz <sha256_registrado>
```

---

## 4. Restauración segura en una base aislada (Prueba de recuperación)

Nunca restaures directamente sobre la base productiva sin validar antes en una base temporal.

1. Definir credenciales de conexión a PostgreSQL (apuntando a `127.0.0.1:5432`):

```bash
export PGHOST=127.0.0.1
export PGPORT=5432
export PGUSER=pos_admin
export PGPASSWORD="<tu_postgres_password>"
```

2. Ejecutar restauración en una base aislada (`nexora_restore_test`):

```bash
./scripts/restore-postgres.sh \
  --file /ruta/respaldo_20261210_030000_auto.dump.gz \
  --target-db nexora_restore_test \
  --sha256 <sha256_registrado>
```

3. Revisar el conteo de filas que imprime el script y validar consultas puntuales sobre `nexora_restore_test`.
4. Al finalizar la prueba, podés eliminar la base temporal:

```bash
psql -d postgres -c "DROP DATABASE nexora_restore_test;"
```

---

## 5. Recuperación ante desastre sobre producción

Si necesitás recuperar la base principal después de validar el respaldo en `nexora_restore_test`:

1. Detener tráfico de escritura (`docker compose stop backend backup-cron`).
2. Tomar un snapshot previo de seguridad del volumen `pgdata` si aún es accesible.
3. Ejecutar el script apuntando a la base principal con confirmación explícita:

```bash
./scripts/restore-postgres.sh \
  --file /ruta/respaldo_validado.dump.gz \
  --target-db mi_almacen_pos \
  --sha256 <sha256_registrado> \
  --allow-production-overwrite
```

4. Escribir `RESTAURAR` cuando el script lo solicite.
5. Levantar nuevamente el stack (`docker compose up -d`) y verificar `GET /health` y el inicio de sesión en NEXORA POS.

---

## 6. Errores frecuentes

- **`La verificación SHA-256 del respaldo en MinIO no coincide`:** posible corrupción de red o problema de almacenamiento en MinIO; el respaldo queda registrado como `failed`.
- **`Ya existe una copia de seguridad en ejecución` (HTTP 409):** otro respaldo (automático o manual) tiene el `advisory lock`; esperar a que finalice.
- **`pg_restore --list devolvió un índice vacío`:** archivo corrupto o truncado; no usar para restauración.
- **`[BLOQUEADO] Se rechazó restaurar directamente sobre la base de producción`:** comportamiento esperado de seguridad; usar `--target-db nexora_restore_test` primero.
