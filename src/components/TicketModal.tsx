import React from 'react';
import { Printer, FileDown, X, Copy } from 'lucide-react';
import { PAYMENT_METHOD_LABELS, Sale, StoreSettings } from '../types';
import { formatARS, formatDateTimeAR } from '../utils/format';
import { useApp } from '../context/AppContext';

interface TicketModalProps {
  sale: Sale;
  settings: StoreSettings | null;
  onClose: () => void;
}

export const TicketModal: React.FC<TicketModalProps> = ({ sale, settings, onClose }) => {
  const { notify } = useApp();

  const handlePrint = () => {
    window.print();
  };

  const handleCopyDigital = async () => {
    const lines = [
      `*${settings?.store_name || 'MI ALMACÉN'}*`,
      `Comprobante Interno N°: ${sale.receipt_number}`,
      `Fecha: ${formatDateTimeAR(sale.created_at)}`,
      '--------------------------------',
      ...sale.items.map(
        (it) => `${it.quantity} x ${it.product_name} (${formatARS(it.unit_price)}) = ${formatARS(it.subtotal)}`
      ),
      '--------------------------------',
      `TOTAL: ${formatARS(sale.total)}`,
      ...sale.payments.map((p) => `${PAYMENT_METHOD_LABELS[p.method]}: ${formatARS(p.amount)}`),
      sale.change_given > 0 ? `Vuelto: ${formatARS(sale.change_given)}` : '',
      'Comprobante interno no válido como factura fiscal.',
    ].filter(Boolean);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      notify('Comprobante digital copiado al portapapeles.', 'success');
    } catch {
      notify('No se pudo copiar automáticamente.', 'error');
    }
  };

  const ticketWidth = settings?.ticket_width_mm === 58 ? '58mm' : '80mm';

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 440 }}>
        <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0 }}>Comprobante Interno</h3>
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
            fontSize: '0.85rem',
            color: '#0f172a',
          }}
        >
          <div style={{ textAlign: 'center', marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: '1.05rem' }}>{settings?.store_name || 'MI ALMACÉN'}</div>
            {settings?.address && <div>{settings.address}</div>}
            {settings?.phone && <div>Tel: {settings.phone}</div>}
            <div style={{ marginTop: 4, fontSize: '0.75rem', fontWeight: 700 }}>
              COMPROBANTE INTERNO (NO FISCAL)
            </div>
          </div>

          <div style={{ borderTop: '1px dashed #64748b', borderBottom: '1px dashed #64748b', padding: '6px 0', marginBottom: 8 }}>
            <div>Operación: <strong>{sale.receipt_number}</strong></div>
            <div>Fecha: {formatDateTimeAR(sale.created_at)}</div>
            <div>Cajero: {sale.user_name}</div>
            {sale.status !== 'completed' && (
              <div style={{ color: '#dc2626', fontWeight: 800, marginTop: 4 }}>
                ESTADO: {sale.status === 'voided' ? 'ANULADA' : 'DEVUELTA'} ({sale.void_reason})
              </div>
            )}
          </div>

          <div style={{ marginBottom: 8 }}>
            {sale.items.map((item, idx) => (
              <div key={idx} style={{ marginBottom: 6 }}>
                <div style={{ fontWeight: 700 }}>{item.product_name}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>
                    {item.quantity} x {formatARS(item.unit_price)}
                  </span>
                  <span>{formatARS(item.subtotal)}</span>
                </div>
              </div>
            ))}
          </div>

          <div style={{ borderTop: '1px dashed #64748b', paddingTop: 6, marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Subtotal:</span>
              <span>{formatARS(sale.subtotal)}</span>
            </div>
            {sale.discount_total > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Descuento:</span>
                <span>-{formatARS(sale.discount_total)}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '1.05rem', marginTop: 4 }}>
              <span>TOTAL:</span>
              <span>{formatARS(sale.total)}</span>
            </div>
          </div>

          <div style={{ borderTop: '1px dashed #64748b', paddingTop: 6, marginBottom: 8 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>Medios de pago:</div>
            {sale.payments.map((p, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{PAYMENT_METHOD_LABELS[p.method]}</span>
                <span>{formatARS(p.amount)}</span>
              </div>
            ))}
            {sale.change_given > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, marginTop: 4 }}>
                <span>Vuelto:</span>
                <span>{formatARS(sale.change_given)}</span>
              </div>
            )}
          </div>

          <div style={{ textAlign: 'center', fontSize: '0.75rem', borderTop: '1px dashed #64748b', paddingTop: 8 }}>
            {settings?.ticket_footer || 'Comprobante interno no válido como factura fiscal.'}
          </div>
        </div>

        <div className="no-print" style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={handlePrint}>
            <Printer size={18} />
            Imprimir Ticket
          </button>
          <button className="btn btn-outline" style={{ flex: 1 }} onClick={handlePrint}>
            <FileDown size={18} />
            Guardar PDF
          </button>
          <button className="btn btn-outline" onClick={handleCopyDigital} title="Copiar texto para WhatsApp">
            <Copy size={18} />
            Copiar
          </button>
        </div>
      </div>
    </div>
  );
};
