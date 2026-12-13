import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoStatus } from '../videos/video.types';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingService', () => {
  let repo: { findOne: jest.Mock; save: jest.Mock; update: jest.Mock };
  let storage: { presignInternalGetObject: jest.Mock; putObject: jest.Mock };
  let ffmpeg: { probe: jest.Mock; extractThumbnail: jest.Mock };
  let service: VideoProcessingService;

  const job = { videoId: 'v1', sourceKey: 'videos/v1/source' };

  beforeEach(() => {
    repo = {
      findOne: jest.fn(),
      save: jest.fn(async (v) => v),
      update: jest.fn(),
    };
    storage = {
      presignInternalGetObject: jest
        .fn()
        .mockResolvedValue('http://minio/x?sig'),
      putObject: jest.fn(),
    };
    ffmpeg = {
      probe: jest.fn().mockResolvedValue({
        durationSeconds: 100,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        formatName: 'mov,mp4',
        bitrate: 2000000,
      }),
      extractThumbnail: jest.fn().mockResolvedValue(Buffer.from('jpeg')),
    };
    service = new VideoProcessingService(
      repo as unknown as Repository<Video>,
      storage as unknown as StorageService,
      ffmpeg as unknown as FfmpegService,
    );
  });

  it('stores metadata and thumbnail and marks the video ready', async () => {
    const video = { id: 'v1', status: VideoStatus.PROCESSING } as Video;
    repo.findOne.mockResolvedValue(video);

    await service.process(job);

    expect(ffmpeg.extractThumbnail).toHaveBeenCalledWith(
      'http://minio/x?sig',
      10,
    );
    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/v1/thumbnail.jpg',
      Buffer.from('jpeg'),
      'image/jpeg',
    );
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: VideoStatus.READY,
        duration_seconds: '100.000',
        width: 1920,
        height: 1080,
        video_codec: 'h264',
        thumbnail_key: 'videos/v1/thumbnail.jpg',
      }),
    );
  });

  it('skips a video that is already ready (idempotent re-delivery)', async () => {
    repo.findOne.mockResolvedValue({ id: 'v1', status: VideoStatus.READY });

    await service.process(job);

    expect(ffmpeg.probe).not.toHaveBeenCalled();
  });

  it('skips a video that no longer exists', async () => {
    repo.findOne.mockResolvedValue(null);

    await expect(service.process(job)).resolves.toBeUndefined();
    expect(ffmpeg.probe).not.toHaveBeenCalled();
  });

  it('rethrows probe errors so the queue can retry', async () => {
    repo.findOne.mockResolvedValue({
      id: 'v1',
      status: VideoStatus.PROCESSING,
    });
    ffmpeg.probe.mockRejectedValue(new Error('File has no video stream'));

    await expect(service.process(job)).rejects.toThrow('no video stream');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('markFailed sets error status and message', async () => {
    await service.markFailed('v1', 'boom');

    expect(repo.update).toHaveBeenCalledWith('v1', {
      status: VideoStatus.ERROR,
      error_message: 'boom',
    });
  });
});
