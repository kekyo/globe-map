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
import { join, relative, resolve } from 'node:path';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { decodeLegacyElevationPng } from './elevation-png-legacy-fixture.ts';

it('renders the same fixed real terrain from PNG and TXT and restores the zero surface', async () => {
  const base = resolve('artifacts/step19-local-json/local-source');
  await mkdir(base, { recursive: true });
  const output = await mkdtemp(join(base, 'render-'));
  // Generate the old driver's exact TXT fixture in Node before browser input.
  // This frozen oracle remains independent of the production native decoder.
  const decoded = await decodeLegacyElevationPng(
    new Uint8Array(await readFile('tests/fixtures/elevation/gsi-fuji.png')),
    'gsi-png',
    256,
    256,
    undefined
  );
  const txt = Array.from({ length: 256 }, (_, y) =>
    Array.from({ length: 256 }, (_, x) =>
      decoded.values[y * 256 + x].toFixed(2)
    ).join(',')
  ).join('\n');
  const txtPath = join(output, 'gsi-fuji.txt');
  await writeFile(txtPath, txt);
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/elevation.html'),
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
        viewport: { width: 1000, height: 950 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: output,
  });
  const client = new Client({ name: 'elevation-render', version: '1.0.0' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text?: string }[]).find((entry) => entry.text)
        ?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/elevation.html?txt=${encodeURIComponent('/' + relative(process.cwd(), txtPath))}`,
    });
    const result = await call('browser_evaluate', {
      function: `async()=>{const h=elevationHarness;await h.ready;const output=[];for(const variant of ['scalar','simd']){const base=await h.mount(variant),png=await h.load('gsi-png'),txt=await h.load('gsi-txt'),clear=await h.clear();output.push({variant,base,png,txt,clear});}await h.load('gsi-png');return output;}`,
    });
    const results = JSON.parse(
      result.split('### Result\n')[1].split('\n###')[0]
    );
    await writeFile(
      join(output, 'result.json'),
      JSON.stringify(results, null, 2)
    );
    for (const item of results) {
      for (const state of [item.png, item.txt]) {
        expect(state.native.elevation).toMatchObject({
          sampleBlocks: 1,
          sampleReferences: 1,
          sampleBytes: 256 * 256 * (Float32Array.BYTES_PER_ELEMENT + 1),
        });
      }
      expect(item.png.native.statistics.completedGrids).toBeGreaterThan(0);
      expect(item.txt.native.statistics.completedGrids).toBeGreaterThan(
        item.png.native.statistics.completedGrids
      );
      for (const state of [item.base, item.png, item.txt, item.clear]) {
        expect(state.native.reads).toBe(0);
        expect(state.native.elevation.decoders).toBe(0);
        expect(state.native.model.currentBytes).toBe(0);
      }
      expect(item.clear.native.elevation.currentBytes).toBe(0);
      expect(item.png.hash).toBe(item.txt.hash);
      expect(item.png.hash).not.toBe(item.base.hash);
      expect(item.png.pick.z).toBeGreaterThan(3700);
      expect(item.png.pick).toEqual(item.txt.pick);
      for (const point of item.png.edgePicks)
        expect(point?.z).toBeGreaterThan(2500);
      expect(item.clear.terrain.active).toBe(false);
      expect(item.clear.terrain.allocatedBytes).toBe(0);
      expect(item.clear.hash).toBe(item.base.hash);
      for (const state of [item.base, item.png, item.txt, item.clear]) {
        expect(state.errors).toEqual([]);
        expect(state.glError).toBe(0);
        expect(state.point).toEqual({
          id: 'unchanged',
          lng: 138.7274,
          lat: 35.3606,
          z: 4000,
        });
        expect(state.cloud.placement).toEqual({
          mode: 'constant',
          heightMeters: 5000,
        });
      }
    }
    await call('browser_take_screenshot', {
      filename: join(output, 'render.png'),
      fullPage: true,
    });
  } catch (error) {
    await call('browser_take_screenshot', {
      filename: join(output, 'failure.png'),
      fullPage: true,
    });
    throw error;
  } finally {
    try {
      const result = await call('browser_evaluate', {
        function: '()=>elevationHarness.unmount()',
      });
      const released = JSON.parse(
        result.split('### Result\n')[1].split('\n###')[0]
      );
      await writeFile(
        join(output, 'released.json'),
        JSON.stringify(released, null, 2)
      );
      expect(released.elevation.currentBytes).toBe(0);
      expect(released.model.currentBytes).toBe(0);
    } finally {
      await client.close();
      await server.close();
      await vite.close();
      console.log(JSON.stringify({ output }));
    }
  }
});
