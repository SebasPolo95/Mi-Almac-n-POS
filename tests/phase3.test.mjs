import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function loadPureTsModule(relPath) {
  const fullPath = path.resolve(process.cwd(), relPath);
  let code = fs.readFileSync(fullPath, 'utf8');
  code = code.replace(/import\s+\{[^}]+\}\s+from\s+['"][^'"]+['"];?/g, '');
  code = code.replace(/export\s+interface\s+\w+\s*(?:extends\s+[^{]+)?\{[\s\S]*?\n\}/g, '');
  code = code.replace(/export\s+type\s+\w+\s*=[\s\S]*?;/g, '');
  code = code.replace(/export\s+const\s+(\w+)\s*:\s*[^=]+=/g, 'export const $1 =');
  code = code.replace(
    /function\s+(\w+)\(([^)]*)\)\s*:\s*(?:\w+\s*&\s*\{[^}]+\}|[^{]+)\{/g,
    (_, fn, args) => {
      const cleanArgs = args
        .split(',')
        .map((a) => a.trim().split(':')[0].replace(/\?$/, '').trim())
        .filter(Boolean)
        .join(', ');
      return `function ${fn}(${cleanArgs}) {`;
    }
  );
  // Eliminar casts simples de TypeScript como "as Sale" o "as Product"
  code = code.replace(/\s+as\s+(?:Sale|InventoryMovement|Product)\b/g, '');
  const tmpFile = path.resolve(process.cwd(), `tests/.tmp_${path.basename(relPath, '.ts')}.mjs`);
  fs.writeFileSync(tmpFile, code, 'utf8');
  return import(pathToFileURL(tmpFile).href);
}

const merge = await loadPureTsModule('src/sync/syncMerge.ts');

test('SyncMerge: preserva ventas y movimientos offline pendientes al recibir stock remoto', () => {
  const remoteProduct = {
    id: 'prod-1',
    name: 'Yerba Mate 1kg',
    barcode: '7790001',
    internal_code: 'YM1',
    category: 'Almacén',
    cost_price: 2000,
    sale_price: 3000,
    margin_percent: 33.33,
    stock: 20, // Stock en servidor antes de recibir ventas offline
    min_stock: 5,
    supplier: 'Distribuidora',
    active: true,
    version: 2,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-09T10:00:00Z',
  };

  const pendingQueue = [
    {
      id: 'tx-1',
      client_tx_id: 'tx-1',
      entity_type: 'sale',
      status: 'pending',
      attempts: 0,
      created_at: '2026-12-09T11:00:00Z',
      updated_at: '2026-12-09T11:00:00Z',
      payload: {
        items: [{ product_id: 'prod-1', quantity: 3 }],
      },
    },
    {
      id: 'tx-2',
      client_tx_id: 'tx-2',
      entity_type: 'inventory_movement',
      status: 'failed',
      attempts: 1,
      created_at: '2026-12-09T11:05:00Z',
      updated_at: '2026-12-09T11:05:00Z',
      payload: {
        product_id: 'prod-1',
        quantity_delta: 5,
      },
    },
    {
      id: 'tx-conflict',
      client_tx_id: 'tx-conflict',
      entity_type: 'sale',
      status: 'conflict', // Ya sincronizada con conflicto: no debe volver a restar
      attempts: 1,
      created_at: '2026-12-09T10:30:00Z',
      updated_at: '2026-12-09T10:30:00Z',
      payload: {
        items: [{ product_id: 'prod-1', quantity: 10 }],
      },
    },
  ];

  const merged = merge.mergeRemoteProductWithLocal(remoteProduct, undefined, pendingQueue);
  // 20 (remoto) - 3 (venta pending) + 5 (entrada failed) = 22
  assert.equal(merged.stock, 22);
});

test('SyncMerge: conserva precios locales si hay product_upsert pendiente sin sincronizar', () => {
  const remote = {
    id: 'prod-2',
    name: 'Aceite 900ml',
    sale_price: 1800,
    cost_price: 1200,
    stock: 10,
  };
  const local = {
    id: 'prod-2',
    name: 'Aceite 900ml',
    sale_price: 2100,
    cost_price: 1400,
    stock: 8,
  };
  const queue = [
    {
      id: 'tx-up',
      client_tx_id: 'tx-up',
      entity_type: 'product_upsert',
      status: 'pending',
      payload: { id: 'prod-2' },
    },
  ];
  const merged = merge.mergeRemoteProductWithLocal(remote, local, queue);
  assert.equal(merged.sale_price, 2100);
  assert.equal(merged.stock, 10);
});

test('Backend invariants: POST /productos no sobrescribe stock_actual en UPDATE y sync_venta usa advisory lock', () => {
  const routes = fs.readFileSync(path.resolve(process.cwd(), 'backend/src/routes.ts'), 'utf8');
  const upsertBlock = routes.slice(
    routes.indexOf('ON CONFLICT (id) DO UPDATE SET'),
    routes.indexOf('ON CONFLICT (id) DO UPDATE SET') + 500
  );
  assert.equal(upsertBlock.includes('stock_actual = EXCLUDED.stock_actual'), false);
  assert.equal(routes.includes('pg_advisory_xact_lock(hashtext($1))'), true);
  assert.equal(routes.includes('synced_with_stock_conflict'), true);
});
