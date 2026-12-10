import {
  calculateGrossMarginPercent,
  calculateMarkupPercent,
  calculateSalePriceFromGrossMargin,
  calculateSalePriceFromMarkup,
} from './posCalculations';

const arsFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatARS(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return arsFormatter.format(safe);
}

export function formatDateTimeAR(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function formatDateAR(iso: string): string {
  try {
    return new Intl.DateTimeFormat('es-AR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getDeviceId(): string {
  const key = 'mi_almacen_device_id';
  let id = localStorage.getItem(key);
  if (!id) {
    id = 'dev_' + generateUUID().slice(0, 8);
    localStorage.setItem(key, id);
  }
  return id;
}

export {
  calculateGrossMarginPercent,
  calculateMarkupPercent,
  calculateSalePriceFromGrossMargin,
  calculateSalePriceFromMarkup,
};

/** @deprecated Usar calculateGrossMarginPercent o calculateMarkupPercent explícitamente */
export const calculateMarginPercent = calculateGrossMarginPercent;
/** @deprecated Usar calculateSalePriceFromMarkup */
export const calculateSalePriceFromMargin = calculateSalePriceFromMarkup;

export function isSameLocalDay(isoA: string, dateB = new Date()): boolean {
  const d = new Date(isoA);
  return (
    d.getFullYear() === dateB.getFullYear() &&
    d.getMonth() === dateB.getMonth() &&
    d.getDate() === dateB.getDate()
  );
}

export function generateReceiptNumber(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${String(now.getFullYear()).slice(-2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = Math.floor(100 + Math.random() * 900);
  return `INT-${datePart}-${timePart}-${rand}`;
}
