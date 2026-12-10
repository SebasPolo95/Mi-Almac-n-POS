import { S3Client, PutObjectCommand, GetObjectCommand, CreateBucketCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const bucket = process.env.MINIO_BUCKET || 'pos-archivos';
const endpoint = process.env.MINIO_ENDPOINT || 'http://minio:9000';

export const s3Client = new S3Client({
  region: 'us-east-1',
  endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY || 'pos_minio_admin',
    secretAccessKey: process.env.MINIO_SECRET_KEY || 'cambiar_minio_clave_123',
  },
});

export async function ensureBucket(): Promise<void> {
  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    try {
      await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (err) {
      console.warn('No se pudo verificar/crear bucket MinIO:', (err as Error).message);
    }
  }
}

export async function uploadObject(key: string, body: Buffer, contentType: string): Promise<string> {
  await s3Client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  return key;
}

export async function getSignedDownloadUrl(key: string, expiresInSeconds = 900): Promise<string> {
  const cmd = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(s3Client, cmd, { expiresIn: expiresInSeconds });
}
