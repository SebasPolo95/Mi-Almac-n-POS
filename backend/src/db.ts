import pg from 'pg';

const { Pool, Client } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL || process.env.DIRECT_DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30000,
});

pool.on('error', (err) => {
  console.error('Error inesperado en pool PostgreSQL:', err.message);
});

export async function checkDatabaseHealth(): Promise<{ ok: boolean; latency_ms: number; error?: string }> {
  const started = Date.now();
  try {
    await pool.query('SELECT 1');
    return { ok: true, latency_ms: Date.now() - started };
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Error de conexión a base de datos';
    const safe = raw.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, 'postgres://[REDACTED]');
    return { ok: false, latency_ms: Date.now() - started, error: safe };
  }
}

export async function startRealtimeListener(onEvent: (payload: string) => void): Promise<void> {
  const directUrl = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!directUrl) return;

  let reconnectTimer: NodeJS.Timeout | null = null;

  const connectAndListen = async () => {
    const client = new Client({ connectionString: directUrl });
    try {
      await client.connect();
      await client.query('LISTEN pos_realtime');
      console.log('Listener PostgreSQL LISTEN pos_realtime activo.');

      client.on('notification', (msg) => {
        if (msg.channel === 'pos_realtime' && msg.payload) {
          onEvent(msg.payload);
        }
      });

      const scheduleReconnect = (reason: string) => {
        console.warn(`Desconexión en listener LISTEN/NOTIFY (${reason}). Reintentando en 5s...`);
        client.removeAllListeners();
        client.end().catch(() => {});
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectAndListen();
          }, 5000);
        }
      };

      client.on('error', (err) => scheduleReconnect(err.message));
      client.on('end', () => scheduleReconnect('connection ended'));
    } catch (err) {
      console.error('Error conectando listener LISTEN/NOTIFY:', (err as Error).message);
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectAndListen();
        }, 5000);
      }
    }
  };

  await connectAndListen();
}
