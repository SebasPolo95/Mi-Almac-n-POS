# Procedimiento de Prueba Piloto en Comercios Reales — NEXORA POS

> **Estado actual:** Las pruebas físicas en comercios reales **todavía no se han ejecutado**. Todas las validaciones realizadas hasta la fecha corresponden a pruebas automatizadas unitarias, pruebas de integración en PostgreSQL 16 real (CI), compilación web/backend y compilación de APK Android.

---

## 1. Requisitos previos de instalación

1. **Servidor local o VPS del comercio:**
   - Docker Compose activo con PostgreSQL 16, Backend Express, MinIO (backups) y proxy HTTPS/TLS.
   - Variables de entorno configuradas (`JWT_SECRET` >= 32 caracteres, credenciales de base de datos y MinIO).
   - Backup automático programado y verificado mediante `docs/BACKUP_AND_RESTORE.md`.
2. **Terminales del comercio (una sola sucursal, múltiples cajas):**
   - Android (APK `ar.mialmacen.pos`) o navegador Web HTTPS (PWA instalada).
   - Configuración inicial completada: **Datos del comercio** (Nombre comercial, Teléfono, CUIT, ancho térmico `58mm` o `80mm`).
   - Impresora térmica (Bluetooth/USB) y lector de códigos de barras emparejados o conectados.

---

## 2. Escenarios de prueba piloto obligatorios

| # | Escenario | Qué verificar | Criterio de aceptación |
|---|-----------|---------------|----------------------|
| 1 | **Apertura y venta rápida con lector de barras** | Escaneo EAN/código, búsqueda manual, suma de ítems, cobro con los 6 medios de pago y vuelto. | Ticket impreso en 58mm/80mm con `COMPROBANTE INTERNO NO FISCAL`; stock descontado correctamente. |
| 2 | **Ticket digital (WhatsApp)** | Copiar comprobante desde `TicketModal`. | Incluye nombre comercial, teléfono, CUIT (si fue cargado), ítems, descuentos, total, pagos y leyenda no fiscal. |
| 3 | **Corte de Internet durante una venta** | Desactivar Wi-Fi/datos en la terminal, cobrar 3 ventas seguidas y cerrar/abrir la app. | Las ventas quedan guardadas en IndexedDB (`sync_queue`); al volver Internet se sincronizan **1 sola vez** sin duplicados. |
| 4 | **Operación multi-terminal simultánea** | Terminal A y Terminal B venden y editan catálogo/clientes/proveedores en paralelo. | WebSocket sincroniza cambios; si dos terminales editan el mismo registro con versión vieja, se registra conflicto `409` sin pérdida silenciosa. |
| 5 | **Devolución parcial, total y anulación** | Devolver 1 unidad de una venta previa y anular otra venta. | Stock reintegrado, caja ajustada sin dinero ficticio y registro histórico inmutable en auditoría. |
| 6 | **Compras a proveedores y cuentas corrientes** | Cargar compra con pago parcial, abonar saldo y cobrar deuda de cliente en cuenta corriente. | Costo promedio ponderado actualizado; saldos consistentes entre terminales; alertas de vencimiento visibles si aplica. |
| 7 | **Cierre de caja y reporte diario** | Arqueo con diferencia, cierre de sesión y exportación CSV. | Totales coinciden 1:1 con movimientos; no se permite doble cierre; CSV protegido contra inyección de fórmulas. |
| 8 | **Respaldo y restauración** | Ejecutar backup manual y validar integridad en entorno de prueba. | Archivo verificado con SHA-256 y `pg_restore`; restauración funcional sin afectar producción. |

---

## 3. Registro de incidencias durante el piloto

Cada incidencia detectada en el comercio debe registrarse con los siguientes campos:

- **Fecha y hora / Terminal (`device_id`):** obtenido desde *Estado de Sincronización*.
- **Severidad:**
  - **P0 (Crítica):** pérdida de datos, duplicación de venta/cobro o bloqueo total de caja.
  - **P1 (Alta):** fallo de sincronización que requiere intervención, error de stock o saldo.
  - **P2 (Media):** problema de impresión, usabilidad o alerta confusa sin pérdida de datos.
  - **P3 (Baja):** ajuste visual o mejora menor.
- **Pasos para reproducir y captura de pantalla.**
- **Diagnóstico técnico:** copiar JSON desde **Sincronización → Copiar diagnóstico** (no contiene credenciales ni secretos).

---

## 4. Criterios de aceptación para liberar versión comercial

1. **0 incidencias P0** (cero pérdida de ventas, devoluciones, pagos o movimientos de caja).
2. **0 duplicaciones** tras cortes de red y reinicios de la app en 7 días de operación piloto continua.
3. **100% de cierres de caja** conciliados entre efectivo esperado y comprobantes emitidos.
4. **Backups diarios** ejecutados y verificados correctamente durante todo el piloto.
5. **Tickets térmicos (58mm/80mm) y digitales** validados con el hardware real del comercio.

---

## 5. Protocolo rápido de recuperación ante problemas

- **Sin conexión a Internet:** continuar vendiendo normalmente en modo offline; no desinstalar la app ni borrar datos del navegador mientras existan ítems en `sync_queue`.
- **Error temporal de servidor (5xx / timeout):** esperar el reintento automático con backoff o presionar *Sincronizar ahora* en *Estado de Sincronización* una vez restablecido el servidor.
- **Conflicto `409` en maestro (producto, cliente o proveedor):** revisar el registro en *Estado de Sincronización*, actualizar el catálogo desde el servidor si corresponde y reconfirmar la edición vigente.
- **Fallo de base de datos o hardware del servidor:** restaurar el último backup verificado siguiendo `docs/BACKUP_AND_RESTORE.md`.
