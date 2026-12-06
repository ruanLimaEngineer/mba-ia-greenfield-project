import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  ChannelNotFoundException,
  FileTooLargeException,
  InvalidPartNumberException,
  InvalidRangeException,
  InvalidVideoStateException,
  QueueUnavailableException,
  UploadIncompleteException,
  VideoForbiddenException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  VideoStatus,
} from './video.types';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  let repo: Record<string, jest.Mock>;
  let queue: { add: jest.Mock };
  let channels: { findByUserId: jest.Mock };
  let storage: Record<string, jest.Mock>;
  let service: VideosService;

  const channel = { id: 'ch-1' };
  const baseVideo = (over: Partial<Video> = {}): Video =>
    ({
      id: 'v-1',
      public_id: 'aB3dE5fG7hJ',
      channel_id: 'ch-1',
      title: 'Aula',
      original_filename: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: String(UPLOAD_PART_SIZE_BYTES * 2 + 1),
      status: VideoStatus.DRAFT,
      source_key: 'videos/v-1/source',
      upload_id: 'up-1',
      thumbnail_key: null,
      duration_seconds: null,
      width: null,
      height: null,
      created_at: new Date(),
      ...over,
    }) as Video;

  beforeEach(() => {
    repo = {
      create: jest.fn((v) => ({ id: 'v-1', ...v })),
      save: jest.fn(async (v) => v),
      findOne: jest.fn(),
      delete: jest.fn(),
    };
    queue = { add: jest.fn() };
    channels = { findByUserId: jest.fn().mockResolvedValue(channel) };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('up-1'),
      presignUploadPart: jest.fn(async (_k, _u, n) => `http://x/part/${n}`),
      completeMultipartUpload: jest.fn(),
      abortMultipartUpload: jest.fn(),
      headObject: jest.fn(),
      getObject: jest.fn(),
    };
    service = new VideosService(
      repo as unknown as Repository<Video>,
      queue as unknown as Queue,
      channels as unknown as ChannelsService,
      storage as unknown as StorageService,
    );
  });

  describe('initUpload', () => {
    const dto = {
      filename: 'minha aula.final.mp4',
      contentType: 'video/mp4',
      sizeBytes: UPLOAD_PART_SIZE_BYTES * 2 + 1,
    };

    it('pre-registers a draft and starts the multipart upload', async () => {
      const result = await service.initUpload('u-1', dto);

      expect(repo.save).toHaveBeenCalled();
      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        'videos/v-1/source',
        'video/mp4',
      );
      expect(result).toMatchObject({
        videoId: 'v-1',
        uploadId: 'up-1',
        partSize: UPLOAD_PART_SIZE_BYTES,
        totalParts: 3,
        status: VideoStatus.DRAFT,
      });
      expect(result.publicId).toMatch(/^[0-9A-Za-z]{11}$/);
    });

    it('uses the file name without extension as title', async () => {
      await service.initUpload('u-1', dto);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'minha aula.final' }),
      );
    });

    it('rejects files above 10 GiB', async () => {
      await expect(
        service.initUpload('u-1', {
          ...dto,
          sizeBytes: MAX_VIDEO_SIZE_BYTES + 1,
        }),
      ).rejects.toBeInstanceOf(FileTooLargeException);
    });

    it('accepts exactly 10 GiB (160 parts)', async () => {
      const result = await service.initUpload('u-1', {
        ...dto,
        sizeBytes: MAX_VIDEO_SIZE_BYTES,
      });

      expect(result.totalParts).toBe(160);
    });

    it('fails when the user has no channel', async () => {
      channels.findByUserId.mockResolvedValue(null);

      await expect(service.initUpload('u-1', dto)).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
    });

    it('aborts the multipart upload and removes the draft if the final save fails', async () => {
      storage.abortMultipartUpload.mockResolvedValue(undefined);
      repo.save
        .mockImplementationOnce(async (v) => v)
        .mockRejectedValueOnce(new Error('db down'));

      await expect(service.initUpload('u-1', dto)).rejects.toThrow('db down');
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/v-1/source',
        'up-1',
      );
      expect(repo.delete).toHaveBeenCalledWith('v-1');
    });
  });

  describe('presignParts', () => {
    it('returns one URL per requested part', async () => {
      repo.findOne.mockResolvedValue(baseVideo());

      const result = await service.presignParts('u-1', 'v-1', [1, 3]);

      expect(result.urls).toEqual([
        { partNumber: 1, url: 'http://x/part/1' },
        { partNumber: 3, url: 'http://x/part/3' },
      ]);
    });

    it('rejects part numbers outside the upload range', async () => {
      repo.findOne.mockResolvedValue(baseVideo());

      await expect(
        service.presignParts('u-1', 'v-1', [4]),
      ).rejects.toBeInstanceOf(InvalidPartNumberException);
    });

    it('rejects a non-owner', async () => {
      repo.findOne.mockResolvedValue(baseVideo({ channel_id: 'other' }));

      await expect(
        service.presignParts('u-1', 'v-1', [1]),
      ).rejects.toBeInstanceOf(VideoForbiddenException);
    });

    it('rejects videos that are not drafts', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.presignParts('u-1', 'v-1', [1]),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
    });

    it('returns 404 for an unknown video', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.presignParts('u-1', 'v-1', [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('completeUpload', () => {
    const dto = { parts: [{ partNumber: 1, etag: '"a"' }] };

    it('completes the upload, sets processing and enqueues the job', async () => {
      const video = baseVideo();
      repo.findOne.mockResolvedValue(video);
      storage.headObject.mockResolvedValue({
        contentLength: Number(video.size_bytes),
      });

      const result = await service.completeUpload('u-1', 'v-1', dto);

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(queue.add).toHaveBeenCalledWith(
        'process-video',
        { videoId: 'v-1', sourceKey: 'videos/v-1/source' },
        expect.objectContaining({ jobId: 'v-1', attempts: 3 }),
      );
    });

    it('fails when the stored size differs from the declared size', async () => {
      repo.findOne.mockResolvedValue(baseVideo());
      storage.headObject.mockResolvedValue({ contentLength: 5 });

      await expect(
        service.completeUpload('u-1', 'v-1', dto),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('marks the video as error and returns 503 when enqueue fails', async () => {
      const video = baseVideo();
      repo.findOne.mockResolvedValue(video);
      storage.headObject.mockResolvedValue({
        contentLength: Number(video.size_bytes),
      });
      queue.add.mockRejectedValue(new Error('redis down'));

      await expect(
        service.completeUpload('u-1', 'v-1', dto),
      ).rejects.toBeInstanceOf(QueueUnavailableException);
      expect(video.status).toBe(VideoStatus.ERROR);
    });

    it('rejects a second completion', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.completeUpload('u-1', 'v-1', dto),
      ).rejects.toBeInstanceOf(InvalidVideoStateException);
    });
  });

  describe('abortUpload', () => {
    it('aborts the multipart upload and deletes the draft', async () => {
      repo.findOne.mockResolvedValue(baseVideo());

      await service.abortUpload('u-1', 'v-1');

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/v-1/source',
        'up-1',
      );
      expect(repo.delete).toHaveBeenCalledWith('v-1');
    });

    it('does not allow aborting a ready video', async () => {
      repo.findOne.mockResolvedValue(baseVideo({ status: VideoStatus.READY }));

      await expect(service.abortUpload('u-1', 'v-1')).rejects.toBeInstanceOf(
        InvalidVideoStateException,
      );
    });
  });

  describe('getVideo', () => {
    it('returns a ready video to anyone', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({
          status: VideoStatus.READY,
          duration_seconds: '12.500',
          thumbnail_key: 't',
        }),
      );

      const result = await service.getVideo('aB3dE5fG7hJ');

      expect(result).toMatchObject({
        publicId: 'aB3dE5fG7hJ',
        durationSeconds: 12.5,
        streamUrl: '/videos/aB3dE5fG7hJ/stream',
        thumbnailUrl: '/videos/aB3dE5fG7hJ/thumbnail',
      });
    });

    it('hides non-ready videos from anonymous users and non-owners', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(service.getVideo('aB3dE5fG7hJ')).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );

      channels.findByUserId.mockResolvedValue({ id: 'other' });
      await expect(
        service.getVideo('aB3dE5fG7hJ', 'u-2'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('shows non-ready videos to the owner', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.getVideo('aB3dE5fG7hJ', 'u-1'),
      ).resolves.toMatchObject({
        status: VideoStatus.PROCESSING,
      });
    });
  });

  describe('openSource', () => {
    const ready = () =>
      baseVideo({ status: VideoStatus.READY, size_bytes: '1000' });

    it('serves the whole object without a Range header', async () => {
      repo.findOne.mockResolvedValue(ready());
      storage.getObject.mockResolvedValue({
        body: {},
        contentLength: 1000,
        contentType: 'video/mp4',
      });

      const media = await service.openSource('aB3dE5fG7hJ', undefined);

      expect(storage.getObject).toHaveBeenCalledWith(
        'videos/v-1/source',
        undefined,
      );
      expect(media).toMatchObject({
        statusCode: 200,
        totalSize: 1000,
        range: null,
      });
    });

    it('serves a 206 with the requested range', async () => {
      repo.findOne.mockResolvedValue(ready());
      storage.getObject.mockResolvedValue({
        body: {},
        contentLength: 100,
        contentType: 'video/mp4',
      });

      const media = await service.openSource('aB3dE5fG7hJ', 'bytes=0-99');

      expect(storage.getObject).toHaveBeenCalledWith(
        'videos/v-1/source',
        'bytes=0-99',
      );
      expect(media).toMatchObject({
        statusCode: 206,
        range: { start: 0, end: 99 },
      });
    });

    it('rejects unsatisfiable ranges with 416', async () => {
      repo.findOne.mockResolvedValue(ready());

      await expect(
        service.openSource('aB3dE5fG7hJ', 'bytes=5000-'),
      ).rejects.toBeInstanceOf(InvalidRangeException);
    });

    it('returns 404 for videos that are not ready', async () => {
      repo.findOne.mockResolvedValue(
        baseVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.openSource('aB3dE5fG7hJ', undefined),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });
});
