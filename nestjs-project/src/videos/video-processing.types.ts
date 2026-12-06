export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';
export const PROCESS_VIDEO_ATTEMPTS = 3;
export const PROCESS_VIDEO_BACKOFF_MS = 5000;

export interface ProcessVideoJobData {
  videoId: string;
  sourceKey: string;
}
