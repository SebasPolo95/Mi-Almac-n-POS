import express from 'express';
import cors from 'cors';
import http from 'http';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { router, wsTicketStore } from './routes.js';
import { AuthUser, ensureInitialAdmin, getJwtSecretForWs } from './auth.js';
import { ensureBucket } from './storage.js';
import { checkDatabaseHealth, pool, startRealtimeListener } from './db.js';
import { sanitizeErrorMessage } from './backupService.js';
import { startBackendMaintenanceScheduler } from './maintenanceService.js';

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY ? (process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY) : 'loopback');

const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:4173,http://localhost,https://localhost,capacitor://localhost,https://sebaspolo95.github.io')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origen no permitido por CORS: ${origin}`));
    },
    credentials: true,
  })
);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '5mb' }));

app.get('/health', async (_req, res) => {
  const db = await checkDatabaseHealth();
  if (!db.ok) {
    res.status(503).json({
      ok: false,
      service: 'mi-almacen-pos-backend',
      db_latency_ms: db.latency_ms,
      error: db.error || 'Base de datos no disponible',
    });
    return;
  }
  res.json({ ok: true, service: 'mi-almacen-pos-backend', db_latency_ms: db.latency_ms });
});
app.use('/api', router);

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.message?.startsWith('Origen no permitido por CORS')) {
    res.status(403).json({ error: 'Origen no permitido por CORS.' });
    return;
  }
  res.status(500).json({ error: sanitizeErrorMessage(err) });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/realtime' });

type HeartbeatWebSocket = WebSocket & {
  isAlive?: boolean;
  authContext?: { userId: string; jti?: string; tokenVersion?: number };
};

async function verifyWsSessionActive(ctx: { userId: string; jti?: string; tokenVersion?: number }): Promise<boolean> {
  if (ctx.jti) {
    const { rows: revRows } = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [ctx.jti]);
    if (revRows.length > 0) return false;
  }
  const { rows: userRows } = await pool.query(
    'SELECT activo, token_version FROM perfiles_usuario WHERE id = $1',
    [ctx.userId]
  );
  if (
    userRows.length === 0 ||
    !userRows[0].activo ||
    (ctx.tokenVersion !== undefined && Number(userRows[0].token_version) !== Number(ctx.tokenVersion))
  ) {
    return false;
  }
  return true;
}

wss.on('connection', async (ws: HeartbeatWebSocket, req) => {
  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const ticket = reqUrl.searchParams.get('ticket') || '';
    const authHeader = req.headers.authorization || '';
    let authCtx: { userId: string; jti?: string; tokenVersion?: number } | null = null;

    if (ticket) {
      const consumed = wsTicketStore.consume(ticket);
      if (!consumed) {
        ws.close(4003, 'Ticket WebSocket inválido o expirado');
        return;
      }
      authCtx = {
        userId: consumed.userId,
        jti: consumed.jti,
        tokenVersion: consumed.tokenVersion,
      };
    } else if (authHeader.startsWith('Bearer ')) {
      const decoded = jwt.verify(authHeader.slice(7), getJwtSecretForWs()) as AuthUser;
      authCtx = {
        userId: decoded.id,
        jti: decoded.jti,
        tokenVersion: decoded.token_version,
      };
    } else {
      ws.close(4001, 'Ticket WebSocket requerido');
      return;
    }

    const active = await verifyWsSessionActive(authCtx);
    if (!active) {
      ws.close(4003, 'Sesión revocada o usuario desactivado');
      return;
    }

    ws.authContext = authCtx;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
  } catch {
    ws.close(4003, 'Autenticación WebSocket inválida');
  }
});

const wsHeartbeatTimer = setInterval(async () => {
  for (const client of wss.clients) {
    const hbClient = client as HeartbeatWebSocket;
    if (hbClient.isAlive === false) {
      hbClient.terminate();
      continue;
    }
    if (hbClient.authContext) {
      const stillValid = await verifyWsSessionActive(hbClient.authContext).catch(() => false);
      if (!stillValid) {
        hbClient.close(4003, 'Sesión revocada o expirada');
        continue;
      }
    }
    hbClient.isAlive = false;
    hbClient.ping();
  }
}, 30000);

function broadcastRealtime(payload: string) {
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

const PORT = Number(process.env.PORT || 4000);

let stopMaintenanceScheduler: (() => void) | null = null;

server.listen(PORT, async () => {
  console.log(`MI ALMACÉN POS Backend corriendo en http://localhost:${PORT}`);
  await ensureInitialAdmin();
  await ensureBucket();
  await startRealtimeListener(broadcastRealtime);
  stopMaintenanceScheduler = startBackendMaintenanceScheduler();
});

let shuttingDown = false;
function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Recibido ${signal}. Cerrando servidor ordenadamente...`);
  clearInterval(wsHeartbeatTimer);
  if (stopMaintenanceScheduler) {
    stopMaintenanceScheduler();
    stopMaintenanceScheduler = null;
  }
  wss.close(() => {
    server.close(() => {
      pool
        .end()
        .catch(() => {})
        .finally(() => process.exit(0));
    });
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
