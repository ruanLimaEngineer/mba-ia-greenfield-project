export enum VideoStatus {
  DRAFT = 'draft',
  PROCESSING = 'processing',
  READY = 'ready',
  ERROR = 'error',
}

export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const UPLOAD_PART_SIZE_BYTES = 64 * 1024 * 1024; // 64 MiB
export const MAX_PART_URLS_PER_REQUEST = 50;
