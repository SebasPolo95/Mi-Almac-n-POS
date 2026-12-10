import React, { useState } from 'react';
import { Server, ShieldCheck, Activity, HardDriveDownload, KeyRound, UserPlus } from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  backendGetBackupDownloadUrl,
  backendGetHealth,
  backendListBackups,
  backendLogin,
  backendLogout,
  backendPinLogin,
  backendSetupInitialAdmin,
  backendSimulateRls,
  getBackendToken,
  isSelfHostedBackendConfigured,
} from '../services/posBackendClient';
import { formatDateTimeAR } from '../utils/format';

export const StudioAdminPage: React.FC = () => {
  const { notify } = useApp();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [tokenActive, setTokenActive] = useState(Boolean(getBackendToken()));

  const [showInitialSetup, setShowInitialSetup] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupPin, setSetupPin] = useState('');

  const [simRole, setSimRole] = useState('cajero');
  const [simAction, setSimAction] = useState('read_products');
  const [simResult, setSimResult] = useState<string>('');

  const [health, setHealth] = useState<Awaited<ReturnType<typeof backendGetHealth>> | null>(null);
  const [backups, setBackups] = useState<{ name: string; size_bytes: number; created_at: string }[]>([]);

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
    try {
      const user = await backendPinLogin(pin, email.trim() || undefined);
      setPin('');
      setTokenActive(true);
      notify(`Cambio rápido de cajero: ${user.nombre_completo} (${user.rol})`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PIN incorrecto', 'error');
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
              disabled={!isSelfHostedBackendConfigured || !pin}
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
    </div>
  );
};
