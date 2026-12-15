import { LicenseStatusCard } from '../components/LicenseStatusCard';
import React, { useEffect, useRef, useState } from 'react';
import { Shield, Users, RefreshCw, Store, Database, LogIn, LogOut, Edit2, KeyRound } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { SafeUserProfile, UserRole } from '../types';
import { saveStoreSettings } from '../db/repository';
import { idbDelete, idbGetAll } from '../db/indexedDb';
import {
  createLocalEmployee,
  setupInitialAdminPin,
  signInWithSupabase,
  signOutSupabase,
  switchLocalUser,
  updateLocalUser,
  validateLocalPinFormat,
} from '../services/authService';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { pullCatalogFromSupabase } from '../sync/syncEngine';
import { formatDateTimeAR } from '../utils/format';
import {
  buildTicketHeaderData,
  formatCuitInput,
  StoreSettingsValidationErrors,
  validateStoreSettingsInput,
} from '../utils/storeSettings';

async function compressAvatarFile(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result || '')); fr.onerror = () => rej(new Error('err')); fr.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = () => rej(new Error('err')); el.src = dataUrl; });
  const size = 160, c = document.createElement('canvas'); c.width = size; c.height = size;
  const ctx = c.getContext('2d'); if (!ctx) return dataUrl;
  const m = Math.min(img.width, img.height);
  ctx.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, size, size);
  return c.toDataURL('image/jpeg', 0.82);
}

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

  const [storeName, setStoreName] = useState(settings?.store_name || 'GAEVO POS');
  const [address, setAddress] = useState(settings?.address || '');
  const [phone, setPhone] = useState(settings?.phone || '');
  const [cuitInternal, setCuitInternal] = useState(settings?.cuit_internal || '');
  const [ticketFooter, setTicketFooter] = useState(settings?.ticket_footer || '');
  const [ticketWidth, setTicketWidth] = useState<58 | 80>(settings?.ticket_width_mm || 80);
  const [allowNegStock, setAllowNegStock] = useState(settings?.allow_negative_stock || false);
  const [storeErrors, setStoreErrors] = useState<StoreSettingsValidationErrors>({});
  const [storeSavedNotice, setStoreSavedNotice] = useState(false);
  const isStoreDirtyRef = useRef(false);
  const lastSettingsUpdatedAtRef = useRef<string | null>(null);

  const [users, setUsers] = useState<SafeUserProfile[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('cajero');

  const [initialAdminPin, setInitialAdminPin] = useState('');
  const [editingUser, setEditingUser] = useState<SafeUserProfile | null>(null);
  const [editingCurrentPin, setEditingCurrentPin] = useState('');
  const [editingNewPin, setEditingNewPin] = useState('');
  const [clearEditingPin, setClearEditingPin] = useState(false);
  const [pinPromptUser, setPinPromptUser] = useState<SafeUserProfile | null>(null);
  const [pinInput, setPinInput] = useState('');

  const [supaEmail, setSupaEmail] = useState('');
  const [supaPassword, setSupaPassword] = useState('');

  useEffect(() => {
    if (!settings) return;
    if (isStoreDirtyRef.current) return;
    if (lastSettingsUpdatedAtRef.current === settings.updated_at) return;
    lastSettingsUpdatedAtRef.current = settings.updated_at;
    setStoreName(settings.store_name);
    setAddress(settings.address);
    setPhone(settings.phone);
    setCuitInternal(settings.cuit_internal || '');
    setTicketFooter(settings.ticket_footer);
    setTicketWidth(settings.ticket_width_mm);
    setAllowNegStock(settings.allow_negative_stock);
  }, [settings]);

  useEffect(() => {
    import('../services/authService').then(({ listSafeLocalUsers }) => listSafeLocalUsers().then(setUsers));
  }, [currentUser]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;

    const validation = validateStoreSettingsInput({
      store_name: storeName,
      phone,
      cuit_internal: cuitInternal,
    });
    if (!validation.valid) {
      setStoreErrors(validation.errors);
      setStoreSavedNotice(false);
      notify(
        validation.errors.store_name ||
          validation.errors.cuit_internal ||
          'Revisá los datos del comercio antes de guardar.',
        'error'
      );
      return;
    }

    setStoreErrors({});
    try {
      await saveStoreSettings(
        {
          ...settings,
          store_name: validation.normalized.store_name,
          address: address.trim(),
          phone: validation.normalized.phone,
          cuit_internal: validation.normalized.cuit_internal,
          ticket_footer: ticketFooter.trim(),
          ticket_width_mm: ticketWidth,
          allow_negative_stock: allowNegStock,
        },
        currentUser?.full_name || 'Admin'
      );
      isStoreDirtyRef.current = false;
      lastSettingsUpdatedAtRef.current = null;
      await refreshData();
      if (navigator.onLine) triggerSync();
      setStoreSavedNotice(true);
      notify('Datos del comercio guardados correctamente.', 'success');
    } catch (err) {
      setStoreSavedNotice(false);
      notify(err instanceof Error ? err.message : 'No se pudieron guardar los datos del comercio.', 'error');
    }
  };

  const handleSetupInitialAdminPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    const pinCheck = validateLocalPinFormat(initialAdminPin);
    if (!pinCheck.valid) {
      notify(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.', 'error');
      return;
    }
    try {
      await setupInitialAdminPin(currentUser.id, pinCheck.clean, currentUser);
      setInitialAdminPin('');
      const { listSafeLocalUsers } = await import('../services/authService');
      setUsers(await listSafeLocalUsers());
      await refreshData();
      notify('PIN inicial del Administrador configurado correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo configurar el PIN inicial.', 'error');
    }
  };

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim()) return;
    if (newUserPin.trim().length > 0) {
      const pinCheck = validateLocalPinFormat(newUserPin);
      if (!pinCheck.valid) {
        notify(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.', 'error');
        return;
      }
    }
    try {
      await createLocalEmployee(
        newUserName,
        newUserEmail || `${Date.now()}@mialmacen.local`,
        newUserRole,
        newUserPin,
        currentUser || undefined
      );
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPin('');
      const { listSafeLocalUsers } = await import('../services/authService');
      setUsers(await listSafeLocalUsers());
      await refreshData();
      notify('Operador creado correctamente.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo crear el operador.', 'error');
    }
  };

  const handleSaveUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    if (editingNewPin.trim().length > 0 && !clearEditingPin) {
      const pinCheck = validateLocalPinFormat(editingNewPin);
      if (!pinCheck.valid) {
        notify(pinCheck.error || 'El PIN debe contener entre 4 y 6 dígitos numéricos.', 'error');
        return;
      }
    }
    try {
      await updateLocalUser(editingUser, {
        newPin: editingNewPin,
        clearPin: clearEditingPin,
        currentPin: editingCurrentPin,
        actor: currentUser || undefined,
      });
      setEditingUser(null);
      setEditingCurrentPin('');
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

  const handleUnlockUser = async (target: SafeUserProfile) => {
    try {
      await updateLocalUser(target, {
        unlockPin: true,
        actor: currentUser || undefined,
      });
      const { listSafeLocalUsers } = await import('../services/authService');
      setUsers(await listSafeLocalUsers());
      await refreshData();
      notify(`Cuenta de ${target.full_name} desbloqueada.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo desbloquear el operador.', 'error');
    }
  };

  const handleRequestSwitchUser = async (target: SafeUserProfile) => {
    if (target.has_pin) {
      setPinPromptUser(target);
      setPinInput('');
      return;
    }
    if ((target.role === 'admin' || target.role === 'encargado') && currentUser?.role !== 'admin') {
      notify('No podés ingresar a una cuenta administrativa sin PIN configurado.', 'error');
      return;
    }
    try {
      await switchLocalUser(target.id, { actor: currentUser || undefined });
      await refreshData();
      notify(`Atendiendo ahora: ${target.full_name}`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo cambiar de operador.', 'error');
    }
  };

  const handleConfirmPinSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinPromptUser) return;
    try {
      await switchLocalUser(pinPromptUser.id, { pin: pinInput, actor: currentUser || undefined });
      setPinPromptUser(null);
      setPinInput('');
      await refreshData();
      notify(`Sesión iniciada: ${pinPromptUser.full_name}`, 'success');
    } catch (err) {
      const { listSafeLocalUsers } = await import('../services/authService');
      setUsers(await listSafeLocalUsers());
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
      <LicenseStatusCard />
      {/* Login Interno y Datos Personales de Operadores */}
      <div className="card">
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Users size={19} /> Login Interno, Datos Personales y Operadores de Turno
        </h3>
        <p style={{ marginTop: 0, fontSize: '0.88rem', color: 'var(--text-muted)' }}>
          Editá el nombre o PIN del Administrador y agregá los cajeros o repositores que atienden en el negocio para cambiar de turno rápidamente.
        </p>

        {currentUser?.role === 'admin' && !currentUser.has_pin && (
          <form
            onSubmit={handleSetupInitialAdminPin}
            className="alert alert-warning"
            style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}
          >
            <div style={{ fontSize: '0.86rem' }}>
              <strong>Protección inicial recomendada:</strong> El Administrador Principal todavía no tiene PIN configurado. Definí un PIN de 4 a 6 dígitos para proteger el acceso administrativo.
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                pattern="\d{4,6}"
                maxLength={6}
                placeholder="PIN (4 a 6 dígitos)"
                value={initialAdminPin}
                onChange={(e) => setInitialAdminPin(e.target.value)}
                required
                style={{ width: 170 }}
              />
              <button type="submit" className="btn btn-primary" style={{ minHeight: 36 }}>
                Configurar PIN inicial
              </button>
            </div>
          </form>
        )}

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
                {users.map((u) => {
                  const isLocked = Boolean(u.pin_locked_until && new Date(u.pin_locked_until).getTime() > Date.now());
                  return (
                  <tr key={u.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{u.avatar_url ? <img src={u.avatar_url} alt={u.full_name} style={{ width: 32, height: 32, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} /> : <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(56,189,248,0.16)', color: '#38bdf8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '0.8rem', flexShrink: 0 }}>{u.full_name.slice(0, 2).toUpperCase()}</div>}<strong>{u.full_name}</strong></div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{u.email}</div>
                      {!u.active && <span className="badge badge-danger" style={{ marginTop: 4 }}>Inactivo</span>}
                    </td>
                    <td style={{ textTransform: 'capitalize' }}>{u.role}</td>
                    <td>
                      {u.has_pin ? '•••• (Protegido)' : 'Sin PIN'}
                      {isLocked && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: 2 }}>
                          Bloqueado temporalmente
                        </div>
                      )}
                    </td>
                    <td className="text-right">
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        {isLocked && permissions.canManageSettings && (
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 32, padding: '4px 8px', fontSize: '0.75rem' }}
                            onClick={() => handleUnlockUser(u)}
                          >
                            Desbloquear
                          </button>
                        )}
                        {(permissions.canManageSettings || currentUser?.id === u.id) && (
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 32, padding: '4px 8px' }}
                            onClick={() => {
                              setEditingUser({ ...u });
                              setEditingCurrentPin('');
                              setEditingNewPin('');
                              setClearEditingPin(false);
                            }}
                            title="Editar datos personales"
                          >
                            <Edit2 size={14} />
                          </button>
                        )}
                        {currentUser?.id === u.id ? (
                          <span className="badge badge-success">Atendiendo</span>
                        ) : u.active ? (
                          <button
                            className="btn btn-primary"
                            style={{ minHeight: 32, padding: '4px 10px', fontSize: '0.8rem' }}
                            onClick={() => handleRequestSwitchUser(u)}
                          >
                            Ingresar
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  );
                })}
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
        <form className="card" onSubmit={handleSaveSettings} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Store size={19} /> Datos del comercio
          </h3>
          <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            Personalizá el encabezado de los tickets impresos y digitales de tu negocio. Los cambios se sincronizan con las demás terminales del comercio.
          </p>
          <div>
            <label className="label">Nombre comercial *</label>
            <input
              className="input"
              placeholder="Ej: Almacén Don Julio"
              value={storeName}
              onChange={(e) => {
                isStoreDirtyRef.current = true;
                setStoreName(e.target.value);
                setStoreSavedNotice(false);
                if (storeErrors.store_name) {
                  setStoreErrors((prev) => ({ ...prev, store_name: undefined }));
                }
              }}
              disabled={!permissions.canManageSettings}
              required
            />
            {storeErrors.store_name && (
              <div style={{ color: 'var(--danger)', fontSize: '0.8rem', marginTop: 4 }}>
                {storeErrors.store_name}
              </div>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div>
              <label className="label">Teléfono (opcional)</label>
              <input
                className="input"
                placeholder="Ej: 351-555-1234"
                value={phone}
                onChange={(e) => {
                  isStoreDirtyRef.current = true;
                setPhone(e.target.value);
                  setStoreSavedNotice(false);
                }}
                disabled={!permissions.canManageSettings}
              />
            </div>
            <div>
              <label className="label">CUIT (opcional)</label>
              <input
                className="input"
                placeholder="XX-XXXXXXXX-X"
                maxLength={13}
                value={cuitInternal}
                onChange={(e) => {
                  isStoreDirtyRef.current = true;
                setCuitInternal(formatCuitInput(e.target.value));
                  setStoreSavedNotice(false);
                  if (storeErrors.cuit_internal) {
                    setStoreErrors((prev) => ({ ...prev, cuit_internal: undefined }));
                  }
                }}
                disabled={!permissions.canManageSettings}
              />
              {storeErrors.cuit_internal && (
                <div style={{ color: 'var(--danger)', fontSize: '0.8rem', marginTop: 4 }}>
                  {storeErrors.cuit_internal}
                </div>
              )}
            </div>
          </div>
          <div>
            <label className="label">Dirección (opcional)</label>
            <input
              className="input"
              placeholder="Ej: Av. San Martín 450"
              value={address}
              onChange={(e) => {
                isStoreDirtyRef.current = true;
                setAddress(e.target.value);
                setStoreSavedNotice(false);
              }}
              disabled={!permissions.canManageSettings}
            />
          </div>
          <div>
            <label className="label">Ancho de impresora térmica</label>
            <select
              className="select"
              value={ticketWidth}
              onChange={(e) => {
                isStoreDirtyRef.current = true;
                setTicketWidth(Number(e.target.value) === 58 ? 58 : 80);
                setStoreSavedNotice(false);
              }}
              disabled={!permissions.canManageSettings}
            >
              <option value={80}>80 mm (Estándar)</option>
              <option value={58}>58 mm (Portátil)</option>
            </select>
          </div>
          <div>
            <label className="label">Pie del comprobante interno</label>
            <input
              className="input"
              value={ticketFooter}
              onChange={(e) => {
                isStoreDirtyRef.current = true;
                setTicketFooter(e.target.value);
                setStoreSavedNotice(false);
              }}
              disabled={!permissions.canManageSettings}
            />
          </div>

          {/* Vista previa del encabezado del ticket */}
          {(() => {
            const preview = buildTicketHeaderData({
              store_name: storeName,
              address,
              phone,
              cuit_internal: cuitInternal,
            });
            return (
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 10,
                }}
              >
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 6 }}>
                  Vista previa del encabezado del ticket ({ticketWidth} mm)
                </div>
                <div
                  style={{
                    maxWidth: ticketWidth === 58 ? '58mm' : '80mm',
                    margin: '0 auto',
                    background: '#ffffff',
                    border: '1px dashed #94a3b8',
                    borderRadius: 6,
                    padding: '10px 12px',
                    textAlign: 'center',
                    fontFamily: "'Courier New', Courier, monospace",
                    fontSize: '0.8rem',
                    color: '#0f172a',
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: '0.96rem' }}>{preview.storeName}</div>
                  {preview.address && <div>{preview.address}</div>}
                  {preview.phone && <div>Tel: {preview.phone}</div>}
                  {preview.cuit && <div>CUIT: {preview.cuit}</div>}
                  <div style={{ marginTop: 4, fontSize: '0.72rem', fontWeight: 700 }}>
                    {preview.legend}
                  </div>
                </div>
              </div>
            );
          })()}

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
            <input
              type="checkbox"
              checked={allowNegStock}
              onChange={(e) => {
                isStoreDirtyRef.current = true;
                setAllowNegStock(e.target.checked);
                setStoreSavedNotice(false);
              }}
              disabled={!permissions.canManageSettings}
            />
            Permitir stock negativo globalmente (no recomendado)
          </label>
          {storeSavedNotice && (
            <div className="alert alert-success" style={{ fontSize: '0.84rem', padding: '8px 12px' }}>
              Datos del comercio guardados correctamente.
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={!permissions.canManageSettings}>
            Guardar Datos del Comercio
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
      {permissions.canViewReports && (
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

      )}

      {/* Modal para editar datos personales de usuario / administrador */}
      {editingUser && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveUserEdit} style={{ maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Editar Datos del Operador</h3>
            <div><label className="label">Foto de perfil (opcional)</label><div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>{editingUser.avatar_url ? <img src={editingUser.avatar_url} alt="Avatar" style={{ width: 52, height: 52, borderRadius: '50%', objectFit: 'cover' }} /> : <div style={{ width: 52, height: 52, borderRadius: '50%', background: 'rgba(56,189,248,0.14)', color: '#38bdf8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>{(editingUser.full_name || 'OP').slice(0, 2).toUpperCase()}</div>}<input type="file" accept="image/*" className="input" style={{ flex: 1, minWidth: 160 }} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { const url = await compressAvatarFile(f); setEditingUser({ ...editingUser, avatar_url: url }); } catch {} }} />{editingUser.avatar_url && <button type="button" className="btn btn-secondary" onClick={() => setEditingUser({ ...editingUser, avatar_url: undefined })}>Quitar</button>}</div></div>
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
            {editingUser.id === currentUser?.id && editingUser.has_pin && (editingNewPin.trim().length > 0 || clearEditingPin) && (
              <div>
                <label className="label">PIN actual (requerido para cambiar o quitar tu PIN)</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  className="input"
                  placeholder="Ingresá tu PIN actual"
                  value={editingCurrentPin}
                  onChange={(e) => setEditingCurrentPin(e.target.value)}
                  required
                />
              </div>
            )}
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
              {editingUser.has_pin && editingUser.role !== 'admin' && editingUser.role !== 'encargado' && (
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
              <>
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
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem' }}>
                  <input
                    type="checkbox"
                    checked={editingUser.active}
                    onChange={(e) => setEditingUser({ ...editingUser, active: e.target.checked })}
                  />
                  Operador activo
                </label>
              </>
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
