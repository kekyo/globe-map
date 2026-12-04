// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { spawn } from 'node:child_process';

/** Streams complete RGB frames in order, retaining one frame at a time.
 * @param file WebM recording.
 * @param filter FFmpeg filter that defines the output image.
 * @param frameBytes Number of RGB bytes in the filtered image.
 * @param inspect Receives each frame before its buffer is reused.
 * @returns Completion after the decoder and its pipes close.
 * @remarks A pipe chunk can end inside a pixel or span several frames. */
export const decodeVideoFrames = async (
  file: string,
  filter: string,
  frameBytes: number,
  inspect: (frame: Buffer) => void
): Promise<void> => {
  const frame = Buffer.alloc(frameBytes);
  const stderr = Buffer.alloc(65536);
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      filter,
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let closed = false;
  let failure: Error | undefined;
  let stderrLength = 0;
  let stderrTruncated = false;
  // Resolve completion even on errors, so an early spawn failure cannot leave
  // an unhandled rejection while stdout is still being consumed.
  const completion = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.on('error', (error) => {
      failure ??= error;
    });
    child.once('close', (code, signal) => {
      closed = true;
      resolve({ code, signal });
    });
  });
  // Keep draining after the diagnostic prefix fills up.
  child.stderr.on('data', (chunk: Buffer) => {
    const length = Math.min(chunk.length, stderr.length - stderrLength);
    stderr.set(chunk.subarray(0, length), stderrLength);
    stderrLength += length;
    stderrTruncated ||= length < chunk.length;
  });
  child.stderr.on('error', (error) => {
    failure ??= error;
    child.stdout.destroy(error);
  });
  let used = 0;
  try {
    for await (const chunk of child.stdout) {
      for (let at = 0; at < chunk.length;) {
        const length = Math.min(frame.length - used, chunk.length - at);
        frame.set(chunk.subarray(at, at + length), used);
        used += length;
        at += length;
        if (used === frame.length) {
          inspect(frame);
          used = 0;
        }
      }
    }
    const { code, signal } = await completion;
    if (failure) throw failure;
    if (code !== 0)
      throw new Error(
        `ffmpeg failed (${signal ?? code}): ${stderr.subarray(0, stderrLength).toString('utf8')}${stderrTruncated ? '\n[stderr truncated]' : ''}`
      );
    if (used) throw new Error(`Incomplete decoded video frame: ${used} bytes.`);
  } finally {
    // A failed reader must not leave the owned decoder blocked on a full pipe.
    if (!closed && child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    await completion;
  }
};

/** A visible interpolation frame selected by the existing video color rules. */
export interface InterpolationVideoFrame {
  /** Mean horizontal coordinate of the red silhouette in crop pixels. */
  readonly x: number;
  /** Inclusive horizontal red-pixel extent. */
  readonly width: number;
  /** Blended overlay pixels on the existing interior scanline. */
  readonly overlayWidth: number;
  /** RGB sample at the existing rounded interior probe. */
  readonly pixel: number[];
  /** Number of pixels accepted by the existing blended-color predicate. */
  readonly green: number;
  /** Number of pixels accepted by the existing blended-color predicate. */
  readonly blue: number;
}

/** Center of the original 400 by 400 pin-video crop. */
export interface InterpolationPinVideoBox {
  /** Horizontal center in original capture pixels. */
  readonly cx: number;
  /** Vertical center in original capture pixels. */
  readonly cy: number;
}

/** A marked pin-video frame, including an empty red silhouette. */
export interface InterpolationPinVideoFrame {
  /** Four-bit phase marker, restricted to phases one through nine. */
  readonly phase: number;
  /** Number of pixels matching the strict red-dominance predicate. */
  readonly count: number;
  /** Leftmost red pixel, or 400 when the silhouette is empty. */
  readonly left: number;
  /** Rightmost red pixel, or -1 when the silhouette is empty. */
  readonly right: number;
  /** Topmost red pixel below the marker strip, or 400 when empty. */
  readonly top: number;
  /** Bottommost red pixel, or -1 when the silhouette is empty. */
  readonly bottom: number;
  /** Inclusive horizontal extent; retained unchanged for an empty silhouette. */
  readonly width: number;
  /** Inclusive vertical extent; retained unchanged for an empty silhouette. */
  readonly height: number;
  /** Centroid angle in degrees about the crop center, or NaN when empty. */
  readonly angle: number;
}

/** Decodes the interpolation recording with its existing pixel rules.
 * @param file Recorded content video path.
 * @returns Selected frame metadata in decoded order.
 * @remarks Preserves fps=8, crop=650:600:330:100 and all color/probe predicates.
 * Retains one 1,170,000-byte RGB frame, the current stream chunk and at most
 * 65,536 diagnostic bytes. Only returned metadata grows with recording length.
 * Decoder failures reject after the child and its pipes close.
 * https://nodejs.org/api/stream.html#readablesymbolasynciterator
 * https://nodejs.org/api/child_process.html#event-close
 */
export const decodeInterpolationVideo = async (
  file: string
): Promise<InterpolationVideoFrame[]> => {
  const video: InterpolationVideoFrame[] = [];
  await decodeVideoFrames(
    file,
    'fps=8,crop=650:600:330:100',
    650 * 600 * 3,
    (frame) => {
      let left = 650,
        right = -1,
        top = 600,
        bottom = -1,
        green = 0,
        blue = 0,
        count = 0,
        sum = 0;
      for (let y = 0; y < 600; y++)
        for (let x = 0; x < 650; x++) {
          const p = (y * 650 + x) * 3,
            r = frame[p],
            g = frame[p + 1],
            b = frame[p + 2];
          if (r > 100 && r > g * 1.4 && r > b * 1.4) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            sum += x;
            count++;
          }
          if (r > 100 && g > 20 && b > 20 && Math.abs(g + b - 128) < 30) {
            green++;
            blue++;
          }
        }
      if (count > 100 && right - left < 80) {
        const y = Math.round(top + (bottom - top) * 0.6),
          x = Math.round((left + right) / 2),
          center = (y * 650 + x) * 3;
        let overlayWidth = 0;
        // Recorded red pixels can contain green/blue after screen capture and
        // video conversion. The overlay has equal red and combined green/blue;
        // compare their proportions so the red base is not counted as overlay.
        for (let xx = left; xx <= right; xx++) {
          const p = (y * 650 + xx) * 3;
          if (frame[p] > 90 && frame[p + 1] + frame[p + 2] > frame[p] * 0.65)
            overlayWidth++;
        }
        video.push({
          x: sum / count,
          width: right - left + 1,
          overlayWidth,
          pixel: [...frame.subarray(center, center + 3)],
          green,
          blue,
        });
      }
    }
  );
  return video;
};

/** Decodes the marked pin recording with its existing pixel rules.
 * @param file Recorded content video path.
 * @param box Original capture coordinates of the pin crop center.
 * @returns All accepted marked frames in decoded order, including empty silhouettes.
 * @remarks Preserves fps=12, the rounded 400 by 400 crop, marker thresholds,
 * phase selection, red dominance, centroid and bounds calculations.
 * Retains one 480,000-byte RGB frame, the current stream chunk and at most
 * 65,536 diagnostic bytes. Only returned metadata grows with recording length.
 * Decoder failures reject after the child and its pipes close.
 * https://nodejs.org/api/stream.html#readablesymbolasynciterator
 * https://nodejs.org/api/child_process.html#event-close
 */
export const decodeInterpolationPinVideo = async (
  file: string,
  box: InterpolationPinVideoBox
): Promise<InterpolationPinVideoFrame[]> => {
  const pins: InterpolationPinVideoFrame[] = [];
  await decodeVideoFrames(
    file,
    `fps=12,crop=400:400:${Math.round(box.cx - 200)}:${Math.round(box.cy - 200)}`,
    400 * 400 * 3,
    (frame) => {
      const marker = (8 * 400 + 38) * 3;
      if (
        frame[marker] < 200 ||
        frame[marker + 1] < 200 ||
        frame[marker + 2] < 200
      )
        return;
      let phase = 0;
      for (let bit = 0; bit < 4; bit++)
        if (frame[(8 * 400 + 6 + bit * 8) * 3] > 128) phase |= 1 << bit;
      if (phase < 1 || phase > 9) return;
      let left = 400,
        right = -1,
        top = 400,
        bottom = -1,
        count = 0,
        sx = 0,
        sy = 0;
      for (let y = 25; y < 400; y++)
        for (let x = 0; x < 400; x++) {
          const p = (y * 400 + x) * 3;
          // Preserve the antialiased tip after video conversion by classifying
          // red dominance rather than requiring nearly zero green/blue channels.
          if (
            frame[p] > 100 &&
            frame[p] > frame[p + 1] * 2 &&
            frame[p] > frame[p + 2] * 2
          ) {
            count++;
            sx += x;
            sy += y;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      pins.push({
        phase,
        count,
        left,
        right,
        top,
        bottom,
        width: right - left + 1,
        height: bottom - top + 1,
        angle: (Math.atan2(sx / count - 200, 200 - sy / count) * 180) / Math.PI,
      });
    }
  );
  return pins;
};
