import React, { useState } from 'react';
import { KeyRound, RefreshCw, LogOut, Sparkles, CheckCircle2 } from 'lucide-react';
import { getSavedLicense, refreshSavedLicense, verifyLicenseCode } from '../services/licenseService';
import { GEMINI_KEY_STORAGE, getSavedGeminiKey } from '../services/aiAssistantService';

export const LicenseStatusCard: React.FC = () => {
  const [lic, setLic] = useState(() => getSavedLicense());
  const [newCode, setNewCode] = useState('');
  const [geminiKey, setGeminiKey] = useState(() => getSavedGeminiKey());
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const handleRefresh = async () => {
    setLoading(true);
    setMsg('');
    const updated = await refreshSavedLicense();
    setLoading(false);
    if (updated) {
      setLic(updated);
      setMsg('Estado actualizado desde la nube.');
      setTimeout(() => window.location.reload(), 600);
    }
  };

  const handleChangeCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCode.trim()) return;
    setLoading(true);
    setMsg('');
    const res = await verifyLicenseCode(newCode);
    setLoading(false);
    if (!res.ok || !res.state) {
      setMsg(res.error || 'Código inválido.');
      return;
    }
    setLic(res.state);
    setNewCode('');
    window.location.reload();
  };

  const handleSaveGeminiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = geminiKey.trim();
    if (!clean) {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
      setMsg('Clave de Gemini eliminada del dispositivo.');
      return;
    }
    localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    setMsg('Clave de Gemini guardada en este dispositivo.');
  };

  const handleClearGeminiKey = () => {
    localStorage.removeItem(GEMINI_KEY_STORAGE);
    setGeminiKey('');
    setMsg('Clave de Gemini eliminada del dispositivo.');
  };

  const handleUnlink = () => {
    localStorage.removeItem('gaevo_license_state');
    localStorage.removeItem('gaevo_edition');
    window.location.reload();
  };

  return (
    <div className="card" style={{ marginBottom: 16, border: '1px solid rgba(56, 189, 248, 0.35)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={18} color="#38bdf8" />
            <span>Suscripción y Licencia</span>
          </h3>
          {lic ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)', marginTop: 6 }}>
              Comercio: <strong>{lic.record.nombre}</strong> ({lic.code}) · Plan:{' '}
              <strong style={{ color: lic.record.plan === 'ai' ? '#38bdf8' : 'inherit' }}>
                {lic.record.plan === 'ai' ? 'GAEVO POS AI ✨' : 'GAEVO POS Estándar'}
              </strong>{' '}
              · Vence: <strong>{lic.record.vence}</strong>
            </div>
          ) : (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)', marginTop: 4 }}>Sin licencia vinculada.</div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={handleRefresh} disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <RefreshCw size={14} />
            {loading ? 'Verificando...' : 'Sincronizar licencia'}
          </button>
          <button type="button" className="btn" onClick={handleUnlink} style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <LogOut size={14} />
            Desvincular
          </button>
        </div>
      </div>

      <form onSubmit={handleChangeCode} style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <input
          className="input"
          placeholder="Cambiar código (ej: ALM-001 o ALM-002)"
          value={newCode}
          onChange={e => setNewCode(e.target.value)}
          style={{ maxWidth: 260, textTransform: 'uppercase' }}
        />
        <button type="submit" className="btn btn-primary" disabled={loading}>
          Aplicar código
        </button>
      </form>

      <form onSubmit={handleSaveGeminiKey} style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <Sparkles size={16} color="#38bdf8" />
        <input
          type="password"
          className="input"
          placeholder="Clave API de Gemini (solo en este equipo)"
          value={geminiKey}
          onChange={e => setGeminiKey(e.target.value)}
          style={{ maxWidth: 260 }}
        />
        <button type="submit" className="btn btn-primary">
          Guardar clave
        </button>
        {geminiKey && (
          <button type="button" className="btn" onClick={handleClearGeminiKey}>
            Borrar
          </button>
        )}
      </form>

      {msg && (
        <div style={{ marginTop: 8, fontSize: '0.82rem', color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 5 }}>
          <CheckCircle2 size={14} />
          <span>{msg}</span>
        </div>
      )}
    </div>
  );
};
