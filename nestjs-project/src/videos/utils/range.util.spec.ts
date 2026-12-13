import { InvalidRangeException } from '../../common/exceptions/domain.exception';
import { parseRange } from './range.util';

describe('parseRange', () => {
  const size = 1000;

  it('returns null without a header', () => {
    expect(parseRange(undefined, size)).toBeNull();
  });

  it('parses start-end', () => {
    expect(parseRange('bytes=0-99', size)).toEqual({ start: 0, end: 99 });
  });

  it('parses open-ended ranges', () => {
    expect(parseRange('bytes=500-', size)).toEqual({ start: 500, end: 999 });
  });

  it('parses suffix ranges', () => {
    expect(parseRange('bytes=-100', size)).toEqual({ start: 900, end: 999 });
  });

  it('clamps end beyond the size', () => {
    expect(parseRange('bytes=900-5000', size)).toEqual({
      start: 900,
      end: 999,
    });
  });

  it('ignores multi-range headers (serves full resource)', () => {
    expect(parseRange('bytes=0-10,20-30', size)).toBeNull();
  });

  it.each(['bytes=1000-', 'bytes=500-100', 'bytes=-', 'bytes=-0'])(
    'throws 416 for %s',
    (header) => {
      expect(() => parseRange(header, size)).toThrow(InvalidRangeException);
    },
  );
});
