// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Inspects every pixel of one 1000 by 800 RGB frame from the summary fixture.
 * @param pixels Complete RGB24 decoded frame.
 * @returns Green terrain coverage and all connected orange landmark components.
 * @remarks Eight-neighbor connectivity includes diagonal edge pixels. Thresholds
 * allow video compression but never discard small disconnected orange fragments. */
export const inspectSummaryVideoFrame = (pixels: Uint8Array) => {
  if (pixels.length !== 1000 * 800 * 3)
    throw new Error('Incomplete summary video frame.');
  let terrainPixels = 0;
  const orange = new Set<number>();
  for (let p = 0; p < 1000 * 800; p++) {
    const r = pixels[p * 3],
      g = pixels[p * 3 + 1],
      b = pixels[p * 3 + 2];
    // Use chromatic separation, not absolute red brightness: video chroma
    // subsampling can darken a continuous orange edge to RGB (210, 82, 20).
    if (r - g > 80 && r - b > 110) orange.add(p);
    if (r > 60 && r < 200 && g > 60 && g < 220 && b > 60 && b < 200)
      terrainPixels++;
  }
  const landmarks: {
    x: number;
    y: number;
    width: number;
    height: number;
    area: number;
  }[] = [];
  while (orange.size) {
    const first = orange.values().next().value!;
    const queue = [first];
    orange.delete(first);
    let left = 1000,
      right = 0,
      top = 800,
      bottom = 0;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i],
        x = p % 1000,
        y = Math.floor(p / 1000);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (
            nx >= 0 &&
            nx < 1000 &&
            ny >= 0 &&
            ny < 800 &&
            orange.delete(ny * 1000 + nx)
          )
            queue.push(ny * 1000 + nx);
        }
    }
    landmarks.push({
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      width: right - left + 1,
      height: bottom - top + 1,
      area: queue.length,
    });
  }
  return { terrainPixels, landmarks };
};

/** Decodes all recorded content frames, including unmarked transition frames.
 * @param file Selected MCP content video.
 * @returns Per-frame coverage and landmark shapes in original recording order.
 * @remarks No spatial scaling, frame-rate filter or temporal sampling is used.
 * Raw memory is bounded to one 2,400,000-byte frame plus the current stream chunk
 * and 64 KiB diagnostics. */
export const decodeSummaryVideo = async (file: string) => {
  const metadata = await promisify(execFile)('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height',
    '-of',
    'json',
    file,
  ]);
  const stream = JSON.parse(metadata.stdout).streams[0];
  if (stream?.width !== 1000 || stream?.height !== 800)
    throw new Error('Unexpected content-video dimensions.');
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const buffer = Buffer.alloc(1000 * 800 * 3);
  const frames: ReturnType<typeof inspectSummaryVideoFrame>[] = [];
  let used = 0,
    diagnostic = '',
    failure: Error | undefined,
    closed = false;
  const completion = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      failure = error;
    });
    child.once('close', (code) => {
      closed = true;
      resolve(code);
    });
  });
  child.stderr.on('data', (chunk) => {
    if (diagnostic.length < 65536)
      diagnostic = (diagnostic + chunk.toString()).slice(0, 65536);
  });
  try {
    for await (const chunk of child.stdout) {
      for (let at = 0; at < chunk.length;) {
        const length = Math.min(buffer.length - used, chunk.length - at);
        buffer.set(chunk.subarray(at, at + length), used);
        used += length;
        at += length;
        if (used === buffer.length) {
          frames.push(inspectSummaryVideoFrame(buffer));
          used = 0;
        }
      }
    }
    const code = await completion;
    if (failure) throw failure;
    if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${diagnostic}`);
    if (used) throw new Error(`Incomplete decoded frame: ${used} bytes.`);
    return frames;
  } finally {
    if (!closed && child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    await completion;
  }
};
