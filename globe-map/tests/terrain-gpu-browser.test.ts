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
import type { GPUResourceUsage } from './terrain-gpu-probe.ts';

it('records separate GPU timing and logical allocations, restores the same terrain and releases all tracked resources', async () => {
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
  const client = new Client({ name: 'terrain-gpu', version: '1' }),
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
      'Stationary GPU command interval; software rendering, independent of CPU comparison.',
    memory:
      'Logical buffer/texture/renderbuffer storage; excludes driver padding, deferred destruction and default framebuffer.',
  };
  const save = async () =>
    await writeFile(
      'artifacts/step18-terrain-gpu.json',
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
      'async()=>{await heightHarness.ready;await heightHarness.mount("simd",true);return true;}'
    );
    for (const terrain of ['none', 'rough'])
      for (const cloud of [null, 0, 5000]) {
        const result = await evaluate(
          `()=>heightHarness.measureTerrain(${JSON.stringify({ count: 10000, terrain, motion: 'still', cloud })})`
        );
        const timing = await evaluate('()=>heightHarness.measureGPU()');
        results.push({
          kind: 'gpu',
          ...result,
          timing,
          medianGpuMs: timing.milliseconds.length
            ? percentile(timing.milliseconds, 0.5)
            : null,
          p95GpuMs: timing.milliseconds.length
            ? percentile(timing.milliseconds, 0.95)
            : null,
        });
        await save();
        expect(result.gpu.depthDrawCalls).toBeGreaterThan(0);
        expect(
          (Object.values(result.gpu.live) as GPUResourceUsage[]).every(
            (value) => value.unknownStorage === 0
          )
        ).toBe(true);
        if (timing.supported && !timing.disjoint)
          expect(timing.milliseconds).toHaveLength(24);
      }
    const restored = await evaluate('()=>heightHarness.restoreTerrain()');
    results.push({ kind: 'restored', ...restored });
    await save();
    expect(
      (Object.values(restored.lost.live) as GPUResourceUsage[]).every(
        (value) => value.count === 0 && value.bytes === 0
      )
    ).toBe(true);
    expect(restored.after.hash).toBe(restored.before.hash);
    expect(restored.after.point).toEqual(restored.before.point);
    expect(restored.after.gpu.live).toEqual(restored.before.gpu.live);
    expect(restored.after.terrain.allocatedBytes).toBe(
      restored.before.terrain.allocatedBytes
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-gpu.png',
    });
    const released = await evaluate('()=>heightHarness.releaseTerrain()');
    results.push({ kind: 'released', ...released });
    await save();
    expect(released.terrain).toMatchObject({
      active: false,
      allocatedBytes: 0,
    });
    expect(
      (Object.values(released.gpuAfter.live) as GPUResourceUsage[]).every(
        (value) => value.count === 0 && value.bytes === 0
      )
    ).toBe(true);
    expect(
      await call('browser_console_messages', { level: 'error' })
    ).toContain('Errors: 0');
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 300000);
