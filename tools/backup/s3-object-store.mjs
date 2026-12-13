/**
  * Odibrick S3-Compatible Object Store Adapter for Coordinated Backup & DR Restore
  *
  * Works with Cloudflare R2 (production) and disposable local MinIO S3 (testing).
  * Uses least-privilege credentials supplied via environment/config; never enumerates
  * arbitrary bucket prefixes unless explicitly requested.
  */
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';

export function createS3ObjectStore({
  endpoint,
  region = 'auto',
  bucket,
  accessKeyId,
  secretAccessKey,
  forcePathStyle = true,
}) {
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('S3 object store requires endpoint, bucket, accessKeyId, and secretAccessKey.');
  }
  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
  });

  return {
    client,
    bucket,
    async readObjectStream(storageKey) {
      const res = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: storageKey }),
      );
      if (!res.Body) {
        throw new Error(`Empty S3 body for key: ${storageKey}`);
      }
      return res.Body;
    },
    async writeObjectBuffer(storageKey, buffer, contentType = 'application/octet-stream') {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: storageKey,
          Body: buffer,
          ContentType: contentType,
        }),
      );
    },
    async headObject(storageKey) {
      return client.send(new HeadObjectCommand({ Bucket: bucket, Key: storageKey }));
    },
    destroy() {
      client.destroy();
    },
  };
}
