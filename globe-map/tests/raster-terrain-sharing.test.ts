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
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type {
  TerrainShellSharingPhase,
  TerrainShellSharingSample,
} from './terrain-harness.ts';

const contexts = {
  'browser-scalar-noaa-dpr2': {
    host: 'browser',
    wasm: 'scalar',
    antialias: false,
    dpr: 2,
  },
  'browser-simd-aa-dpr1': {
    host: 'browser',
    wasm: 'simd',
    antialias: true,
    dpr: 1,
  },
  'browser-simd-noaa-dpr1': {
    host: 'browser',
    wasm: 'simd',
    antialias: false,
    dpr: 1,
  },
} as const;

// Explicit display regression only. An ordinary full-suite run must not require
// a new artifact directory or start these explicit browser/GPU configurations.
it.runIf(Boolean(process.env.STEP19_RASTER_TERRAIN_OUTPUT))(
  'keeps two private shells independent of terrain depth and interleaved icon order',
  async () => {
    const requested = process.env.STEP19_RASTER_TERRAIN_OUTPUT;
    if (!requested)
      throw new Error(
        'Set STEP19_RASTER_TERRAIN_OUTPUT to a new output directory.'
      );
    const contextId =
      process.env.STEP19_RASTER_TERRAIN_CONTEXT ?? 'browser-scalar-noaa-dpr2';
    if (!(contextId in contexts))
      throw new RangeError('Unknown raster terrain display context.');
    const configuration = contexts[contextId as keyof typeof contexts];
    const output = resolve(requested);
    const samples: TerrainShellSharingSample[] = [];
    const videos: {
      phase: TerrainShellSharingPhase;
      requestedFile: string;
      file: string | null;
      stopResponse: string | null;
      candidates: {
        file: string;
        markerSides: {
          frames: number;
          colors: number[][];
          maximumError: number;
          matchingFrames: number[];
        }[];
        matchingFrames: number;
        matched: boolean;
      }[];
      frames: number;
      probes: number;
    }[] = [];
    const cleanupErrors: string[] = [];
    let vite: Awaited<ReturnType<typeof createServer>> | undefined;
    let server: Awaited<ReturnType<typeof createConnection>> | undefined;
    let client: Client | undefined;
    let created = false,
      connected = false,
      harnessReady = false,
      recording = false,
      markerActive = false;
    let failure: string | null = null;
    const call = async (name: string, args: Record<string, unknown>) => {
      if (!client) throw new Error('The public MCP client is not initialized.');
      const result = await client.callTool(
        { name, arguments: args },
        undefined,
        { timeout: 120000 }
      );
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return (
        (result.content as { type: string; text?: string }[]).find(
          (part) => part.type === 'text'
        )?.text ?? ''
      );
    };
    const evaluate = async <T>(expression: string): Promise<T> => {
      const text = await call('browser_evaluate', {
        function: `async()=>${expression}`,
      });
      return JSON.parse(text.split('### Result\n')[1].split('\n###')[0]) as T;
    };
    const rgba = (actual: readonly number[], expected: readonly number[]) => {
      expect(actual).toHaveLength(4);
      for (let axis = 0; axis < 4; axis++)
        expect(Math.abs(actual[axis] - expected[axis])).toBeLessThanOrEqual(
          axis === 3 ? 0 : 2
        );
    };
    try {
      await mkdir(output);
      created = true;
      vite = await createServer({
        configFile: false,
        root: process.env.STEP19_RASTER_TERRAIN_ROOT ?? process.cwd(),
        ...fixtureDependencies('tests/terrain.html'),
        server: { host: '127.0.0.1', port: 0 },
      });
      await vite.listen();
      const url = vite.resolvedUrls!.local[0] + 'tests/terrain.html';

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
            deviceScaleFactor: configuration.dpr,
          },
        },
        outputDir: output,
      });
      client = new Client({ name: 'raster-terrain-sharing', version: '1.0.0' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      connected = true;

      // Await navigation before using the fixture module.
      await call('browser_navigate', { url });
      await evaluate('await terrainHarness.ready');
      harnessReady = true;
      await evaluate(
        `await terrainHarness.mountShellSharing('${configuration.wasm}',${configuration.antialias},2)`
      );
      const phases: readonly TerrainShellSharingPhase[] = [
        'two-shell-terrain',
        'valley-interleaved',
        'valley-last',
        'mountain-buried',
        'mountain-above',
        'idle',
      ];
      const ground = [0, 32, 64, 255],
        overlays = [64, 136, 16, 255];
      for (const phase of phases) {
        const sample = await evaluate<TerrainShellSharingSample>(
          `await terrainHarness.shellSharingPhase('${phase}')`
        );
        samples.push(sample);
        expect(sample.errors).toEqual([]);
        expect(sample.glError).toBe(0);
        expect(sample.device.hidden).toBe(false);
        expect(sample.device.dpr).toBeGreaterThan(0);
        expect(sample.device.dpr).toBe(configuration.dpr);

        expect(sample.view).toMatchObject({
          lng: 0,
          lat: 0,
          z: 20000,
          bearing: 0,
          pitch: 0,
        });
        expect(sample.terrain).toMatchObject({
          active: true,
          minimumMeters: -1500,
          maximumMeters: 6000,
        });
        expect(sample.quality).toMatchObject({
          geometryErrorPixels: 0.075,
          maxPixelRatio: 2,
          renderScale: 1,
        });
        expect(sample.canvasRect).toMatchObject({ width: 600, height: 400 });
        const scale = Math.min(sample.device.dpr, 2);
        expect(sample.rendering).toMatchObject({
          wasm: configuration.wasm,
          antialias: configuration.antialias,
          contextLost: false,
          width: Math.round(600 * scale),
          height: Math.round(400 * scale),
        });
        expect(sample.rendering.tileCount).toBeGreaterThan(0);
        expect(sample.layers.map((layer) => layer.id)).toEqual(
          phase === 'valley-last'
            ? ['ground', 'red', 'green', 'point']
            : ['ground', 'red', 'point', 'green']
        );
        for (const [id, height] of [
          ['red', 5000],
          ['green', 2000],
        ] as const)
          expect(
            sample.layers.find((layer) => layer.id === id)?.state
          ).toMatchObject({
            visible: true,
            opacity: 1,
            placement: { mode: 'constant', heightMeters: height },
          });
        rgba(sample.mountain, ground);
        rgba(sample.valley, overlays);
        let pointColor: number[] | null = null;
        if (phase === 'two-shell-terrain') {
          expect(sample.raw).toBeNull();
          expect(sample.height).toBeNull();
          expect(sample.pointPixel).toBeNull();
        } else {
          const valley =
            phase === 'valley-interleaved' || phase === 'valley-last';
          const position = {
            lng: valley ? 0.024 : -0.024,
            lat: 0,
            z: valley ? -500 : phase === 'mountain-buried' ? 5500 : 6500,
          };
          expect(sample.raw).toMatchObject({
            id: 'point',
            current: position,
            target: position,
          });
          expect(sample.height).toMatchObject({
            inputMeters: position.z,
            placement: { mode: 'absolute' },
            status: 'resolved',
            position,
          });
          pointColor =
            phase === 'valley-interleaved'
              ? [128, 128, 0, 255]
              : phase === 'mountain-buried'
                ? ground
                : [255, 0, 0, 255];
          expect(sample.pointPixel).not.toBeNull();
          rgba(sample.pointPixel!, pointColor);
        }
        if (phase === 'valley-last') expect(sample.raw).toEqual(samples[1].raw);
        if (phase === 'idle') {
          expect(sample.raw).toEqual(samples[4].raw);
          expect(sample.height).toEqual(samples[4].height);
          expect(sample.pointPixel).toEqual(samples[4].pointPixel);
          expect(sample.layers).toEqual(samples[4].layers);
        }
        await call('browser_take_screenshot', {
          filename: resolve(output, phase + '.png'),
        });
        // Each movie contains one stable stage. Its small interior oracle does
        // not claim full-frame equality or a timing measurement.
        const video: (typeof videos)[number] = {
          phase,
          requestedFile: resolve(output, phase + '.webm'),
          file: null,
          stopResponse: null,
          candidates: [],
          frames: 0,
          probes: 0,
        };
        videos.push(video);
        // Identify the recorded page independently of the terrain pixels under test.
        markerActive = true;
        await call('browser_evaluate', {
          function: `async () => {
            const marker = document.createElement('div');
            marker.id = 'step19-terrain-video-marker';
            marker.style.cssText = 'position:fixed;left:940px;top:840px;width:32px;height:16px;display:flex;pointer-events:none;z-index:2147483647';
            for (const color of ['rgb(17,221,34)', 'rgb(232,19,197)']) {
              const part = document.createElement('div');
              part.style.cssText = 'width:16px;height:16px;flex:none;background:' + color;
              marker.appendChild(part);
            }
            document.body.appendChild(marker);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          }`,
        });
        await call('browser_start_video', {
          filename: video.requestedFile,
          size: { width: 1000, height: 900 },
          fps: 25,
        });
        recording = true;
        const held = await evaluate<{ errors: string[]; contextLost: boolean }>(
          'await terrainHarness.holdShellSharing()'
        );
        expect(held.errors).toEqual([]);
        expect(held.contextLost).toBe(false);
        video.stopResponse = await call('browser_stop_video', {});
        recording = false;
        await call('browser_evaluate', {
          function:
            "() => { document.getElementById('step19-terrain-video-marker')?.remove(); }",
        });
        markerActive = false;
        video.candidates = [
          ...video.stopResponse.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
        ].map((match) => ({
          file: match[1],
          markerSides: [],
          matchingFrames: 0,
          matched: false,
        }));
        expect(video.candidates.length, video.stopResponse).toBeGreaterThan(0);
        expect(new Set(video.candidates.map((entry) => entry.file)).size).toBe(
          video.candidates.length
        );
        for (const candidate of video.candidates) {
          for (const [side, expected] of [
            [17, 221, 34],
            [232, 19, 197],
          ].entries()) {
            const { stdout } = await promisify(execFile)(
              'ffmpeg',
              [
                '-v',
                'error',
                '-i',
                candidate.file,
                '-vf',
                `format=rgb24,crop=8:8:${944 + side * 16}:844,scale=1:1`,
                '-pix_fmt',
                'rgb24',
                '-f',
                'rawvideo',
                'pipe:1',
              ],
              { encoding: 'buffer', maxBuffer: 1024 * 1024 }
            );
            expect(stdout.length % 3).toBe(0);
            expect(stdout.length / 3).toBeGreaterThan(1);
            const colors: number[][] = [];
            const matchingFrames: number[] = [];
            let maximumError = 0;
            for (let index = 0; index < stdout.length; index += 3) {
              const color = [
                stdout[index],
                stdout[index + 1],
                stdout[index + 2],
              ];
              if (
                !colors.some((seen) =>
                  seen.every((value, axis) => value === color[axis])
                )
              )
                colors.push(color);
              for (let axis = 0; axis < 3; axis++)
                maximumError = Math.max(
                  maximumError,
                  Math.abs(color[axis] - expected[axis])
                );
              if (
                color.every(
                  (value, axis) => Math.abs(value - expected[axis]) <= 8
                )
              )
                matchingFrames.push(index / 3);
            }
            candidate.markerSides.push({
              frames: stdout.length / 3,
              colors,
              maximumError,
              matchingFrames,
            });
          }
          expect(candidate.markerSides[0].frames).toBe(
            candidate.markerSides[1].frames
          );
          candidate.matchingFrames =
            candidate.markerSides[0].matchingFrames.filter((frame) =>
              candidate.markerSides[1].matchingFrames.includes(frame)
            ).length;
          candidate.matched = candidate.matchingFrames >= 2;
        }
        const selected = video.candidates.filter(
          (candidate) => candidate.matched
        );
        expect(selected, JSON.stringify(video.candidates)).toHaveLength(1);
        const file = selected[0].file;
        video.file = file;
        const probes = [
          { at: sample.probes.mountain, color: ground },
          { at: sample.probes.valley, color: overlays },
          ...(sample.probes.point && pointColor
            ? [{ at: sample.probes.point, color: pointColor }]
            : []),
        ];
        let frames = 0;
        for (const probe of probes) {
          const x = Math.round(sample.canvasRect.x + probe.at.x) - 1;
          const y = Math.round(sample.canvasRect.y + probe.at.y) - 1;
          const { stdout } = await promisify(execFile)(
            'ffmpeg',
            [
              '-v',
              'error',
              '-i',
              file,
              '-vf',
              // Convert before the tiny crop: YUV420 chroma alignment would
              // otherwise round odd coordinates and change the sampled color.
              `format=rgb24,crop=2:2:${x}:${y},scale=1:1`,
              '-pix_fmt',
              'rgb24',
              '-f',
              'rawvideo',
              'pipe:1',
            ],
            { encoding: 'buffer', maxBuffer: 1024 * 1024 }
          );
          expect(stdout.length % 3).toBe(0);
          expect(stdout.length / 3).toBeGreaterThan(1);
          if (frames) expect(stdout.length / 3).toBe(frames);
          frames = stdout.length / 3;
          expect(frames).toBe(selected[0].markerSides[0].frames);
          for (let index = 0; index < stdout.length; index += 3)
            for (let axis = 0; axis < 3; axis++)
              expect(
                Math.abs(stdout[index + axis] - probe.color[axis]),
                `${phase} frame${index / 3} probe(${x},${y}) channel${axis}`
              ).toBeLessThanOrEqual(8);
        }
        video.frames = frames;
        video.probes = probes.length;
      }
    } catch (error) {
      failure =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
    } finally {
      const cleanups: readonly [string, () => Promise<void>][] = [
        [
          'video',
          async () => {
            if (recording && connected) {
              const stopped = await call('browser_stop_video', {});
              recording = false;
              const video = videos[videos.length - 1];
              video.stopResponse = stopped;
              video.candidates = [
                ...stopped.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
              ].map((match) => ({
                file: match[1],
                markerSides: [],
                matchingFrames: 0,
                matched: false,
              }));
            }
          },
        ],
        [
          'video marker',
          async () => {
            if (markerActive && connected)
              await call('browser_evaluate', {
                function:
                  "() => { document.getElementById('step19-terrain-video-marker')?.remove(); }",
              });
          },
        ],
        [
          'map',
          async () => {
            if (harnessReady && connected)
              await call('browser_evaluate', {
                function:
                  '() => { terrainHarness.disposeShellSharing(); return true; }',
              });
          },
        ],
        [
          'browser',
          async () => {
            if (connected && client) {
              await call('browser_close', {});
            }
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
      for (const [name, cleanup] of cleanups)
        try {
          await cleanup();
        } catch (error) {
          cleanupErrors.push(`${name}: ${String(error)}`);
        }
      if (created) {
        try {
          await writeFile(
            resolve(output, 'result.json'),
            JSON.stringify(
              {
                contextId,
                configuration,
                samples,
                videos,
                failure,
                cleanupErrors,
                scope:
                  'Existing33x33 terrain, two private shells, one16px absolute icon; bounded RGBA and stable-video probes with full PNGs retained for visual inspection.',
                timingAcceptance: false,
              },
              null,
              2
            ) + '\n',
            { flag: 'wx' }
          );
        } catch (error) {
          cleanupErrors.push(`result persistence: ${String(error)}`);
        }
      }
    }
    if (failure !== null || cleanupErrors.length)
      throw new Error(
        [failure, ...cleanupErrors].filter((value) => value !== null).join('\n')
      );
  },
  // Each terrain phase records and decodes a separate software-rendered video.
  600_000
);
