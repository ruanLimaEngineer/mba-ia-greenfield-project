import { VideoStatus } from '../video.types';

export class InitUploadResponseDto {
  videoId: string;
  publicId: string;
  uploadId: string;
  partSize: number;
  totalParts: number;
  status: VideoStatus;
}

export class PartUrlsResponseDto {
  urls: { partNumber: number; url: string }[];
}

export class CompleteUploadResponseDto {
  videoId: string;
  publicId: string;
  status: VideoStatus;
}

export class VideoResponseDto {
  publicId: string;
  title: string;
  status: VideoStatus;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  contentType: string;
  streamUrl: string;
  downloadUrl: string;
  thumbnailUrl: string | null;
  createdAt: Date;
}
