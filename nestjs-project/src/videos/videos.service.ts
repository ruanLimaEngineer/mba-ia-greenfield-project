import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { QueryFailedError, Repository } from 'typeorm';
import {
  ChannelNotFoundException,
  FileTooLargeException,
  InvalidPartNumberException,
  InvalidVideoStateException,
  QueueUnavailableException,
  UploadIncompleteException,
  VideoForbiddenException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import type { StoredObjectStream } from '../storage/storage.types';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitUploadDto } from './dto/init-upload.dto';
import {
  CompleteUploadResponseDto,
  InitUploadResponseDto,
  PartUrlsResponseDto,
  VideoResponseDto,
} from './dto/video-responses.dto';
import { Video } from './entities/video.entity';
import {
  PROCESS_VIDEO_ATTEMPTS,
  PROCESS_VIDEO_BACKOFF_MS,
  PROCESS_VIDEO_JOB,
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from './video-processing.types';
import {
  MAX_VIDEO_SIZE_BYTES,
  UPLOAD_PART_SIZE_BYTES,
  VideoStatus,
} from './video.types';
import { ByteRange, parseRange } from './utils/range.util';
import { generatePublicId } from './utils/public-id.util';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_PUBLIC_ID_RETRIES = 5;

export interface MediaStream extends StoredObjectStream {
  statusCode: 200 | 206;
  totalSize: number;
  range: ByteRange | null;
  filename: string;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video) private readonly videos: Repository<Video>,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
    private readonly channelsService: ChannelsService,
    private readonly storage: StorageService,
  ) {}

  // ---------------------------------------------------------------- upload

  async initUpload(
    userId: string,
    dto: InitUploadDto,
  ): Promise<InitUploadResponseDto> {
    if (dto.sizeBytes > MAX_VIDEO_SIZE_BYTES) throw new FileTooLargeException();

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) throw new ChannelNotFoundException();

    const video = await this.createDraftWithUpload(channel.id, dto);

    return {
      videoId: video.id,
      publicId: video.public_id,
      uploadId: video.upload_id!,
      partSize: UPLOAD_PART_SIZE_BYTES,
      totalParts: this.totalParts(dto.sizeBytes),
      status: video.status,
    };
  }

  private async createDraftWithUpload(
    channelId: string,
    dto: InitUploadDto,
  ): Promise<Video> {
    for (let attempt = 0; attempt < MAX_PUBLIC_ID_RETRIES; attempt++) {
      const draft = this.videos.create({
        public_id: generatePublicId(),
        channel_id: channelId,
        title: this.titleFromFilename(dto.filename),
        original_filename: dto.filename,
        content_type: dto.contentType,
        size_bytes: String(dto.sizeBytes),
        status: VideoStatus.DRAFT,
        source_key: 'pending',
      });

      try {
        // Pre-registration: the row exists before any byte is uploaded
        const saved = await this.videos.save(draft);
        saved.source_key = `videos/${saved.id}/source`;
        saved.upload_id = await this.storage.createMultipartUpload(
          saved.source_key,
          dto.contentType,
        );
        try {
          return await this.videos.save(saved);
        } catch (err) {
          await this.storage
            .abortMultipartUpload(saved.source_key, saved.upload_id)
            .catch(() => undefined);
          await this.videos.delete(saved.id);
          throw err;
        }
      } catch (err) {
        if (this.isPublicIdCollision(err)) continue;
        throw err;
      }
    }
    throw new Error('Could not generate a unique public id');
  }

  async presignParts(
    userId: string,
    videoId: string,
    partNumbers: number[],
  ): Promise<PartUrlsResponseDto> {
    const video = await this.getOwnedVideo(userId, videoId);
    this.assertStatus(video, VideoStatus.DRAFT);

    const total = this.totalParts(Number(video.size_bytes));
    if (partNumbers.some((n) => n < 1 || n > total)) {
      throw new InvalidPartNumberException();
    }

    const urls = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.presignUploadPart(
          video.source_key,
          video.upload_id!,
          partNumber,
        ),
      })),
    );
    return { urls };
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.getOwnedVideo(userId, videoId);
    this.assertStatus(video, VideoStatus.DRAFT);

    await this.storage.completeMultipartUpload(
      video.source_key,
      video.upload_id!,
      dto.parts,
    );

    const head = await this.storage.headObject(video.source_key);
    if (head.contentLength !== Number(video.size_bytes)) {
      throw new UploadIncompleteException();
    }

    video.status = VideoStatus.PROCESSING;
    video.upload_id = null;
    await this.videos.save(video);

    try {
      await this.queue.add(
        PROCESS_VIDEO_JOB,
        { videoId: video.id, sourceKey: video.source_key },
        {
          jobId: video.id,
          attempts: PROCESS_VIDEO_ATTEMPTS,
          backoff: { type: 'exponential', delay: PROCESS_VIDEO_BACKOFF_MS },
          removeOnComplete: { age: 3600 },
          removeOnFail: false,
        },
      );
    } catch {
      video.status = VideoStatus.ERROR;
      video.error_message = 'Could not enqueue the processing job';
      await this.videos.save(video);
      throw new QueueUnavailableException();
    }

    return {
      videoId: video.id,
      publicId: video.public_id,
      status: video.status,
    };
  }

  async abortUpload(userId: string, videoId: string): Promise<void> {
    const video = await this.getOwnedVideo(userId, videoId);
    this.assertStatus(video, VideoStatus.DRAFT);

    if (video.upload_id) {
      await this.storage.abortMultipartUpload(
        video.source_key,
        video.upload_id,
      );
    }
    await this.videos.delete(video.id);
  }

  // ------------------------------------------------------------------ read

  async getVideo(
    publicId: string,
    viewerUserId?: string,
  ): Promise<VideoResponseDto> {
    const video = await this.findVisibleVideo(publicId, viewerUserId);
    return this.toResponse(video);
  }

  async openSource(
    publicId: string,
    rangeHeader: string | undefined,
  ): Promise<MediaStream> {
    const video = await this.findReadyVideo(publicId);
    const total = Number(video.size_bytes);
    return this.openObject(
      video.source_key,
      total,
      rangeHeader,
      video.original_filename,
      video.content_type,
    );
  }

  async openThumbnail(publicId: string): Promise<MediaStream> {
    const video = await this.findReadyVideo(publicId);
    if (!video.thumbnail_key) throw new VideoNotFoundException();
    const object = await this.storage.getObject(video.thumbnail_key);
    return {
      ...object,
      contentType: 'image/jpeg',
      statusCode: 200,
      totalSize: object.contentLength,
      range: null,
      filename: `${video.public_id}.jpg`,
    };
  }

  // --------------------------------------------------------------- helpers

  private async openObject(
    key: string,
    totalSize: number,
    rangeHeader: string | undefined,
    filename: string,
    contentType: string,
  ): Promise<MediaStream> {
    const range = parseRange(rangeHeader, totalSize);
    const object = await this.storage.getObject(
      key,
      range ? `bytes=${range.start}-${range.end}` : undefined,
    );
    return {
      ...object,
      contentType,
      statusCode: range ? 206 : 200,
      totalSize,
      range,
      filename,
    };
  }

  private async findReadyVideo(publicId: string): Promise<Video> {
    const video = await this.videos.findOne({ where: { public_id: publicId } });
    if (!video || video.status !== VideoStatus.READY) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async findVisibleVideo(
    publicId: string,
    viewerUserId?: string,
  ): Promise<Video> {
    const video = await this.videos.findOne({ where: { public_id: publicId } });
    if (!video) throw new VideoNotFoundException();
    if (video.status === VideoStatus.READY) return video;

    if (viewerUserId) {
      const channel = await this.channelsService.findByUserId(viewerUserId);
      if (channel && channel.id === video.channel_id) return video;
    }
    throw new VideoNotFoundException();
  }

  private async getOwnedVideo(userId: string, videoId: string): Promise<Video> {
    const video = await this.videos.findOne({ where: { id: videoId } });
    if (!video) throw new VideoNotFoundException();

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel || channel.id !== video.channel_id) {
      throw new VideoForbiddenException();
    }
    return video;
  }

  private assertStatus(video: Video, expected: VideoStatus): void {
    if (video.status !== expected) throw new InvalidVideoStateException();
  }

  private totalParts(sizeBytes: number): number {
    return Math.max(1, Math.ceil(sizeBytes / UPLOAD_PART_SIZE_BYTES));
  }

  private titleFromFilename(filename: string): string {
    const withoutExtension = filename.replace(/\.[^./\\]+$/, '');
    return (withoutExtension || filename).slice(0, 150);
  }

  private isPublicIdCollision(err: unknown): boolean {
    if (!(err instanceof QueryFailedError)) return false;
    const e = err as QueryFailedError & { code?: string; detail?: string };
    return (
      e.code === PG_UNIQUE_VIOLATION &&
      typeof e.detail === 'string' &&
      e.detail.includes('public_id')
    );
  }

  private toResponse(video: Video): VideoResponseDto {
    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      durationSeconds:
        video.duration_seconds === null ? null : Number(video.duration_seconds),
      width: video.width,
      height: video.height,
      sizeBytes: Number(video.size_bytes),
      contentType: video.content_type,
      streamUrl: `/videos/${video.public_id}/stream`,
      downloadUrl: `/videos/${video.public_id}/download`,
      thumbnailUrl: video.thumbnail_key
        ? `/videos/${video.public_id}/thumbnail`
        : null,
      createdAt: video.created_at,
    };
  }
}
