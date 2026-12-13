import { InvalidRangeException } from '../../common/exceptions/domain.exception';

export interface ByteRange {
  start: number;
  end: number; // inclusive
}

/**
 * Parses a single-range `Range: bytes=...` header.
 * Returns null when no (or an unsupported multi-range) header is sent,
 * so the caller serves the full resource. Throws InvalidRangeException (416)
 * when the range cannot be satisfied.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    // multi-range or malformed unit: ignore and serve the full resource
    if (header.includes(',') || !header.trim().startsWith('bytes=')) {
      return null;
    }
    throw new InvalidRangeException(size);
  }

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') throw new InvalidRangeException(size);

  let start: number;
  let end: number;

  if (rawStart === '') {
    // suffix range: last N bytes
    const suffix = Number(rawEnd);
    if (suffix === 0) throw new InvalidRangeException(size);
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }

  if (start >= size || start > end) throw new InvalidRangeException(size);

  return { start, end };
}
