import { SaleItem, SalePayment } from '../types';

/**
 * Recargo sobre costo (markup): ((precio_venta - precio_costo) / precio_costo) * 100
 * Ejemplo: costo $100, venta $150 => recargo 50%
 */
export function calculateMarkupPercent(cost: number, sale: number): number {
  if (!Number.isFinite(cost) || !Number.isFinite(sale)) return 0;
  if (cost <= 0) return sale > 0 ? 100 : 0;
  return Number((((sale - cost) / cost) * 100).toFixed(2));
}

/**
 * Margen bruto sobre venta: ((precio_venta - precio_costo) / precio_venta) * 100
 * Ejemplo: costo $100, venta $150 => margen bruto 33.33%
 */
export function calculateGrossMarginPercent(cost: number, sale: number): number {
  if (!Number.isFinite(cost) || !Number.isFinite(sale) || sale <= 0) return 0;
  return Number((((sale - cost) / sale) * 100).toFixed(2));
}

/**
 * Calcula el precio de venta a partir del costo y del recargo sobre costo (%).
 */
export function calculateSalePriceFromMarkup(cost: number, markupPercent: number): number {
  if (!Number.isFinite(cost) || cost < 0) return 0;
  const safeMarkup = Number.isFinite(markupPercent) ? markupPercent : 0;
  return Math.max(0, Number((cost * (1 + safeMarkup / 100)).toFixed(2)));
}

/**
 * Calcula el precio de venta a partir del costo y del margen bruto sobre venta (%).
 */
export function calculateSalePriceFromGrossMargin(cost: number, grossMarginPercent: number): number {
  if (!Number.isFinite(cost) || cost <= 0) return 0;
  if (!Number.isFinite(grossMarginPercent) || grossMarginPercent >= 100) return cost;
  if (grossMarginPercent <= 0) return Number(cost.toFixed(2));
  return Math.max(0, Number((cost / (1 - grossMarginPercent / 100)).toFixed(2)));
}

export interface SaleTotalsResult {
  subtotal: number;
  itemDiscounts: number;
  totalDiscount: number;
  total: number;
  totalCost: number;
}

export function computeSaleTotals(items: SaleItem[], globalDiscount: number): SaleTotalsResult {
  const subtotal = Number(
    items.reduce((acc, it) => acc + it.unit_price * it.quantity, 0).toFixed(2)
  );
  const itemDiscounts = Number(
    items.reduce((acc, it) => acc + Math.max(0, it.discount || 0), 0).toFixed(2)
  );
  const safeGlobal = Math.max(0, Number(globalDiscount) || 0);
  const totalDiscount = Number((itemDiscounts + safeGlobal).toFixed(2));
  const total = Math.max(0, Number((subtotal - totalDiscount).toFixed(2)));
  const totalCost = Number(
    items.reduce((acc, it) => acc + it.unit_cost * it.quantity, 0).toFixed(2)
  );
  return { subtotal, itemDiscounts, totalDiscount, total, totalCost };
}

export interface PaymentValidationResult {
  cashPaid: number;
  electronicPaid: number;
  totalPaid: number;
  changeGiven: number;
  remaining: number;
}

/**
 * Valida pagos combinados y calcula el vuelto únicamente sobre el efectivo entregado.
 * Impide pagos negativos, pagos electrónicos mayores al total o sumas insuficientes.
 */
export function validateAndComputePayments(
  total: number,
  payments: SalePayment[]
): PaymentValidationResult {
  const safeTotal = Math.max(0, Number(total.toFixed(2)));
  let cashPaid = 0;
  let electronicPaid = 0;

  for (const p of payments) {
    const amount = Number(p.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error('Los montos de pago no pueden ser negativos.');
    }
    if (p.method === 'efectivo') {
      cashPaid += amount;
    } else {
      electronicPaid += amount;
    }
  }

  cashPaid = Number(cashPaid.toFixed(2));
  electronicPaid = Number(electronicPaid.toFixed(2));
  const totalPaid = Number((cashPaid + electronicPaid).toFixed(2));

  if (electronicPaid > safeTotal + 0.01) {
    throw new Error(
      'Los medios de pago electrónicos (MP, Transferencia o Tarjetas) no pueden superar el total de la venta.'
    );
  }

  if (totalPaid + 0.01 < safeTotal) {
    throw new Error('El monto abonado es menor al total de la venta.');
  }

  // El vuelto solo puede entregarse sobre el efectivo excedente
  const remainingAfterElectronic = Math.max(0, Number((safeTotal - electronicPaid).toFixed(2)));
  const changeGiven = Math.max(0, Number((cashPaid - remainingAfterElectronic).toFixed(2)));

  return {
    cashPaid,
    electronicPaid,
    totalPaid,
    changeGiven,
    remaining: 0,
  };
}

/**
 * Cálculo de vista previa en vivo (sin lanzar errores mientras el cajero escribe).
 */
export function previewPayments(total: number, payments: SalePayment[]): PaymentValidationResult & {
  hasElectronicOverpay: boolean;
} {
  const safeTotal = Math.max(0, Number(total.toFixed(2)));
  const cashPaid = Number(
    payments
      .filter((p) => p.method === 'efectivo')
      .reduce((acc, p) => acc + Math.max(0, Number(p.amount) || 0), 0)
      .toFixed(2)
  );
  const electronicPaid = Number(
    payments
      .filter((p) => p.method !== 'efectivo')
      .reduce((acc, p) => acc + Math.max(0, Number(p.amount) || 0), 0)
      .toFixed(2)
  );
  const totalPaid = Number((cashPaid + electronicPaid).toFixed(2));
  const hasElectronicOverpay = electronicPaid > safeTotal + 0.01;
  const remainingAfterElectronic = Math.max(0, Number((safeTotal - electronicPaid).toFixed(2)));
  const changeGiven = hasElectronicOverpay
    ? 0
    : Math.max(0, Number((cashPaid - remainingAfterElectronic).toFixed(2)));
  const remaining = Math.max(0, Number((safeTotal - totalPaid).toFixed(2)));

  return {
    cashPaid,
    electronicPaid,
    totalPaid,
    changeGiven,
    remaining,
    hasElectronicOverpay,
  };
}

/**
 * Costo promedio ponderado al ingresar una compra.
 * Si el stock actual es <= 0, adopta el nuevo costo unitario (si > 0).
 */
export function calculateWeightedAverageCost(
  currentStock: number,
  currentCost: number,
  addedQuantity: number,
  newUnitCost: number
): number {
  const safeAdded = Number(addedQuantity) || 0;
  const safeNewCost = Math.max(0, Number(newUnitCost) || 0);
  const safeCurCost = Math.max(0, Number(currentCost) || 0);
  if (safeAdded <= 0) return Number(safeCurCost.toFixed(2));
  const safeCurStock = Number(currentStock) || 0;
  if (safeCurStock <= 0) {
    return Number((safeNewCost > 0 ? safeNewCost : safeCurCost).toFixed(2));
  }
  const weighted = (safeCurStock * safeCurCost + safeAdded * safeNewCost) / (safeCurStock + safeAdded);
  return Number(weighted.toFixed(2));
}
