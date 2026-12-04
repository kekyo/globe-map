// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { spawn } from 'node:child_process';

/** Capture geometry needed to inspect the corresponding video phase. */
export interface ElevationVideoSample {
  /** Probe centers in the original 1000 by 800 capture. */
  readonly probes: readonly {
    /** Horizontal center in original capture pixels. */
    readonly x: number;
    /** Vertical center in original capture pixels. */
    readonly y: number;
    /** Reads the center pixel or averages a 5 by 5 decoded region (the default). */
    readonly sampling?: 'center' | 'area';
  }[];
}

/** One marked frame, using the existing 12 fps decoded frame index. */
export interface ElevationVideoFrame {
  /** Zero-based index including unmarked frames. */
  readonly index: number;
  /** One-based capture phase encoded by the bottom-left marker. */
  readonly phase: number;
  /** RGB values in probe order, sampled with each probe's requested method. */
  readonly colors: number[][];
}

/** Decodes marked video frames using the elevation driver's existing rules.
 * @param file Recorded video path.
 * @param samples Ordered capture probe geometry.
 * @returns Only marked frames whose phase has a corresponding capture.
 * @remarks Raw output is consumed incrementally using one 600,000-byte frame,
 * the current stream chunk and at most 65,536 stderr bytes. Only marked-frame
 * metadata grows with recording length. Probe centers use the driver's valid
 * 1000 by 800 capture coordinates. Decode/stream failures reject after the child
 * closes; a failed consumer terminates the child before returning.
 * https://nodejs.org/api/stream.html#readablesymbolasynciterator
 * https://nodejs.org/api/child_process.html#event-close */
export const decodeElevationVideo = async (
  file: string,
  samples: readonly ElevationVideoSample[]
): Promise<ElevationVideoFrame[]> => {
  const frame = Buffer.alloc(500 * 400 * 3);
  const stderr = Buffer.alloc(65536);
  const frames: ElevationVideoFrame[] = [];
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      'fps=12,scale=500:400',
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
  // Resolve instead of reject: an early process error must not create an
  // unhandled rejection while stdout is still being consumed.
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
  // Drain stderr even after its bounded diagnostic prefix is full.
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
  const inspect = (index: number) => {
    const white = (x: number) => {
      const p = (392 * 500 + x) * 3;
      return frame[p] > 200 && frame[p + 1] > 200 && frame[p + 2] > 200;
    };
    if (!white(4) || white(12) || !white(52)) return;
    const phase =
      Number(white(20)) | (Number(white(28)) << 1) | (Number(white(36)) << 2);
    if (phase < 1 || phase > samples.length) return;
    const colors = samples[phase - 1].probes.map((probe) => {
      const channels = [0, 0, 0];
      // A 5x5 decoded region corresponds to the capture's 10x10 CSS region.
      const radius = probe.sampling === 'center' ? 0 : 2;
      const area = (2 * radius + 1) ** 2;
      for (let dy = -radius; dy <= radius; dy++)
        for (let dx = -radius; dx <= radius; dx++) {
          const p =
            ((Math.floor(probe.y / 2) + dy) * 500 +
              Math.floor(probe.x / 2) +
              dx) *
            3;
          for (let channel = 0; channel < 3; channel++)
            channels[channel] += frame[p + channel] / area;
        }
      return channels;
    });
    frames.push({ index, phase, colors });
  };
  let used = 0,
    index = 0;
  try {
    for await (const chunk of child.stdout) {
      for (let at = 0; at < chunk.length;) {
        const length = Math.min(frame.length - used, chunk.length - at);
        frame.set(chunk.subarray(at, at + length), used);
        used += length;
        at += length;
        if (used === frame.length) {
          inspect(index++);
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
    return frames;
  } finally {
    // Never leave a decoder blocked on its output after a consumer failure.
    if (!closed && child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    await completion;
  }
};
