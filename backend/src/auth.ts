import crypto from 'crypto';
import { promisify } from 'util';
import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { pool } from './db.js';

const scryptAsync = promisify(crypto.scrypt);

export type PosRole = 'admin' | 'encargado' | 'cajero' | 'repositor' | 'auditor';

export interface AuthUser {
  id: string;
  nombre_completo: string;
  email: string;
  rol: PosRole;
  jti?: string;
  token_version?: number;
  exp?: number;
}

const envJwtSecret = process.env.JWT_SECRET?.trim();
if (process.env.NODE_ENV === 'production' && (!envJwtSecret || envJwtSecret.length < 32)) {
  throw new Error(
    'FATAL: JWT_SECRET debe estar configurado en variables de entorno con al menos 32 caracteres en producción.'
  );
}

// En desarrollo local sin .env se genera un secreto efímero en memoria (nunca un string fijo en el código)
const JWT_SECRET = envJwtSecret || crypto.randomBytes(32).toString('hex');
if (!envJwtSecret) {
  console.warn('ADVERTENCIA: JWT_SECRET no definido en .env. Usando secreto efímero en memoria para desarrollo.');
}

export async function hashSecretAsync(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(plain, salt, 64)) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifySecretAsync(plain: string, stored: string | null): Promise<boolean> {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = (await scryptAsync(plain, salt, 64)) as Buffer;
  const storedBuf = Buffer.from(hash, 'hex');
  if (storedBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(storedBuf, derived);
}

export function signToken(user: AuthUser): string {
  const jti = crypto.randomUUID();
  return jwt.sign({ ...user, jti }, JWT_SECRET, { expiresIn: '8h' });
}

export async function revokeToken(jti: string, expiresAtIso?: string): Promise<void> {
  if (!jti) return;
  await pool.query(
    `INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, COALESCE($2::timestamptz, now() + interval '8 hours'))
     ON CONFLICT (jti) DO NOTHING`,
    [jti, expiresAtIso || null]
  );
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token requerido' });
    return;
  }
  try {
    const decoded = jwt.verify(header.slice(7), JWT_SECRET) as AuthUser & { exp?: number };
    if (decoded.jti) {
      const { rows } = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [decoded.jti]);
      if (rows.length > 0) {
        res.status(401).json({ error: 'Sesión revocada' });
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
      res.status(401).json({ error: 'Sesión inválida o usuario desactivado' });
      return;
    }
    (req as Request & { user: AuthUser }).user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Sesión expirada o inválida' });
  }
}

export function requireRoles(...roles: PosRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as Request & { user?: AuthUser }).user;
    if (!user || !roles.includes(user.rol)) {
      res.status(403).json({ error: `Permiso denegado para el rol: ${user?.rol || 'desconocido'}` });
      return;
    }
    next();
  };
}

export async function ensureInitialAdmin(): Promise<void> {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS total FROM perfiles_usuario');
  if (rows[0].total > 0) return;

  const initEmail = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
  const initPassword = process.env.INITIAL_ADMIN_PASSWORD?.trim();
  const initPin = process.env.INITIAL_ADMIN_PIN?.trim();

  if (initEmail && initPassword) {
    if (initPassword.length < 8) {
      throw new Error('INITIAL_ADMIN_PASSWORD debe tener al menos 8 caracteres.');
    }
    const passHash = await hashSecretAsync(initPassword);
    const pinHash = initPin ? await hashSecretAsync(initPin) : null;
    await pool.query(
      `INSERT INTO perfiles_usuario (sucursal_id, nombre_completo, email, password_hash, pin_hash, rol)
       VALUES ('00000000-0000-0000-0000-000000000001', 'Administrador Principal', $1, $2, $3, 'admin')`,
      [initEmail, passHash, pinHash]
    );
    console.log(`Administrador inicial configurado desde variables de entorno: ${initEmail}`);
  } else {
    console.log(
      'Base de usuarios vacía. Completá la configuración inicial segura mediante POST /api/auth/setup o desde Studio Admin.'
    );
  }
}

export function getJwtSecretForWs(): string {
  return JWT_SECRET;
}
