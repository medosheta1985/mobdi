import type { SegmentState } from './types';

/** Don't bother creating a segment smaller than this. */
export const MIN_SEGMENT_SIZE = 256 * 1024;
/** A segment may only be re-split while it still has this much left. */
export const MIN_SPLIT_SIZE = 1024 * 1024;

export function segment(index: number, start: number, end: number): SegmentState {
  return { index, start, end, downloaded: 0, status: 'pending' };
}

/**
 * Divide `size` bytes into up to `connections` contiguous inclusive ranges.
 * Unknown size (<= 0) yields a single open-ended segment.
 */
export function planSegments(size: number, connections: number): SegmentState[] {
  if (!Number.isFinite(size) || size <= 0) return [segment(0, 0, -1)];
  const wanted = Math.max(1, Math.min(32, Math.round(connections) || 1));
  const count = Math.max(1, Math.min(wanted, Math.floor(size / MIN_SEGMENT_SIZE)));
  const chunk = Math.floor(size / count);
  const segments: SegmentState[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = i * chunk;
    const end = i === count - 1 ? size - 1 : start + chunk - 1;
    segments.push(segment(i, start, end));
  }
  return segments;
}

/** Bytes still missing for this segment (Infinity for open-ended ranges). */
export function segRemaining(seg: SegmentState): number {
  if (seg.end < 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, seg.end - seg.start - seg.downloaded + 1);
}

export function sumDownloaded(segments: SegmentState[]): number {
  return segments.reduce((total, seg) => total + seg.downloaded, 0);
}

/**
 * Halve `seg`'s remaining range and return the new tail segment (index is
 * assigned by the caller). Mutates `seg.end`. Returns null when the range is
 * too small to be worth another connection.
 */
export function splitSegment(seg: SegmentState, minSize = MIN_SPLIT_SIZE): SegmentState | null {
  if (seg.end < 0) return null;
  const absStart = seg.start + seg.downloaded;
  const remaining = seg.end - absStart + 1;
  if (remaining < minSize * 2) return null;
  const take = Math.floor(remaining / 2);
  const tail = segment(-1, absStart + take, seg.end);
  seg.end = absStart + take - 1;
  return tail;
}

export function biggestRemaining(segments: SegmentState[]): SegmentState | null {
  let best: SegmentState | null = null;
  for (const seg of segments) {
    if (seg.status !== 'active') continue;
    if (!best || segRemaining(seg) > segRemaining(best)) best = seg;
  }
  return best;
}

export function nextIndex(segments: SegmentState[]): number {
  return segments.reduce((max, seg) => Math.max(max, seg.index), -1) + 1;
}

/**
 * The segments in the order their bytes appear in the file. Dynamic splitting
 * gives a tail a fresh index at the end of the list, so index order is not file
 * order: assembling by index writes a split chunk at the wrong offset and the
 * finished file has the right size with scrambled bytes.
 */
export function orderedSegments(segments: SegmentState[]): SegmentState[] {
  return [...segments].sort((a, b) => a.start - b.start);
}
