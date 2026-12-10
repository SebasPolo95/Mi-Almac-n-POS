import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { execFile } from 'child_process';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import pg from 'pg';
import { pool } from './db.js';
import {
  ensureBucket,
  headObject,
  MINIO_BUCKET,
  uploadObject,
  verifyRemoteObjectSha256,
} from './storage.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_BACKUP_DIR = process.env.BACKUP_DIR || '/backups';
export const DEFAULT_RETENTION_DAYS = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS || 30));
export const BACKUP_ADVISORY_LOCK_ID = 9042026;

const BACKUP_FILENAME_RE = /^respaldo_\d{8}_\d{6}(?:_[a-z0-9-]+)?\.dump\.gz$/;

let inProcessBackupLock = false;

export class ConcurrentBackupError extends Error {
  constructor(message = 'Ya existe una copia de seguridad en ejecución.') {
    super(message);
    this.name = 'ConcurrentBackupError';
  }
}

export interface BackupRecord {
  id: string;
  archivo: string;
  ubicacion: string;
  tamano_bytes: number;
  sha256: string;
  tipo: 'auto' | 'manual';
  estado: 'success' | 'failed';
  verificado_integridad: boolean;
  detalle_error: string;
  ejecutado_por: string;
  creado_en: string;
}

export interface BackupDependencies {
  acquireAdvisoryLock: () => Promise<(() => Promise<void>) | null>;
  runPgDump: (outputDumpPath: string) => Promise<void>;
  compressGzip: (sourcePath: string, targetGzPath: string) => Promise<void>;
  verifyGzip: (gzPath: string) => Promise<void>;
  decompressGzip: (sourceGzPath: string, targetDumpPath: string) => Promise<void>;
  verifyPgRestoreList: (dumpPath: string) => Promise<void>;
  uploadToMinio: (key: string, data: Buffer) => Promise<void>;
  verifyMinioSha256: (key: string, expectedSha256: string) => Promise<boolean>;
  recordResult: (record: Omit<BackupRecord, 'id' | 'creado_en'>) => Promise<BackupRecord>;
  listVerifiedRetentionCandidates: (cutoffIso: string) => Promise<BackupRecord[]>;
  deleteLocalFile: (filePath: string) => void;
}

export function isValidBackupFilename(filename: string): boolean {
  if (!filename || typeof filename !== 'string') return false;
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
    return false;
  }
  return BACKUP_FILENAME_RE.test(filename);
}

export function buildBackupFilename(date = new Date(), tipo: 'auto' | 'manual' = 'auto'): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return `respaldo_${y}${m}${d}_${hh}${mm}${ss}_${tipo}.dump.gz`;
}

export function computeBufferSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

export function sanitizeErrorMessage(err: unknown, extraSecrets: string[] = []): string {
  let raw = '';
  if (err instanceof AggregateError && Array.isArray(err.errors) && err.errors.length > 0) {
    raw = err.errors
      .map((e) => {
        if (e instanceof Error) {
          const code = 'code' in e && typeof e.code === 'string' ? e.code : '';
          return e.message || code || e.name;
        }
        return String(e || '');
      })
      .filter(Boolean)
      .join('; ');
  } else if (err instanceof Error) {
    const code = 'code' in err && typeof err.code === 'string' ? err.code : '';
    raw = err.message || code || err.name;
  } else {
    raw = String(err || '');
  }
  if (!raw.trim()) {
    raw = 'Error desconocido';
  }
  let clean = raw
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgresql://***:***@')
    .replace(/(password|pwd|secret|token|key)=([^\s&;]+)/gi, '$1=***');

  const envSecrets = [
    process.env.POSTGRES_PASSWORD,
    process.env.JWT_SECRET,
    process.env.MINIO_SECRET_KEY,
    process.env.MINIO_ROOT_PASSWORD,
    ...extraSecrets,
  ].filter((s): s is string => Boolean(s && s.length >= 4));

  for (const sec of envSecrets) {
    clean = clean.split(sec).join('***');
  }
  return clean.slice(0, 600);
}

export function evaluateRetentionDeletions(
  records: BackupRecord[],
  nowMs = Date.now(),
  retentionDays = DEFAULT_RETENTION_DAYS
): BackupRecord[] {
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  return records.filter((r) => {
    if (r.estado !== 'success' || !r.verificado_integridad) return false;
    const createdMs = new Date(r.creado_en).getTime();
    if (!Number.isFinite(createdMs)) return false;
    return createdMs < cutoffMs;
  });
}

function getDirectDbEnv(): NodeJS.ProcessEnv {
  const connStr = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!connStr) {
    throw new Error('DIRECT_DATABASE_URL o DATABASE_URL no configurada.');
  }
  const parsed = new URL(connStr);
  return {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, ''),
  };
}

function createDefaultDependencies(): BackupDependencies {
  return {
    async acquireAdvisoryLock() {
      const connStr = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
      if (!connStr) {
        throw new Error('DIRECT_DATABASE_URL o DATABASE_URL no configurada.');
      }
      const client = new pg.Client({ connectionString: connStr });
      await client.connect();
      const { rows } = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [BACKUP_ADVISORY_LOCK_ID]
      );
      if (!rows[0]?.locked) {
        await client.end().catch(() => {});
        return null;
      }
      return async () => {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [BACKUP_ADVISORY_LOCK_ID]);
        } finally {
          await client.end().catch(() => {});
        }
      };
    },

    async runPgDump(outputDumpPath: string) {
      await execFileAsync('pg_dump', ['-Fc', '-f', outputDumpPath], {
        env: getDirectDbEnv(),
        maxBuffer: 10 * 1024 * 1024,
      });
    },

    async compressGzip(sourcePath: string, targetGzPath: string) {
      await pipeline(
        fs.createReadStream(sourcePath),
        zlib.createGzip({ level: 6 }),
        fs.createWriteStream(targetGzPath)
      );
    },

    async verifyGzip(gzPath: string) {
      await execFileAsync('gzip', ['-t', gzPath]);
    },

    async decompressGzip(sourceGzPath: string, targetDumpPath: string) {
      await pipeline(
        fs.createReadStream(sourceGzPath),
        zlib.createGunzip(),
        fs.createWriteStream(targetDumpPath)
      );
    },

    async verifyPgRestoreList(dumpPath: string) {
      const { stdout } = await execFileAsync('pg_restore', ['--list', dumpPath], {
        maxBuffer: 10 * 1024 * 1024,
      });
      if (!stdout || !stdout.trim()) {
        throw new Error('pg_restore --list devolvió un índice vacío.');
      }
    },

    async uploadToMinio(key: string, data: Buffer) {
      await ensureBucket();
      await uploadObject(key, data, 'application/gzip');
    },

    async verifyMinioSha256(key: string, expectedSha256: string) {
      const meta = await headObject(key);
      if (!meta.exists) return false;
      const check = await verifyRemoteObjectSha256(key, expectedSha256);
      return check.matches;
    },

    async recordResult(record) {
      const { rows } = await pool.query<BackupRecord>(
        `INSERT INTO respaldos_sistema (
           archivo, ubicacion, tamano_bytes, sha256, tipo, estado,
           verificado_integridad, detalle_error, ejecutado_por
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, archivo, ubicacion, tamano_bytes::bigint, sha256, tipo, estado,
                   verificado_integridad, detalle_error, ejecutado_por, creado_en`,
        [
          record.archivo,
          record.ubicacion,
          record.tamano_bytes,
          record.sha256,
          record.tipo,
          record.estado,
          record.verificado_integridad,
          record.detalle_error,
          record.ejecutado_por,
        ]
      );
      return {
        ...rows[0],
        tamano_bytes: Number(rows[0].tamano_bytes),
      };
    },

    async listVerifiedRetentionCandidates(cutoffIso: string) {
      const { rows } = await pool.query<BackupRecord>(
        `SELECT id, archivo, ubicacion, tamano_bytes::bigint, sha256, tipo, estado,
                verificado_integridad, detalle_error, ejecutado_por, creado_en
         FROM respaldos_sistema
         WHERE estado = 'success'
           AND verificado_integridad = true
           AND creado_en < $1::timestamptz`,
        [cutoffIso]
      );
      return rows.map((r) => ({ ...r, tamano_bytes: Number(r.tamano_bytes) }));
    },

    deleteLocalFile(filePath: string) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    },
  };
}

export async function runVerifiedBackup(options: {
  tipo: 'auto' | 'manual';
  ejecutadoPor: string;
  backupDir?: string;
  retentionDays?: number;
  deps?: BackupDependencies;
}): Promise<BackupRecord> {
  if (inProcessBackupLock) {
    throw new ConcurrentBackupError();
  }
  inProcessBackupLock = true;

  const deps = options.deps || createDefaultDependencies();
  const backupDir = options.backupDir || DEFAULT_BACKUP_DIR;
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const filename = buildBackupFilename(new Date(), options.tipo);
  const rawDumpPath = path.join(backupDir, `${filename}.tmp.dump`);
  const gzPath = path.join(backupDir, filename);
  const verifyDumpPath = path.join(backupDir, `${filename}.verify.tmp.dump`);
  const minioKey = `backups/${filename}`;
  const minioLocation = `minio:${MINIO_BUCKET}/${minioKey}`;

  let releaseAdvisoryLock: (() => Promise<void>) | null = null;
  let sha256 = '';
  let sizeBytes = 0;

  try {
    releaseAdvisoryLock = await deps.acquireAdvisoryLock();
    if (!releaseAdvisoryLock) {
      throw new ConcurrentBackupError('Otra instancia del servidor ya está ejecutando un respaldo.');
    }

    fs.mkdirSync(backupDir, { recursive: true });

    await deps.runPgDump(rawDumpPath);
    await deps.compressGzip(rawDumpPath, gzPath);
    deps.deleteLocalFile(rawDumpPath);

    await deps.verifyGzip(gzPath);
    await deps.decompressGzip(gzPath, verifyDumpPath);
    await deps.verifyPgRestoreList(verifyDumpPath);
    deps.deleteLocalFile(verifyDumpPath);

    const gzBuf = fs.readFileSync(gzPath);
    sizeBytes = gzBuf.byteLength;
    sha256 = computeBufferSha256(gzBuf);

    await deps.uploadToMinio(minioKey, gzBuf);
    const minioVerified = await deps.verifyMinioSha256(minioKey, sha256);
    if (!minioVerified) {
      throw new Error('La verificación SHA-256 del respaldo en MinIO no coincide con el archivo local.');
    }

    const saved = await deps.recordResult({
      archivo: filename,
      ubicacion: minioLocation,
      tamano_bytes: sizeBytes,
      sha256,
      tipo: options.tipo,
      estado: 'success',
      verificado_integridad: true,
      detalle_error: '',
      ejecutado_por: options.ejecutadoPor || 'sistema',
    });

    const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const candidates = await deps.listVerifiedRetentionCandidates(cutoffIso);
    const toDelete = evaluateRetentionDeletions(candidates, Date.now(), retentionDays);
    for (const old of toDelete) {
      if (isValidBackupFilename(old.archivo)) {
        deps.deleteLocalFile(path.join(backupDir, old.archivo));
      }
    }

    return saved;
  } catch (err) {
    if (err instanceof ConcurrentBackupError) {
      throw err;
    }

    const safeDetail = sanitizeErrorMessage(err);
    try {
      await deps.recordResult({
        archivo: filename,
        ubicacion: fs.existsSync(gzPath) ? `local:${gzPath}` : '',
        tamano_bytes: sizeBytes,
        sha256,
        tipo: options.tipo,
        estado: 'failed',
        verificado_integridad: false,
        detalle_error: safeDetail,
        ejecutado_por: options.ejecutadoPor || 'sistema',
      });
    } catch {
      // No ocultar el error original si la base tampoco está disponible
    }
    throw new Error(safeDetail);
  } finally {
    try {
      deps.deleteLocalFile(rawDumpPath);
      deps.deleteLocalFile(verifyDumpPath);
    } catch {
      // Ignorar errores de limpieza secundaria
    }
    if (releaseAdvisoryLock) {
      await releaseAdvisoryLock().catch(() => {});
    }
    inProcessBackupLock = false;
  }
}

export async function listBackupHistory(backupDir = DEFAULT_BACKUP_DIR): Promise<BackupRecord[]> {
  const { rows } = await pool.query<BackupRecord>(
    `SELECT id, archivo, ubicacion, tamano_bytes::bigint, sha256, tipo, estado,
            verificado_integridad, detalle_error, ejecutado_por, creado_en
     FROM respaldos_sistema
     ORDER BY creado_en DESC
     LIMIT 100`
  );
  const knownFiles = new Set(rows.map((r) => r.archivo));
  const records: BackupRecord[] = rows.map((r) => ({
    ...r,
    tamano_bytes: Number(r.tamano_bytes),
  }));

  if (fs.existsSync(backupDir)) {
    const localFiles = fs
      .readdirSync(backupDir)
      .filter((f) => isValidBackupFilename(f) && !knownFiles.has(f));
    for (const file of localFiles) {
      const stat = fs.statSync(path.join(backupDir, file));
      records.push({
        id: `local-${file}`,
        archivo: file,
        ubicacion: `local:${path.join(backupDir, file)}`,
        tamano_bytes: stat.size,
        sha256: '',
        tipo: 'auto',
        estado: 'success',
        verificado_integridad: false,
        detalle_error: 'Respaldo legado sin verificación en historial',
        ejecutado_por: 'cron_legado',
        creado_en: stat.mtime.toISOString(),
      });
    }
  }

  return records.sort((a, b) => b.creado_en.localeCompare(a.creado_en));
}
