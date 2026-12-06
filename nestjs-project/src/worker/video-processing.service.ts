import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { ProcessVideoJobData } from '../videos/video-processing.types';
import { VideoStatus } from '../videos/video.types';
import { FfmpegService } from './ffmpeg.service';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
  ) {}

  /** Throws on failure so BullMQ can retry; `markFailed` runs after the last attempt. */
  async process(data: ProcessVideoJobData): Promise<void> {
    const video = await this.videos.findOne({ where: { id: data.videoId } });
    if (!video) {
      this.logger.warn(`Video ${data.videoId} no longer exists; skipping job`);
      return;
    }
    if (video.status === VideoStatus.READY) return; // idempotent re-delivery

    // Presigned GET (internal endpoint): ffprobe/ffmpeg read it with HTTP range
    // requests, so a 10 GiB file is never downloaded in full.
    const sourceUrl = await this.storage.presignInternalGetObject(
      data.sourceKey,
    );

    const probe = await this.ffmpeg.probe(sourceUrl);
    const thumbnail = await this.ffmpeg.extractThumbnail(
      sourceUrl,
      FfmpegService.thumbnailTimestamp(probe.durationSeconds),
    );

    const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
    await this.storage.putObject(thumbnailKey, thumbnail, 'image/jpeg');

    video.duration_seconds = probe.durationSeconds.toFixed(3);
    video.width = probe.width;
    video.height = probe.height;
    video.video_codec = probe.videoCodec;
    video.audio_codec = probe.audioCodec;
    video.format_name = probe.formatName;
    video.bitrate = probe.bitrate === null ? null : String(probe.bitrate);
    video.thumbnail_key = thumbnailKey;
    video.error_message = null;
    video.status = VideoStatus.READY;
    await this.videos.save(video);
  }

  async markFailed(videoId: string, message: string): Promise<void> {
    await this.videos.update(videoId, {
      status: VideoStatus.ERROR,
      error_message: message.slice(0, 1000),
    });
  }
}
