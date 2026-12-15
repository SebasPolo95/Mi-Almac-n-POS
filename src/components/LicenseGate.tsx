import React, { useEffect, useState } from 'react';
import { Lock, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  getSavedLicense,
  isLicenseExpiredOrBlocked,
  LicenseState,
  refreshSavedLicense,
  verifyLicenseCode,
} from '../services/licenseService';
import { GaevoBrandLogo } from './GaevoBrandLogo';

export const LicenseGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [license, setLicense] = useState<LicenseState | null>(() => getSavedLicense());
  const [codeInput, setCodeInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    refreshSavedLicense().then(updated => {
      if (updated) setLicense(updated);
    });
  }, []);

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    const res = await verifyLicenseCode(codeInput);
    setLoading(false);
    if (!res.ok || !res.state) {
      setError(res.error || 'No se pudo validar la licencia.');
      return;
    }
    setLicense(res.state);
    
  };

  const handleRecheck = async () => {
    setLoading(true);
    const updated = await refreshSavedLicense();
    setLoading(false);
    if (updated) {
      setLicense(updated);
      if (!isLicenseExpiredOrBlocked(updated.record)) {
        
      }
    }
  };

  const blocked = license ? isLicenseExpiredOrBlocked(license.record) : true;

  if (!blocked) {
    return <>{children}</>;
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        background: 'var(--bg)',
      }}
    >
      <div className="card" style={{ maxWidth: 430, width: '100%', padding: 26, textAlign: 'center' }}>
        <div style={{ marginBottom: 18 }}>
          <GaevoBrandLogo size="lg" showTagline />
        </div>

        {license ? (
          <div
            style={{
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              borderRadius: 12,
              padding: 14,
              marginBottom: 18,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontWeight: 700, color: '#ef4444' }}>
              <ShieldAlert size={18} />
              <span>Suscripción vencida o suspendida</span>
            </div>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)', marginTop: 6, marginBottom: 0 }}>
              Comercio: <strong>{license.record.nombre}</strong> ({license.code})<br />
              Vencimiento: <strong>{license.record.vence}</strong>.<br />
              Tus datos están seguros. Contactá a soporte para reactivar el servicio.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleRecheck}
              disabled={loading}
              style={{ marginTop: 12, width: '100%', display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: 6 }}
            >
              <RefreshCw size={15} />
              {loading ? 'Verificando pago...' : 'Ya aboné · Verificar activación'}
            </button>
          </div>
        ) : (
          <p style={{ fontSize: '0.9rem', color: 'var(--text-muted)', marginBottom: 18 }}>
            Ingresá el <strong>Código de Licencia</strong> asignado a tu comercio para activar el sistema.
          </p>
        )}

        <form onSubmit={handleActivate} style={{ textAlign: 'left' }}>
          <label style={{ fontSize: '0.82rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
            <KeyRound size={15} />
            <span>Código de Comercio</span>
          </label>
          <input
            className="input"
            placeholder="Ej: DEMO-AI o DEMO-STD"
            value={codeInput}
            onChange={e => setCodeInput(e.target.value)}
            style={{ textTransform: 'uppercase', marginBottom: 10 }}
          />
          {error && <div style={{ color: '#ef4444', fontSize: '0.82rem', marginBottom: 10 }}>{error}</div>}
          <button type="submit" className="btn btn-primary" disabled={loading} style={{ width: '100%' }}>
            <Lock size={15} style={{ marginRight: 6, verticalAlign: 'middle' }} />
            {loading ? 'Validando...' : 'Activar Licencia'}
          </button>
        </form>
      </div>
    </div>
  );
};
