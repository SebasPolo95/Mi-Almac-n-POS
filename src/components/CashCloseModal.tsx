import { triggerPrint } from '../utils/printHelper';
import React from 'react';
import { Printer, FileDown, X, Copy } from 'lucide-react';
import { CashSession, PAYMENT_METHOD_LABELS, PaymentMethod, StoreSettings } from '../types';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { useApp } from '../context/AppContext';

interface CashCloseModalProps {
  session: CashSession;
  settings: StoreSettings | null;
  onClose: () => void;
}

const PAYMENT_METHODS: PaymentMethod[] = [
  'efectivo',
  'mercadopago',
  'transferencia',
  'debito',
  'credito',
];

export const CashCloseModal: React.FC<CashCloseModalProps> = ({ session, settings, onClose }) => {
  const { notify } = useApp();
  const snap = session.close_snapshot;

  const openedAt = snap?.opened_at || session.opened_at;
  const closedAt = snap?.closed_at || session.closed_at || '';
  const openedBy = snap?.opened_by || session.opened_by;
  const closedBy = snap?.closed_by || session.closed_by || session.opened_by;
  const deviceId = snap?.device_id || session.device_id || 'Terminal local';
  const openingAmount = snap?.opening_amount ?? session.opening_amount;
  const expectedCash = snap?.expected_cash ?? session.expected_cash ?? 0;
  const countedCash = snap?.counted_cash ?? session.counted_cash ?? 0;
  const difference = snap?.difference ?? session.difference ?? 0;
  const notes = snap?.notes ?? session.notes;

  const handlePrint = () => {
    triggerPrint();
  };

  const handleCopy = async () => {
    const lines = [
      `*CIERRE DE CAJA - ${settings?.store_name || 'GAEVO POS'}*`,
      `Terminal: ${deviceId}`,
      `Apertura: ${formatDateTimeAR(openedAt)} (${openedBy})`,
      `Cierre: ${closedAt ? formatDateTimeAR(closedAt) : '—'} (${closedBy})`,
      '--------------------------------',
      `Efectivo inicial: ${formatARS(openingAmount)}`,
      ...(snap
        ? [
            `Ventas (${snap.sales_count}): ${formatARS(snap.sales_total)}`,
            ...((snap.cash_returns_total || 0) > 0
              ? [`Devoluciones en efectivo: -${formatARS(snap.cash_returns_total || 0)}`]
              : []),
            `Efectivo ventas (neto): ${formatARS(snap.cash_sales_net)}`,
            `Pagos electrónicos: ${formatARS(snap.electronic_total)}`,
            `Ingresos manuales: +${formatARS(snap.manual_income_total)}`,
            `Egresos / Retiros: -${formatARS(snap.manual_expense_total + snap.manual_withdrawal_total)}`,
          ]
        : []),
      '--------------------------------',
      `Efectivo esperado: ${formatARS(expectedCash)}`,
      `Efectivo contado: ${formatARS(countedCash)}`,
      `Diferencia: ${formatARS(difference)}`,
      notes ? `Notas: ${notes}` : '',
    ].filter(Boolean);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      notify('Resumen de cierre copiado al portapapeles.', 'success');
    } catch {
      notify('No se pudo copiar automáticamente.', 'error');
    }
  };

  const ticketWidth = settings?.ticket_width_mm === 58 ? '58mm' : '80mm';

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 460 }}>
        <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Comprobante de Cierre de Caja</h3>
          <button className="btn btn-outline" style={{ minHeight: 36, padding: '4px 10px' }} onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div
          id="printable-ticket"
          style={{
            width: '100%',
            maxWidth: ticketWidth,
            margin: '0 auto',
            padding: 16,
            border: '1px dashed #94a3b8',
            borderRadius: 8,
            background: '#ffffff',
            fontFamily: "'Courier New', Courier, monospace",
            fontSize: '0.84rem',
            color: '#0f172a',
          }}
        >
          <div style={{ textAlign: 'center', marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: '1.05rem' }}>{settings?.store_name || 'GAEVO POS'}</div>
            <div style={{ marginTop: 4, fontWeight: 700 }}>ARQUEO Y CIERRE DE CAJA</div>
          </div>

          <div style={{ borderTop: '1px dashed #64748b', borderBottom: '1px dashed #64748b', padding: '6px 0', marginBottom: 8 }}>
            <div>Terminal: <strong>{deviceId}</strong></div>
            <div>Apertura: {formatDateTimeAR(openedAt)}</div>
            <div>Abrió: {openedBy}</div>
            <div>Cierre: {closedAt ? formatDateTimeAR(closedAt) : '—'}</div>
            <div>Cerró: {closedBy}</div>
          </div>

          <div style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Efectivo inicial:</span>
              <span>{formatARS(openingAmount)}</span>
            </div>
            {snap ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Ventas ({snap.sales_count}):</span>
                  <span>{formatARS(snap.sales_total)}</span>
                </div>
                {(snap.cash_returns_total || 0) > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#dc2626' }}>
                    <span>Devoluciones en efectivo:</span>
                    <span>-{formatARS(snap.cash_returns_total || 0)}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Ingresos manuales:</span>
                  <span>+{formatARS(snap.manual_income_total)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Egresos / Retiros:</span>
                  <span>-{formatARS(snap.manual_expense_total + snap.manual_withdrawal_total)}</span>
                </div>
              </>
            ) : (
              <div style={{ fontSize: '0.75rem', color: '#475569', marginTop: 4 }}>
                (Cierre histórico previo sin desglose congelado)
              </div>
            )}
          </div>

          {snap && (
            <div style={{ borderTop: '1px dashed #64748b', paddingTop: 6, marginBottom: 8 }}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>Desglose por medio de pago:</div>
              {PAYMENT_METHODS.map((m) => (
                <div key={m} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{PAYMENT_METHOD_LABELS[m]}:</span>
                  <span>{formatARS(snap.payments_by_method[m] || 0)}</span>
                </div>
              ))}
            </div>
          )}

          <div style={{ borderTop: '1px dashed #64748b', paddingTop: 6, marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Efectivo esperado:</span>
              <strong>{formatARS(expectedCash)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Efectivo contado:</span>
              <strong>{formatARS(countedCash)}</strong>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontWeight: 800,
                fontSize: '1rem',
                marginTop: 4,
                color: difference === 0 ? '#059669' : '#dc2626',
              }}
            >
              <span>{difference < 0 ? 'DIFERENCIA (FALTANTE):' : difference > 0 ? 'DIFERENCIA (SOBRANTE):' : 'CAJA CUADRADA:'}</span>
              <span>{formatARS(difference)}</span>
            </div>
          </div>

          {notes && (
            <div style={{ borderTop: '1px dashed #64748b', paddingTop: 6, fontSize: '0.78rem' }}>
              <strong>Observaciones:</strong> {notes}
            </div>
          )}
        </div>

        <div className="no-print" style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={handlePrint}>
            <Printer size={18} />
            Imprimir Cierre
          </button>
          <button className="btn btn-outline" style={{ flex: 1 }} onClick={handlePrint}>
            <FileDown size={18} />
            Guardar PDF
          </button>
          <button className="btn btn-outline" onClick={handleCopy}>
            <Copy size={18} />
            Copiar
          </button>
        </div>
      </div>
    </div>
  );
};
