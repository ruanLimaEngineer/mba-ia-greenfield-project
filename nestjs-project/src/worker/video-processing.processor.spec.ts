import type { Job } from 'bullmq';
import { ProcessVideoJobData } from '../videos/video-processing.types';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingProcessor', () => {
  let processing: { process: jest.Mock; markFailed: jest.Mock };
  let processor: VideoProcessingProcessor;

  const jobWith = (attemptsMade: number, attempts = 3) =>
    ({
      data: { videoId: 'v1', sourceKey: 'k' },
      attemptsMade,
      opts: { attempts },
    }) as unknown as Job<ProcessVideoJobData>;

  beforeEach(() => {
    processing = { process: jest.fn(), markFailed: jest.fn() };
    processor = new VideoProcessingProcessor(
      processing as unknown as VideoProcessingService,
    );
  });

  it('delegates processing to the service', async () => {
    await processor.process(jobWith(0));

    expect(processing.process).toHaveBeenCalledWith({
      videoId: 'v1',
      sourceKey: 'k',
    });
  });

  it('does not mark the video as failed while attempts remain', async () => {
    await processor.onFailed(jobWith(1), new Error('x'));

    expect(processing.markFailed).not.toHaveBeenCalled();
  });

  it('marks the video as failed after the last attempt', async () => {
    await processor.onFailed(jobWith(3), new Error('bad file'));

    expect(processing.markFailed).toHaveBeenCalledWith('v1', 'bad file');
  });
});
