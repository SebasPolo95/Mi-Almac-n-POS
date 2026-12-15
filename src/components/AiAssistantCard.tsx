import React, { useState } from 'react';
import { Sparkles, RefreshCw } from 'lucide-react';
import { isAiEditionActive } from '../config/edition';
import { useApp } from '../context/AppContext';
import { AiRole, runIa1Repositor, runIa2AnalistaCaja } from '../services/aiAssistantService';

export const AiAssistantCard: React.FC<{ role: AiRole }> = ({ role }) => {
  const { products, sales, openCashSession, cashMovements, customers } = useApp();
  const [output, setOutput] = useState<string>('');
  const [loading, setLoading] = useState(false);

  if (!isAiEditionActive()) return null;

  const isIa1 = role === 'repositor';
  const titulo = isIa1 ? 'IA 1 · Repositor y Comprador Inteligente' : 'IA 2 · Analista de Caja y Rentabilidad';
  const sub = isIa1
    ? 'Detecta faltantes, arma pedidos de reposición y sugiere combos.'
    : 'Calcula ganancia neta real descontando costos, gastos y audita fiados.';

  const analizar = async () => {
    setLoading(true);
    try {
      const res = isIa1
        ? await runIa1Repositor(products, sales)
        : await runIa2AnalistaCaja(openCashSession, sales, cashMovements, customers, products);
      setOutput(res);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="card"
      style={{
        marginBottom: 16,
        border: '1px solid rgba(56, 189, 248, 0.45)',
        background: 'linear-gradient(135deg, rgba(14,165,233,0.08) 0%, rgba(99,102,241,0.08) 100%)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.96rem' }}>
            <Sparkles size={17} color="#38bdf8" />
            <span>{titulo}</span>
          </div>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 2 }}>{sub}</div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={analizar}
          disabled={loading}
          style={{
            background: 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
            border: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <RefreshCw size={15} />
          {loading ? 'Analizando...' : output ? 'Actualizar análisis' : 'Consultar IA'}
        </button>
      </div>
      {output && (
        <pre
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 10,
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            whiteSpace: 'pre-wrap',
            fontFamily: 'inherit',
            fontSize: '0.86rem',
            lineHeight: 1.5,
          }}
        >
          {output}
        </pre>
      )}
    </div>
  );
};
