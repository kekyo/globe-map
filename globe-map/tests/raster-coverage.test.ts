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

it('clips Mercator at geographic bounds on the same ground as equirectangular imagery and preserves local UV precision', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/raster-coverage.html'),
    server: { host: '127.0.0.1', port: 0 },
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
        viewport: { width: 900, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'raster-coverage', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (value) => value.type === 'text'
      )?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/raster-coverage.html`,
    });
    const text = await call('browser_evaluate', {
      function: `async () => {
      const results = [];
      for (const wasm of ['scalar','simd']) for (const detailed of [false,true]) for (const antialias of [false,true]) results.push(await rasterCoverageHarness.mount(wasm,detailed,antialias));
      return results;
    }`,
    });
    const results = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    for (const result of results) {
      expect(result.errors).toEqual([]);
      expect(result.glError).toBe(0);
      expect(result.contextAntialias).toBe(result.antialias);
      expect(result.combined.antialias).toBe(result.antialias);
      expect(result.holes).toEqual([]);
      expect(result.combined.vertexCount).toBe(result.groundOnly.vertexCount);
      expect(result.combined.tileCount).toBe(result.groundOnly.tileCount);
      if (result.detailed) {
        expect(result.values[0].rgba[1]).toBe(128);
        expect(
          Math.abs(result.values[0].rgba[0] - result.expectedRed),
          JSON.stringify(result)
        ).toBeLessThan(3);
      } else
        for (const sample of result.values) {
          if (sample.lat < 85.051)
            expect(sample.rgba[1], JSON.stringify(sample)).toBe(128);
          else
            expect(sample.rgba, JSON.stringify(sample)).toEqual([
              0, 0, 255, 255,
            ]);
        }
    }
    await call('browser_evaluate', {
      function: `async () => await rasterCoverageHarness.mount('scalar',false,true)`,
    });
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-raster-coverage.png',
    });
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
