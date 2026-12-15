import { Readable } from 'node:stream';
import type { S3ClientConfig } from '@aws-sdk/client-s3';

type Environment = Readonly<Record<string, string | undefined>>;
export interface CloudAttachmentTransport {
  put(objectKey: string, envelope: Buffer): Promise<void>;
  get(objectKey: string, expectedBytes: number): Promise<Buffer>;
}

/** Only the configured Supabase Storage endpoint is accepted. No ambient AWS credentials. */
export function s3AttachmentConfig(env: Environment): { bucket: string; client: S3ClientConfig } {
  const endpoint = env.MEDCORE_S3_ENDPOINT;
  const region = env.MEDCORE_S3_REGION;
  const bucket = env.MEDCORE_S3_BUCKET;
  const accessKeyId = env.MEDCORE_S3_ACCESS_KEY_ID;
  const secretAccessKey = env.MEDCORE_S3_SECRET_ACCESS_KEY;
  if (!endpoint || !/^https:\/\/[a-z0-9]{20}\.storage\.supabase\.co\/storage\/v1\/s3$/.test(endpoint)
    || !region || !/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region)
    || !bucket || !/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket)
    || !accessKeyId || !/^[a-f0-9]{32}$/.test(accessKeyId)
    || !secretAccessKey || !/^[!-~]{32,256}$/.test(secretAccessKey)) {
    throw new Error('Invalid private cloud storage configuration');
  }
  return { bucket, client: {
    endpoint, region, forcePathStyle: true, maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
  } };
}

/** Conditional writes never overwrite. Reads are bounded, timed and never made public. */
export function s3AttachmentTransport(
  env: Environment,
  loadSdk: () => Promise<typeof import('@aws-sdk/client-s3')> = () => import('@aws-sdk/client-s3'),
): CloudAttachmentTransport {
  const config = s3AttachmentConfig(env);
  return {
    async put(objectKey, envelope) {
      const { S3Client, PutObjectCommand } = await loadSdk();
      const client = new S3Client(config.client);
      try {
        await client.send(new PutObjectCommand({
          Bucket: config.bucket, Key: objectKey, Body: envelope,
          ContentType: 'application/octet-stream', IfNoneMatch: '*',
        }), { abortSignal: AbortSignal.timeout(25000) });
      } finally { client.destroy(); }
    },
    async get(objectKey, expectedBytes) {
      const { S3Client, GetObjectCommand } = await loadSdk();
      const client = new S3Client(config.client);
      const signal = AbortSignal.timeout(25000);
      try {
        const result = await client.send(new GetObjectCommand({
          Bucket: config.bucket, Key: objectKey,
        }), { abortSignal: signal });
        const body = result.Body;
        if (!(body instanceof Readable)) throw new Error('Invalid storage stream');
        const abort = () => { body.destroy(new Error('Storage read timed out')); };
        try {
          if (signal.aborted || result.ContentLength !== expectedBytes) throw new Error('Invalid storage size');
          signal.addEventListener('abort', abort, { once: true });
          const chunks: Buffer[] = [];
          let length = 0;
          for await (const chunk of body) {
            if (!Buffer.isBuffer(chunk)) throw new Error('Invalid storage chunk');
            length += chunk.length;
            if (length > expectedBytes) throw new Error('Invalid storage size');
            chunks.push(chunk);
          }
          if (length !== expectedBytes || signal.aborted) throw new Error('Invalid storage size');
          return Buffer.concat(chunks, length);
        } finally {
          signal.removeEventListener('abort', abort);
          body.destroy();
        }
      } finally { client.destroy(); }
    },
  };
}
