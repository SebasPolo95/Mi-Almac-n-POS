
    import crypto from 'node:crypto';
    export { calculateGrossMarginPercent, calculateMarkupPercent } from './.tmp_p5_calc.mjs';
    export function generateUUID() { return crypto.randomUUID(); }
    export function getDeviceId() { return 'dev_phase5_test'; }
    export function generateReceiptNumber() { return 'INT-P5-' + Math.floor(100 + Math.random() * 900); }
  