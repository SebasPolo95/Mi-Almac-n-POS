import { idbDelete, idbGetAll, idbPut } from '../db/indexedDb';
import {
  AuditLog,
  CashMovement,
  CashSession,
  InventoryMovement,
  Product,
  Sale,
  StoreSettings,
  SyncQueueItem,
} from '../types';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';

export interface SyncRunResult {
  processed: number;
  succeeded: number;
  conflicts: number;
  failed: number;
  message: string;
}

export async function runSyncQueue(): Promise<SyncRunResult> {
  if (!navigator.onLine) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: 0,
      failed: 0,
      message: 'Sin conexión a internet. Las operaciones quedan resguardadas en IndexedDB.',
    };
  }

  if (!isSupabaseConfigured || !supabase) {
    return {
      processed: 0,
      succeeded: 0,
      conflicts: 0,
      failed: 0,
      message: 'Modo local activo (Supabase aún no configurado).',
    };
  }

  const queue = await idbGetAll<SyncQueueItem>('sync_queue');
  const pending = queue
    .filter((q) => q.status === 'pending' || q.status === 'error')
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  let succeeded = 0;
  let conflicts = 0;
  let failed = 0;

  for (const item of pending) {
    try {
      await idbPut('sync_queue', { ...item, status: 'syncing', updated_at: new Date().toISOString() });

      if (item.entity_type === 'sale') {
        const sale = item.payload as Sale & { allow_negative_stock?: boolean };
        const { data, error } = await supabase.rpc('sync_process_sale', { payload: sale });
        if (error) throw error;

        if (data?.status === 'synced_with_stock_conflict') {
          conflicts++;
          await idbPut('sync_queue', {
            ...item,
            status: 'conflict',
            attempts: item.attempts + 1,
            conflict_details: data.conflicts,
            last_error: 'Venta sincronizada con diferencia de stock en servidor.',
            updated_at: new Date().toISOString(),
          });
          await idbPut('sales', { ...sale, synced: true });
          continue;
        }

        await idbPut('sales', { ...sale, synced: true });
      } else if (item.entity_type === 'sale_void') {
        const sale = item.payload as Sale;
        const { error } = await supabase
          .from('sales')
          .update({ status: sale.status, void_reason: sale.void_reason })
          .eq('client_tx_id', sale.client_tx_id);
        if (error) throw error;
        await idbPut('sales', { ...sale, synced: true });
      } else if (item.entity_type === 'product_upsert') {
        const product = item.payload as Product;
        const { error } = await supabase.from('products').upsert(product, { onConflict: 'id' });
        if (error) throw error;
      } else if (item.entity_type === 'inventory_movement') {
        const mov = item.payload as InventoryMovement;
        const { error } = await supabase
          .from('inventory_movements')
          .upsert(
            {
              id: mov.id,
              client_tx_id: mov.client_tx_id,
              product_id: mov.product_id,
              type: mov.type,
              quantity_delta: mov.quantity_delta,
              previous_stock: mov.previous_stock,
              new_stock: mov.new_stock,
              unit_cost: mov.unit_cost,
              supplier: mov.supplier,
              reason: mov.reason,
              user_name: mov.user_name,
              authorized_negative: mov.authorized_negative,
              created_at: mov.created_at,
            },
            { onConflict: 'client_tx_id' }
          );
        if (error) throw error;
        await idbPut('inventory_movements', { ...mov, synced: true });
      } else if (item.entity_type === 'cash_session') {
        const session = item.payload as CashSession;
        const { error } = await supabase.from('cash_sessions').upsert(
          {
            id: session.id,
            client_tx_id: session.client_tx_id,
            opened_by: session.opened_by,
            opened_at: session.opened_at,
            opening_amount: session.opening_amount,
            closed_by: session.closed_by,
            closed_at: session.closed_at,
            expected_cash: session.expected_cash,
            counted_cash: session.counted_cash,
            difference: session.difference,
            status: session.status,
            notes: session.notes,
          },
          { onConflict: 'id' }
        );
        if (error) throw error;
        await idbPut('cash_sessions', { ...session, synced: true });
      } else if (item.entity_type === 'cash_movement') {
        const cm = item.payload as CashMovement;
        const { error } = await supabase.from('cash_movements').upsert(
          {
            id: cm.id,
            client_tx_id: cm.client_tx_id,
            session_id: cm.session_id,
            type: cm.type,
            amount: cm.amount,
            payment_method: cm.payment_method,
            reason: cm.reason,
            user_name: cm.user_name,
            created_at: cm.created_at,
          },
          { onConflict: 'client_tx_id' }
        );
        if (error) throw error;
        await idbPut('cash_movements', { ...cm, synced: true });
      } else if (item.entity_type === 'audit_log') {
        const log = item.payload as AuditLog;
        const { error } = await supabase.from('audit_logs').upsert(
          {
            id: log.id,
            client_tx_id: log.client_tx_id,
            action: log.action,
            entity_type: log.entity_type,
            entity_id: log.entity_id,
            details: log.details,
            user_name: log.user_name,
            created_at: log.created_at,
          },
          { onConflict: 'client_tx_id' }
        );
        if (error) throw error;
        await idbPut('audit_logs', { ...log, synced: true });
      } else if (item.entity_type === 'store_settings') {
        const st = item.payload as StoreSettings;
        const { error } = await supabase.from('store_settings').upsert({
          id: st.id,
          store_name: st.store_name,
          address: st.address,
          phone: st.phone,
          cuit_internal: st.cuit_internal,
          ticket_footer: st.ticket_footer,
          allow_negative_stock: st.allow_negative_stock,
          updated_at: st.updated_at,
        });
        if (error) throw error;
      }

      // Confirmada la recepción en el servidor, eliminamos de la cola pendiente
      await idbDelete('sync_queue', item.id);
      succeeded++;
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : 'Error de red o servidor';
      await idbPut('sync_queue', {
        ...item,
        status: 'error',
        attempts: item.attempts + 1,
        last_error: message,
        updated_at: new Date().toISOString(),
      });
    }
  }

  return {
    processed: pending.length,
    succeeded,
    conflicts,
    failed,
    message:
      pending.length === 0
        ? 'Todo sincronizado.'
        : `Sincronizadas: ${succeeded}, Conflictos: ${conflicts}, Pendientes por error: ${failed}.`,
  };
}

export async function pullCatalogFromSupabase(): Promise<number> {
  if (!navigator.onLine || !isSupabaseConfigured || !supabase) return 0;
  const { data, error } = await supabase.from('products').select('*');
  if (error || !data) return 0;
  for (const row of data) {
    await idbPut('products', row as Product);
  }
  return data.length;
}
