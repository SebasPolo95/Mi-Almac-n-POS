import React from 'react';
import { RefreshCw, Wifi, WifiOff, AlertTriangle, CheckCircle2, Clock, Server, Download, Copy } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { idbDelete, idbPut } from '../db/indexedDb';
import { formatDateTimeAR, getDeviceId } from '../utils/format';
import { getBackendToken, isSelfHostedBackendConfigured } from '../services/posBackendClient';
import { isSupabaseConfigured } from '../services/supabaseClient';

export const SyncStatusPage: React.FC = () => {
  const {
    isOnline,
    isSyncing,
    realtimeConnected,
    syncMeta,
    lastSyncResult,
    syncQueue,
    triggerSync,
    refreshData,
    notify,
  } = useApp();

  const pendingItems = syncQueue.filter((q) => q.status === 'pending' || q.status === 'processing');
  const failedItems = syncQueue.filter((q) => (q.status as string) === 'failed' || (q.status as string) === 'error');
  const conflictItems = syncQueue.filter((q) => q.status === 'conflict');

  const deviceId = getDeviceId();
  const terminalDisabled = syncMeta.terminal_activa === 'false';

  const serverLabel = isSelfHostedBackendConfigured
    ? getBackendToken()
      ? 'Backend propio conectado'
      : 'Backend propio configurado (requiere iniciar sesión en Studio)'
    : isSupabaseConfigured
    ? 'Supabase configurado'
    : 'Modo solo local (sin servidor remoto)';

  const handleCopyDiagnostic = async () => {
    const diagnostic = {
      generated_at: new Date().toISOString(),
      device_id: deviceId,
      online: isOnline,
      realtime_connected: realtimeConnected,
      backend_mode: isSelfHostedBackendConfigured ? 'self_hosted' : isSupabaseConfigured ? 'supabase' : 'local_only',
      terminal_activa: syncMeta.terminal_activa || 'unknown',
      queue_pending: pendingItems.length,
      queue_failed: failedItems.length,
      queue_conflicts: conflictItems.length,
      last_sync_at: syncMeta.last_sync_at || null,
      last_catalog_sync_at: syncMeta.last_catalog_sync_at || null,
      last_sync_error: syncMeta.last_sync_error || null,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(diagnostic, null, 2));
      notify('Diagnóstico técnico copiado al portapapeles (sin credenciales).', 'success');
    } catch {
      notify('No se pudo copiar al portapapeles en este navegador.', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Server size={20} /> Estado de Sincronización Offline-First
          </h3>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {serverLabel} • Terminal: <code>{deviceId}</code>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-outline" onClick={handleCopyDiagnostic}>
            <Copy size={16} /> Copiar diagnóstico
          </button>
          <button
            className="btn btn-outline"
            disabled={!isOnline || isSyncing}
            onClick={() => triggerSync({ forceFullPull: true })}
          >
            <Download size={16} /> Descargar catálogo completo
          </button>
          <button
            className="btn btn-primary"
            disabled={!isOnline || isSyncing}
            onClick={() => triggerSync()}
          >
            <RefreshCw size={16} /> {isSyncing ? 'Sincronizando...' : 'Sincronizar ahora'}
          </button>
        </div>
      </div>

      {terminalDisabled && (
        <div className="alert alert-warning" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AlertTriangle size={18} />
          <div>
            <strong>Terminal deshabilitada en servidor:</strong> un administrador marcó esta caja como inactiva. Las operaciones ya guardadas en cola se sincronizan normalmente sin pérdida de datos.
          </div>
        </div>
      )}

      <div className="grid-kpis">
        <div className="card">
          <div className="kpi-label">Conexión</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontWeight: 700 }}>
            {isOnline ? <Wifi size={18} color="var(--accent)" /> : <WifiOff size={18} color="var(--danger)" />}
            {isOnline ? 'En línea' : 'Sin Internet (Offline)'}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Tiempo real (WS): {realtimeConnected ? 'Activo' : 'Inactivo (usa polling)'}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Última sincronización</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontWeight: 700 }}>
            <Clock size={18} />
            {syncMeta.last_sync_at ? formatDateTimeAR(syncMeta.last_sync_at) : 'Pendiente'}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Catálogo: {syncMeta.last_catalog_sync_at ? formatDateTimeAR(syncMeta.last_catalog_sync_at) : 'Sin descarga aún'}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Pendientes / Fallidas</div>
          <div className="kpi-value" style={{ color: failedItems.length > 0 ? 'var(--danger)' : 'var(--text)' }}>
            {pendingItems.length} / {failedItems.length}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            En cola para reintento automático
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Conflictos de stock/versión</div>
          <div className="kpi-value" style={{ color: conflictItems.length > 0 ? 'var(--warning)' : 'var(--accent)' }}>
            {conflictItems.length}
          </div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            Ventas conservadas para revisión
          </div>
        </div>
      </div>

      {(lastSyncResult?.message || syncMeta.last_sync_error) && (
        <div className="card" style={{ fontSize: '0.88rem' }}>
          {lastSyncResult?.message && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <CheckCircle2 size={16} color="var(--accent)" />
              <strong>Último resultado:</strong> {lastSyncResult.message}
              {lastSyncResult.recovered > 0 && ` (Recuperadas: ${lastSyncResult.recovered})`}
            </div>
          )}
          {syncMeta.last_sync_error && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--danger)', marginTop: 6 }}>
              <AlertTriangle size={16} />
              <strong>Último error:</strong> {syncMeta.last_sync_error}
            </div>
          )}
        </div>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Cola de Operaciones Pendientes, Fallidas y Conflictos</h3>
        {syncQueue.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            No hay operaciones pendientes ni errores en la cola local.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Estado</th>
                  <th>Reintentos</th>
                  <th>Detalle / Error</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {syncQueue.map((item) => (
                  <tr key={item.id}>
                    <td><strong>{item.entity_type}</strong></td>
                    <td>
                      <span
                        className={`badge ${
                          item.status === 'conflict'
                            ? 'badge-danger'
                            : item.status === 'failed'
                            ? 'badge-danger'
                            : 'badge-warning'
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                    <td>{item.attempts}</td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      <div>{item.last_error || 'En espera de conexión/envío'}</div>
                      {(item.error_kind || item.next_retry_at) && (
                        <div style={{ fontSize: '0.74rem', marginTop: 2 }}>
                          {item.error_kind ? `Tipo: ${item.error_kind}` : ''}
                          {item.error_kind && item.next_retry_at ? ' • ' : ''}
                          {item.next_retry_at ? `Próx. intento: ${formatDateTimeAR(item.next_retry_at)}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        {item.status === 'failed' && (
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 30, padding: '4px 8px', fontSize: '0.78rem' }}
                            onClick={async () => {
                              await idbPut('sync_queue', {
                                ...item,
                                status: 'pending',
                                next_retry_at: undefined,
                                error_kind: undefined,
                                http_status: undefined,
                                last_error: undefined,
                                updated_at: new Date().toISOString(),
                              });
                              await triggerSync();
                            }}
                          >
                            Reintentar
                          </button>
                        )}
                        {item.status === 'conflict' && (
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 30, padding: '4px 8px', fontSize: '0.78rem' }}
                            onClick={async () => {
                              await idbDelete('sync_queue', item.id);
                              await refreshData();
                              notify('Conflicto marcado como revisado.', 'info');
                            }}
                          >
                            Marcar revisado
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
