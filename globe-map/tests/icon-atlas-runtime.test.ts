// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type {
  IconAtlasRuntimeSample,
  IconAtlasRuntimeReleased,
} from './icon-atlas-runtime-harness.ts';
import type { FrameMeasurement, InputMeasurement } from '../src/measurement.ts';

it('keeps icon atlas pixels, observation and recovery consistent in Chromium', async () => {
  await mkdir('artifacts', { recursive: true });
  const root = process.env.STEP19_ATLAS_OUTPUT
    ? resolve(process.env.STEP19_ATLAS_OUTPUT)
    : await mkdtemp(resolve('artifacts/step19-icon-atlas-runtime-'));
  await mkdir(root, { recursive: true });
  const output = join(root, 'browser');
  // Every execution has a new output directory; failed captures are also evidence.
  await mkdir(output);
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [
      {
        name: 'icon-atlas-runtime-favicon',
        configureServer: (server) => {
          server.middlewares.use('/favicon.ico', (_request, response) => {
            response.statusCode = 204;
            response.end();
          });
        },
      },
    ],
    ...fixtureDependencies('tests/icon-atlas-runtime.html'),
    server: { host: '127.0.0.1', port: 0, watch: null },
  });
  await vite.listen();
  const url = vite.resolvedUrls!.local[0] + 'tests/icon-atlas-runtime.html';
  let recording = false;
  let server: Awaited<ReturnType<typeof createConnection>> | undefined,
    client: Client | undefined;
  const result: Record<string, unknown> = {
    mode: 'browser',
    startedAt: new Date().toISOString(),
  };
  const save = () =>
    writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2));
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = await client!.callTool(
      { name, arguments: args },
      undefined,
      { timeout: 120000 }
    );
    expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
    return (
      (answer.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  const evaluate = async <T = unknown>(code: string): Promise<T> => {
    const text = (await call('browser_evaluate', { function: code }))
      .split('### Result\n')[1]
      .split('\n###')[0];
    return text === 'undefined' ? (undefined as T) : JSON.parse(text);
  };
  try {
    server = await createConnection({
      capabilities: ['core', 'vision', 'devtools'],
      browser: {
        browserName: 'chromium',
        isolated: true,
        launchOptions: {
          headless: true,
          executablePath: process.env.CHROMIUM_PATH,
          args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        },
        contextOptions: { viewport: { width: 800, height: 600 } },
      },
      outputDir: output,
    });
    client = new Client({ name: 'icon-atlas-runtime', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);

    await call('browser_navigate', { url });
    await evaluate(
      `async()=>{while(!window.iconAtlasRuntime) await new Promise(requestAnimationFrame);return true;}`
    );
    result.metadata = await evaluate('()=>iconAtlasRuntime.metadata()');
    const metadata = result.metadata as {
      viewport: number[];
      box: { x: number; y: number; width: number; height: number };
      wasm: string;
    };
    expect(metadata.viewport).toEqual([800, 600]);
    expect(metadata.box).toMatchObject({
      x: 0,
      y: 0,
      width: 600,
      height: 400,
    });
    expect(metadata.wasm).toBe('simd');
    const all: IconAtlasRuntimeSample[][] = [];
    const expectedUploads = [
      [[4, 4]],
      [[4, 4]],
      [
        [4, 4],
        [4, 4],
        [64, 64],
      ],
      [],
      [[4, 4]],
      [],
      [
        [4, 4],
        [64, 64],
        [4, 4],
      ],
      [],
    ];
    for (const enabled of [false, true]) {
      const samples: IconAtlasRuntimeSample[] = [];
      const start = await evaluate<{
        start: Record<string, number>;
        background: IconAtlasRuntimeSample['samples'];
      }>(`()=>iconAtlasRuntime.start(${enabled})`);
      const pass = {
        enabled,
        start,
        samples,
        finish: null as unknown,
        released: null as unknown,
      };
      result[enabled ? 'on' : 'off'] = pass;
      if (enabled) {
        await call('browser_start_video', {
          filename: join(output, 'atlas.webm'),
          size: { width: 800, height: 600 },
          fps: 25,
        });
        recording = true;
      }
      for (let index = 0; index < 8; index++) {
        const value = await evaluate<IconAtlasRuntimeSample>(
          `()=>iconAtlasRuntime.step(${index})`
        );
        samples.push(value);
        await save();
        expect(value.glError).toBe(0);
        expect(value.errors).toEqual([]);
        expect(value.samples.top).toEqual([0, 255, 255, 255]);
        expect(value.samples.bottom).toEqual([255, 255, 0, 255]);
        expect(value.samples.middle).toEqual(
          index === 0 || index === 3
            ? start.background.middle
            : index < 3
              ? [255, 0, 255, 255]
              : [0, 0, 255, 255]
        );
        if (index < 2)
          expect(value.samples.right).toEqual(start.background.right);
        else
          for (let channel = 0; channel < 3; channel++) {
            const expected =
              (channel === 1 ? 128 : 0) +
              start.background.right[channel] * (127 / 255);
            expect(
              Math.abs(value.samples.right[channel] - expected)
            ).toBeLessThanOrEqual(2);
          }
        expect(
          value.uploads.map((row) => row.slice(2)),
          `phase ${index} transfers`
        ).toEqual(expectedUploads[index]);
        expect(value.storage).toEqual(
          index === 0
            ? [[64, 64]]
            : index === 2 || index === 6
              ? [[128, 64]]
              : []
        );
        expect(value.resources.atlas).toMatchObject({
          owners: 1,
          pages: 1,
          images: [1, 2, 3, 2, 3, 3, 3, 3][index],
          rgbaBytes: [64, 128, 16512, 16448, 16512, 16512, 16512, 16512][index],
          pendingBytes: 0,
        });
        if (enabled) {
          expect(value.frame!.imagePixelBytes).toBe(
            value.resources.atlas.rgbaBytes
          );
          expect(value.frame!.imageReservedBytes).toBe(
            index < 2 ? 64 * 64 * 4 : 128 * 64 * 4
          );
          expect(value.atlas.commits - value.before.commits).toBe(
            [0, 1, 2, 4].includes(index) ? 1 : 0
          );
          expect(value.atlas.pageGrowths - value.before.pageGrowths).toBe(
            index === 2 ? 1 : 0
          );
          expect(
            value.atlas.premultipliedPixels - value.before.premultipliedPixels
          ).toBe(index === 2 ? 4096 : [0, 1, 4].includes(index) ? 16 : 0);
          for (const frame of value.intervalFrames) {
            expect(frame.atlas.commits).toBe(0);
            expect(frame.atlas.premultipliedPixels).toBe(0);
          }
        } else {
          expect(value.atlas).toEqual(start.start);
          expect(value.intervalFrames).toEqual([]);
        }
        if (index === 5 || index === 7) {
          expect(value.hash).toBe(samples[index - 1].hash);
          if (enabled) {
            expect(value.frame).not.toBeNull();
            for (const field of [
              'textureBytes',
              'bufferBytes',
              'computedQuads',
              'createdGPUResources',
            ] as const)
              expect(
                value.frame![field],
                `static phase ${index}: ${field}`
              ).toBe(0);
            expect(value.frame!.geometry.createdMeshes).toBe(0);
            expect(value.frame!.packets.uvVertices).toBe(0);
          }
        }
        if (index === 6) expect(value.hash).toBe(samples[5].hash);
        if ([0, 2, 3, 4, 6].includes(index))
          await call('browser_take_screenshot', {
            filename: join(output, `${enabled ? 'on' : 'off'}-${index}.png`),
          });
      }
      pass.finish = await evaluate('()=>iconAtlasRuntime.finish()');
      const finish = pass.finish as {
        inputs: { id: string; measurement: InputMeasurement | null }[];
        frames: FrameMeasurement[];
      };
      expect(finish.inputs).toHaveLength(4);
      if (enabled) {
        expect(
          finish.inputs.map((input) => input.measurement!.work.atlasInputBytes)
        ).toEqual([64, 64, 16384, 64]);
        expect(finish.frames.length).toBeGreaterThan(0);
      } else {
        expect(finish.inputs.map((input) => input.measurement)).toEqual([
          null,
          null,
          null,
          null,
        ]);
        expect(finish.frames).toEqual([]);
      }
      all.push(samples);
      await save();
      if (enabled) {
        const stopped = await call('browser_stop_video', {});
        recording = false;
        result.videoFiles = [
          ...stopped.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
        ].map((match) => match[1]);
      }
      const released = await evaluate<IconAtlasRuntimeReleased>(
        '()=>iconAtlasRuntime.dispose()'
      );
      pass.released = released;
      await save();
      for (const key of [
        'history',
        'attributes',
        'controls',
        'draw',
        'geometry',
        'meshes',
        'requests',
        'images',
        'packets',
        'composition',
      ] as const)
        expect(
          Object.values(released.resources[key]).every((value) => value === 0),
          key
        ).toBe(true);
      for (const [key, memory] of Object.entries(released.resources.live))
        expect(
          Object.values(memory).every((value) => value === 0),
          key
        ).toBe(true);
      expect(released.resources.allocations.currentBytes).toBe(0);
      expect(released.resources.atlas).toMatchObject({
        owners: 0,
        images: 0,
        pages: 0,
        metadataBytes: 0,
        rgbaBytes: 0,
        pendingBytes: 0,
        currentBytes: 0,
      });
      expect(released.resources.created).toBe(released.resources.freed);
      expect(Object.values(released.gpu).every((value) => value === 0)).toBe(
        true
      );
    }
    expect(
      all[0].map(({ hash, samples, view, videoRegions }) => ({
        hash,
        samples,
        view,
        videoRegions,
      }))
    ).toEqual(
      all[1].map(({ hash, samples, view, videoRegions }) => ({
        hash,
        samples,
        view,
        videoRegions,
      }))
    );

    // Identify the content stream by its fixture marker.
    const videos: {
      file: string;
      frames: { index: number; phase: number; colors: number[][] }[];
    }[] = [];
    for (const file of result.videoFiles as string[]) {
      const { stdout } = await promisify(execFile)(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          file,
          '-vf',
          'scale=400:300',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 }
      );
      const frames: { index: number; phase: number; colors: number[][] }[] = [];
      for (
        let at = 0, index = 0;
        at < stdout.length;
        at += 400 * 300 * 3, ++index
      ) {
        const white = (x: number, y: number) => {
          const p = at + (y * 400 + x) * 3;
          return stdout[p] > 200 && stdout[p + 1] > 200 && stdout[p + 2] > 200;
        };
        if (!white(1, 201) || white(5, 201)) continue;
        let phase = 0;
        for (let bit = 0; bit < 3; bit++)
          if (white(1 + bit * 4, 210)) phase |= 1 << bit;
        const colors = [
          [90, 92],
          [90, 108],
          [150, 100],
          [210, 100],
        ].map(([x, y]) => {
          const channels: number[][] = [[], [], []];
          for (let dy = -2; dy <= 2; dy++)
            for (let dx = -2; dx <= 2; dx++) {
              const p = at + ((y + dy) * 400 + x + dx) * 3;
              for (let channel = 0; channel < 3; channel++)
                channels[channel].push(stdout[p + channel]);
            }
          return channels.map((values) => values.sort((a, b) => a - b)[12]);
        });
        frames.push({ index, phase, colors });
      }
      if (new Set(frames.map((frame) => frame.phase)).size === 8)
        videos.push({ file, frames });
    }
    result.videoCandidates = videos;
    await save();
    expect(videos).toHaveLength(1);
    const video = videos[0];
    for (const frame of video.frames) {
      const expected = all[1][frame.phase].videoRegions;
      for (let region = 0; region < 4; region++)
        for (let channel = 0; channel < 3; channel++)
          // Raw-canvas assertions above remain exact. A 5x5 median checks stable
          // interiors without treating lossy video quantization as a new pixel.
          expect(
            Math.abs(frame.colors[region][channel] - expected[region][channel]),
            `video phase ${frame.phase}, frame ${frame.index}, region ${region}, channel ${channel}`
          ).toBeLessThanOrEqual(20);
    }
    const indexes = all[1].map(
      ({ index }) => video.frames.find((frame) => frame.phase === index)!.index
    );
    await promisify(execFile)('ffmpeg', [
      '-v',
      'error',
      '-i',
      video.file,
      '-vf',
      `select='${indexes.map((index) => `eq(n,${index})`).join('+')}',scale=400:300,tile=4x2`,
      '-frames:v',
      '1',
      join(output, 'contact.png'),
    ]);
    result.completedAt = new Date().toISOString();
    result.status = 'passed';
    await save();
  } catch (error) {
    result.status = 'failed';
    result.error = String(error);
    await save();
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    // Attempt every release even when an earlier cleanup fails.
    for (const release of [
      async () => {
        if (recording)
          await client?.callTool({
            name: 'browser_stop_video',
            arguments: {},
          });
      },
      async () => {
        if (client) {
          await client.callTool({
            name: 'browser_evaluate',
            arguments: {
              function: '()=>{window.iconAtlasRuntime?.dispose();return true;}',
            },
          });
        }
      },
      async () => {
        if (client)
          await client.callTool({ name: 'browser_close', arguments: {} });
      },
      async () => {
        if (client) {
          await client.close();
        }
      },
      async () => {
        await server?.close();
      },
      async () => {
        await vite.close();
      },
    ]) {
      try {
        await release();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    result.cleanupErrors = cleanupErrors.map(String);
    if (cleanupErrors.length) result.status = 'failed';
    try {
      await save();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length)
      throw new AggregateError(cleanupErrors, 'Fixture cleanup failed.');
  }
}, 180_000);
