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
import {
  decodeInterpolationPinVideo,
  decodeInterpolationVideo,
} from './interpolation-ui-video.ts';
import type {
  InterpolationPinVideoFrame,
  InterpolationVideoFrame,
} from './interpolation-ui-video.ts';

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
let longInterpolation: string;
let longPin: string;
let knownInterpolation: string;
let knownPin: string;
const pinBox = { cx: 208.4, cy: 232.4 };
const execute = promisify(execFile);

// These compact lossless recordings expand beyond the actual 512 MiB limit.
// The only selected frames are at the tail, so truncating the input cannot pass.
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-interpolation-video-'));
  longInterpolation = join(directory, 'long-interpolation.mkv');
  const interpolationFilter = [
    'color=c=black:s=980x700:r=8:d=57.5',
    'format=rgb24',
    'drawbox=x=430:y=200:w=20:h=20:color=red:t=fill:enable=eq(n\\,458)',
    'drawbox=x=530:y=200:w=30:h=20:color=red:t=fill:enable=eq(n\\,459)',
  ].join(',');
  await execute('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    interpolationFilter,
    '-frames:v',
    '460',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    longInterpolation,
  ]);

  longPin = join(directory, 'long-pin.mkv');
  const pinFilter = [
    'color=c=black:s=400x400:r=12:d=94',
    'format=rgb24',
    'drawbox=x=34:y=4:w=8:h=8:color=white:t=fill:enable=gte(n\\,1118)',
    'drawbox=x=2:y=4:w=8:h=8:color=white:t=fill:enable=eq(n\\,1118)',
    'drawbox=x=10:y=4:w=8:h=8:color=white:t=fill:enable=eq(n\\,1119)',
    'drawbox=x=180:y=100:w=20:h=40:color=red:t=fill:enable=eq(n\\,1118)',
    'drawbox=x=210:y=140:w=10:h=30:color=red:t=fill:enable=eq(n\\,1119)',
  ].join(',');
  await execute('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    pinFilter,
    '-frames:v',
    '1120',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    longPin,
  ]);

  // RGB lossless coding preserves exact threshold values. The source frame rate
  // is half the decoder rate, so each accepted frame must occur twice in order.
  const interpolationBytes = Buffer.alloc(8 * 980 * 700 * 3);
  const interpolationPixel = (
    frame: number,
    x: number,
    y: number,
    color: readonly number[]
  ): void => {
    interpolationBytes.set(
      color,
      (frame * 980 * 700 + (y + 100) * 980 + x + 330) * 3
    );
  };
  const interpolationRect = (
    frame: number,
    x: number,
    y: number,
    width: number,
    height: number,
    color: readonly number[]
  ): void => {
    for (let dy = 0; dy < height; dy++)
      for (let dx = 0; dx < width; dx++)
        interpolationPixel(frame, x + dx, y + dy, color);
  };
  for (let frame = 0; frame < 8; frame++)
    for (let y = 0; y < 30; y++)
      for (let x = 0; x < 30; x++)
        interpolationBytes.set(
          [255, 0, 0],
          (frame * 980 * 700 + y * 980 + x) * 3
        );
  interpolationRect(0, 10, 30, 11, 10, [101, 0, 0]);
  interpolationRect(1, 20, 30, 10, 10, [255, 0, 0]);
  interpolationRect(2, 30, 30, 80, 2, [255, 0, 0]);
  interpolationRect(3, 30, 30, 81, 2, [255, 0, 0]);
  interpolationRect(4, 40, 30, 20, 10, [128, 64, 64]);
  interpolationRect(5, 60, 30, 20, 10, [140, 100, 0]);
  interpolationRect(6, 80, 30, 20, 10, [255, 0, 0]);
  for (let x = 80; x < 85; x++) interpolationPixel(6, x, 35, [100, 35, 30]);
  for (let x = 85; x < 90; x++) interpolationPixel(6, x, 35, [100, 36, 30]);
  for (let x = 90; x < 95; x++) interpolationPixel(6, x, 35, [90, 36, 30]);
  interpolationRect(7, 100, 30, 20, 10, [100, 0, 0]);
  const interpolationRaw = join(directory, 'known-interpolation.rgb');
  await writeFile(interpolationRaw, interpolationBytes);
  knownInterpolation = join(directory, 'known-interpolation.mkv');
  await execute('ffmpeg', [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    '980x700',
    '-r',
    '4',
    '-i',
    interpolationRaw,
    '-frames:v',
    '8',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    knownInterpolation,
  ]);

  const pinBytes = Buffer.alloc(11 * 420 * 440 * 3);
  const pinPixel = (
    frame: number,
    x: number,
    y: number,
    color: readonly number[]
  ): void => {
    pinBytes.set(color, (frame * 420 * 440 + (y + 32) * 420 + x + 8) * 3);
  };
  const pinRect = (
    frame: number,
    x: number,
    y: number,
    width: number,
    height: number,
    color: readonly number[]
  ): void => {
    for (let dy = 0; dy < height; dy++)
      for (let dx = 0; dx < width; dx++) pinPixel(frame, x + dx, y + dy, color);
  };
  const marker = (
    frame: number,
    phase: number,
    presence: readonly number[],
    bit: number
  ): void => {
    pinPixel(frame, 38, 8, presence);
    for (let index = 0; index < 4; index++)
      pinPixel(
        frame,
        6 + index * 8,
        8,
        phase & (1 << index) ? [bit, 0, 0] : [0, 0, 0]
      );
  };
  marker(0, 1, [199, 255, 255], 255);
  marker(1, 1, [200, 200, 200], 255);
  marker(2, 2, [255, 255, 255], 129);
  marker(3, 0, [255, 255, 255], 255);
  marker(4, 10, [255, 255, 255], 255);
  marker(5, 9, [255, 255, 255], 255);
  marker(6, 1, [255, 255, 255], 128);
  marker(7, 3, [255, 255, 255], 255);
  marker(8, 9, [255, 255, 255], 255);
  marker(9, 1, [255, 199, 255], 255);
  marker(10, 1, [255, 255, 199], 255);
  pinRect(1, 180, 100, 20, 40, [255, 0, 0]);
  pinRect(2, 210, 140, 10, 30, [255, 0, 0]);
  // Marker-strip red pixels must not create a silhouette in the empty phase.
  pinRect(5, 80, 24, 100, 1, [255, 0, 0]);
  pinPixel(7, 10, 25, [101, 50, 50]);
  pinPixel(7, 20, 25, [100, 0, 0]);
  pinPixel(7, 30, 25, [200, 100, 0]);
  pinPixel(7, 40, 25, [200, 0, 100]);
  pinPixel(7, 50, 24, [255, 0, 0]);
  pinPixel(7, 60, 399, [255, 0, 0]);
  pinRect(8, 100, 170, 10, 20, [255, 0, 0]);
  // Out-of-crop red pixels must not affect any centroid or extent.
  for (let frame = 0; frame < 11; frame++)
    for (let y = 0; y < 20; y++)
      for (let x = 0; x < 20; x++)
        pinBytes.set([255, 0, 0], (frame * 420 * 440 + y * 420 + x) * 3);
  const pinRaw = join(directory, 'known-pin.rgb');
  await writeFile(pinRaw, pinBytes);
  knownPin = join(directory, 'known-pin.mkv');
  await execute('ffmpeg', [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    '420x440',
    '-r',
    '6',
    '-i',
    pinRaw,
    '-frames:v',
    '11',
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    knownPin,
  ]);
  await writeFile(
    join(directory, 'fixture.json'),
    JSON.stringify(
      {
        previousMaxBuffer: 512 * 1024 * 1024,
        interpolation: {
          file: longInterpolation,
          fps: 8,
          frames: 460,
          decodedBytes: 538200000,
          selectedFrames: [458, 459],
        },
        pin: {
          file: longPin,
          fps: 12,
          frames: 1120,
          decodedBytes: 537600000,
          selectedFrames: [1118, 1119],
        },
        knownInterpolation: {
          file: knownInterpolation,
          sourceFps: 4,
          selectedSourceFrames: [0, 2, 4, 6],
        },
        knownPin: {
          file: knownPin,
          sourceFps: 6,
          selectedSourceFrames: [1, 2, 5, 7, 8],
          box: pinBox,
        },
      },
      null,
      2
    )
  );
  console.log('interpolation video fixtures: ' + directory);
}, 120000);

const firstPin: InterpolationPinVideoFrame = {
  phase: 1,
  count: 800,
  left: 180,
  right: 199,
  top: 100,
  bottom: 139,
  width: 20,
  height: 40,
  angle: (Math.atan2(-10.5, 80.5) * 180) / Math.PI,
};
const secondPin: InterpolationPinVideoFrame = {
  phase: 2,
  count: 300,
  left: 210,
  right: 219,
  top: 140,
  bottom: 169,
  width: 10,
  height: 30,
  angle: (Math.atan2(14.5, 45.5) * 180) / Math.PI,
};

it('reads interpolation tail frames beyond the former 512 MiB output limit', async () => {
  const frames = await decodeInterpolationVideo(longInterpolation);
  expect(frames).toEqual([
    {
      x: 109.5,
      width: 20,
      overlayWidth: 0,
      pixel: [255, 0, 0],
      green: 0,
      blue: 0,
    },
    {
      x: 214.5,
      width: 30,
      overlayWidth: 0,
      pixel: [255, 0, 0],
      green: 0,
      blue: 0,
    },
  ]);
  await writeFile(
    join(directory, 'long-interpolation-result.json'),
    JSON.stringify(frames)
  );
}, 120000);

it('reads pin tail frames beyond the former 512 MiB output limit', async () => {
  const frames = await decodeInterpolationPinVideo(longPin, {
    cx: 200,
    cy: 200,
  });
  expect(frames).toEqual([firstPin, secondPin]);
  await writeFile(
    join(directory, 'long-pin-result.json'),
    JSON.stringify(frames)
  );
}, 120000);

it('preserves interpolation crop, 8 fps, order, color and overlay thresholds', async () => {
  const selected: InterpolationVideoFrame[] = [
    {
      x: 15,
      width: 11,
      overlayWidth: 0,
      pixel: [101, 0, 0],
      green: 0,
      blue: 0,
    },
    {
      x: 69.5,
      width: 80,
      overlayWidth: 0,
      pixel: [255, 0, 0],
      green: 0,
      blue: 0,
    },
    {
      x: 49.5,
      width: 20,
      overlayWidth: 20,
      pixel: [128, 64, 64],
      green: 200,
      blue: 200,
    },
    {
      x: 16595 / 185,
      width: 20,
      overlayWidth: 5,
      pixel: [90, 36, 30],
      green: 0,
      blue: 0,
    },
  ];
  const frames = await decodeInterpolationVideo(knownInterpolation);
  expect(frames).toEqual(selected.flatMap((frame) => [frame, frame]));
  await writeFile(
    join(directory, 'known-interpolation-result.json'),
    JSON.stringify(frames)
  );
});

it('preserves pin crop, 12 fps, markers, bounds, angles and empty silhouettes', async () => {
  const selected: InterpolationPinVideoFrame[] = [
    firstPin,
    secondPin,
    {
      phase: 9,
      count: 0,
      left: 400,
      right: -1,
      top: 400,
      bottom: -1,
      width: -400,
      height: -400,
      angle: NaN,
    },
    {
      phase: 3,
      count: 2,
      left: 10,
      right: 60,
      top: 25,
      bottom: 399,
      width: 51,
      height: 375,
      angle: (Math.atan2(-165, -12) * 180) / Math.PI,
    },
    {
      phase: 9,
      count: 200,
      left: 100,
      right: 109,
      top: 170,
      bottom: 189,
      width: 10,
      height: 20,
      angle: (Math.atan2(-95.5, 20.5) * 180) / Math.PI,
    },
  ];
  const frames = await decodeInterpolationPinVideo(knownPin, pinBox);
  expect(frames).toEqual(selected.flatMap((frame) => [frame, frame]));
  await writeFile(
    join(directory, 'known-pin-result.json'),
    JSON.stringify(frames)
  );
});

it.each(['interpolation', 'pin'] as const)(
  'preserves %s frames split inside pixels and across pipe chunks',
  async (kind) => {
    const width = kind === 'pin' ? 400 : 650;
    const frameBytes = kind === 'pin' ? 480000 : 1170000;
    const raw = Buffer.alloc(frameBytes * 3);
    const pixel = (
      frame: number,
      x: number,
      y: number,
      color: readonly number[]
    ): void => {
      raw.set(color, frame * frameBytes + (y * width + x) * 3);
    };
    const rectangle = (
      frame: number,
      x: number,
      y: number,
      w: number,
      h: number
    ): void => {
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < w; dx++)
          pixel(frame, x + dx, y + dy, [255, 0, 0]);
    };
    if (kind === 'pin') {
      for (const [frame, phase] of [1, 9, 2].entries()) {
        pixel(frame, 38, 8, [255, 255, 255]);
        for (let bit = 0; bit < 4; bit++)
          if (phase & (1 << bit)) pixel(frame, 6 + bit * 8, 8, [255, 0, 0]);
      }
      rectangle(0, 180, 100, 20, 40);
      rectangle(2, 210, 140, 10, 30);
    } else {
      rectangle(0, 100, 100, 20, 20);
      rectangle(2, 200, 100, 30, 20);
    }
    const child = actual.spawn(process.execPath, ['-e', ''], { stdio: 'pipe' });
    let closed = false;
    child.once('close', () => {
      closed = true;
    });
    // Control pipe boundaries while preserving an actual child's close lifecycle.
    vi.spyOn(child.stdout, Symbol.asyncIterator).mockImplementation(
      async function* () {
        let offset = 0;
        for (const end of [
          1,
          2,
          frameBytes - 1,
          frameBytes + 1,
          raw.length - 1,
          raw.length,
        ]) {
          yield raw.subarray(offset, end);
          offset = end;
        }
        return undefined;
      }
    );
    vi.mocked(spawn).mockReturnValueOnce(child);
    if (kind === 'pin') {
      expect(await decodeInterpolationPinVideo(knownPin, pinBox)).toEqual([
        firstPin,
        {
          phase: 9,
          count: 0,
          left: 400,
          right: -1,
          top: 400,
          bottom: -1,
          width: -400,
          height: -400,
          angle: NaN,
        },
        secondPin,
      ]);
    } else {
      expect(await decodeInterpolationVideo(knownInterpolation)).toEqual([
        {
          x: 109.5,
          width: 20,
          overlayWidth: 0,
          pixel: [255, 0, 0],
          green: 0,
          blue: 0,
        },
        {
          x: 214.5,
          width: 30,
          overlayWidth: 0,
          pixel: [255, 0, 0],
          green: 0,
          blue: 0,
        },
      ]);
    }
    expect(closed).toBe(true);
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  }
);

it('rejects invalid video input with decoder diagnostics', async () => {
  const file = join(directory, 'invalid.mkv');
  await writeFile(file, 'not a video');
  await expect(decodeInterpolationPinVideo(file, pinBox)).rejects.toThrow(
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
  await expect(
    decodeInterpolationPinVideo(knownPin, pinBox)
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(closed).toBe(true);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('rejects an incomplete last frame even when the decoder exits successfully', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', 'process.stdout.write(Buffer.alloc(480017))'],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeInterpolationPinVideo(knownPin, pinBox)).rejects.toThrow(
    'Incomplete decoded video frame: 17 bytes.'
  );
  expect(closed).toBe(true);
  expect(child.exitCode).toBe(0);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('drains long stderr while retaining bounded failure diagnostics', async () => {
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
    await decodeInterpolationPinVideo(knownPin, pinBox);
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

it('preserves signal termination as a decoder failure', async () => {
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
  await expect(decodeInterpolationPinVideo(knownPin, pinBox)).rejects.toThrow(
    /SIGTERM/
  );
  expect(closed).toBe(true);
  expect(child.signalCode).toBe('SIGTERM');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('preserves a stream failure and reaps a decoder waiting for more work', async () => {
  const failure = new Error('interpolation video pipe failed');
  const child = actual.spawn(
    process.execPath,
    [
      '-e',
      'process.stdout.write(Buffer.alloc(480000));setInterval(()=>{},1000)',
    ],
    { stdio: 'pipe' }
  );
  let closed = false;
  child.once('close', () => {
    closed = true;
  });
  child.stdout.once('data', () => child.stdout.destroy(failure));
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeInterpolationPinVideo(knownPin, pinBox)).rejects.toBe(
    failure
  );
  expect(closed).toBe(true);
  expect(child.signalCode).toBe('SIGKILL');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});
