import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { StorageUnavailableException } from '../common/exceptions/domain.exception';
import { StorageService } from './storage.service';

describe('StorageService', () => {
  const config = {
    endpoint: 'http://minio:9000',
    publicEndpoint: 'http://localhost:9000',
    region: 'us-east-1',
    accessKeyId: 'k',
    secretAccessKey: 's',
    bucket: 'streamtube',
    forcePathStyle: true,
  };
  let internal: { send: jest.Mock };
  let service: StorageService;

  beforeEach(() => {
    internal = { send: jest.fn() };
    const signer = new S3Client({
      endpoint: config.publicEndpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: 'k', secretAccessKey: 's' },
    });
    service = new StorageService(
      internal as unknown as S3Client,
      signer,
      config,
    );
  });

  it('createMultipartUpload returns the upload id', async () => {
    internal.send.mockResolvedValue({ UploadId: 'up-1' });

    await expect(
      service.createMultipartUpload('videos/1/source', 'video/mp4'),
    ).resolves.toBe('up-1');
    expect(internal.send.mock.calls[0][0]).toBeInstanceOf(
      CreateMultipartUploadCommand,
    );
  });

  it('completeMultipartUpload sends parts sorted by number', async () => {
    internal.send.mockResolvedValue({});

    await service.completeMultipartUpload('k', 'up', [
      { partNumber: 2, etag: '"b"' },
      { partNumber: 1, etag: '"a"' },
    ]);

    const command = internal.send.mock
      .calls[0][0] as CompleteMultipartUploadCommand;
    expect(command.input.MultipartUpload?.Parts).toEqual([
      { PartNumber: 1, ETag: '"a"' },
      { PartNumber: 2, ETag: '"b"' },
    ]);
  });

  it('getObject forwards the Range header', async () => {
    internal.send.mockResolvedValue({
      Body: {},
      ContentLength: 10,
      ContentType: 'video/mp4',
    });

    await service.getObject('k', 'bytes=0-9');

    const command = internal.send.mock.calls[0][0] as GetObjectCommand;
    expect(command.input.Range).toBe('bytes=0-9');
  });

  it('presignUploadPart signs with the public endpoint', async () => {
    const url = await service.presignUploadPart('videos/1/source', 'up-1', 3);

    expect(
      url.startsWith('http://localhost:9000/streamtube/videos/1/source'),
    ).toBe(true);
    expect(url).toContain('partNumber=3');
    expect(url).toContain('uploadId=up-1');
  });

  it('wraps SDK failures in StorageUnavailableException', async () => {
    internal.send.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await expect(service.headObject('k')).rejects.toBeInstanceOf(
      StorageUnavailableException,
    );
  });
});
