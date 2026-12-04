import React, { useEffect, useState } from 'react';
import { Shield, Users, RefreshCw, Store, Database } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { UserProfile, UserRole } from '../types';
import { saveStoreSettings } from '../db/repository';
import { idbDelete, idbGetAll } from '../db/indexedDb';
import { createLocalEmployee, switchLocalUser } from '../services/authService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { pullCatalogFromSupabase } from '../sync/syncEngine';
import { formatDateTimeAR } from '../utils/format';

export const SettingsPage: React.FC = () => {
  const {
    settings,
    currentUser,
    permissions,
    auditLogs,
    syncQueue,
    lastSyncResult,
    refreshData,
    triggerSync,
    notify,
  } = useApp();

  const [storeName, setStoreName] = useState(settings?.store_name || 'MI ALMACÉN');
  const [address, setAddress] = useState(settings?.address || '');
  const [phone, setPhone] = useState(settings?.phone || '');
  const [ticketFooter, setTicketFooter] = useState(settings?.ticket_footer || '');
  const [ticketWidth, setTicketWidth] = useState<58 | 80>(settings?.ticket_width_mm || 80);
  const [allowNegStock, setAllowNegStock] = useState(settings?.allow_negative_stock || false);

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('cajero');

  useEffect(() => {
    idbGetAll<UserProfile>('users').then(setUsers);
  }, [currentUser]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    await saveStoreSettings(
      {
        ...settings,
        store_name: storeName.trim() || 'MI ALMACÉN',
        address: address.trim(),
        phone: phone.trim(),
        ticket_footer: ticketFooter.trim(),
        ticket_width_mm: ticketWidth,
        allow_negative_stock: allowNegStock,
      },
      currentUser?.full_name || 'Admin'
    );
    await refreshData();
    if (navigator.onLine) triggerSync();
    notify('Configuración del comercio guardada.', 'success');
  };

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim()) return;
    await createLocalEmployee(newUserName, newUserEmail || `${Date.now()}@local`, newUserRole);
    setNewUserName('');
    setNewUserEmail('');
    setUsers(await idbGetAll<UserProfile>('users'));
    notify('Usuario creado. Podés cambiar de operador en la lista.', 'success');
  };

  const handleSwitchUser = async (id: string) => {
    switchLocalUser(id);
    await refreshData();
    notify('Sesión cambiada.', 'info');
  };

  const handlePullCatalog = async () => {
    const count = await pullCatalogFromSupabase();
    await refreshData();
    notify(`Se actualizaron ${count} producto(s) desde Supabase.`, 'success');
  };

  const conflicts = syncQueue.filter((q) => q.status === 'conflict');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="grid-2">
        {/* Datos del comercio */}
        <form className="card" onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Store size={19} /> Datos del Comercio y Ticket
          </h3>
          <div>
            <label className="label">Nombre del almacén / kiosco</label>
            <input className="input" value={storeName} onChange={(e) => setStoreName(e.target.value)} required />
          </div>
          <div>
            <label className="label">Dirección</label>
            <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div>
            <label className="label">Teléfono / WhatsApp</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div>
            <label className="label">Ancho de impresora térmica</label>
            <select
              className="select"
              value={ticketWidth}
              onChange={(e) => setTicketWidth(Number(e.target.value) === 58 ? 58 : 80)}
            >
              <option value={80}>80 mm (Estándar)</option>
              <option value={58}>58 mm (Portátil)</option>
            </select>
          </div>
          <div>
            <label className="label">Pie del comprobante interno</label>
            <input className="input" value={ticketFooter} onChange={(e) => setTicketFooter(e.target.value)} />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
            <input
              type="checkbox"
              checked={allowNegStock}
              onChange={(e) => setAllowNegStock(e.target.checked)}
              disabled={!permissions.canManageSettings}
            />
            Permitir stock negativo globalmente (no recomendado)
          </label>
          <button type="submit" className="btn btn-primary" disabled={!permissions.canManageSettings}>
            Guardar Configuración
          </button>
        </form>

        {/* Estado de Supabase y Sincronización */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Database size={19} /> Sincronización y Supabase
          </h3>
          <div>
            Estado de conexión a Supabase:{' '}
            <span className={`badge ${isSupabaseConfigured ? 'badge-success' : 'badge-warning'}`}>
              {isSupabaseConfigured ? 'Configurado' : 'Modo Local (sin .env de Supabase)'}
            </span>
          </div>
          <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
            Operaciones en cola local (IndexedDB): <strong>{syncQueue.length}</strong>
          </div>
          {lastSyncResult && (
            <div style={{ fontSize: '0.85rem', padding: 10, background: 'var(--surface-alt)', borderRadius: 8 }}>
              {lastSyncResult.message}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-accent" onClick={triggerSync}>
              <RefreshCw size={16} /> Sincronizar Cola
            </button>
            <button className="btn btn-outline" onClick={handlePullCatalog} disabled={!isSupabaseConfigured}>
              Descargar Catálogo desde Servidor
            </button>
          </div>

          {conflicts.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <strong style={{ color: 'var(--danger)' }}>Conflictos de stock detectados ({conflicts.length})</strong>
              {conflicts.map((c) => (
                <div key={c.id} style={{ fontSize: '0.82rem', padding: 8, background: '#fee2e2', borderRadius: 8, marginTop: 6 }}>
                  <div>{c.last_error}</div>
                  <button
                    className="btn btn-outline"
                    style={{ minHeight: 28, padding: '2px 8px', fontSize: '0.75rem', marginTop: 6 }}
                    onClick={async () => {
                      await idbDelete('sync_queue', c.id);
                      await refreshData();
                    }}
                  >
                    Marcar como revisado
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Usuarios y Permisos */}
      <div className="card">
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Users size={19} /> Usuarios y Roles (Admin y Futuros Empleados)
        </h3>
        <div className="grid-2">
          <div>
            <table>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Rol</th>
                  <th className="text-right">Operador activo</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td><strong>{u.full_name}</strong></td>
                    <td style={{ textTransform: 'capitalize' }}>{u.role}</td>
                    <td className="text-right">
                      {currentUser?.id === u.id ? (
                        <span className="badge badge-success">Activo</span>
                      ) : (
                        <button
                          className="btn btn-outline"
                          style={{ minHeight: 32, padding: '4px 10px', fontSize: '0.8rem' }}
                          onClick={() => handleSwitchUser(u.id)}
                        >
                          Usar cuenta
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {permissions.canManageSettings && (
            <form onSubmit={handleAddEmployee} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong>Agregar empleado</strong>
              <input
                className="input"
                placeholder="Nombre completo"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                required
              />
              <input
                className="input"
                placeholder="Email (opcional)"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
              />
              <select
                className="select"
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as UserRole)}
              >
                <option value="cajero">Cajero (Vende y abre/cierra caja)</option>
                <option value="repositor">Repositor (Controla stock)</option>
                <option value="admin">Administrador (Acceso total)</option>
              </select>
              <button type="submit" className="btn btn-primary">
                Crear Usuario
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Auditoría */}
      <div className="card">
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Shield size={19} /> Registro de Auditoría (Inmutable)
        </h3>
        <div className="table-wrap" style={{ maxHeight: 300, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Acción</th>
                <th>Usuario</th>
                <th>Detalle</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.slice(0, 50).map((log) => (
                <tr key={log.id}>
                  <td style={{ fontSize: '0.8rem' }}>{formatDateTimeAR(log.created_at)}</td>
                  <td><span className="badge badge-neutral">{log.action}</span></td>
                  <td>{log.user_name}</td>
                  <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    {JSON.stringify(log.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
