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
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

it(
  'separates idle, forced drawing and actual updates through Playwright MCP without changing displayed results',
  async () => {
    await mkdir('artifacts', { recursive: true });
    const vite = await createServer({
      configFile: false,
      root: process.cwd(),
      ...fixtureDependencies('tests/height.html'),
      server: { host: '127.0.0.1', port: 0, hmr: false },
    });
    await vite.listen();
    const server = await createConnection({
      browser: {
        browserName: 'chromium',
        isolated: true,
        launchOptions: {
          headless: true,
          args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        },
        contextOptions: {
          viewport: { width: 820, height: 1050 },
          deviceScaleFactor: 1,
        },
        initPage: [resolve('tests/manual/step19-init.ts')],
      },
      outputDir: resolve('artifacts'),
    });
    const client = new Client({ name: 'step19-pipeline', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool(
        { name, arguments: args },
        undefined,
        { timeout: 180000 }
      );
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return (
        (result.content as { text?: string }[]).find((item) => item.text)
          ?.text ?? ''
      );
    };
    const evaluate = async (body: string) =>
      JSON.parse(
        (await call('browser_evaluate', { function: body }))
          .split('### Result\n')[1]
          .split('\n###')[0]
      );
    const measure = async (options: Record<string, unknown>) =>
      await evaluate(
        `() => heightHarness.measurePipeline(${JSON.stringify(options)})`
      );
    const base = {
      count: 1000,
      terrain: 'rough',
      cloud: null,
      updatedCount: 1000,
      recording: true,
      legacyResize: false,
      warmup: 1,
      samples: 3,
    };
    try {
      await call('browser_navigate', {
        url: `${vite.resolvedUrls!.local[0]}tests/height.html`,
      });
      await evaluate(
        'async () => { await heightHarness.ready; await heightHarness.mount("simd"); return true; }'
      );
      const idle = await measure({ ...base, motion: 'idle' });
      expect(
        idle.samples.every(
          (sample: any) =>
            sample.submissions === 0 &&
            sample.submissionMs === 0 &&
            sample.frame === undefined
        )
      ).toBe(true);
      expect(idle.initial.terrain.work.gridWasmInputBytes).toBe(
        33 * 33 * 5 + 32
      );
      const redraw = await measure({ ...base, motion: 'redraw' });
      for (const sample of redraw.samples) {
        expect(sample.submissions).toBe(1);
        expect(sample.frame).toMatchObject({
          bufferBytes: 0,
          textureBytes: 0,
          computedQuads: 0,
        });
        expect(sample.frame.packets.patchComparisons).toBeGreaterThan(0);
        expect(sample.frame.packets.imageComparisons).toBeGreaterThan(0);
        expect(sample.frame.packets).toMatchObject({
          intersectionTests: 0,
          uvBuilds: 0,
        });
        expect(sample.frame.work.patchImageComparisons ?? 0).toBe(0);
        expect(sample.frame.draw).toEqual({ framePrepares: 1 });
        expect(sample.frame.operations.gm_camera_local).toBeUndefined();
        expect(sample.frame.operations.gm_lighting_fixed).toBeUndefined();
        expect(sample.frame.operations.gm_lighting_sunlight).toBeUndefined();
        expect(sample.frame.work.drawUniformBytes).toBeGreaterThan(0);
        expect(sample.frame.composition.clipCalls).toBeGreaterThan(0);
        expect(sample.frame.composition.allocations).toBe(0);
        expect(sample.frame.work.compositionSettingBytes ?? 0).toBe(0);
        expect(sample.frame.work.compositionOutputBytes).toBeGreaterThan(0);
        expect(sample.frame.operations.gm_composition_icon_groups.calls).toBe(
          1
        );
        expect(sample.frame.operations.gm_points_height_bounds).toBeUndefined();
        expect(sample.frame.operations.gm_camera_set_clip).toBeUndefined();
      }
      const on = await measure({ ...base, motion: 'horizontal' });
      for (const sample of on.samples) {
        expect(sample.input.work).toMatchObject({
          inputPointObjects: 1000,
          pointInputRecords: 1000,
          pointEncodedBytes: 16000,
        });
        expect(sample.input.work.intermediatePointRecords ?? 0).toBe(0);
        expect(sample.input.operations.gm_state_apply_longitudes.calls).toBe(1);
        expect(
          sample.frame.operations.gm_state_apply_longitudes
        ).toBeUndefined();
        expect(sample.frame.surface.candidatePatches).toBeGreaterThan(0);
        expect(sample.frame.surface.candidatePatches).toBeLessThan(1000 * 4);
        expect(sample.frame.surface.triangleTests).toBeGreaterThan(0);
      }
      const off = await measure({
        ...base,
        motion: 'horizontal',
        recording: false,
      });
      expect(off.hash).toBe(on.hash);
      expect(off.example).toEqual(on.example);
      expect(off.view).toEqual(on.view);
      expect(
        off.samples.every(
          (sample: any) =>
            sample.submissions === 1 &&
            sample.input === undefined &&
            sample.frame === undefined
        )
      ).toBe(true);
      const small = await measure({
        ...base,
        motion: 'vertical',
        updatedCount: 5,
      });
      expect(
        small.samples.every(
          (sample: any) => sample.input.work.pointInputRecords === 5
        )
      ).toBe(true);
      const compact = await measure({
        ...base,
        motion: 'horizontal',
        input: 'columns',
      });
      expect(compact.hash).toBe(on.hash);
      expect(compact.example).toEqual(on.example);
      for (const sample of compact.samples) {
        expect(sample.input.work.pointCoordinateInputBytes).toBe(8000);
        expect(sample.input.work.intermediatePointRecords ?? 0).toBe(0);
        expect(sample.input.operations.gm_state_batch_apply.calls).toBe(1);
      }
      const compactSmall = await measure({
        ...base,
        motion: 'vertical',
        updatedCount: 5,
        input: 'columns',
      });
      expect(compactSmall.hash).toBe(small.hash);
      expect(compactSmall.samples[0].input.work.pointCoordinateInputBytes).toBe(
        64
      );
      for (const result of [small, compactSmall])
        for (const sample of result.samples) {
          expect(sample.frame.surface).toMatchObject({
            searches: 0,
            radialRayBuilds: 0,
          });
          expect(sample.frame.heightWork).toMatchObject({
            heightCandidates: 5,
            heightEvaluations: 5,
            gradientNodes: 0,
            terrainStatusQueries: 0,
          });
        }
      await writeFile(
        'artifacts/step19-surface-pipeline-check.json',
        JSON.stringify(
          { idle, redraw, on, off, small, compact, compactSmall },
          null,
          2
        )
      );

      if (process.env.STEP19_SURFACE === '1') {
        const reports: unknown[] = [];
        const sourceHashes: Record<string, string> = {};
        for (const file of [
          'native/surface.c',
          'native/points.c',
          'native/terrain.c',
          'src/core.ts',
          'src/measurement.ts',
          'tests/height-harness.ts',
        ])
          sourceHashes[file] = createHash('sha256')
            .update(await readFile(file))
            .digest('hex');
        const environment = await evaluate(
          '() => { const gl=document.querySelector("canvas").getContext("webgl2"), ext=gl.getExtension("WEBGL_debug_renderer_info"); return {userAgent:navigator.userAgent,renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),canvas:[800,600],antialias:gl.getContextAttributes().antialias,quality:heightHarness.map.getQuality()}; }'
        );
        for (let repetition = 0; repetition < 3; repetition++) {
          for (const count of [10000, 100000])
            for (const updatedCount of [10, count]) {
              for (const motion of ['horizontal', 'vertical']) {
                const pair = [];
                for (const input of ['records', 'columns']) {
                  const result = await measure({
                    ...base,
                    count,
                    updatedCount,
                    input,
                    motion,
                    warmup: 4,
                    samples: 24,
                  });
                  pair.push(result);
                  reports.push({ repetition, ...result });
                  await writeFile(
                    'artifacts/step19-surface-updates.json',
                    JSON.stringify(
                      {
                        recordedAt: new Date().toISOString(),
                        cpu: cpus()[0]?.model,
                        platform: platform(),
                        environment,
                        sourceHashes,
                        backend: 'simd',
                        policy:
                          'Three repetitions, 4 warmup + 24 samples. Per-run median, nearest-rank p95 and max; no timing assertions or pooling. Horizontal controls are the preserved stage2 runs; full vertical records use stage1. Match input, terrain, dimensions, quality, motion, changed count and pixel hashes before comparing.',
                        reports,
                      },
                      null,
                      2
                    )
                  );
                }
                expect(pair[0].hash).toBe(pair[1].hash);
              }
            }
        }
      }

      if (process.env.STEP19_COORDINATES === '1') {
        const reports: unknown[] = [];
        const environment = await evaluate(
          '() => { const gl=document.querySelector("canvas").getContext("webgl2"), ext=gl.getExtension("WEBGL_debug_renderer_info"); return {userAgent:navigator.userAgent,renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),canvas:[800,600],antialias:gl.getContextAttributes().antialias,quality:heightHarness.map.getQuality()}; }'
        );
        for (let repetition = 0; repetition < 3; repetition++) {
          for (const count of [10000, 100000])
            for (const updatedCount of [10, count]) {
              for (const terrain of ['none', 'rough']) {
                const pair = [];
                for (const input of ['records', 'columns']) {
                  const result = await measure({
                    ...base,
                    count,
                    updatedCount,
                    terrain,
                    input,
                    motion: 'horizontal',
                    warmup: 4,
                    samples: 24,
                  });
                  pair.push(result);
                  reports.push({ repetition, ...result });
                  await writeFile(
                    'artifacts/step19-coordinate-updates.json',
                    JSON.stringify(
                      {
                        recordedAt: new Date().toISOString(),
                        cpu: cpus()[0]?.model,
                        platform: platform(),
                        environment,
                        backend: 'simd',
                        policy:
                          'Three paired repetitions, 4 warmup + 24 samples. Compare per-run input/frame median, nearest-rank p95 and max; no timing assertions or pooling. Logical input work and final pixels must agree.',
                        reports,
                      },
                      null,
                      2
                    )
                  );
                }
                expect(pair[0].hash).toBe(pair[1].hash);
              }
            }
        }
      }

      // Explicit performance mode retains raw samples and repeats without timing assertions.
      if (process.env.STEP19_MEASURE === '1') {
        const policy = {
          repetitions: 3,
          warmup: 4,
          samples: 24,
          timeComparison:
            'Compare median, nearest-rank p95 and max per run. Claim improvement only when all three paired medians and p95 decrease and the corresponding logical work decreases; otherwise inconclusive.',
          regression:
            'Use the preserved step18 median/p95 bound: baseline * 1.5 + 2 ms on the same environment.',
          overhead:
            'Pair recording on/off with identical input and pixel hash; retain the observed cost rather than subtracting an estimated constant.',
        };
        const sourceHashes: Record<string, string> = {};
        for (const file of [
          'native/surface.c',
          'src/measurement.ts',
          'src/point-transport.ts',
          'tests/height-harness.ts',
        ])
          sourceHashes[file] = createHash('sha256')
            .update(await readFile(file))
            .digest('hex');
        const environment = await evaluate(
          '() => { const gl=document.querySelector("canvas").getContext("webgl2"), ext=gl.getExtension("WEBGL_debug_renderer_info"); return {userAgent:navigator.userAgent,renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),canvas:[800,600],antialias:gl.getContextAttributes().antialias,quality:heightHarness.map.getQuality()}; }'
        );
        const reports: unknown[] = [];
        const save = async () =>
          await writeFile(
            'artifacts/step19-baseline.json',
            JSON.stringify(
              {
                recordedAt: new Date().toISOString(),
                cpu: cpus()[0]?.model,
                platform: platform(),
                release: release(),
                environment,
                backend: 'simd',
                policy,
                sourceHashes,
                reports,
              },
              null,
              2
            )
          );
        await save();
        for (let repetition = 0; repetition < 3; repetition++) {
          for (const count of [10000, 100000]) {
            for (const terrain of ['none', 'flat', 'rough']) {
              for (const motion of [
                'idle',
                'redraw',
                'camera',
                'vertical',
                'horizontal',
              ]) {
                const result = await measure({
                  ...base,
                  count,
                  terrain,
                  motion,
                  updatedCount: count,
                  warmup: 4,
                  samples: 24,
                });
                reports.push({ repetition, ...result });
                await save();
              }
            }
            for (const updatedCount of [10, count])
              for (const recording of [false, true]) {
                const result = await measure({
                  ...base,
                  count,
                  motion: 'horizontal',
                  updatedCount,
                  recording,
                  warmup: 4,
                  samples: 24,
                });
                reports.push({ repetition, ...result });
                await save();
              }
            // Preserve the previous driver's unconditional resize for direct comparison.
            reports.push({
              repetition,
              ...(await measure({
                ...base,
                count,
                motion: 'horizontal',
                updatedCount: count,
                legacyResize: true,
                warmup: 4,
                samples: 24,
              })),
            });
            await save();
          }
        }
        await evaluate('async () => { await __step12Cpu(true); return true; }');
        await measure({
          ...base,
          count: 100000,
          updatedCount: 100000,
          motion: 'horizontal',
          warmup: 4,
          samples: 24,
        });
        const profile = await evaluate('() => __step12Cpu(false)');
        await writeFile(
          'artifacts/step19-horizontal.cpuprofile',
          JSON.stringify(profile)
        );
      }
      if (process.env.STEP19_PROFILE === '1') {
        await evaluate(
          'async () => { await __step19Allocations(true); return true; }'
        );
        const workload = await measure({
          ...base,
          count: 100000,
          updatedCount: 100000,
          motion: 'horizontal',
          warmup: 4,
          samples: 24,
        });
        const profile = await evaluate('() => __step19Allocations(false)');
        await writeFile(
          'artifacts/step19-horizontal.heapprofile',
          JSON.stringify(profile)
        );
        await writeFile(
          'artifacts/step19-allocation-workload.json',
          JSON.stringify(
            {
              workload,
              scope:
                'Full terrain preparation, initial point ingestion and 28 subsequent update/submission frames. Sampling includes collected objects; not a live-heap size or a CPU timing baseline.',
            },
            null,
            2
          )
        );
        expect(profile.samples.length).toBeGreaterThan(0);
      }
      if (process.env.STEP19_LEGACY === '1') {
        const cases = [
          { count: 10000, terrain: 'rough', motion: 'horizontal' },
          { count: 100000, terrain: 'none', motion: 'horizontal' },
          { count: 100000, terrain: 'flat', motion: 'horizontal' },
          ...['still', 'camera', 'vertical', 'horizontal'].map((motion) => ({
            count: 100000,
            terrain: 'rough',
            motion,
          })),
        ];
        const reports = [];
        for (const entry of cases) {
          reports.push(
            await evaluate(
              `() => heightHarness.measureTerrain(${JSON.stringify({ ...entry, cloud: null })})`
            )
          );
          await writeFile(
            'artifacts/step19-step18-reproduction.json',
            JSON.stringify(
              {
                recordedAt: new Date().toISOString(),
                scope:
                  'Unmodified step18 workload, including its zero first displacement and unconditional resize.',
                reports,
              },
              null,
              2
            )
          );
        }
      }
      expect(
        await call('browser_console_messages', { level: 'error' })
      ).toContain('Errors: 0');
    } finally {
      await client.callTool({ name: 'browser_close', arguments: {} });
      await client.close();
      await server.close();
      await vite.close();
    }
  },
  process.env.STEP19_MEASURE === '1' ||
    process.env.STEP19_COORDINATES === '1' ||
    process.env.STEP19_SURFACE === '1'
    ? 1800000
    : process.env.STEP19_LEGACY === '1'
      ? 600000
      : 180000
);
