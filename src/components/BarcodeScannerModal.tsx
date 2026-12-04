import React, { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { BrowserMultiFormatReader } from '@zxing/browser';

interface BarcodeScannerModalProps {
  onDetected: (code: string) => void;
  onClose: () => void;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({ onDetected, onClose }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string>('');
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    let stopped = false;
    let controls: { stop: () => void } | null = null;

    async function startScanner() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError(
          'Este navegador no permite acceso a la cámara. Ingresá el código manualmente o usá un lector USB/Bluetooth.'
        );
        return;
      }

      try {
        const reader = new BrowserMultiFormatReader();
        if (!videoRef.current) return;

        controls = await reader.decodeFromConstraints(
          {
            video: {
              facingMode: { ideal: 'environment' },
            },
            audio: false,
          },
          videoRef.current,
          (result) => {
            if (stopped) return;
            if (result && result.getText()) {
              stopped = true;
              onDetected(result.getText());
            }
          }
        );
      } catch {
        setError(
          'No se pudo iniciar la cámara (verificá permisos de cámara en Android/iOS o usá el ingreso manual).'
        );
      }
    }

    startScanner();

    return () => {
      stopped = true;
      if (controls) {
        try {
          controls.stop();
        } catch {
          // Ignorar error al detener stream
        }
      }
    };
  }, [onDetected]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualCode.trim()) {
      onDetected(manualCode.trim());
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 460 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Camera size={20} /> Escanear Código de Barras
          </h3>
          <button className="btn btn-outline" style={{ minHeight: 36, padding: '4px 10px' }} onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          style={{
            width: '100%',
            height: 240,
            objectFit: 'cover',
            borderRadius: 10,
            background: '#0f172a',
            marginBottom: 12,
          }}
        />

        {error && (
          <div className="badge badge-warning" style={{ display: 'block', borderRadius: 8, padding: 10, marginBottom: 12 }}>
            {error}
          </div>
        )}

        <form onSubmit={handleManualSubmit} style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="O escribí el código manualmente..."
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn btn-accent">
            Buscar
          </button>
        </form>
      </div>
    </div>
  );
};
