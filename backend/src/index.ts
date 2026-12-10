import express from 'express';
import cors from 'cors';
import http from 'http';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { router } from './routes.js';
import { AuthUser, ensureInitialAdmin, getJwtSecretForWs } from './auth.js';
import { ensureBucket } from './storage.js';
import { checkDatabaseHealth, pool, startRealtimeListener } from './db.js';

const app = express();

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
  const safeMessage = (err?.message || 'Error interno del servidor')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, 'postgres://[REDACTED]');
  if (safeMessage.startsWith('Origen no permitido por CORS')) {
    res.status(403).json({ error: safeMessage });
    return;
  }
  res.status(500).json({ error: safeMessage });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/realtime' });

type HeartbeatWebSocket = WebSocket & { isAlive?: boolean };

wss.on('connection', async (ws: HeartbeatWebSocket, req) => {
  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const token = reqUrl.searchParams.get('token') || '';
    if (!token) {
      ws.close(4001, 'Token requerido');
      return;
    }
    const decoded = jwt.verify(token, getJwtSecretForWs()) as AuthUser;
    if (decoded.jti) {
      const { rows: revRows } = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [decoded.jti]);
      if (revRows.length > 0) {
        ws.close(4003, 'Sesión revocada');
        return;
      }
    }
    const { rows: userRows } = await pool.query(
      'SELECT activo, token_version FROM perfiles_usuario WHERE id = $1',
      [decoded.id]
    );
    if (
      userRows.length === 0 ||
      !userRows[0].activo ||
      (decoded.token_version !== undefined && userRows[0].token_version !== decoded.token_version)
    ) {
      ws.close(4003, 'Sesión inválida o usuario desactivado');
      return;
    }
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
  } catch {
    ws.close(4003, 'Token inválido');
  }
});

const wsHeartbeatTimer = setInterval(() => {
  for (const client of wss.clients) {
    const hbClient = client as HeartbeatWebSocket;
    if (hbClient.isAlive === false) {
      hbClient.terminate();
      continue;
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

server.listen(PORT, async () => {
  console.log(`MI ALMACÉN POS Backend corriendo en http://localhost:${PORT}`);
  await ensureInitialAdmin();
  await ensureBucket();
  await startRealtimeListener(broadcastRealtime);
});

let shuttingDown = false;
function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Recibido ${signal}. Cerrando servidor ordenadamente...`);
  clearInterval(wsHeartbeatTimer);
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
