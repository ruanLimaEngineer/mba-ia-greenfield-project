import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PROCESS_VIDEO_ATTEMPTS,
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video-processing.types';
import { VideoProcessingService } from './video-processing.service';

@Processor(VIDEO_PROCESSING_QUEUE, {
  concurrency: parseInt(process.env.VIDEO_WORKER_CONCURRENCY || '1', 10),
})
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly processing: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    this.logger.log(
      `Processing video ${job.data.videoId} (attempt ${job.attemptsMade + 1})`,
    );
    await this.processing.process(job.data);
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<ProcessVideoJobData> | undefined, err: Error) {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? PROCESS_VIDEO_ATTEMPTS;
    this.logger.warn(
      `Video ${job.data.videoId} failed (attempt ${job.attemptsMade}/${maxAttempts}): ${err.message}`,
    );
    if (job.attemptsMade >= maxAttempts) {
      await this.processing.markFailed(job.data.videoId, err.message);
    }
  }
}
