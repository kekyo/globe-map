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
import { cpus, platform } from 'node:os';
import { resolve } from 'node:path';
import type { FrameMeasurement } from '../src/measurement.ts';

it('measures terrain and constant imagery with 10k/100k points and verifies idle work and resource release', async () => {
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
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'terrain-performance', version: '1' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 180000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  const evaluate = async (body: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: body }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  const results: any[] = [];
  const metadata = {
    recordedAt: new Date().toISOString(),
    cpu: cpus()[0]?.model,
    platform: platform(),
    canvas: [800, 600],
    backend: 'simd',
    renderer: 'Chromium SwiftShader',
    warmupFrames: 4,
    measuredFrames: 24,
    timing:
      'CPU update/submission; inputMs also includes JS batch preparation. Not GPU execution time.',
    originalBaseline: [
      { count: 10000, medianCpuMs: 4.7, p95CpuMs: 7.4 },
      { count: 100000, medianCpuMs: 40.6, p95CpuMs: 47.3 },
    ],
  };
  const save = async () =>
    await writeFile(
      'artifacts/step18-terrain-performance.json',
      JSON.stringify({ ...metadata, results }, null, 2)
    );
  const percentile = (items: number[], p: number) =>
    [...items].sort((a, b) => a - b)[
      p === 0.5 ? Math.floor(items.length / 2) : Math.ceil(items.length * p) - 1
    ];
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/height.html`,
    });
    await evaluate(
      'async()=>{await heightHarness.ready;await heightHarness.mount("simd");return true;}'
    );
    const capabilities = await evaluate(
      '()=>{const gl=document.querySelector("canvas").getContext("webgl2");return {timerQuery:!!gl.getExtension("EXT_disjoint_timer_query_webgl2"),renderer:gl.getParameter(gl.RENDERER)};}'
    );
    for (const count of [10000, 100000]) {
      const baseline = await evaluate(`()=>heightHarness.baseline(${count})`);
      const times = baseline.samples.map(
        (sample: FrameMeasurement) => sample.cpuMs
      );
      results.push({
        kind: 'baseline',
        count,
        medianCpuMs: percentile(times, 0.5),
        p95CpuMs: percentile(times, 0.95),
        ...baseline,
        capabilities,
      });
      await save();
    }
    const decoding = await evaluate(
      '()=>heightHarness.measureElevationInputs()'
    );
    for (const decoded of decoding) {
      expect(decoded.decodedBytes).toBe(256 * 256 * 5);
      expect(decoded.validSamples).toBe(
        256 * 256 - Math.ceil((256 * 256) / 997)
      );
      results.push({
        kind: 'decoding',
        ...decoded,
        medianMs: percentile(decoded.milliseconds, 0.5),
        p95Ms: percentile(decoded.milliseconds, 0.95),
      });
    }
    await save();
    for (const count of [10000, 100000]) {
      for (const terrain of ['none', 'flat', 'rough'])
        for (const motion of ['still', 'camera', 'vertical', 'horizontal']) {
          const result = await evaluate(
            `()=>heightHarness.measureTerrain(${JSON.stringify({ count, terrain, motion, cloud: null })})`
          );
          const cpu = result.samples.map(
              (sample: { frame: FrameMeasurement }) => sample.frame.cpuMs
            ),
            total = result.samples.map(
              (sample: { frame: FrameMeasurement; inputMs: number }) =>
                sample.frame.cpuMs + sample.inputMs
            );
          results.push({
            kind: 'terrain',
            ...result,
            medianCpuMs: percentile(cpu, 0.5),
            p95CpuMs: percentile(cpu, 0.95),
            medianTotalMs: percentile(total, 0.5),
            p95TotalMs: percentile(total, 0.95),
          });
          await save();
          expect(result.samples).toHaveLength(24);
          expect(result.stationary).toMatchObject({
            computedQuads: 0,
            cornerBytes: 0,
            textureBytes: 0,
          });
          expect(result.stationary.geometry.createdMeshes).toBe(0);
          expect(result.stationary.packets).toMatchObject({
            uvBuilds: 0,
            intersectionTests: 0,
          });
          for (const sample of result.samples) {
            expect(sample.frame.textureBytes).toBe(0);
            if (motion === 'still')
              expect(sample.frame).toMatchObject({
                computedQuads: 0,
                bufferBytes: 0,
              });
          }
          expect(result.example.status).toBe('resolved');
        }
    }
    for (const terrain of ['none', 'rough'])
      for (const cloud of [0, 5000]) {
        const result = await evaluate(
          `()=>heightHarness.measureTerrain(${JSON.stringify({ count: 10000, terrain, motion: 'camera', cloud })})`
        );
        const times = result.samples.map(
          (sample: { frame: FrameMeasurement }) => sample.frame.cpuMs
        );
        results.push({
          kind: 'cloud',
          ...result,
          medianCpuMs: percentile(times, 0.5),
          p95CpuMs: percentile(times, 0.95),
        });
        await save();
        expect(
          result.samples.every(
            (sample: { frame: FrameMeasurement }) =>
              sample.frame.textureBytes === 0
          )
        ).toBe(true);
        expect(result.stationary).toMatchObject({
          computedQuads: 0,
          bufferBytes: 0,
          textureBytes: 0,
        });
      }
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-performance.png',
    });
    const released = await evaluate('()=>heightHarness.releaseTerrain()');
    results.push({ kind: 'released', ...released });
    await save();
    expect(released.terrain).toMatchObject({
      active: false,
      allocatedBytes: 0,
    });
    expect(released.after.created).toBe(released.after.freed);
    expect(
      await call('browser_console_messages', { level: 'error' })
    ).toContain('Errors: 0');
    for (const baseline of results.filter(
      (result) => result.kind === 'baseline'
    )) {
      const initial = metadata.originalBaseline.find(
        (item) => item.count === baseline.count
      )!;
      expect(baseline.medianCpuMs).toBeLessThanOrEqual(
        initial.medianCpuMs * 1.5 + 2
      );
      expect(baseline.p95CpuMs).toBeLessThanOrEqual(initial.p95CpuMs * 1.5 + 2);
    }
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 600000);
