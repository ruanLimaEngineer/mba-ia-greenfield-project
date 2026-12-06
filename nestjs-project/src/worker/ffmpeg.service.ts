import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';

export interface ProbeResult {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  formatName: string | null;
  bitrate: number | null;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface FfprobeOutput {
  format?: { duration?: string; format_name?: string; bit_rate?: string };
  streams?: FfprobeStream[];
}

const PROBE_TIMEOUT_MS = 2 * 60 * 1000;
const THUMBNAIL_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const THUMBNAIL_WIDTH = 640;

@Injectable()
export class FfmpegService {
  /** Reads container/stream metadata with ffprobe. `source` is a local path or an HTTP(S) URL. */
  async probe(source: string): Promise<ProbeResult> {
    const stdout = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        source,
      ],
      PROBE_TIMEOUT_MS,
    );

    return FfmpegService.parseProbe(stdout.toString('utf8'));
  }

  /** Extracts a single JPEG frame at `atSeconds` and returns the image bytes. */
  async extractThumbnail(source: string, atSeconds: number): Promise<Buffer> {
    const image = await this.run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        atSeconds.toFixed(3),
        '-i',
        source,
        '-frames:v',
        '1',
        '-vf',
        `scale=${THUMBNAIL_WIDTH}:-2`,
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      THUMBNAIL_TIMEOUT_MS,
    );

    if (image.length === 0) throw new Error('ffmpeg produced no frame');
    return image;
  }

  /** 10% into the video, at least 1s, or the first frame for very short clips. */
  static thumbnailTimestamp(durationSeconds: number): number {
    if (durationSeconds <= 1) return 0;
    return Math.max(1, durationSeconds * 0.1);
  }

  static parseProbe(json: string): ProbeResult {
    let data: FfprobeOutput;
    try {
      data = JSON.parse(json) as FfprobeOutput;
    } catch {
      throw new Error('ffprobe returned invalid JSON');
    }

    const video = data.streams?.find((s) => s.codec_type === 'video');
    if (!video) throw new Error('File has no video stream');

    const audio = data.streams?.find((s) => s.codec_type === 'audio');
    const duration = Number(data.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('Could not determine the video duration');
    }
    const bitrate = Number(data.format?.bit_rate);

    return {
      durationSeconds: duration,
      width: video.width ?? null,
      height: video.height ?? null,
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      formatName: data.format?.format_name ?? null,
      bitrate: Number.isFinite(bitrate) ? Math.round(bitrate) : null,
    };
  }

  private run(
    command: string,
    args: string[],
    timeoutMs: number,
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // No shell: args are passed as an array, never interpolated into a string
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks: Buffer[] = [];
      const errors: Buffer[] = [];
      let size = 0;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(() => reject(new Error(`${command} timed out`)));
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_STDOUT_BYTES) {
          child.kill('SIGKILL');
          finish(() => reject(new Error(`${command} output too large`)));
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (errors.length < 20) errors.push(chunk);
      });
      child.on('error', (err) =>
        finish(() =>
          reject(new Error(`${command} failed to start: ${err.message}`)),
        ),
      );
      child.on('close', (code) => {
        finish(() => {
          if (code === 0) {
            resolve(Buffer.concat(chunks));
          } else {
            // stderr may contain the presigned URL: keep only the first line, URL stripped
            const message = Buffer.concat(errors)
              .toString('utf8')
              .split('\n')[0]
              .replace(/https?:\/\/\S+/g, '<url>');
            reject(
              new Error(`${command} exited with code ${code}: ${message}`),
            );
          }
        });
      });
    });
  }
}
