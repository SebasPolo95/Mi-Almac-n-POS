import React, { useEffect, useState } from 'react';
import {
  Server,
  ShieldCheck,
  Activity,
  HardDriveDownload,
  KeyRound,
  UserPlus,
  Users,
  MonitorSmartphone,
  Store,
  RefreshCw,
  Edit2,
  Unlock,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  BackendCajaRecord,
  BackendUserRecord,
  backendChangeOwnPassword,
  backendChangeOwnPin,
  backendCreateUser,
  backendGetBackupDownloadUrl,
  backendGetHealth,
  backendGetStoreSettings,
  backendListBackups,
  backendListCajas,
  backendListUsers,
  backendLogin,
  backendLogout,
  backendPinLogin,
  backendSendCajaHeartbeat,
  backendSetupInitialAdmin,
  backendSimulateRls,
  backendSyncStoreSettings,
  backendUpdateCaja,
  backendUpdateUser,
  getBackendToken,
  isSelfHostedBackendConfigured,
} from '../services/posBackendClient';
import { saveStoreSettings } from '../db/repository';
import { formatDateTimeAR, getDeviceId } from '../utils/format';

export const StudioAdminPage: React.FC = () => {
  const { notify, permissions, settings, currentUser, refreshData } = useApp();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [tokenActive, setTokenActive] = useState(Boolean(getBackendToken()));

  const [showInitialSetup, setShowInitialSetup] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupPin, setSetupPin] = useState('');

  // Autogestión de PIN / contraseña propia
  const [ownCurrentPin, setOwnCurrentPin] = useState('');
  const [ownCurrentPassForPin, setOwnCurrentPassForPin] = useState('');
  const [ownNewPin, setOwnNewPin] = useState('');
  const [ownCurrentPass, setOwnCurrentPass] = useState('');
  const [ownNewPass, setOwnNewPass] = useState('');

  // Administración centralizada de usuarios
  const [backendUsers, setBackendUsers] = useState<BackendUserRecord[]>([]);
  const [newUsrName, setNewUsrName] = useState('');
  const [newUsrEmail, setNewUsrEmail] = useState('');
  const [newUsrPass, setNewUsrPass] = useState('');
  const [newUsrPin, setNewUsrPin] = useState('');
  const [newUsrRole, setNewUsrRole] = useState<BackendUserRecord['rol']>('cajero');

  const [editingUsr, setEditingUsr] = useState<BackendUserRecord | null>(null);
  const [editUsrPass, setEditUsrPass] = useState('');
  const [editUsrPin, setEditUsrPin] = useState('');
  const [editUsrClearPin, setEditUsrClearPin] = useState(false);

  // Administración centralizada de terminales / cajas
  const [cajas, setCajas] = useState<BackendCajaRecord[]>([]);
  const [editingCaja, setEditingCaja] = useState<BackendCajaRecord | null>(null);

  // Configuración centralizada del comercio
  const [remoteConfigVersion, setRemoteConfigVersion] = useState<number>(0);
  const [remoteConfigUpdatedAt, setRemoteConfigUpdatedAt] = useState<string | null>(null);

  const [simRole, setSimRole] = useState('cajero');
  const [simAction, setSimAction] = useState('read_products');
  const [simResult, setSimResult] = useState<string>('');

  const [health, setHealth] = useState<Awaited<ReturnType<typeof backendGetHealth>> | null>(null);
  const [backups, setBackups] = useState<{ name: string; size_bytes: number; created_at: string }[]>([]);

  const loadCentralAdminData = async () => {
    if (!isSelfHostedBackendConfigured || !getBackendToken() || !navigator.onLine) return;
    try {
      const tasks: Promise<unknown>[] = [
        backendGetStoreSettings().then((cfg) => {
          setRemoteConfigVersion(cfg.version || 0);
          setRemoteConfigUpdatedAt(cfg.actualizado_en || null);
        }),
      ];
      if (permissions.canManageSettings) {
        tasks.push(backendListUsers().then(setBackendUsers));
        tasks.push(backendListCajas().then(setCajas));
      }
      await Promise.allSettled(tasks);
    } catch {
      // No interrumpir si el servidor no responde
    }
  };

  useEffect(() => {
    if (tokenActive) {
      loadCentralAdminData();
    }
  }, [tokenActive, permissions.canManageSettings]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const user = await backendLogin(email, password);
      setPassword('');
      setTokenActive(true);
      notify(`Conectado al backend como ${user.nombre_completo} (${user.rol})`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error de autenticación', 'error');
    }
  };

  const handleInitialSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const user = await backendSetupInitialAdmin({
        nombre_completo: setupName,
        email: setupEmail,
        password: setupPassword,
        pin: setupPin || undefined,
      });
      setSetupPassword('');
      setSetupPin('');
      setShowInitialSetup(false);
      setTokenActive(true);
      notify(`Administrador inicial configurado: ${user.nombre_completo}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo completar la configuración inicial', 'error');
    }
  };

  const handlePinLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      notify('Ingresá el email del operador para autenticar con PIN.', 'error');
      return;
    }
    try {
      const user = await backendPinLogin(pin, cleanEmail);
      setPin('');
      setTokenActive(true);
      notify(`Cambio rápido de cajero: ${user.nombre_completo} (${user.rol})`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN incorrecto', 'error');
    }
  };

  const handleChangeOwnPin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await backendChangeOwnPin({
        current_pin: ownCurrentPin.trim() || undefined,
        current_password: ownCurrentPassForPin || undefined,
        new_pin: ownNewPin.trim(),
      });
      setOwnCurrentPin('');
      setOwnCurrentPassForPin('');
      setOwnNewPin('');
      notify('Tu PIN en el servidor fue actualizado de forma segura.', 'success');
      await loadCentralAdminData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo actualizar tu PIN', 'error');
    }
  };

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await backendChangeOwnPassword({
        current_password: ownCurrentPass,
        new_password: ownNewPass,
      });
      setOwnCurrentPass('');
      setOwnNewPass('');
      notify('Tu contraseña se actualizó y se renovó tu sesión.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo actualizar la contraseña', 'error');
    }
  };

  const handleCreateBackendUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = await backendCreateUser({
        nombre_completo: newUsrName.trim(),
        email: newUsrEmail.trim(),
        password: newUsrPass,
        pin: newUsrPin.trim() || undefined,
        rol: newUsrRole,
      });
      setNewUsrName('');
      setNewUsrEmail('');
      setNewUsrPass('');
      setNewUsrPin('');
      setBackendUsers((prev) => [...prev, created]);
      notify(`Usuario centralizado creado: ${created.nombre_completo}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo crear el usuario', 'error');
    }
  };

  const handleSaveBackendUserEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUsr) return;
    try {
      const updated = await backendUpdateUser(editingUsr.id, {
        nombre_completo: editingUsr.nombre_completo.trim(),
        email: editingUsr.email.trim(),
        rol: editingUsr.rol,
        activo: editingUsr.activo,
        ...(editUsrPass.trim() ? { password: editUsrPass } : {}),
        ...(editUsrClearPin ? { clear_pin: true } : editUsrPin.trim() ? { pin: editUsrPin.trim() } : {}),
      });
      setBackendUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setEditingUsr(null);
      setEditUsrPass('');
      setEditUsrPin('');
      setEditUsrClearPin(false);
      notify(`Usuario actualizado: ${updated.nombre_completo}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo actualizar el usuario', 'error');
    }
  };

  const handleUnlockUserPin = async (u: BackendUserRecord) => {
    try {
      const updated = await backendUpdateUser(u.id, { unlock_pin: true });
      setBackendUsers((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      notify(`PIN desbloqueado para ${updated.nombre_completo}`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo desbloquear el PIN', 'error');
    }
  };

  const handleSaveCajaEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCaja) return;
    try {
      const updated = await backendUpdateCaja(editingCaja.id, {
        nombre: editingCaja.nombre.trim(),
        activa: editingCaja.activa,
        notas: editingCaja.notas.trim(),
      });
      setCajas((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setEditingCaja(null);
      notify(`Terminal "${updated.nombre}" actualizada.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo actualizar la terminal', 'error');
    }
  };

  const handleToggleCajaActive = async (caja: BackendCajaRecord) => {
    try {
      const updated = await backendUpdateCaja(caja.id, { activa: !caja.activa });
      setCajas((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      notify(
        updated.activa
          ? `Terminal "${updated.nombre}" habilitada.`
          : `Terminal "${updated.nombre}" deshabilitada (las ventas offline en cola se preservan).`,
        'info'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo cambiar estado de la terminal', 'error');
    }
  };

  const handleRegisterCurrentDevice = async () => {
    try {
      const { caja } = await backendSendCajaHeartbeat({ device_id: getDeviceId() });
      setCajas((prev) => {
        const idx = prev.findIndex((c) => c.id === caja.id);
        if (idx >= 0) return prev.map((c) => (c.id === caja.id ? caja : c));
        return [caja, ...prev];
      });
      notify(`Esta terminal (${caja.device_id}) quedó registrada en el servidor.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error registrando terminal actual', 'error');
    }
  };

  const handlePullRemoteConfig = async () => {
    try {
      const cfg = await backendGetStoreSettings();
      if (!cfg?.datos || !cfg.datos.store_name) {
        notify('Aún no hay configuración guardada en el servidor.', 'info');
        return;
      }
      await saveStoreSettings(
        {
          id: 'default',
          store_name: String(cfg.datos.store_name || settings?.store_name || 'NEXORA POS'),
          address: String(cfg.datos.address ?? ''),
          phone: String(cfg.datos.phone ?? ''),
          cuit_internal: String(cfg.datos.cuit_internal ?? ''),
          ticket_footer: String(
            cfg.datos.ticket_footer ?? 'Comprobante interno no válido como factura fiscal. ¡Gracias por su compra!'
          ),
          allow_negative_stock: Boolean(cfg.datos.allow_negative_stock),
          ticket_width_mm: Number(cfg.datos.ticket_width_mm) === 58 ? 58 : 80,
          version: typeof cfg.version === 'number' ? cfg.version : undefined,
          updated_at: cfg.actualizado_en || new Date().toISOString(),
        },
        currentUser?.full_name || 'Admin'
      );
      setRemoteConfigVersion(cfg.version || 0);
      setRemoteConfigUpdatedAt(cfg.actualizado_en || null);
      await refreshData();
      notify('Configuración del comercio descargada desde el servidor.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al descargar configuración', 'error');
    }
  };

  const handlePushLocalConfig = async () => {
    if (!settings) return;
    try {
      const res = await backendSyncStoreSettings(settings);
      await loadCentralAdminData();
      notify(`Configuración publicada al servidor (${res.status}).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo publicar la configuración', 'error');
    }
  };

  const handleSimulate = async () => {
    try {
      const res = await backendSimulateRls(simRole, simAction);
      setSimResult(JSON.stringify(res, null, 2));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error al simular permiso', 'error');
    }
  };

  const handleLoadHealth = async () => {
    try {
      setHealth(await backendGetHealth());
      setBackups(await backendListBackups());
      await loadCentralAdminData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'No se pudo consultar salud/respaldos', 'error');
    }
  };

  const handleDownloadBackup = async (name: string) => {
    try {
      const { download_url } = await backendGetBackupDownloadUrl(name);
      window.open(download_url, '_blank');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Error generando URL firmada MinIO', 'error');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Server size={20} /> Studio Autoalojado (PostgreSQL + PgBouncer + MinIO)
          </h3>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: 4 }}>
            Estado de configuración (.env):{' '}
            <span className={`badge ${isSelfHostedBackendConfigured ? 'badge-success' : 'badge-warning'}`}>
              {isSelfHostedBackendConfigured ? 'Conectado a servidor propio' : 'Sin VITE_POS_BACKEND_URL en .env'}
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {!tokenActive && isSelfHostedBackendConfigured && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setShowInitialSetup((v) => !v)}
            >
              <UserPlus size={16} /> Configuración inicial
            </button>
          )}
          {tokenActive && (
            <button
              className="btn btn-outline"
              onClick={async () => {
                await backendLogout();
                setTokenActive(false);
                setBackendUsers([]);
                setCajas([]);
                notify('Sesión del backend cerrada y token revocado.', 'info');
              }}
            >
              Cerrar sesión Backend
            </button>
          )}
        </div>
      </div>

      {showInitialSetup && !tokenActive && (
        <form className="card" onSubmit={handleInitialSetup} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0 }}>Configuración Inicial Segura (Primer Administrador)</h3>
          <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            Disponible únicamente cuando el servidor aún no tiene usuarios registrados.
          </p>
          <div className="grid-2">
            <input className="input" required placeholder="Nombre completo" value={setupName} onChange={(e) => setSetupName(e.target.value)} />
            <input className="input" required type="email" placeholder="Email del administrador" value={setupEmail} onChange={(e) => setSetupEmail(e.target.value)} />
            <input className="input" required type="password" minLength={8} placeholder="Contraseña segura (mín. 8 caracteres)" value={setupPassword} onChange={(e) => setSetupPassword(e.target.value)} />
            <input className="input" type="password" inputMode="numeric" maxLength={6} placeholder="PIN rápido opcional (4-6 dígitos)" value={setupPin} onChange={(e) => setSetupPin(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-accent">Crear Administrador Inicial</button>
        </form>
      )}

      <div className="grid-2">
        {/* Login JWT + PIN numérico rápido */}
        <form className="card" onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={18} /> Autenticación JWT y PIN Rápido
          </h3>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email del usuario" required />
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Contraseña" required />
          <button type="submit" className="btn btn-primary" disabled={!isSelfHostedBackendConfigured}>
            Iniciar sesión con Email
          </button>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', gap: 8 }}>
            <input
              className="input"
              type="password"
              inputMode="numeric"
              maxLength={6}
              placeholder="PIN rápido"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-accent"
              disabled={!isSelfHostedBackendConfigured || !pin || !email.trim()}
              onClick={handlePinLogin}
            >
              Entrar por PIN
            </button>
          </div>
        </form>

        {/* Simulador Visual de Permisos RLS */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} /> Simulador Visual de Permisos (RLS)
          </h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <select className="select" value={simRole} onChange={(e) => setSimRole(e.target.value)}>
              <option value="cajero">Rol: Cajero</option>
              <option value="encargado">Rol: Encargado</option>
              <option value="repositor">Rol: Repositor</option>
              <option value="auditor">Rol: Auditor</option>
              <option value="admin">Rol: Admin</option>
            </select>
            <select className="select" value={simAction} onChange={(e) => setSimAction(e.target.value)}>
              <option value="read_products">Leer productos (¿ve costos?)</option>
              <option value="delete_sale">Anular/eliminar venta</option>
            </select>
          </div>
          <button className="btn btn-primary" disabled={!tokenActive} onClick={handleSimulate}>
            Probar Permiso
          </button>
          {simResult && (
            <pre style={{ background: '#0f172a', color: '#e2e8f0', padding: 10, borderRadius: 8, fontSize: '0.75rem', overflowX: 'auto', margin: 0 }}>
              {simResult}
            </pre>
          )}
        </div>
      </div>

      {/* Autogestión de PIN y Contraseña propia en el servidor */}
      {tokenActive && (
        <div className="grid-2">
          <form className="card" onSubmit={handleChangeOwnPin} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <KeyRound size={18} /> Cambiar mi PIN (Servidor)
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                maxLength={6}
                placeholder="PIN actual (si tenés)"
                value={ownCurrentPin}
                onChange={(e) => setOwnCurrentPin(e.target.value)}
              />
              <input
                className="input"
                type="password"
                placeholder="O contraseña actual"
                value={ownCurrentPassForPin}
                onChange={(e) => setOwnCurrentPassForPin(e.target.value)}
              />
            </div>
            <input
              className="input"
              type="password"
              inputMode="numeric"
              maxLength={6}
              required
              placeholder="Nuevo PIN (4 a 6 dígitos)"
              value={ownNewPin}
              onChange={(e) => setOwnNewPin(e.target.value)}
            />
            <button type="submit" className="btn btn-primary">Actualizar mi PIN</button>
          </form>

          <form className="card" onSubmit={handleChangeOwnPassword} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <KeyRound size={18} /> Cambiar mi Contraseña (Servidor)
            </h3>
            <input
              className="input"
              type="password"
              required
              placeholder="Contraseña actual"
              value={ownCurrentPass}
              onChange={(e) => setOwnCurrentPass(e.target.value)}
            />
            <input
              className="input"
              type="password"
              required
              minLength={8}
              placeholder="Nueva contraseña (mín. 8 caracteres)"
              value={ownNewPass}
              onChange={(e) => setOwnNewPass(e.target.value)}
            />
            <button type="submit" className="btn btn-outline">Actualizar mi Contraseña</button>
          </form>
        </div>
      )}

      {/* Administración Centralizada de Usuarios y PINs */}
      {tokenActive && permissions.canManageSettings && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Users size={18} /> Administración Centralizada de Usuarios y PINs
            </h3>
            <button className="btn btn-outline" onClick={loadCentralAdminData}>
              <RefreshCw size={15} /> Recargar Usuarios
            </button>
          </div>

          <div className="grid-2">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Usuario</th>
                    <th>Rol</th>
                    <th>PIN / Estado</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {backendUsers.map((u) => {
                    const isLocked = Boolean(u.pin_locked_until && new Date(u.pin_locked_until).getTime() > Date.now());
                    return (
                      <tr key={u.id}>
                        <td>
                          <strong>{u.nombre_completo}</strong>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{u.email}</div>
                        </td>
                        <td style={{ textTransform: 'capitalize' }}>{u.rol}</td>
                        <td>
                          <span className={`badge ${u.activo ? 'badge-success' : 'badge-danger'}`}>
                            {u.activo ? 'Activo' : 'Inactivo'}
                          </span>{' '}
                          <span className="badge badge-neutral">
                            {u.has_pin ? 'PIN Hash' : 'Sin PIN'}
                          </span>
                          {isLocked && (
                            <div style={{ fontSize: '0.72rem', color: 'var(--danger)', marginTop: 2 }}>
                              PIN bloqueado ({u.failed_pin_attempts} intentos)
                            </div>
                          )}
                        </td>
                        <td className="text-right">
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            {isLocked && (
                              <button
                                className="btn btn-outline"
                                style={{ minHeight: 30, padding: '2px 8px' }}
                                title="Desbloquear PIN"
                                onClick={() => handleUnlockUserPin(u)}
                              >
                                <Unlock size={14} />
                              </button>
                            )}
                            <button
                              className="btn btn-outline"
                              style={{ minHeight: 30, padding: '2px 8px' }}
                              title="Editar usuario"
                              onClick={() => {
                                setEditingUsr({ ...u });
                                setEditUsrPass('');
                                setEditUsrPin('');
                                setEditUsrClearPin(false);
                              }}
                            >
                              <Edit2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {backendUsers.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                        Sin usuarios cargados o sin conexión al servidor.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <form onSubmit={handleCreateBackendUser} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong>Crear usuario en servidor</strong>
              <input className="input" required placeholder="Nombre completo" value={newUsrName} onChange={(e) => setNewUsrName(e.target.value)} />
              <input className="input" required type="email" placeholder="Email" value={newUsrEmail} onChange={(e) => setNewUsrEmail(e.target.value)} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input className="input" required type="password" minLength={8} placeholder="Contraseña (mín. 8)" value={newUsrPass} onChange={(e) => setNewUsrPass(e.target.value)} />
                <input className="input" type="password" inputMode="numeric" maxLength={6} placeholder="PIN opcional (4-6)" value={newUsrPin} onChange={(e) => setNewUsrPin(e.target.value)} />
              </div>
              <select className="select" value={newUsrRole} onChange={(e) => setNewUsrRole(e.target.value as BackendUserRecord['rol'])}>
                <option value="cajero">Cajero</option>
                <option value="encargado">Encargado</option>
                <option value="repositor">Repositor</option>
                <option value="auditor">Auditor</option>
                <option value="admin">Administrador</option>
              </select>
              <button type="submit" className="btn btn-accent">Crear Usuario en Servidor</button>
            </form>
          </div>
        </div>
      )}

      {/* Administración de Terminales / Cajas y Configuración Centralizada */}
      {tokenActive && permissions.canManageSettings && (
        <div className="grid-2">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <MonitorSmartphone size={18} /> Terminales y Cajas ({cajas.length})
              </h3>
              <button className="btn btn-outline" onClick={handleRegisterCurrentDevice}>
                Registrar esta terminal
              </button>
            </div>
            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              Podés renombrar o deshabilitar terminales sin perder ventas ni sesiones de caja ya registradas offline.
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Caja / Device ID</th>
                    <th>Estado</th>
                    <th>Última Sync</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {cajas.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.nombre}</strong>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                          {c.device_id} {c.ultima_ip ? `• ${c.ultima_ip}` : ''}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${c.activa ? 'badge-success' : 'badge-danger'}`}>
                          {c.activa ? 'Habilitada' : 'Deshabilitada'}
                        </span>
                      </td>
                      <td style={{ fontSize: '0.78rem' }}>
                        {c.ultima_sincronizacion ? formatDateTimeAR(c.ultima_sincronizacion) : 'Nunca'}
                      </td>
                      <td className="text-right">
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 30, padding: '2px 8px' }}
                            onClick={() => setEditingCaja({ ...c })}
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            className="btn btn-outline"
                            style={{ minHeight: 30, padding: '2px 8px', fontSize: '0.75rem' }}
                            onClick={() => handleToggleCajaActive(c)}
                          >
                            {c.activa ? 'Desactivar' : 'Activar'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {cajas.length === 0 && (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                        Todavía no hay terminales registradas.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Store size={18} /> Configuración Centralizada del Comercio
            </h3>
            <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              Comercio local actual: <strong>{settings?.store_name || 'NEXORA POS'}</strong> • Ancho ticket:{' '}
              <strong>{settings?.ticket_width_mm || 80} mm</strong>
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              Versión remota en PostgreSQL: <strong>v{remoteConfigVersion}</strong>
              {remoteConfigUpdatedAt ? ` (${formatDateTimeAR(remoteConfigUpdatedAt)})` : ''}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" onClick={handlePushLocalConfig}>
                Publicar Configuración Local al Servidor
              </button>
              <button className="btn btn-outline" onClick={handlePullRemoteConfig}>
                Descargar Configuración del Servidor
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Monitor de Salud y Respaldos */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Activity size={18} /> Monitor de Cajas, Salud y Respaldos MinIO
          </h3>
          <button className="btn btn-outline" disabled={!tokenActive} onClick={handleLoadHealth}>
            Actualizar Monitor
          </button>
        </div>

        {health && (
          <div style={{ fontSize: '0.88rem' }}>
            Conexiones activas en pool: <strong>{health.active_connections}</strong> • Alertas stock bajo:{' '}
            <strong>{health.low_stock_alerts.length}</strong> • Cajas registradas: <strong>{health.cajas.length}</strong>
          </div>
        )}

        {backups.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Archivo de respaldo</th>
                  <th>Fecha</th>
                  <th className="text-right">Descargar (MinIO)</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.name}>
                    <td>{b.name}</td>
                    <td>{formatDateTimeAR(b.created_at)}</td>
                    <td className="text-right">
                      <button className="btn btn-outline" style={{ minHeight: 32, padding: '4px 10px' }} onClick={() => handleDownloadBackup(b.name)}>
                        <HardDriveDownload size={15} /> Descargar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal edición de usuario en servidor */}
      {editingUsr && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveBackendUserEdit} style={{ maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: 0 }}>Editar Usuario Centralizado</h3>
            <input
              className="input"
              required
              placeholder="Nombre completo"
              value={editingUsr.nombre_completo}
              onChange={(e) => setEditingUsr({ ...editingUsr, nombre_completo: e.target.value })}
            />
            <input
              className="input"
              required
              type="email"
              placeholder="Email"
              value={editingUsr.email}
              onChange={(e) => setEditingUsr({ ...editingUsr, email: e.target.value })}
            />
            <select
              className="select"
              value={editingUsr.rol}
              onChange={(e) => setEditingUsr({ ...editingUsr, rol: e.target.value as BackendUserRecord['rol'] })}
            >
              <option value="admin">Administrador</option>
              <option value="encargado">Encargado</option>
              <option value="cajero">Cajero</option>
              <option value="repositor">Repositor</option>
              <option value="auditor">Auditor</option>
            </select>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
              <input
                type="checkbox"
                checked={editingUsr.activo}
                onChange={(e) => setEditingUsr({ ...editingUsr, activo: e.target.checked })}
              />
              Usuario activo (si se desactiva, se revocan sus sesiones)
            </label>
            <input
              className="input"
              type="password"
              minLength={8}
              placeholder="Nueva contraseña (dejar vacío para mantener)"
              value={editUsrPass}
              onChange={(e) => setEditUsrPass(e.target.value)}
            />
            <input
              className="input"
              type="password"
              inputMode="numeric"
              maxLength={6}
              disabled={editUsrClearPin}
              placeholder="Nuevo PIN 4-6 dígitos (dejar vacío para mantener)"
              value={editUsrPin}
              onChange={(e) => setEditUsrPin(e.target.value)}
            />
            {editingUsr.has_pin && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem' }}>
                <input
                  type="checkbox"
                  checked={editUsrClearPin}
                  onChange={(e) => {
                    setEditUsrClearPin(e.target.checked);
                    if (e.target.checked) setEditUsrPin('');
                  }}
                />
                Quitar PIN del usuario
              </label>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn btn-outline" onClick={() => setEditingUsr(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-accent">
                Guardar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal edición de caja/terminal */}
      {editingCaja && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveCajaEdit} style={{ maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: 0 }}>Editar Terminal / Caja</h3>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Device ID: {editingCaja.device_id}</div>
            <input
              className="input"
              required
              placeholder="Nombre de la terminal"
              value={editingCaja.nombre}
              onChange={(e) => setEditingCaja({ ...editingCaja, nombre: e.target.value })}
            />
            <textarea
              className="input"
              rows={2}
              placeholder="Notas internas (ej: Caja mostrador principal)"
              value={editingCaja.notas}
              onChange={(e) => setEditingCaja({ ...editingCaja, notas: e.target.value })}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
              <input
                type="checkbox"
                checked={editingCaja.activa}
                onChange={(e) => setEditingCaja({ ...editingCaja, activa: e.target.checked })}
              />
              Terminal habilitada
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <button type="button" className="btn btn-outline" onClick={() => setEditingCaja(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-accent">
                Guardar Terminal
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
