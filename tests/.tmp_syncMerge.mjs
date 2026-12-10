

/**
 * Calcula el delta de stock pendiente en sync_queue para un producto dado,
 * de modo que al descargar el catálogo remoto no se pise el stock descontado/ajustado offline.
 */
export function computePendingStockDelta(productId, queue) {
  let delta = 0;
  for (const item of queue) {
    if (item.status === 'synced' || item.status === 'conflict') continue;

    if (item.entity_type === 'sale') {
      const sale = item.payload;
      for (const it of sale.items || []) {
        if (it.product_id === productId) {
          delta -= Number(it.quantity) || 0;
        }
      }
    } else if (item.entity_type === 'inventory_movement') {
      const mov = item.payload;
      if (mov.product_id === productId) {
        delta += Number(mov.quantity_delta) || 0;
      }
    }
  }
  return Number(delta.toFixed(3));
}

/**
 * Combina un producto remoto del servidor con el estado local y los deltas pendientes en cola.
 * Si el producto local tiene un product_upsert pendiente sin sincronizar, conserva los precios locales.
 */
export function mergeRemoteProductWithLocal(remote, local, queue) {
  const hasPendingUpsert = queue.some(
    (q) =>
      (q.status === 'pending' || q.status === 'failed' || q.status === 'processing') &&
      q.entity_type === 'product_upsert' &&
      (q.payload)?.id === remote.id
  );

  const pendingDelta = computePendingStockDelta(remote.id, queue);
  const adjustedStock = Number((Number(remote.stock) + pendingDelta).toFixed(3));

  if (hasPendingUpsert && local) {
    return {
      ...local,
      stock: adjustedStock,
    };
  }

  return {
    ...remote,
    cost_price: remote.cost_price ?? local?.cost_price ?? 0,
    margin_percent: remote.margin_percent ?? local?.margin_percent ?? 0,
    markup_percent: remote.markup_percent ?? local?.markup_percent ?? 0,
    stock: adjustedStock,
  };
}
