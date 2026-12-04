// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decodeElevationVideo } from './elevation-app-video.ts';

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
const actual =
  await vi.importActual<typeof import('node:child_process')>(
    'node:child_process'
  );
let directory: string;
let longVideo: string;
let shortVideo: string;
const results: Record<string, unknown> = {};
const probes = [
  { x: 401.75, y: 521.75 },
  { x: 601.75, y: 201.75 },
];
const samples = [{ probes }, { probes: probes.slice().reverse() }];

afterEach(() => vi.mocked(spawn).mockReset().mockImplementation(actual.spawn));
afterAll(async () => {
  await writeFile(
    join(directory, 'results.json'),
    JSON.stringify(results, null, 2)
  );
});

beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-elevation-app-video-driver-')
  );
  longVideo = join(directory, 'long-lossless.mkv');
  const filter = [
    'color=c=0x102030:s=500x400:r=12:d=80',
    'format=rgb24',
    ...[0, 16, 48].map(
      (x) =>
        `drawbox=x=${x}:y=384:w=8:h=16:color=white:t=fill:enable=gte(n\\,958)`
    ),
  ].join(',');
  await promisify(execFile)('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    filter,
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    longVideo,
  ]);
  await writeFile(
    join(directory, 'fixture.json'),
    JSON.stringify(
      {
        longVideo,
        fps: 12,
        seconds: 80,
        frames: 960,
        expandedBytes: 960 * 500 * 400 * 3,
        previousMaxBuffer: 512 * 1024 * 1024,
        markedIndices: [958, 959],
      },
      null,
      2
    )
  );
  const raw = Buffer.alloc(8 * 500 * 400 * 3);
  const pixel = (
    frame: number,
    x: number,
    y: number,
    rgb: readonly number[]
  ) => {
    raw.set(rgb, (frame * 500 * 400 + y * 500 + x) * 3);
  };
  for (let frame = 0; frame < 8; frame++) {
    const phase = [0, 1, 2, 3, 1, 1, 2, 0][frame];
    const bits = [1, 0, phase & 1, (phase >> 1) & 1, (phase >> 2) & 1, 0, 1];
    const level = frame === 2 ? 201 : 255;
    for (let cell = 0; cell < bits.length; cell++)
      for (let y = 384; y < 400; y++)
        for (let x = cell * 8; x < (cell + 1) * 8; x++)
          pixel(frame, x, y, bits[cell] ? [level, level, level] : [0, 0, 0]);
    if (frame === 0) pixel(frame, 4, 392, [0, 0, 0]);
    if (frame === 4) pixel(frame, 4, 392, [255, 255, 200]);
    if (frame === 5) pixel(frame, 12, 392, [255, 255, 255]);
    for (const [i, probe] of probes.entries())
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          pixel(
            frame,
            Math.floor(probe.x / 2) + dx,
            Math.floor(probe.y / 2) + dy,
            i === 0 ? [10, 20, 30] : [80, 90, 100]
          );
    // One distinct pixel makes the average sensitive to the full 5x5 region.
    pixel(frame, 200, 260, [35, 45, 55]);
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
    '500x400',
    '-r',
    '12',
    '-i',
    rawFile,
    '-c:v',
    'ffv1',
    '-pix_fmt',
    'bgr0',
    shortVideo,
  ]);
  console.log('elevation video fixture: ' + directory);
}, 60000);

it('decodes a long lossless video beyond the former 512 MiB output limit', async () => {
  const frames = await decodeElevationVideo(longVideo, [
    { probes: [{ x: 400, y: 520 }] },
  ]);
  expect(frames.map(({ index, phase }) => ({ index, phase }))).toEqual([
    { index: 958, phase: 1 },
    { index: 959, phase: 1 },
  ]);
  expect(frames[0].colors).toEqual(frames[1].colors);
  await writeFile(
    join(directory, 'long-result.json'),
    JSON.stringify(frames, null, 2)
  );
  results.long = { file: longVideo, expandedBytes: 576000000, frames };
}, 60000);

it('preserves marker thresholds, phase selection, original indices and probe averages', async () => {
  const frames = await decodeElevationVideo(shortVideo, samples);
  expect(frames.map(({ index, phase }) => ({ index, phase }))).toEqual([
    { index: 1, phase: 1 },
    { index: 2, phase: 2 },
    { index: 6, phase: 2 },
  ]);
  for (const frame of frames) {
    const expected =
      frame.phase === 1
        ? [
            [11, 21, 31],
            [80, 90, 100],
          ]
        : [
            [80, 90, 100],
            [11, 21, 31],
          ];
    for (let i = 0; i < expected.length; i++)
      for (let channel = 0; channel < 3; channel++)
        expect(frame.colors[i][channel]).toBeCloseTo(expected[i][channel], 10);
  }
  const [singlePixel] = await decodeElevationVideo(shortVideo, [
    { probes: [{ ...probes[0], sampling: 'center' }] },
  ]);
  expect(singlePixel.colors[0]).toEqual([35, 45, 55]);
  expect(await decodeElevationVideo(shortVideo, [])).toEqual([]);
  results.known = { file: shortVideo, frames, emptySamples: [] };
});

it('rejects an invalid video with ffmpeg diagnostics', async () => {
  const file = join(directory, 'invalid.mkv');
  await writeFile(file, 'not a video');
  await expect(decodeElevationVideo(file, samples)).rejects.toThrow(
    /ffmpeg failed/
  );
});

it('reports spawn failure after closing its pipes', async () => {
  const child = actual.spawn(join(directory, 'missing-ffmpeg'), [], {
    stdio: 'pipe',
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeElevationVideo(shortVideo, samples)).rejects.toMatchObject(
    { code: 'ENOENT' }
  );
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('drains oversized stderr while retaining only a bounded error diagnostic', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', "process.stderr.write('E'.repeat(131072),()=>process.exit(7))"],
    { stdio: 'pipe' }
  );
  vi.mocked(spawn).mockReturnValueOnce(child);
  let failure: unknown;
  try {
    await decodeElevationVideo(shortVideo, samples);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  const message = (failure as Error).message;
  expect(message).toMatch(/^ffmpeg failed \(7\)/);
  expect(message).toContain('[stderr truncated]');
  expect(message.length).toBeLessThan(66000);
  expect(child.exitCode).toBe(7);
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
  results.stderr = {
    inputBytes: 131072,
    errorCharacters: message.length,
    exitCode: child.exitCode,
  };
});

it('rejects successful process output ending inside a frame', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', 'process.stdout.write(Buffer.alloc(17))'],
    { stdio: 'pipe' }
  );
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeElevationVideo(shortVideo, samples)).rejects.toThrow(
    'Incomplete decoded video frame: 17 bytes.'
  );
  expect(child.exitCode).toBe(0);
  expect(child.stdout.destroyed).toBe(true);
});

it('rejects a child terminated by a signal', async () => {
  const child = actual.spawn(
    process.execPath,
    ['-e', "process.kill(process.pid,'SIGTERM')"],
    { stdio: 'pipe' }
  );
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeElevationVideo(shortVideo, samples)).rejects.toThrow(
    /SIGTERM/
  );
  expect(child.signalCode).toBe('SIGTERM');
});

it('terminates and reaps the child when probe inspection fails', async () => {
  const failure = new Error('probe inspection failed');
  const child = actual.spawn(
    process.execPath,
    [
      '-e',
      `const fs=require('node:fs');process.stdout.write(fs.readFileSync(${JSON.stringify(join(directory, 'known.rgb'))}).subarray(600000,1200000));setInterval(()=>{},1000)`,
    ],
    { stdio: 'pipe' }
  );
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(
    decodeElevationVideo(shortVideo, [
      {
        probes: [
          {
            get x(): number {
              throw failure;
            },
            y: 520,
          },
        ],
      },
    ])
  ).rejects.toBe(failure);
  expect(child.signalCode).toBe('SIGKILL');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it('preserves a stdout stream failure while terminating the decoder', async () => {
  const failure = new Error('video pipe failed');
  const child = actual.spawn(
    process.execPath,
    [
      '-e',
      'process.stdout.write(Buffer.alloc(600000));setInterval(()=>{},1000)',
    ],
    { stdio: 'pipe' }
  );
  child.stdout.once('data', () => child.stdout.destroy(failure));
  vi.mocked(spawn).mockReturnValueOnce(child);
  await expect(decodeElevationVideo(shortVideo, samples)).rejects.toBe(failure);
  expect(child.signalCode).toBe('SIGKILL');
  expect(child.stdout.destroyed).toBe(true);
  expect(child.stderr.destroyed).toBe(true);
});

it.runIf(!!process.env.STEP19_ELEVATION_VIDEO_REPLAY)(
  'replays supplied elevation videos with their recorded probe geometry',
  async () => {
    const manifest = JSON.parse(
      await readFile(process.env.STEP19_ELEVATION_VIDEO_REPLAY!, 'utf8')
    ) as {
      file: string;
      samples: { probes: { x: number; y: number; rgb: number[] }[] }[];
    }[];
    const replays = [];
    for (const item of manifest) {
      const frames = await decodeElevationVideo(item.file, item.samples);
      const phases = [...new Set(frames.map((frame) => frame.phase))];
      let maximumDifference = 0;
      if (phases.length === item.samples.length) {
        const indices = [];
        for (let phase = 1; phase <= item.samples.length; phase++) {
          const selected = frames.filter((frame) => frame.phase === phase);
          expect(selected.length).toBeGreaterThanOrEqual(2);
          indices.push(selected[0].index);
          for (const frame of selected)
            for (let probe = 0; probe < frame.colors.length; probe++)
              for (let channel = 0; channel < 3; channel++)
                maximumDifference = Math.max(
                  maximumDifference,
                  Math.abs(
                    frame.colors[probe][channel] -
                      item.samples[phase - 1].probes[probe].rgb[channel]
                  )
                );
        }
        expect(indices).toEqual(indices.slice().sort((a, b) => a - b));
        expect(maximumDifference).toBeLessThanOrEqual(20);
      }
      replays.push({
        file: item.file,
        frames,
        phases,
        maximumDifference,
        complete: phases.length === item.samples.length,
      });
    }
    await writeFile(
      join(directory, 'replays.json'),
      JSON.stringify(replays, null, 2)
    );
    expect(replays.filter(({ complete }) => complete)).toHaveLength(1);
    results.replays = replays.map(
      ({ file, frames, phases, maximumDifference, complete }) => ({
        file,
        markedFrames: frames.length,
        phases,
        maximumDifference,
        complete,
      })
    );
  },
  60000
);
