// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { spawn } from 'node:child_process';

/** Origin of the 600 by 400 terrain canvas in the recorded browser viewport. */
export interface PointTerrainVideoCrop {
  /** Horizontal origin in capture pixels. */
  readonly x: number;
  /** Vertical origin in capture pixels. */
  readonly y: number;
}

/** Counts red point pixels in every decoded terrain-video frame.
 * @param file Recorded video path.
 * @param box Original terrain canvas origin.
 * @returns Red pixel counts in decoded frame order, including zero counts.
 * @remarks Preserves the browser test's 12 fps, 600 by 400 crop, 300 by 200
 * scale and strict red-channel thresholds. Retains one 180,000-byte frame,
 * the current stream chunk and at most 65,536 stderr bytes. Only the returned
 * counts grow with video length. Failures reject after the child and pipes close.
 * https://nodejs.org/api/stream.html#readablesymbolasynciterator
 * https://nodejs.org/api/child_process.html#event-close */
export const decodePointTerrainVideo = async (
  file: string,
  box: PointTerrainVideoCrop
): Promise<number[]> => {
  const frame = Buffer.alloc(300 * 200 * 3);
  const stderr = Buffer.alloc(65536);
  const videoRedPixels: number[] = [];
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      `fps=12,crop=600:400:${box.x}:${box.y},scale=300:200`,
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
  // Resolve completion even on errors, so reading stdout cannot leave an
  // unhandled rejection while the decoder is closing its pipes.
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
  // Keep draining stderr after the diagnostic prefix fills up.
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
          let red = 0;
          for (let pixel = 0; pixel < frame.length; pixel += 3)
            if (
              frame[pixel] > 180 &&
              frame[pixel + 1] < 55 &&
              frame[pixel + 2] < 55
            )
              red++;
          videoRedPixels.push(red);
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
    return videoRedPixels;
  } finally {
    // A failed reader must not leave a decoder blocked on an undrained pipe.
    if (!closed && child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    await completion;
  }
};
