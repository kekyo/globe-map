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
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

interface DisplaySample {
  readonly phase: string;
  readonly north: number[];
  readonly south: number[];
  readonly point: unknown;
  readonly errors: string[];
  readonly glError: number;
  readonly view: {
    lng: number;
    lat: number;
    z: number;
    bearing: number;
    pitch: number;
  };
  readonly info: {
    wasm: string;
    width: number;
    height: number;
    antialias: boolean;
    contextLost: boolean;
    tileCount: number;
  };
  readonly northGround: { lng: number; lat: number };
  readonly southGround: { lng: number; lat: number };
  readonly canvasRect: { x: number; y: number; width: number; height: number };
  readonly active: {
    id: string;
    state: {
      visible: boolean;
      opacity: number;
      placement: { mode: string; heightMeters?: number };
    };
  }[];
  readonly displayed: {
    camera: number;
    pitch: number;
    status: {
      phase: string;
      view: DisplaySample['view'];
      active: DisplaySample['active'];
    };
  };
}

it.runIf(Boolean(process.env.STEP19_RASTER_SHARING_OUTPUT))(
  'composites ordered private shells without stale color/depth across late addition and uncovered passes',
  async () => {
    const requested = process.env.STEP19_RASTER_SHARING_OUTPUT;
    if (!requested)
      throw new Error(
        'Set STEP19_RASTER_SHARING_OUTPUT to a new output directory.'
      );
    const output = resolve(requested);
    let vite: Awaited<ReturnType<typeof createServer>> | undefined;
    let server: Awaited<ReturnType<typeof createConnection>> | undefined;
    let client: Client | undefined;
    let directoryCreated = false,
      connected = false,
      harnessReady = false;
    const cleanupErrors: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      const active = client;
      if (!active) throw new Error('The MCP client is not initialized.');
      const result = await active.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return (
        (result.content as { type: string; text: string }[]).find(
          (value) => value.type === 'text'
        )?.text ?? ''
      );
    };
    const evaluate = async <T>(body: string): Promise<T> => {
      const text = await call('browser_evaluate', { function: body });
      return JSON.parse(text.split('### Result\n')[1].split('\n###')[0]) as T;
    };
    const samples: DisplaySample[] = [];
    let recording = false,
      videoFrames = 0,
      transitions: number[][] = [],
      failure: string | null = null;
    try {
      await mkdir(output);
      directoryCreated = true; // Refuse prior evidence, including retries.
      vite = await createServer({
        configFile: false,
        root: process.cwd(),
        ...fixtureDependencies('tests/raster-height.html'),
        server: { host: '127.0.0.1', port: 0 },
      });
      await vite.listen();
      server = await createConnection({
        capabilities: ['core', 'devtools'],
        browser: {
          browserName: 'chromium',
          isolated: true,
          launchOptions: {
            headless: true,
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
          },
          contextOptions: {
            viewport: { width: 1000, height: 900 },
            deviceScaleFactor: 1,
          },
        },
        outputDir: output,
      });
      client = new Client({ name: 'raster-shell-display', version: '1.0.0' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      connected = true;
      await call('browser_navigate', {
        url: vite.resolvedUrls!.local[0] + 'tests/raster-height.html',
      });
      const ready = await evaluate<{ center: number[]; available: boolean }>(
        'async () => { const h = rasterHeightHarness; const initial = await h.ready; return { center: initial.center, available: typeof h.mountSharing === "function" && typeof h.sharingPhase === "function" }; }'
      );
      harnessReady = true;
      // This is a fixture readiness guard, not a behavioral RED. The complete
      // harness/test pair must pass both before and after product sharing.
      expect(ready.center[0]).toBeGreaterThanOrEqual(127);
      expect(ready.center[0]).toBeLessThanOrEqual(129);
      expect(ready.available, 'missing private-shell display observation').toBe(
        true
      );
      await evaluate(
        'async () => { await rasterHeightHarness.mountSharing(); return { ready: true }; }'
      );
      await call('browser_start_video', {
        filename: resolve(output, 'sharing.webm'),
        size: { width: 1000, height: 900 },
        fps: 25,
      });
      recording = true;
      const phases = [
        'single-red',
        'late-equal',
        'reverse',
        'farther',
        'transparent',
        'gap',
        'rejoin',
        'idle',
      ];
      for (const phase of phases) {
        samples.push(
          await evaluate<DisplaySample>(
            'async () => { const sample = await rasterHeightHarness.sharingPhase(' +
              JSON.stringify(phase) +
              '); return { ...sample, displayed: { camera: Number(document.querySelector("#camera").value), pitch: Number(document.querySelector("#pitch").value), status: JSON.parse(document.querySelector("#status").textContent) } }; }'
          )
        );
        await call('browser_take_screenshot', {
          filename: resolve(output, phase + '.png'),
        });
      }
      await call('browser_stop_video', {});
      recording = false;
      // Straight image alpha is blended into the scratch target, then premultiplied
      // color is composited over [0,32,64]. +/-2 accounts only for RGBA8 rounding.
      const red = [128, 16, 32, 255],
        blueLast = [64, 8, 144, 255],
        redLast = [128, 8, 80, 255];
      const color = (actual: number[], expected: number[]) => {
        expect(actual).toHaveLength(4);
        for (let axis = 0; axis < 4; axis++)
          expect(Math.abs(actual[axis] - expected[axis])).toBeLessThanOrEqual(
            axis === 3 ? 0 : 2
          );
      };
      for (const sample of samples) {
        expect(sample.errors).toEqual([]);
        expect(sample.glError).toBe(0);
        expect(sample.point).toEqual(samples[0].point);
        expect(sample.view).toMatchObject({
          lng: 0,
          lat: 0,
          z: 12000000,
          bearing: 0,
          pitch: 0,
        });
        expect(sample.displayed.camera).toBe(sample.view.z);
        expect(sample.displayed.pitch).toBe(sample.view.pitch);
        expect(sample.displayed.status).toMatchObject({
          phase: sample.phase,
          view: sample.view,
          active: sample.active,
        });
        expect(sample.info).toMatchObject({
          wasm: 'scalar',
          width: 600,
          height: 400,
          antialias: false,
          contextLost: false,
        });
        expect(sample.canvasRect).toEqual(samples[0].canvasRect);
        expect(sample.northGround.lat).toBeGreaterThan(0);
        expect(sample.southGround.lat).toBeLessThan(0);
        expect(sample.active.map((layer) => layer.id)).not.toContain('cloud');
        expect(sample.active.map((layer) => layer.id)).not.toContain('second');
      }
      color(samples[0].north, red);
      color(samples[0].south, red);
      for (const index of [1, 3, 6, 7]) {
        color(samples[index].north, blueLast);
        color(samples[index].south, blueLast);
      }
      color(samples[2].north, redLast);
      color(samples[2].south, redLast);
      color(samples[4].north, red);
      color(samples[4].south, red);
      color(samples[5].north, blueLast);
      color(samples[5].south, red);
      expect(samples[1].active.map((layer) => layer.id)).toEqual([
        'ground',
        'sharing-red',
        'sharing-blue',
      ]);
      expect(samples[2].active.map((layer) => layer.id)).toEqual([
        'ground',
        'sharing-blue',
        'sharing-red',
      ]);
      expect(samples[3].active[2].state.placement).toEqual({
        mode: 'constant',
        heightMeters: 2000,
      });
      for (const index of [1, 3, 4, 5])
        expect(samples[index].info.tileCount).toBeGreaterThan(
          samples[0].info.tileCount
        );
      for (const index of [4, 5]) {
        expect(samples[index].active[2].state).toMatchObject({
          visible: true,
          opacity: 0.5,
          placement: { mode: 'constant', heightMeters: 2000 },
        });
      }
      expect(samples[7].north).toEqual(samples[6].north);
      expect(samples[7].south).toEqual(samples[6].south);
      expect(samples[7].active).toEqual(samples[6].active);
      // Every decoded frame is checked inside both northern image tiles.
      // Tiles can arrive in separate frames: averaging across their boundary
      // would mix two valid colors into a color that is not in the palette.
      // PNGs retain the full display for required visual review; this is not a
      // claim that the video oracle examines every framebuffer pixel.
      const rect = samples[0].canvasRect;
      expect(rect.width).toBe(600);
      expect(rect.height).toBe(400);
      const palette = [red, blueLast, redLast];
      for (const offset of [270, 310]) {
        const { stdout } = await promisify(execFile)(
          'ffmpeg',
          [
            '-v',
            'error',
            '-i',
            resolve(output, 'sharing.webm'),
            '-vf',
            'format=rgb24,crop=20:20:' +
              Math.round(rect.x + offset) +
              ':' +
              Math.round(rect.y + 110) +
              ',scale=1:1',
            '-pix_fmt',
            'rgb24',
            '-f',
            'rawvideo',
            'pipe:1',
          ],
          { encoding: 'buffer', maxBuffer: 1024 * 1024 }
        );
        expect(stdout.length % 3).toBe(0);
        if (videoFrames) expect(stdout.length / 3).toBe(videoFrames);
        videoFrames = stdout.length / 3;
        expect(videoFrames).toBeGreaterThan(8);
        const regionTransitions: number[] = [];
        transitions.push(regionTransitions);
        for (let index = 0; index < stdout.length; index += 3) {
          // The existing video path is lossy; keep a separate, explicit codec bound.
          const matches = palette
            .map((entry, id) => ({ entry, id }))
            .filter(({ entry }) =>
              entry
                .slice(0, 3)
                .every(
                  (value, axis) => Math.abs(stdout[index + axis] - value) <= 8
                )
            );
          expect(
            matches,
            `unexpected video color at x=${offset}, frame ${index / 3}`
          ).toHaveLength(1);
          const id = matches[0].id;
          if (regionTransitions.at(-1) !== id) regionTransitions.push(id);
        }
        expect(regionTransitions).toEqual([0, 1, 2, 1, 0, 1]);
      }
    } catch (error) {
      failure =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
    } finally {
      // Every acquired owner is offered cleanup even when setup, a tool, another
      // cleanup, or result persistence fails. Cleanup cannot replace the first failure.
      const cleanups: readonly [string, () => Promise<void>][] = [
        [
          'video',
          async () => {
            if (recording && connected) await call('browser_stop_video', {});
          },
        ],
        [
          'map',
          async () => {
            if (harnessReady && connected)
              await call('browser_evaluate', {
                function:
                  '() => { rasterHeightHarness.dispose(); return true; }',
              });
          },
        ],
        [
          'browser',
          async () => {
            if (connected) await call('browser_close', {});
          },
        ],
        [
          'client',
          async () => {
            await client?.close();
          },
        ],
        [
          'connection',
          async () => {
            await server?.close();
          },
        ],
        [
          'vite',
          async () => {
            await vite?.close();
          },
        ],
      ];
      for (const [name, cleanup] of cleanups) {
        try {
          await cleanup();
        } catch (error) {
          cleanupErrors.push(name + ': ' + String(error));
        }
      }
      if (directoryCreated) {
        try {
          await writeFile(
            resolve(output, 'result.json'),
            JSON.stringify(
              {
                samples,
                videoFrames,
                transitions,
                failure,
                cleanupErrors,
                timingAcceptance: false,
                scope:
                  'scalar SwiftShader AA-off; full PNG visual review and both northern tile interiors all-frame video oracle',
              },
              null,
              2
            ) + '\n',
            { flag: 'wx' }
          );
        } catch (error) {
          cleanupErrors.push('result persistence: ' + String(error));
        }
      }
    }
    if (failure !== null || cleanupErrors.length)
      throw new Error(
        [failure, ...cleanupErrors].filter((value) => value !== null).join('\n')
      );
  }
);
