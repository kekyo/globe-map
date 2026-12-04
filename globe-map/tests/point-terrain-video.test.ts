// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decodePointTerrainVideo } from './point-terrain-video.ts';

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
const actual =
  await vi.importActual<typeof import('node:child_process')>(
    'node:child_process'
  );
afterEach((): void => {
  vi.restoreAllMocks();
  vi.mocked(spawn).mockReset().mockImplementation(actual.spawn);
});

let directory: string;
let longVideo: string;
let shortVideo: string;
const box = { x: 8, y: 132 };

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-point-terrain-video-'));
  longVideo = join(directory, 'long-lossless.mkv');
  const filter = [
    'color=c=black:s=620x540:r=12:d=34',
    'format=rgb24',
    'drawbox=x=8:y=132:w=600:h=400:color=red:t=fill:enable=gte(n\\,398)',
  ].join(',');
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    filter,
    '-frames:v',
    '400',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    longVideo,
  ]);

  // Uniform crop colors survive lossless coding and scaling without edge ambiguity.
  // Red outside the crop must not leak into counts for an excluded color.
  const colors = [
    [181, 54, 54],
    [180, 0, 0],
    [255, 55, 0],
    [255, 0, 55],
    [255, 0, 0],
    [0, 0, 0],
  ];
  const raw = Buffer.alloc(colors.length * 620 * 540 * 3);
  for (let frame = 0; frame < colors.length; frame++) {
    for (let y = 0; y < 540; y++)
      for (let x = 0; x < 620; x++) {
        const inside =
          x >= box.x && x < box.x + 600 && y >= box.y && y < box.y + 400;
        raw.set(
          inside ? colors[frame] : [255, 0, 0],
          (frame * 620 * 540 + y * 620 + x) * 3
        );
      }
  }
  const rawFile = join(directory, 'known.rgb');
  await writeFile(rawFile, raw);
  shortVideo = join(directory, 'known-lossless.mkv');
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    '620x540',
    '-r',
    '6',
    '-i',
    rawFile,
    '-frames:v',
    '6',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    shortVideo,
  ]);
  await writeFile(
    join(directory, 'fixture.json'),
    JSON.stringify(
      {
        long: {
          frames: 400,
          fps: 12,
          decodedBytes: 72000000,
          formerLimit: 67108864,
          redFrames: [398, 399],
        },
        short: {
          frames: 6,
          fps: 6,
          crop: box,
          colors,
          expected: [60000, 60000, 0, 0, 0, 0, 0, 0, 60000, 60000, 0, 0],
        },
      },
      null,
      2
    )
  );
  console.log('point terrain video fixture: ' + directory);
}, 60000);

it('reads every frame beyond the former 64 MiB decoded-video limit', async () => {
  const counts = await decodePointTerrainVideo(longVideo, box);
  expect(counts).toEqual([...Array<number>(398).fill(0), 60000, 60000]);
  await writeFile(join(directory, 'long-result.json'), JSON.stringify(counts));
}, 60000);

it('preserves 12 fps, crop, scale, strict color thresholds and frame order', async () => {
  const counts = await decodePointTerrainVideo(shortVideo, box);
  expect(counts).toEqual([60000, 60000, 0, 0, 0, 0, 0, 0, 60000, 60000, 0, 0]);
  await writeFile(join(directory, 'known-result.json'), JSON.stringify(counts));
});

it('preserves complete frames across chunks split inside pixels and frame boundaries', async () => {
  const raw = Buffer.alloc(3 * 180000);
  raw.set([181, 54, 54], 0);
  raw.set([255, 0, 0], 179997);
  for (const pixel of [0, 12345, 59999])
    raw.set([255, 0, 0], 360000 + pixel * 3);
  const child = actual.spawn(process.execPath, ['-e', ''], { stdio: 'pipe' });
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  // Fix transport chunk boundaries while retaining an actual child's close lifecycle.
  vi.spyOn(child.stdout, Symbol.asyncIterator).mockImplementation(
    async function* () {
      let at = 0;
      for (const end of [
        1, 2, 179999, 180000, 180001, 360001, 539999, 540000,
      ]) {
        yield raw.subarray(at, end);
        at = end;
      }
      return undefined;
    }
  );
  vi.mocked(spawn).mockReturnValueOnce(child);
  expect(await decodePointTerrainVideo(shortVideo, box)).toEqual([2, 0, 3]);
  expect(closed).toBe(true);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('rejects invalid video input with decoder diagnostics', async () => {
  const file = join(directory, 'invalid.mkv');
  await writeFile(file, 'not a video');
  await expect(decodePointTerrainVideo(file, box)).rejects.toThrow(
    /ffmpeg failed/
  );
});

it('reports spawn failure after the decoder and its pipes close', async () => {
  const child = actual.spawn(join(directory, 'missing-ffmpeg'), [], {
    stdio: 'pipe',
  });
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodePointTerrainVideo(shortVideo, box)).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(closed).toBe(true);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('drains long stderr and retains a bounded failure message', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', "process.stderr.write('E'.repeat(131072),()=>process.exit(7))"],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  let failure: unknown;
  try {
    await decodePointTerrainVideo(shortVideo, box);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  const message = (failure as Error).message;
  expect(message).toMatch(/^ffmpeg failed \(7\)/);
  expect(message).toContain('[stderr truncated]');
  expect(message.length).toBeLessThan(66000);
  expect(closed).toBe(true);
  expect(child.exitCode).toBe(7);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('rejects a decoder that ends inside a frame even with exit code zero', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', 'process.stdout.write(Buffer.alloc(17))'],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodePointTerrainVideo(shortVideo, box)).rejects.toThrow(
    'Incomplete decoded video frame: 17 bytes.'
  );
  expect(closed).toBe(true);
  expect(child.exitCode).toBe(0);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('preserves signal termination as a failure', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', "process.kill(process.pid,'SIGTERM')"],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodePointTerrainVideo(shortVideo, box)).rejects.toThrow(
    /SIGTERM/
  );
  expect(closed).toBe(true);
  expect(child.signalCode).toBe('SIGTERM');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('preserves a stream failure and reaps a decoder waiting for more work', async () => {
  const failure = new Error('point terrain video pipe failed');
  const child = actual.spawn(
    process.execPath,
    [
      '-e',
      'process.stdout.write(Buffer.alloc(180000));setInterval(()=>{},1000)',
    ],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  child.stdout.once('data', () => child.stdout.destroy(failure));
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodePointTerrainVideo(shortVideo, box)).rejects.toBe(failure);
  expect(closed).toBe(true);
  expect(child.signalCode).toBe('SIGKILL');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});
