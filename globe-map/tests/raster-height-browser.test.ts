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

it('renders only the nearest constant-height cloud surface and keeps ground and shared images independent', async () => {
  const output = resolve(
    process.env.STEP19_RASTER_HEIGHT_OUTPUT ?? 'artifacts'
  );
  if (process.env.STEP19_RASTER_HEIGHT_OUTPUT) await mkdir(output);
  const artifact = (name: string): string => resolve(output, name);
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/raster-height.html'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  const server = await createConnection({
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
  const client = new Client({ name: 'raster-height', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // The ground and horizon sweeps capture 45 rendered frames each.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 300_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (value) => value.type === 'text'
      )?.text ?? ''
    );
  };
  let recording = false;
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/raster-height.html`,
    });
    const text = await call('browser_evaluate', {
      function: `async () => {
      const h = rasterHeightHarness; await h.ready; const results = [];
      for (const wasm of ['scalar','simd']) for (const antialias of [false,true]) {
        const outside=await h.mount(wasm,antialias);
        const inside=await h.configure(5000,4000,0,false);
        const zero=await h.configure(0,10000,0,false);
        const shared=await h.configure(5000,10000,0,true);
        results.push({wasm,antialias,outside,inside,zero,shared});
      }
      return results;
    }`,
    });
    const results = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    for (const result of results) {
      for (const name of ['outside', 'inside', 'zero', 'shared']) {
        expect(result[name].errors).toEqual([]);
        expect(result[name].point).toMatchObject({ lng: 0, lat: 0, z: 0 });
      }
      expect(result.inside.center).toEqual([0, 32, 64, 255]);
      for (const name of ['outside', 'zero']) {
        expect(result[name].center[0]).toBeGreaterThanOrEqual(127);
        expect(result[name].center[0]).toBeLessThanOrEqual(129);
      }
      expect(result.shared.center[0]).toBeGreaterThanOrEqual(190);
      expect(result.shared.center[0]).toBeLessThanOrEqual(193);
      expect(result.shared.frame.textureBytes).toBe(0);
    }
    await call('browser_take_screenshot', {
      filename: artifact('step18-raster-height.png'),
    });
    // Finish the two-layer comparison before recording the one-cloud sweep.
    await call('browser_evaluate', {
      function: `async()=>await rasterHeightHarness.configure(5000,6000,0,false)`,
    });
    await call('browser_start_video', {
      filename: artifact('step18-raster-height.webm'),
      size: { width: 1000, height: 900 },
      fps: 25,
    });
    recording = true;
    const movementText = await call('browser_evaluate', {
      function: `async()=>({down:await rasterHeightHarness.sweep(0),horizon:await rasterHeightHarness.sweep(80)})`,
    });
    await call('browser_stop_video', {});
    recording = false;
    const movement = JSON.parse(
      movementText.split('### Result\n')[1].split('\n###')[0]
    );
    await writeFile(
      artifact('step18-raster-height.json'),
      JSON.stringify({ results, movement }, null, 2)
    );
    for (const samples of Object.values(movement) as {
      maximumRed: number;
      glError: number;
      errors: string[];
      ground: { lng: number; lat: number };
      view: { z: number };
      center: number[];
    }[][]) {
      expect(samples).toHaveLength(45);
      for (const sample of samples) {
        expect(sample.errors).toEqual([]);
        expect(sample.glError).toBe(0);
        // One cloud blend over the ground/grid/sky stays below 150; two cloud
        // faces would exceed 190 even over the darkest background.
        expect(
          sample.maximumRed,
          JSON.stringify(sample.view)
        ).toBeLessThanOrEqual(150);
        expect(sample.ground.lng).toBeCloseTo(0, 8);
        expect(Number.isFinite(sample.ground.lat)).toBe(true);
      }
    }
    expect(movement.down[0].center[0]).toBeGreaterThanOrEqual(127);
    for (const sample of movement.down)
      expect(sample.ground.lat).toBeCloseTo(0, 8);
    expect(movement.down[22].center).toEqual([0, 32, 64, 255]);
    expect(movement.horizon[0].top).toEqual([6, 12, 18, 255]);
    expect(movement.horizon[22].top[0]).toBeGreaterThanOrEqual(130);
    expect(movement.horizon[22].top[0]).toBeLessThanOrEqual(133);
    await call('browser_take_screenshot', {
      filename: artifact('step18-raster-horizon.png'),
    });
    const restoredText = await call('browser_evaluate', {
      function: `async()=>{await rasterHeightHarness.configure(5000,10000,0,false);return await rasterHeightHarness.restore();}`,
    });
    const restored = JSON.parse(
      restoredText.split('### Result\n')[1].split('\n###')[0]
    );
    expect(restored.placement).toEqual({
      mode: 'constant',
      heightMeters: 5000,
    });
    expect(restored.errors).toEqual([]);
    expect(restored.center[0]).toBeGreaterThanOrEqual(127);
    expect(restored.center[0]).toBeLessThanOrEqual(129);
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        artifact('step18-raster-height.webm'),
        '-vf',
        'fps=12,crop=20:20:298:263,scale=1:1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 1024 * 1024 }
    );
    const red = Array.from(stdout).filter((_, index) => index % 3 === 0);
    expect(red.length).toBeGreaterThan(10);
    expect(Math.max(...red)).toBeLessThanOrEqual(135);
    expect(red.some((value) => value < 10)).toBe(true);
    expect(red.some((value) => value > 120)).toBe(true);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 600_000);
