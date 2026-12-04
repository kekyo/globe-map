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
import type { RasterLifecycleSample } from './raster-height-harness.ts';
import type { TerrainGPUSnapshot } from './terrain-gpu-probe.ts';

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
it.runIf(Boolean(process.env.STEP19_RASTER_LIFECYCLE_OUTPUT))(
  'bounds private-shell targets across visibility, resize, DPR, restore and disposal',
  async () => {
    const requested = process.env.STEP19_RASTER_LIFECYCLE_OUTPUT;
    if (!requested)
      throw new Error(
        'Set STEP19_RASTER_LIFECYCLE_OUTPUT to a new output directory.'
      );
    const contextId =
      process.env.STEP19_RASTER_LIFECYCLE_CONTEXT ?? 'browser-scalar-noaa-dpr2';
    if (!(contextId in contexts))
      throw new RangeError('Unknown raster lifecycle display context.');
    const configuration = contexts[contextId as keyof typeof contexts];
    const equalHeightSetting = process.env.STEP19_RASTER_LIFECYCLE_EQUAL_HEIGHT;
    if (
      equalHeightSetting !== undefined &&
      equalHeightSetting !== '0' &&
      equalHeightSetting !== '1'
    )
      throw new RangeError(
        'STEP19_RASTER_LIFECYCLE_EQUAL_HEIGHT must be 0 or 1.'
      );
    const equalHeight = equalHeightSetting === '1';
    const output = resolve(requested);
    const samples: RasterLifecycleSample[] = [];
    const videos: {
      phase: string;
      file: string;
      frames: number;
    }[] = [];
    const videoSelections: {
      phase: string;
      files: string[];
      candidates: { file: string; frames: number; markerFrames: number }[];
    }[] = [];
    const independent =
      process.env.STEP19_RASTER_LIFECYCLE_LAYOUT === 'independent';
    let disposed: TerrainGPUSnapshot | undefined;
    const cleanupErrors: string[] = [];
    let vite: Awaited<ReturnType<typeof createServer>> | undefined;
    let server: Awaited<ReturnType<typeof createConnection>> | undefined;
    let client: Client | undefined;
    let created = false,
      connected = false,
      harnessReady = false,
      recording = false;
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
        root: process.env.STEP19_RASTER_LIFECYCLE_ROOT ?? process.cwd(),
        ...fixtureDependencies('tests/raster-height.html'),
        server: { host: '127.0.0.1', port: 0 },
      });
      await vite.listen();
      const url = vite.resolvedUrls!.local[0] + 'tests/raster-height.html';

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
      client = new Client({
        name: 'raster-lifecycle-sharing',
        version: '1.0.0',
      });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      connected = true;

      // Await navigation before using the fixture module.
      await call('browser_navigate', { url });
      await evaluate('await rasterHeightHarness.ready');
      harnessReady = true;
      await evaluate(
        `await rasterHeightHarness.mountLifecycle('${configuration.wasm}',${configuration.antialias},2,${equalHeight})`
      );
      const phases = [
        'single',
        'both',
        'resize-small',
        'resize-large',
        'ratio-one',
        'ratio-two',
        'hide-blue',
        'hide-all',
        'show-both',
        'remove-blue',
        'remove-all',
        'readd',
        'restore',
        'idle',
      ];
      const ground = [0, 32, 64, 255],
        red = [128, 16, 32, 255],
        both = [64, 8, 144, 255];
      let previousBytes: number | undefined;
      for (const phase of phases) {
        const sample = await evaluate<RasterLifecycleSample>(
          "await rasterHeightHarness.lifecyclePhase('" + phase + "')"
        );
        samples.push(sample);
        expect(sample.errors).toEqual([]);
        expect(sample.glError).toBe(0);
        expect(sample.hidden).toBe(false);
        if (phase === 'restore') {
          expect(sample.loss?.contextLost).toBe(true);
          for (const usage of Object.values(sample.loss!.resources.live))
            expect(usage).toEqual({ count: 0, bytes: 0, unknownStorage: 0 });
          expect(sample.loss!.resources.targets.live).toEqual({
            count: 0,
            bytes: 0,
            unknownStorage: 0,
          });
        }
        expect(sample.dpr).toBeGreaterThan(0);
        expect(sample.dpr).toBe(configuration.dpr);

        expect(sample.view).toMatchObject({
          lng: 0,
          lat: 0,
          z: 12000000,
          bearing: 0,
          pitch: 0,
        });
        expect(sample.info).toMatchObject({
          wasm: configuration.wasm,
          antialias: configuration.antialias,
          contextLost: false,
        });
        expect(sample.attributes?.antialias).toBe(configuration.antialias);
        const cssWidth = phase === 'resize-small' ? 480 : 600,
          cssHeight = phase === 'resize-small' ? 320 : 400;
        expect(sample.canvasRect).toMatchObject({
          width: cssWidth,
          height: cssHeight,
        });
        const ratio = phase === 'ratio-one' ? 1 : 2;
        expect(sample.quality).toMatchObject({
          geometryErrorPixels: 0.075,
          maxPixelRatio: ratio,
          renderScale: 1,
        });
        expect(sample.width).toBe(
          Math.round(cssWidth * Math.min(sample.dpr, ratio))
        );
        expect(sample.height).toBe(
          Math.round(cssHeight * Math.min(sample.dpr, ratio))
        );
        const members = ['single', 'hide-blue', 'remove-blue'].includes(phase)
          ? 1
          : ['hide-all', 'remove-all'].includes(phase)
            ? 0
            : 2;
        expect(sample.active).toEqual([
          'ground',
          ...(members ? ['sharing-red'] : []),
          ...(members === 2 ? ['sharing-blue'] : []),
        ]);
        const blueHeightMeters = equalHeight ? 5000 : 2000;
        expect(sample.fixture).toEqual({
          equalHeight,
          redHeightMeters: 5000,
          blueHeightMeters,
        });
        // Hidden layers still expose placement; removal and re-addition must use
        // the same explicit fixture value, including after context restoration.
        const shellIds =
          phase === 'remove-all'
            ? []
            : ['single', 'remove-blue'].includes(phase)
              ? ['sharing-red']
              : ['sharing-red', 'sharing-blue'];
        expect(
          sample.shells.map((layer) => ({
            id: layer.id,
            placement: layer.state.placement,
          }))
        ).toEqual(
          shellIds.map((id) => ({
            id,
            placement: {
              mode: 'constant',
              heightMeters: id === 'sharing-red' ? 5000 : blueHeightMeters,
            },
          }))
        );
        expect(sample.native.meshes.meshes).toBeGreaterThan(0);
        for (const value of [
          sample.native.meshes.exclusiveBytes,
          sample.native.geometry.exclusiveBytes,
          sample.native.geometry.cachedMeshReferenceBytes,
          sample.native.packets.uvBytes,
          sample.native.wasmCapacityBytes,
        ]) {
          expect(Number.isFinite(value)).toBe(true);
          expect(value).toBeGreaterThanOrEqual(0);
        }
        const color = members === 2 ? both : members === 1 ? red : ground;
        rgba(sample.north, color);
        rgba(sample.south, color);
        expect(
          sample.interiorColors.reduce((count, entry) => count + entry.count, 0)
        ).toBeGreaterThan(40000);
        for (const entry of sample.interiorColors) rgba(entry.rgba, color);
        const targets = 1 + (independent ? members : Number(members > 0));
        const resources = sample.resources,
          sampleCounts = resources.targets.samples;
        expect(sampleCounts).toHaveLength(targets * 2);
        expect(new Set(sampleCounts).size).toBe(1);
        const requestedSamples = sampleCounts[0];
        if (configuration.antialias)
          expect(requestedSamples).toBeGreaterThan(0);
        else expect(requestedSamples).toBe(0);
        expect(requestedSamples).toBeLessThanOrEqual(4);
        const unitBytes =
          sample.width *
          sample.height *
          (8 * Math.max(1, requestedSamples) + 4);
        expect(resources.live.framebuffers.count).toBe(targets * 2);
        expect(resources.live.renderbuffers).toEqual({
          count: targets * 2,
          bytes:
            targets *
            sample.width *
            sample.height *
            8 *
            Math.max(1, requestedSamples),
          unknownStorage: 0,
        });
        expect(resources.targets.textures).toEqual({
          count: targets,
          bytes: targets * sample.width * sample.height * 4,
          unknownStorage: 0,
        });
        expect(resources.targets.live).toEqual({
          count: targets * 5,
          bytes: targets * unitBytes,
          unknownStorage: 0,
        });
        expect(resources.targets.peak.unknownStorage).toBe(0);
        if (previousBytes !== undefined)
          expect(resources.targets.peak.bytes).toBe(
            Math.max(previousBytes, targets * unitBytes)
          );
        expect(resources.targets.peak.count).toBeLessThanOrEqual(
          (independent ? 3 : 2) * 5
        );
        previousBytes = resources.targets.live.bytes;
        await call('browser_take_screenshot', {
          filename: resolve(output, phase + '.png'),
        });
        // Record stable states spanning both dimensions, both DPR limits, target
        // release/recreation, and context restoration. No timing is measured.
        if (
          [
            'both',
            'resize-small',
            'ratio-one',
            'hide-all',
            'readd',
            'restore',
          ].includes(phase)
        ) {
          // Identify the recorded page using a marker independent of the GL color.
          await call('browser_evaluate', {
            function: `async () => {
            const marker = document.createElement('div'); marker.id = 'step19-video-marker';
            marker.style.cssText = 'position:fixed;left:940px;top:840px;width:32px;height:16px;display:flex;z-index:2147483647;pointer-events:none';
            for (const color of ['rgb(17,221,34)', 'rgb(232,19,197)']) {
              const part = document.createElement('div'); part.style.cssText = 'width:16px;height:16px;background:'+color; marker.appendChild(part);
            }
            document.body.appendChild(marker); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return true;
          }`,
          });
          await call('browser_start_video', {
            filename: resolve(output, phase + '.webm'),
            size: { width: 1000, height: 900 },
            fps: 25,
          });
          recording = true;
          await evaluate("await rasterHeightHarness.lifecyclePhase('idle')");
          const stopped = await call('browser_stop_video', {});
          recording = false;
          await call('browser_evaluate', {
            function:
              "() => { document.getElementById('step19-video-marker')?.remove(); return true; }",
          });
          const files = [
            ...stopped.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
          ].map((match) => match[1]);
          expect(files.length, stopped).toBeGreaterThan(0);
          const selection = {
            phase,
            files,
            candidates: [] as {
              file: string;
              frames: number;
              markerFrames: number;
            }[],
          };
          videoSelections.push(selection);
          for (const candidate of files) {
            const channels: Buffer[] = [];
            for (const left of [944, 960]) {
              const { stdout } = await promisify(execFile)(
                'ffmpeg',
                [
                  '-v',
                  'error',
                  '-i',
                  candidate,
                  '-vf',
                  'format=rgb24,crop=8:8:' + left + ':844,scale=1:1',
                  '-pix_fmt',
                  'rgb24',
                  '-f',
                  'rawvideo',
                  'pipe:1',
                ],
                { encoding: 'buffer', maxBuffer: 1024 * 1024 }
              );
              channels.push(stdout);
            }
            expect(channels[0].length).toBe(channels[1].length);
            expect(channels[0].length % 3).toBe(0);
            const frames = channels[0].length / 3;
            let markerFrames = 0;
            for (let index = 0; index < frames; index++)
              if (
                [
                  [17, 221, 34],
                  [232, 19, 197],
                ].every((color, side) =>
                  color.every(
                    (value, axis) =>
                      Math.abs(channels[side][index * 3 + axis] - value) <= 8
                  )
                )
              )
                markerFrames++;
            selection.candidates.push({
              file: candidate,
              frames,
              markerFrames,
            });
          }
          const matches = selection.candidates.filter(
            (value) => value.markerFrames >= 2
          );
          expect(matches, JSON.stringify(selection)).toHaveLength(1);
          const file = matches[0].file;
          const x = Math.round(sample.canvasRect.x + cssWidth / 2) - 5,
            y = Math.round(sample.canvasRect.y + cssHeight * 0.3) - 5;
          const { stdout } = await promisify(execFile)(
            'ffmpeg',
            [
              '-v',
              'error',
              '-i',
              file,
              '-vf',
              'format=rgb24,crop=10:10:' + x + ':' + y + ',scale=1:1',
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
          for (let index = 0; index < stdout.length; index += 3)
            for (let axis = 0; axis < 3; axis++)
              expect(
                Math.abs(stdout[index + axis] - color[axis]),
                phase + ' video frame ' + index / 3
              ).toBeLessThanOrEqual(8);
          videos.push({ phase, file, frames: stdout.length / 3 });
        }
      }
      disposed = await evaluate<TerrainGPUSnapshot>(
        'rasterHeightHarness.dispose()'
      );
      for (const usage of Object.values(disposed.live))
        expect(usage).toEqual({ count: 0, bytes: 0, unknownStorage: 0 });
      expect(disposed.targets.live).toEqual({
        count: 0,
        bytes: 0,
        unknownStorage: 0,
      });
      harnessReady = false;
    } catch (error) {
      failure =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
    } finally {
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
                independent,
                fixture: {
                  equalHeight,
                  redHeightMeters: 5000,
                  blueHeightMeters: equalHeight ? 5000 : 2000,
                },
                samples,
                videos,
                videoSelections,
                disposed,
                failure,
                cleanupErrors,
                scope:
                  'Two private shells; AA/DPR/resize/hide/remove/readd/context restore; API-requested target storage and stable-video probes, no physical VRAM or transition-video claim.',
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
  }
);
