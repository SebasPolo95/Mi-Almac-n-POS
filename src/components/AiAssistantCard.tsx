import React, { useState } from 'react';
import { Sparkles, RefreshCw, Copy, Check } from 'lucide-react';
import { isAiEditionActive } from '../config/edition';
import { useApp } from '../context/AppContext';
import {
  AiRole,
  runIa1Repositor,
  runIa2AnalistaCaja,
  runIa3PromosPrecios,
} from '../services/aiAssistantService';

const ROLE_META: Record<AiRole, { title: string; sub: string }> = {
  repositor: {
    title: 'IA 1 · Repositor y Comprador Inteligente',
    sub: 'Detecta faltantes, arma pedidos de reposición y sugiere combos.',
  },
  analista_caja: {
    title: 'IA 2 · Analista de Caja y Rentabilidad',
    sub: 'Calcula ganancia neta real descontando costos, gastos y audita fiados.',
  },
  promos_precios: {
    title: 'IA 3 · Estrategia de Precios y Promos WhatsApp',
    sub: 'Detecta márgenes bajos y redacta ofertas listas para compartir.',
  },
};

export const AiAssistantCard: React.FC<{ role: AiRole }> = ({ role }) => {
  const { products, sales, openCashSession, cashMovements, customers } = useApp();
  const [output, setOutput] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!isAiEditionActive()) return null;

  const meta = ROLE_META[role];

  const analizar = async () => {
    setLoading(true);
    setCopied(false);
    try {
      let res = '';
      if (role === 'repositor') {
        res = await runIa1Repositor(products, sales);
      } else if (role === 'analista_caja') {
        res = await runIa2AnalistaCaja(openCashSession, sales, cashMovements, customers, products);
      } else {
        res = await runIa3PromosPrecios(products, sales);
      }
      setOutput(res);
    } finally {
      setLoading(false);
    }
  };

  const copiarTexto = async () => {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignorar si el navegador bloquea clipboard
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
            <span>{meta.title}</span>
          </div>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 2 }}>{meta.sub}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {output && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={copiarTexto}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              {copied ? <Check size={15} color="#22c55e" /> : <Copy size={15} />}
              {copied ? 'Copiado' : 'Copiar texto'}
            </button>
          )}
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
