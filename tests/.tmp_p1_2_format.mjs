
let seq = 0;
export function generateUUID() {
  seq += 1;
  return '00000000-0000-4000-8000-' + String(seq).padStart(12, '0');
}
export function getDeviceId() {
  return 'term-p1-2';
}
export function calculateGrossMarginPercent(cost, sale) { return sale > 0 ? Number((((sale - cost) / sale) * 100).toFixed(2)) : 0; }
export function calculateMarkupPercent(cost, sale) { return cost > 0 ? Number((((sale - cost) / cost) * 100).toFixed(2)) : 0; }
export function generateReceiptNumber() {
  return 'T-' + String(seq + 1).padStart(6, '0');
}
