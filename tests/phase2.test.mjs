import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Carga módulos TypeScript puros eliminando anotaciones de tipos para ejecutarlos con Node --test
function loadPureTsModule(relPath) {
  const fullPath = path.resolve(process.cwd(), relPath);
  let code = fs.readFileSync(fullPath, 'utf8');

  code = code.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?/g, '');
  code = code.replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/export\s+const\s+(\w+)\s*:\s*[^=]+=/g, 'export const $1 =');
  // Soporta tipos de retorno simples o intersecciones como PaymentValidationResult & { ... }
  code = code.replace(
    /function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\s*\{/g,
    (_, fn, args) => {
      const cleanArgs = args
        .split(',')
        .map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim())
        .filter(Boolean)
        .join(', ');
      return `function ${fn}(${cleanArgs}) {`;
    }
  );
  code = code.replace(/function\s+isValidUserRole\(([^)]*)\)\s*:\s*role is UserRole\s*\{/g, 'function isValidUserRole(role) {');

  const tmpFile = path.resolve(process.cwd(), `tests/.tmp_${path.basename(relPath, '.ts')}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  return import(pathToFileURL(tmpFile).href);
}

const calc = await loadPureTsModule('src/utils/posCalculations.ts');
const perms = await loadPureTsModule('src/services/authPermissions.ts');

test('Pagos: pago exacto en efectivo devuelve vuelto 0', () => {
  const res = calc.validateAndComputePayments(1500, [{ method: 'efectivo', amount: 1500 }]);
  assert.equal(res.totalPaid, 1500);
  assert.equal(res.changeGiven, 0);
});

test('Pagos: pago superior en efectivo calcula vuelto correcto', () => {
  const res = calc.validateAndComputePayments(1350, [{ method: 'efectivo', amount: 2000 }]);
  assert.equal(res.cashPaid, 2000);
  assert.equal(res.changeGiven, 650);
});

test('Pagos: pago combinado (MP + efectivo) calcula vuelto solo sobre efectivo', () => {
  const res = calc.validateAndComputePayments(2000, [
    { method: 'mercadopago', amount: 1200 },
    { method: 'efectivo', amount: 1000 },
  ]);
  assert.equal(res.electronicPaid, 1200);
  assert.equal(res.cashPaid, 1000);
  assert.equal(res.changeGiven, 200);
});

test('Pagos: rechaza pago electrónico superior al total', () => {
  assert.throws(
    () => calc.validateAndComputePayments(1000, [{ method: 'transferencia', amount: 1200 }]),
    /no pueden superar el total/i
  );
});

test('Pagos: rechaza suma de pagos menor al total', () => {
  assert.throws(
    () =>
      calc.validateAndComputePayments(1000, [
        { method: 'debito', amount: 500 },
        { method: 'efectivo', amount: 400 },
      ]),
    /menor al total/i
  );
});

test('Margen y Recargo: diferencia recargo sobre costo (50%) de margen bruto sobre venta (33.33%)', () => {
  assert.equal(calc.calculateMarkupPercent(100, 150), 50);
  assert.equal(calc.calculateGrossMarginPercent(100, 150), 33.33);
  assert.equal(calc.calculateSalePriceFromMarkup(100, 50), 150);
});

test('Permisos: roles unificados y denegación total para rol desconocido', () => {
  assert.equal(perms.getPermissionsForRole('admin').canManageBackups, true);
  assert.equal(perms.getPermissionsForRole('encargado').canVoidSales, true);
  assert.equal(perms.getPermissionsForRole('encargado').canManageSettings, false);
  assert.equal(perms.getPermissionsForRole('cajero').canSell, true);
  assert.equal(perms.getPermissionsForRole('cajero').canViewCosts, false);
  assert.equal(perms.getPermissionsForRole('repositor').canAdjustStock, true);
  assert.equal(perms.getPermissionsForRole('repositor').canSell, false);
  assert.equal(perms.getPermissionsForRole('auditor').canViewAudit, true);
  assert.equal(perms.getPermissionsForRole('auditor').canSell, false);

  const unknown = perms.getPermissionsForRole('rol_inventado');
  assert.equal(unknown.canSell, false);
  assert.equal(unknown.canManageCash, false);
  assert.equal(unknown.canManageSettings, false);
});
