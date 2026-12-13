import type { Readable } from 'stream';

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface StoredObjectStream {
  body: Readable;
  contentLength: number;
  contentType: string | undefined;
}

export interface ObjectHead {
  contentLength: number;
  contentType: string | undefined;
}
