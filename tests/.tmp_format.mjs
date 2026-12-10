
    import crypto from 'node:crypto';
    export { calculateGrossMarginPercent, calculateMarkupPercent } from './.tmp_posCalculations.mjs';
    export function generateUUID() { return crypto.randomUUID(); }
    export function getDeviceId() {
      const key = 'mi_almacen_device_id';
      let id = globalThis.localStorage.getItem(key);
      if (!id) {
        id = 'dev_' + crypto.randomUUID().slice(0, 8);
        globalThis.localStorage.setItem(key, id);
      }
      return id;
    }
    export function generateReceiptNumber() { return 'INT-TEST-' + Math.floor(100 + Math.random() * 900); }
  