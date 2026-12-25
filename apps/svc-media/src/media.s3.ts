import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetBucketCorsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CORSRule,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface MediaS3Config {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** Optional public/browser-reachable endpoint for presigned URLs if different from internal endpoint. */
  publicEndpoint?: string;
}

export interface ListedPart {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}

function isS3ErrorName(err: unknown, ...names: string[]): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: string }).name;
  const code = (err as { Code?: string }).Code;
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  if (name !== undefined && names.includes(name)) return true;
  if (code !== undefined && names.includes(code)) return true;
  if (status === 404 && names.includes('NotFound')) return true;
  return false;
}

/**
 * S3/SeaweedFS storage adapter for `svc-media`.
 * Always uses `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'`
 * so presigned PUT URLs work cleanly with SeaweedFS 4.48 and browsers.
 * Never sets MIME types, filenames, or plaintext metadata on S3 objects.
 */
export class MediaS3 {
  private readonly client: S3Client;
  private readonly presignClient: S3Client;
  readonly bucket: string;

  constructor(config: MediaS3Config) {
    this.bucket = config.bucket;
    const baseOpts = {
      region: config.region,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    };
    this.client = new S3Client({ ...baseOpts, endpoint: config.endpoint });
    this.presignClient =
      config.publicEndpoint !== undefined && config.publicEndpoint !== config.endpoint
        ? new S3Client({ ...baseOpts, endpoint: config.publicEndpoint })
        : this.client;
  }

  /** Creates the bucket if missing and installs CORS allowing browser PUT/GET/HEAD with ETag exposed. */
  async ensureBucket(): Promise<void> {
    await this.client
      .send(new CreateBucketCommand({ Bucket: this.bucket }))
      .catch((err) => {
        if (!isS3ErrorName(err, 'BucketAlreadyOwnedByYou', 'BucketAlreadyExists')) throw err;
      });
    await this.client.send(
      new PutBucketCorsCommand({
        Bucket: this.bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: ['*'],
              AllowedMethods: ['PUT', 'GET', 'HEAD'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    );
  }

  async getBucketCors(): Promise<CORSRule[]> {
    const res = await this.client.send(new GetBucketCorsCommand({ Bucket: this.bucket }));
    return res.CORSRules ?? [];
  }

  async presignPutObject(key: string, contentLength: number, expiresInSeconds: number): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentLength: contentLength,
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  async createMultipartUpload(key: string): Promise<string> {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
    if (!res.UploadId) throw new Error('S3 CreateMultipartUpload did not return an UploadId');
    return res.UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresInSeconds: number,
  ): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: contentLength,
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  async listParts(key: string, uploadId: string): Promise<ListedPart[]> {
    const parts: ListedPart[] = [];
    let marker: string | undefined;
    for (;;) {
      const res = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const p of res.Parts ?? []) {
        if (p.PartNumber !== undefined && p.ETag !== undefined) {
          parts.push({
            partNumber: p.PartNumber,
            etag: p.ETag,
            sizeBytes: p.Size ?? 0,
          });
        }
      }
      if (!res.IsTruncated || !res.NextPartNumberMarker) break;
      marker = res.NextPartNumberMarker;
    }
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(key: string, uploadId: string, parts: CompletedPartInput[]): Promise<void> {
    const sorted = [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: sorted },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client
      .send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      )
      .catch((err) => {
        if (!isS3ErrorName(err, 'NoSuchUpload', 'NotFound', 'NoSuchKey')) throw err;
      });
  }

  async headObject(key: string): Promise<{ contentLength: number } | null> {
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { contentLength: res.ContentLength ?? 0 };
    } catch (err) {
      if (isS3ErrorName(err, 'NotFound', 'NoSuchKey')) return null;
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.client
      .send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
      .catch((err) => {
        if (!isS3ErrorName(err, 'NoSuchKey', 'NotFound')) throw err;
      });
  }

  async presignGetObject(key: string, expiresInSeconds: number): Promise<string> {
    return getSignedUrl(
      this.presignClient,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  close(): void {
    this.client.destroy();
    if (this.presignClient !== this.client) this.presignClient.destroy();
  }
}
