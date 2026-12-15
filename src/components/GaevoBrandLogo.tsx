import React from 'react';
import { Sparkles } from 'lucide-react';
import { isAiEditionActive } from '../config/edition';

interface BrandProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export const GaevoBrandLogo: React.FC<BrandProps> = ({ size = 'md', showTagline = false }) => {
  const IS_AI_EDITION = isAiEditionActive();
  const iconPx = size === 'sm' ? 32 : size === 'lg' ? 58 : 38;
  const fontSize = size === 'sm' ? '0.96rem' : size === 'lg' ? '1.3rem' : '1.06rem';

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      {/* Isotipo con destello AI */}
      <div style={{ position: 'relative', width: iconPx, height: iconPx, flexShrink: 0 }}>
        <img
          src={`${import.meta.env.BASE_URL}brand/gaevo-icono-app.png`}
          alt={IS_AI_EDITION ? 'GAEVO POS AI' : 'GAEVO POS'}
          style={{
            width: '100%',
            height: '100%',
            borderRadius: size === 'lg' ? 14 : 10,
            boxShadow: IS_AI_EDITION ? '0 0 14px rgba(56, 189, 248, 0.45)' : 'none',
            border: IS_AI_EDITION ? '1.5px solid rgba(56, 189, 248, 0.8)' : 'none',
          }}
        />
        {IS_AI_EDITION && (
          <span
            style={{
              position: 'absolute',
              bottom: -4,
              right: -5,
              background: 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
              color: '#fff',
              borderRadius: 999,
              padding: '2px 4px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 2px 6px rgba(0,0,0,0.35)',
            }}
          >
            <Sparkles size={size === 'lg' ? 12 : 9} />
          </span>
        )}
      </div>

      {/* Logotipo tipográfico: GAEVO POS [AI] */}
      <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
        <div style={{ fontWeight: 800, fontSize, letterSpacing: '0.03em', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>GAEVO POS</span>
          {IS_AI_EDITION && (
            <span
              style={{
                background: 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)',
                color: '#ffffff',
                fontSize: size === 'lg' ? '0.78rem' : '0.68rem',
                fontWeight: 900,
                padding: '2px 7px',
                borderRadius: 6,
                letterSpacing: '0.06em',
                boxShadow: '0 2px 8px rgba(14, 165, 233, 0.35)',
              }}
            >
              AI
            </span>
          )}
        </div>
        {showTagline && (
          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 3 }}>
            {IS_AI_EDITION ? 'Gestión inteligente para tu comercio' : 'Tu comercio, más simple'}
          </span>
        )}
      </div>
    </div>
  );
};
