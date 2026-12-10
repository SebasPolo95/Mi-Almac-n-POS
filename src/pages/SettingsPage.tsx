import React, { useEffect, useState } from 'react';
import { Shield, Users, RefreshCw, Store, Database, LogIn, LogOut, Edit2, KeyRound } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { SafeUserProfile, UserRole } from '../types';
import { saveStoreSettings } from '../db/repository';
import { idbDelete, idbGetAll } from '../db/indexedDb';
import {
  createLocalEmployee,
  signInWithSupabase,
  signOutSupabase,
  switchLocalUser,
  updateLocalUser,
  verifyLocalUserPin,
} from '../services/authService';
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

  const [users, setUsers] = useState<SafeUserProfile[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('cajero');

  const [editingUser, setEditingUser] = useState<SafeUserProfile | null>(null);
  const [editingNewPin, setEditingNewPin] = useState('');
  const [clearEditingPin, setClearEditingPin] = useState(false);
  const [pinPromptUser, setPinPromptUser] = useState<SafeUserProfile | null>(null);
  const [pinInput, setPinInput] = useState('');

  const [supaEmail, setSupaEmail] = useState('');
  const [supaPassword, setSupaPassword] = useState('');

  useEffect(() => {
    if (settings) {
      setStoreName(settings.store_name);
      setAddress(settings.address);
      setPhone(settings.phone);
      setTicketFooter(settings.ticket_footer);
      setTicketWidth(settings.ticket_width_mm);
      setAllowNegStock(settings.allow_negative_stock);
    }
  }, [settings]);

  useEffect(() => {
    import('../services/authService').then(({ listSafeLocalUsers }) => listSafeLocalUsers().then(setUsers));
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
    await createLocalEmployee(
      newUserName,
      newUserEmail || `${Date.now()}@mialmacen.local`,
      newUserRole,
      newUserPin
    );
    setNewUserName('');
    setNewUserEmail('');
    setNewUserPin('');
    const { listSafeLocalUsers } = await import('../services/authService');
    setUsers(await listSafeLocalUsers());
    notify('Operador creado correctamente.', 'success');
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    try {
      await updateLocalUser(editingUser, {
        newPin: editingNewPin,
        clearPin: clearEditingPin,
      });
      setEditingUser(null);
      setEditingNewPin('');
      setClearEditingPin(false);
      const { listSafeLocalUsers } = await import('../services/authService');
      setUsers(await listSafeLocalUsers());
      await refreshData();
      notify('Datos del operador actualizados.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo actualizar el operador.', 'error');
    }
  };

  const handleRequestSwitchUser = async (target: SafeUserProfile) => {
    if (target.has_pin) {
      setPinPromptUser(target);
      setPinInput('');
      return;
    }
    switchLocalUser(target.id);
    await refreshData();
    notify(`Atendiendo ahora: ${target.full_name}`, 'info');
  };

  const handleConfirmPinSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinPromptUser) return;
    try {
      await verifyLocalUserPin(pinPromptUser.id, pinInput);
      switchLocalUser(pinPromptUser.id);
      setPinPromptUser(null);
      setPinInput('');
      await refreshData();
      notify(`Sesión iniciada: ${pinPromptUser.full_name}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN incorrecto.', 'error');
    }
  };

  const handlePullCatalog = async () => {
    const count = await pullCatalogFromSupabase();
    await refreshData();
    notify(`Se actualizaron ${count} producto(s) desde Supabase.`, 'success');
  };

  const handleSupabaseLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await signInWithSupabase(supaEmail, supaPassword);
      setSupaPassword('');
      await refreshData();
      notify('Sesión en la nube iniciada correctamente.', 'success');
      triggerSync();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al iniciar sesión.', 'error');
    }
  };

  const conflicts = syncQueue.filter((q) => q.status === 'conflict');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Login Interno y Datos Personales de Operadores */}
      <div className="card">
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Users size={19} /> Login Interno, Datos Personales y Operadores de Turno
        </h3>
        <p style={{ marginTop: 0, fontSize: '0.88rem', color: 'var(--text-muted)' }}>
          Editá el nombre o PIN del Administrador y agregá los cajeros o repositores que atienden en el negocio para cambiar de turno rápidamente.
        </p>

        <div className="grid-2">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Operador</th>
                  <th>Rol</th>
                  <th>PIN</th>
                  <th className="text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.full_name}</strong>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{u.email}</div>
                    </td>
                    <td style={{ textTransform: 'capitalize' }}>{u.role}</td>
                    <td>{u.has_pin ? '•••• (Protegido)' : 'Sin PIN'}</td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        {(permissions.canManageSettings || currentUser?.id === u.id) && (
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 32, padding: '4px 8px' }}
                            onClick={() => { setEditingUser({ ...u }); setEditingNewPin(''); setClearEditingPin(false); }}
                            title="Editar datos personales"
                          >
                            <Edit2 size={14} />
                          </button>
                        )}
                        {currentUser?.id === u.id ? (
                          <span className="badge badge-success">Atendiendo</span>
                        ) : (
                          <button
                            className="btn btn-primary"
                            style={{ minHeight: 32, padding: '4px 10px', fontSize: '0.8rem' }}
                            onClick={() => handleRequestSwitchUser(u)}
                          >
                            Ingresar
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {permissions.canManageSettings && (
            <form onSubmit={handleAddEmployee} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong>Agregar nuevo usuario / empleado</strong>
              <input
                className="input"
                placeholder="Nombre completo (ej: Lucía Gómez)"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                required
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 8 }}>
                <input
                  className="input"
                  placeholder="Email o usuario (opcional)"
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                />
                <input
                  className="input"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="PIN opcional"
                  value={newUserPin}
                  onChange={(e) => setNewUserPin(e.target.value)}
                />
              </div>
              <select
                className="select"
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as UserRole)}
              >
                <option value="cajero">Cajero (Vende y abre/cierra caja)</option>
                <option value="encargado">Encargado (Gestión operativa)</option>
                <option value="repositor">Repositor (Controla stock)</option>
                <option value="auditor">Auditor (Solo lectura y auditoría)</option>
                <option value="admin">Administrador (Acceso total)</option>
              </select>
              <button type="submit" className="btn btn-accent">
                Crear Operador
              </button>
            </form>
          )}
        </div>
      </div>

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
            <button className="btn btn-accent" onClick={() => triggerSync()}>
              <RefreshCw size={16} /> Sincronizar Cola
            </button>
            <button className="btn btn-outline" onClick={handlePullCatalog} disabled={!isSupabaseConfigured}>
              Descargar Catálogo desde Servidor
            </button>
          </div>

          {isSupabaseConfigured && (
            <form onSubmit={handleSupabaseLogin} style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>Acceso a cuenta en la nube (Supabase Auth)</strong>
              <input
                type="email"
                className="input"
                placeholder="Email de usuario en Supabase"
                value={supaEmail}
                onChange={(e) => setSupaEmail(e.target.value)}
                required
              />
              <input
                type="password"
                className="input"
                placeholder="Contraseña"
                value={supaPassword}
                onChange={(e) => setSupaPassword(e.target.value)}
                required
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                  <LogIn size={16} /> Iniciar sesión
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={async () => {
                    await signOutSupabase();
                    notify('Sesión en la nube cerrada.', 'info');
                  }}
                >
                  <LogOut size={16} /> Salir
                </button>
              </div>
            </form>
          )}

          {conflicts.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <strong style={{ color: 'var(--danger)' }}>Conflictos de stock detectados ({conflicts.length})</strong>
              {conflicts.map((c) => (
                <div key={c.id} className="alert alert-danger" style={{ fontSize: '0.82rem', padding: 8, marginTop: 6 }}>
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

      {/* Modal para editar datos personales de usuario / administrador */}
      {editingUser && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveUserEdit} style={{ maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Editar Datos del Operador</h3>
            <div>
              <label className="label">Nombre completo</label>
              <input
                className="input"
                required
                value={editingUser.full_name}
                onChange={(e) => setEditingUser({ ...editingUser, full_name: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Email / Usuario</label>
              <input
                className="input"
                value={editingUser.email}
                onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Nuevo PIN de acceso rápido (4 a 6 números)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                className="input"
                placeholder={editingUser.has_pin ? 'Dejar vacío para mantener el PIN actual' : 'Opcional: 4 a 6 dígitos'}
                value={editingNewPin}
                disabled={clearEditingPin}
                onChange={(e) => setEditingNewPin(e.target.value)}
              />
              {editingUser.has_pin && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: '0.8rem' }}>
                  <input
                    type="checkbox"
                    checked={clearEditingPin}
                    onChange={(e) => {
                      setClearEditingPin(e.target.checked);
                      if (e.target.checked) setEditingNewPin('');
                    }}
                  />
                  Quitar PIN actual
                </label>
              )}
            </div>
            {permissions.canManageSettings && (
              <div>
                <label className="label">Rol</label>
                <select
                  className="select"
                  value={editingUser.role}
                  onChange={(e) => setEditingUser({ ...editingUser, role: e.target.value as UserRole })}
                >
                  <option value="admin">Administrador</option>
                  <option value="encargado">Encargado</option>
                  <option value="cajero">Cajero</option>
                  <option value="repositor">Repositor</option>
                  <option value="auditor">Auditor</option>
                </select>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn btn-outline" onClick={() => setEditingUser(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-accent">
                Guardar Cambios
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de PIN para Login Interno */}
      {pinPromptUser && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleConfirmPinSwitch} style={{ maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <KeyRound size={18} /> Ingresar como {pinPromptUser.full_name}
            </h3>
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              className="input"
              placeholder="Ingresá tu PIN..."
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              autoFocus
              required
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-outline" onClick={() => setPinPromptUser(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary">
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
