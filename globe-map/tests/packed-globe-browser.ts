// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { cp, copyFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { build, createServer, preview } from 'vite';
import { expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createConnection } from '@playwright/mcp';
import { chromium, type Browser } from 'playwright';

/** Runs an installed archive in a separate Vite app through its public entry points.
 * @param directory External consumer directory containing the installed package. */
export const verifyPackedGlobe = async (directory: string): Promise<void> => {
  await cp('tests/packed-globe', directory, { recursive: true });
  const types = `
    import { createGlobeData, type GlobeData, type GlobeMap } from 'globe-map';
    import { attachPointerControls, type PointerControls } from 'globe-map/controls';
    import { createBenchmark } from 'globe-map/benchmark';
    declare const canvas: HTMLCanvasElement;
    declare const globe: GlobeMap;
    const options = { view: { lng: 0, lat: 0, z: 12000000, bearing: 0 } };
    const prepared: Promise<GlobeData> = createGlobeData();
    declare const data: GlobeData;
    const created: Promise<GlobeMap> = data.createGlobeMap(canvas, options);
    const controls: PointerControls = attachPointerControls(globe, canvas);
    void [created, controls, createBenchmark];
    // @ts-expect-error A DOM canvas is required.
    data.createGlobeMap(42, options);
  `;
  await writeFile(join(directory, 'public.mts'), types);
  await copyFile(join(directory, 'public.mts'), join(directory, 'public.cts'));
  for (const [mode, resolution, ...files] of [
    ['ESNext', 'Bundler', 'public.mts', 'main.ts'],
    ['NodeNext', 'NodeNext', 'public.mts', 'public.cts', 'main.ts'],
  ]) {
    await promisify(execFile)(
      process.execPath,
      [
        createRequire(import.meta.url).resolve('typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'ES2022',
        '--module',
        mode,
        '--moduleResolution',
        resolution,
        ...files,
      ],
      { cwd: directory }
    );
  }
  const config = {
    configFile: false as const,
    root: directory,
    logLevel: 'error' as const,
  };
  await build(config);
  const address = { host: '127.0.0.1', port: 0 };
  const dev = await createServer({ ...config, server: address });
  await dev.listen();
  try {
    const production = await preview({ ...config, preview: address });
    let browser: Browser | undefined;
    try {
      // This fixture owns the process as well as the MCP transport.
      browser = await chromium.launch({
        headless: process.platform === 'linux' && !process.env.DISPLAY,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      });
      const context = await browser.newContext({
        viewport: { width: 480, height: 360 },
        deviceScaleFactor: 1,
      });
      const mcp = await createConnection(
        {
          capabilities: ['core', 'vision'],
          outputDir: directory,
        },
        async () => context
      );
      const client = new Client({ name: 'packed-globe', version: '1' });
      try {
        const [a, b] = InMemoryTransport.createLinkedPair();
        await mcp.connect(b);
        await client.connect(a);
        const call = async (name: string, args: Record<string, unknown>) => {
          const result = await client.callTool({ name, arguments: args });
          const output = (result.content as { text: string }[])[0].text;
          expect(result.isError, output).not.toBe(true);
          return output;
        };
        for (const server of [dev, production])
          for (const variant of ['scalar', 'simd']) {
            await call('browser_navigate', {
              url: server.resolvedUrls!.local[0] + '?wasm=' + variant,
            });
            const read = async (body: string) => {
              const out = await call('browser_evaluate', {
                function:
                  'async () => { const map = await window.consumerGlobe; ' +
                  body +
                  ' }',
              });
              return JSON.parse(out.split('### Result\n')[1].split('\n###')[0]);
            };
            const value =
              await read(`return {fill:map.fill, ground:await map.toggle(false), shown:await map.toggle(true),
            position:map.position, projected:map.projected, wasm:map.wasm, start:map.view(),
            binaries:performance.getEntriesByType('resource').map(r=>r.name).filter(u=>u.includes('.wasm'))};`);
            await call('browser_mouse_drag_xy', {
              startX: 240,
              startY: 180,
              endX: 280,
              endY: 180,
            });
            Object.assign(
              value,
              await read(
                'return {end:map.view(), details:await map.details(), error:map.glError(), disposed:map.dispose()};'
              )
            );
            expect(value).toMatchObject({
              fill: [237, 55, 104, 255],
              ground: [34, 68, 102, 255],
              shown: [237, 55, 104, 255],
              projected: { x: 240, y: 180 },
              position: { lng: 0, lat: 0 },
              wasm: variant,
              details: {
                faces: { roof: 'tower', wall: 'tower' },
                caption: [true, true, true, false],
              },
              error: 0,
              disposed: { layer: true, source: true, touchAction: '' },
            });
            expect(value.details.runs).toBeGreaterThan(3);
            expect(Math.abs(value.end.lng - value.start.lng)).toBeGreaterThan(
              0.1
            );
            expect(value.binaries).toHaveLength(1);
            expect(value.binaries[0]).toContain('core-' + variant);
          }
      } finally {
        await client.close();
        await mcp.close();
      }
    } finally {
      try {
        await browser?.close();
      } finally {
        await production.close();
      }
    }
  } finally {
    await dev.close();
  }
};
