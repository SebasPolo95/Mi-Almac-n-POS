


function str(v, fallback = '') {
  return typeof v === 'string' ? v : v != null ? String(v) : fallback;
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function mapRemoteSale(row) {
  const rawItems = Array.isArray(row.items) ? (row.items) : [];
  const rawPayments = Array.isArray(row.pagos) ? (row.pagos) : [];

  const items = rawItems.map((it) => ({
    id: str(it.id),
    product_id: str(it.producto_id),
    product_name: str(it.producto_nombre),
    barcode: '',
    quantity: num(it.cantidad),
    unit_price: num(it.precio_unitario),
    unit_cost: num(it.costo_unitario, 0),
    discount: num(it.descuento, 0),
    subtotal: num(it.subtotal),
  }));

  const payments = rawPayments.map((p) => ({
    method: str(p.metodo, 'efectivo'),
    amount: num(p.monto),
  }));

  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    receipt_number: str(row.numero_comprobante),
    cash_session_id: row.sesion_caja_id ? str(row.sesion_caja_id) : null,
    customer_id: row.cliente_id ? str(row.cliente_id) : null,
    device_id: str(row.device_id),
    user_name: str(row.usuario_nombre),
    items,
    payments,
    subtotal: num(row.subtotal),
    discount_total: num(row.descuento_total, 0),
    total: num(row.total),
    total_cost: num(row.costo_total, 0),
    change_given: num(row.vuelto_entregado, 0),
    status: str(row.estado, 'completed'),
    void_reason: row.motivo_anulacion ? str(row.motivo_anulacion) : undefined,
    synced: true,
    created_at: str(row.creado_en_cliente || row.creado_en),
  };
}

export function mapRemoteSaleReturn(row) {
  const rawItems = Array.isArray(row.items) ? (row.items) : [];
  const items = rawItems.map((it) => ({
    sale_item_id: str(it.venta_item_id),
    sale_id: str(row.venta_id),
    product_id: str(it.producto_id),
    product_name: str(it.producto_nombre),
    quantity: num(it.cantidad),
    unit_price: num(it.precio_unitario),
    unit_cost: num(it.costo_unitario, 0),
    discount: num(it.descuento_original, 0),
    refund_amount: num(it.monto_reintegro),
  }));

  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    sale_id: str(row.venta_id),
    receipt_number: str(row.numero_comprobante || row.receipt_number || ''),
    device_id: str(row.device_id),
    user_name: str(row.usuario_nombre),
    reason: str(row.motivo),
    items,
    total_refund: num(row.monto_total),
    credit_refund_amount: num(row.monto_cta_cte, 0),
    cash_refund_amount: num(row.monto_efectivo_otro, 0),
    synced: true,
    created_at: str(row.creado_en_cliente || row.creado_en),
  };
}

export function mapRemotePurchase(row) {
  const rawItems = Array.isArray(row.items) ? (row.items) : [];
  const items = rawItems.map((it) => ({
    id: str(it.id),
    product_id: str(it.producto_id),
    product_name: str(it.producto_nombre),
    quantity: num(it.cantidad),
    unit_cost: num(it.costo_unitario),
    subtotal: num(it.subtotal),
  }));

  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    supplier_id: str(row.proveedor_id),
    supplier_name: str(row.proveedor_nombre),
    invoice_number: str(row.numero_comprobante),
    items,
    total: num(row.total),
    initial_payment: num(row.monto_pagado_inicial, 0),
    initial_payment_method: str(row.metodo_pago_inicial, 'efectivo'),
    notes: str(row.notas),
    device_id: str(row.device_id),
    user_name: str(row.usuario_nombre),
    synced: true,
    created_at: str(row.creado_en_cliente || row.creado_en),
  };
}

export function mapRemoteCashSession(row) {
  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    device_id: row.device_id ? str(row.device_id) : undefined,
    opened_by: str(row.usuario_apertura),
    opened_at: str(row.abierta_en),
    opening_amount: num(row.monto_inicial),
    closed_by: row.usuario_cierre ? str(row.usuario_cierre) : undefined,
    closed_at: row.cerrada_en ? str(row.cerrada_en) : undefined,
    expected_cash: row.efectivo_esperado != null ? num(row.efectivo_esperado) : undefined,
    counted_cash: row.efectivo_contado != null ? num(row.efectivo_contado) : undefined,
    difference: row.diferencia != null ? num(row.diferencia) : undefined,
    status: str(row.estado, 'open'),
    notes: str(row.notas),
    close_snapshot: (row.resumen_cierre) || undefined,
    synced: true,
  };
}

export function mapRemoteCashMovementFromAudit(row) {
  const action = str(row.accion).toUpperCase();
  let type = 'expense';
  if (action === 'CAJA_INCOME') type = 'income';
  else if (action === 'CAJA_WITHDRAWAL') type = 'withdrawal';

  const det = (row.detalle && typeof row.detalle === 'object' ? row.detalle : {});

  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    session_id: str(row.entidad_id),
    type,
    amount: num(det.monto),
    payment_method: str(det.metodo, 'efectivo'),
    reason: str(det.motivo),
    user_name: str(row.usuario_nombre),
    synced: true,
    created_at: str(row.creado_en),
  };
}

export function mapRemoteInventoryMovement(row) {
  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    product_id: str(row.producto_id),
    product_name: str(row.producto_nombre || ''),
    type: str(row.tipo, 'adjustment'),
    quantity_delta: num(row.cantidad_delta),
    previous_stock: num(row.stock_anterior),
    new_stock: num(row.stock_nuevo),
    unit_cost: row.costo_unitario != null ? num(row.costo_unitario) : undefined,
    reason: str(row.motivo),
    user_name: str(row.usuario_nombre),
    authorized_negative: Boolean(row.autorizado_negativo),
    synced: true,
    created_at: str(row.creado_en),
  };
}

export function mapRemoteSupplierMovement(row) {
  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    supplier_id: str(row.proveedor_id),
    type: str(row.tipo, 'payment'),
    amount: num(row.monto),
    previous_balance: num(row.saldo_anterior),
    new_balance: num(row.saldo_nuevo),
    payment_method: str(row.metodo_pago, 'efectivo'),
    purchase_id: row.compra_id ? str(row.compra_id) : null,
    cash_session_id: row.sesion_caja_id ? str(row.sesion_caja_id) : null,
    reason: str(row.motivo),
    device_id: str(row.device_id),
    user_name: str(row.usuario_nombre),
    synced: true,
    created_at: str(row.creado_en_cliente || row.creado_en),
  };
}

export function mapRemoteCustomerMovement(row) {
  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    customer_id: str(row.cliente_id),
    type: str(row.tipo, 'charge'),
    amount: num(row.monto),
    previous_balance: num(row.saldo_anterior),
    new_balance: num(row.saldo_nuevo),
    payment_method: str(row.metodo_pago, 'efectivo'),
    sale_id: row.venta_id ? str(row.venta_id) : null,
    return_id: row.devolucion_id ? str(row.devolucion_id) : null,
    cash_session_id: row.sesion_caja_id ? str(row.sesion_caja_id) : null,
    reason: str(row.motivo),
    due_date: row.fecha_vencimiento ? str(row.fecha_vencimiento) : null,
    device_id: str(row.device_id),
    user_name: str(row.usuario_nombre),
    synced: true,
    created_at: str(row.creado_en_cliente || row.creado_en),
  };
}

export function mapRemoteAuditLog(row) {
  return {
    id: str(row.id),
    client_tx_id: str(row.client_tx_id),
    action: str(row.accion),
    entity_type: str(row.entidad, 'sale'),
    entity_id: str(row.entidad_id),
    details: (row.detalle && typeof row.detalle === 'object' ? row.detalle : {}),
    device_id: row.device_id ? str(row.device_id) : '',
    user_name: str(row.usuario_nombre),
    synced: true,
    created_at: str(row.creado_en),
  };
}



export function mapConsolidatedReportsPayload(raw) {
  const arr = (k) => (Array.isArray(raw[k]) ? raw[k] : []);
  return {
    ventas: arr('ventas').map(mapRemoteSale),
    devoluciones: arr('devoluciones').map(mapRemoteSaleReturn),
    compras: arr('compras').map(mapRemotePurchase),
    sesiones_caja: arr('sesiones_caja').map(mapRemoteCashSession),
    movimientos_caja: arr('movimientos_caja').map(mapRemoteCashMovementFromAudit),
    movimientos_inventario: arr('movimientos_inventario').map(mapRemoteInventoryMovement),
    movimientos_proveedor: arr('movimientos_proveedor').map(mapRemoteSupplierMovement),
    movimientos_cuenta_corriente: arr('movimientos_cuenta_corriente').map(mapRemoteCustomerMovement),
  };
}
