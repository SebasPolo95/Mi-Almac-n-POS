import express from 'express';
import cors from 'cors';
import http from 'http';
import jwt from 'jsonwebtoken';
import { WebSocketServer } from 'ws';
import { router } from './routes.js';
import { ensureInitialAdmin, getJwtSecretForWs } from './auth.js';
import { ensureBucket } from './storage.js';
import { startRealtimeListener } from './db.js';

const app = express();

const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:4173,https://sebaspolo95.github.io')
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

app.get('/health', (_req, res) => res.json({ ok: true, service: 'mi-almacen-pos-backend' }));
app.use('/api', router);

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/realtime' });

wss.on('connection', (ws, req) => {
  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const token = reqUrl.searchParams.get('token') || '';
    if (!token) {
      ws.close(4001, 'Token requerido');
      return;
    }
    jwt.verify(token, getJwtSecretForWs());
  } catch {
    ws.close(4003, 'Token inválido');
  }
});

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
