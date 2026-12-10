import crypto from 'crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  CreateBucketCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const MINIO_BUCKET = process.env.MINIO_BUCKET || 'pos-archivos';
const endpoint = process.env.MINIO_ENDPOINT || 'http://minio:9000';

function getMinioCredentials() {
  const accessKeyId = process.env.MINIO_ACCESS_KEY || process.env.MINIO_ROOT_USER || '';
  const secretAccessKey = process.env.MINIO_SECRET_KEY || process.env.MINIO_ROOT_PASSWORD || '';
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('Credenciales de MinIO no configuradas en variables de entorno.');
  }
  return { accessKeyId, secretAccessKey };
}

let cachedClient: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: 'us-east-1',
      endpoint,
      forcePathStyle: true,
      credentials: getMinioCredentials(),
    });
  }
  return cachedClient;
}

export async function ensureBucket(): Promise<void> {
  try {
    const client = getS3Client();
    await client.send(new HeadBucketCommand({ Bucket: MINIO_BUCKET }));
  } catch {
    try {
      const client = getS3Client();
      await client.send(new CreateBucketCommand({ Bucket: MINIO_BUCKET }));
    } catch (err) {
      console.warn('No se pudo verificar/crear bucket MinIO:', (err as Error).message);
    }
  }
}

export async function uploadObject(key: string, body: Buffer, contentType: string): Promise<string> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: MINIO_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  return key;
}

export async function headObject(key: string): Promise<{ exists: boolean; contentLength: number; etag?: string }> {
  const client = getS3Client();
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
    return {
      exists: true,
      contentLength: Number(res.ContentLength || 0),
      etag: res.ETag,
    };
  } catch {
    return { exists: false, contentLength: 0 };
  }
}

export async function verifyRemoteObjectSha256(key: string, expectedSha256: string): Promise<{ matches: boolean; remoteSha256: string; sizeBytes: number }> {
  const client = getS3Client();
  const res = await client.send(new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key }));
  if (!res.Body) {
    throw new Error('MinIO devolvió un objeto vacío al verificar integridad.');
  }
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    sizeBytes += chunk.byteLength;
  }
  const remoteSha256 = hash.digest('hex');
  return {
    matches: remoteSha256 === expectedSha256,
    remoteSha256,
    sizeBytes,
  };
}

export async function getSignedDownloadUrl(key: string, expiresInSeconds = 900): Promise<string> {
  const client = getS3Client();
  const cmd = new GetObjectCommand({ Bucket: MINIO_BUCKET, Key: key });
  return getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
}
