
export function formatARS(value) {
  return '$' + Number(value || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function formatDateTimeAR(iso) {
  return new Date(iso).toLocaleString('es-AR');
}
export function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
export function generateUUID() {
  return globalThis.crypto.randomUUID();
}
export function getDeviceId() {
  return 'DEV-TEST-01';
}
