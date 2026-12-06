import { FfmpegService } from './ffmpeg.service';

describe('FfmpegService (pure helpers)', () => {
  describe('thumbnailTimestamp', () => {
    it('uses 10% of the duration for long videos', () => {
      expect(FfmpegService.thumbnailTimestamp(600)).toBeCloseTo(60);
    });

    it('uses at least 1 second', () => {
      expect(FfmpegService.thumbnailTimestamp(5)).toBe(1);
    });

    it('uses the first frame for clips of 1 second or less', () => {
      expect(FfmpegService.thumbnailTimestamp(0.8)).toBe(0);
    });
  });

  describe('parseProbe', () => {
    const valid = JSON.stringify({
      format: {
        duration: '12.480000',
        format_name: 'mov,mp4',
        bit_rate: '1500000',
      },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
    });

    it('extracts duration, resolution, codecs, format and bitrate', () => {
      expect(FfmpegService.parseProbe(valid)).toEqual({
        durationSeconds: 12.48,
        width: 1280,
        height: 720,
        videoCodec: 'h264',
        audioCodec: 'aac',
        formatName: 'mov,mp4',
        bitrate: 1500000,
      });
    });

    it('accepts videos without audio', () => {
      const json = JSON.stringify({
        format: { duration: '3' },
        streams: [
          { codec_type: 'video', codec_name: 'vp9', width: 10, height: 10 },
        ],
      });

      expect(FfmpegService.parseProbe(json).audioCodec).toBeNull();
    });

    it('rejects files without a video stream', () => {
      const json = JSON.stringify({
        format: { duration: '3' },
        streams: [{ codec_type: 'audio', codec_name: 'aac' }],
      });

      expect(() => FfmpegService.parseProbe(json)).toThrow('no video stream');
    });

    it('rejects a missing or non-positive duration', () => {
      const json = JSON.stringify({
        format: {},
        streams: [{ codec_type: 'video', codec_name: 'h264' }],
      });

      expect(() => FfmpegService.parseProbe(json)).toThrow('duration');
    });

    it('rejects invalid JSON', () => {
      expect(() => FfmpegService.parseProbe('not json')).toThrow(
        'invalid JSON',
      );
    });
  });
});
