
  import crypto from 'node:crypto';
  export function generateUUID() { return crypto.randomUUID(); }
  export function getDeviceId() { return 'dev-test-1'; }
  export function formatARS(amount) { return '$' + Number(amount || 0).toFixed(2); }
  export function formatDateTimeAR(iso) { return String(iso); }
  export function calculateGrossMarginPercent(cost, sale) { return sale > 0 ? Number((((sale - cost) / sale) * 100).toFixed(2)) : 0; }
  export function calculateMarkupPercent(cost, sale) { return cost > 0 ? Number((((sale - cost) / cost) * 100).toFixed(2)) : 0; }
  export function generateReceiptNumber() { return '0001-' + Date.now(); }
  