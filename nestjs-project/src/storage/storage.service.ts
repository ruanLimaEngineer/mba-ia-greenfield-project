import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Readable } from 'stream';
import { StorageUnavailableException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import {
  PRESIGNED_URL_TTL_SECONDS,
  S3_INTERNAL_CLIENT,
  S3_SIGNER_CLIENT,
} from './storage.constants';
import type {
  ObjectHead,
  StoredObjectStream,
  UploadedPart,
} from './storage.types';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(S3_INTERNAL_CLIENT) private readonly internal: S3Client,
    @Inject(S3_SIGNER_CLIENT) private readonly signer: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  private get bucket(): string {
    return this.config.bucket;
  }

  private async run<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.logger.error(`Storage operation "${operation}" failed`, err);
      throw new StorageUnavailableException();
    }
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.internal.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.run('createBucket', () =>
        this.internal.send(new CreateBucketCommand({ Bucket: this.bucket })),
      );
    }
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const result = await this.run('createMultipartUpload', () =>
      this.internal.send(
        new CreateMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          ContentType: contentType,
        }),
      ),
    );
    if (!result.UploadId) throw new StorageUnavailableException();
    return result.UploadId;
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return this.run('presignUploadPart', () =>
      getSignedUrl(
        this.signer,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: PRESIGNED_URL_TTL_SECONDS },
      ),
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: UploadedPart[],
  ): Promise<void> {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    await this.run('completeMultipartUpload', () =>
      this.internal.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: sorted.map((p) => ({
              PartNumber: p.partNumber,
              ETag: p.etag,
            })),
          },
        }),
      ),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.run('abortMultipartUpload', () =>
      this.internal.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      ),
    );
  }

  async headObject(key: string): Promise<ObjectHead> {
    const result = await this.run('headObject', () =>
      this.internal.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      ),
    );
    return {
      contentLength: result.ContentLength ?? 0,
      contentType: result.ContentType,
    };
  }

  /** `range` uses the HTTP syntax, e.g. `bytes=0-1023`. */
  async getObject(key: string, range?: string): Promise<StoredObjectStream> {
    const result = await this.run('getObject', () =>
      this.internal.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ...(range && { Range: range }),
        }),
      ),
    );
    return {
      body: result.Body as Readable,
      contentLength: result.ContentLength ?? 0,
      contentType: result.ContentType,
    };
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.run('putObject', () =>
      this.internal.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      ),
    );
  }

  /**
   * Signed with the INTERNAL endpoint: consumed by the worker inside the
   * Docker network (ffprobe/ffmpeg read it with HTTP range requests).
   */
  async presignInternalGetObject(key: string): Promise<string> {
    return this.run('presignInternalGetObject', () =>
      getSignedUrl(
        this.internal,
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { expiresIn: PRESIGNED_URL_TTL_SECONDS },
      ),
    );
  }
}
