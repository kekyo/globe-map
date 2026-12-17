// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createConnection } from '@playwright/mcp';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { build, preview } from 'vite';
import { expect, it, onTestFinished } from 'vitest';
import { mountains } from '../../examples/osm/mountain-terrain.ts';
import { RADIUS } from '../src/camera.ts';

it('opens four mountain views with local relief, then follows the camera with worldwide terrain', async () => {
  const root = resolve('../examples/osm'),
    outDir = resolve('artifacts/mountain-demo/site');
  await build({ root, build: { outDir, emptyOutDir: true } });
  const vite = await preview({
    root,
    base: '/globe-map/',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 },
  });
  onTestFinished(() => vite.close());
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  onTestFinished(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 880, height: 530 },
  });
  const base = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#d9ca98' },
  })
    .png()
    .toBuffer();
  const height = await sharp({
    create: {
      width: 256,
      height: 256,
      channels: 3,
      background: { r: 128, g: 120, b: 0 },
    },
  })
    .png()
    .toBuffer();
  const headers = { 'Access-Control-Allow-Origin': '*' };
  await context.route(
    'https://tile.openstreetmap.org/**',
    async (route) =>
      await route.fulfill({ contentType: 'image/png', body: base, headers })
  );
  const addresses: string[] = [];
  const world = await readFile(
    new URL('./fixtures/mvt/shortbread-world.mvt', import.meta.url)
  );
  let vectorDraws = 0;
  await context.route(
    (url) => url.pathname.endsWith('/tilejson.json') || url.pathname === '/osm',
    async (route) =>
      await route.fulfill({
        headers,
        json: {
          tilejson: '3.0.0',
          minzoom: 0,
          maxzoom: 0,
          tiles: ['https://shortbread.test/{z}/{x}/{y}.mvt'],
        },
      })
  );
  await context.route('https://shortbread.test/**', async (route) => {
    vectorDraws++;
    await route.fulfill({
      headers,
      contentType: 'application/vnd.mapbox-vector-tile',
      body: world,
    });
  });
  let online = false,
    offline = false;
  await context.route(
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**',
    async (route) => {
      addresses.push(new URL(route.request().url()).pathname);
      await route.fulfill(
        online
          ? { contentType: 'image/png', body: height, headers }
          : { status: offline ? 503 : 204, headers }
      );
    }
  );
  const local = new Set<string>();
  context.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/globe-map/') && /\/8-\d+-\d+.*\.png$/.test(path))
      local.add(path);
  });
  const server = await createConnection(
    {
      capabilities: ['core', 'vision', 'devtools'],
      outputDir: resolve('artifacts/mountain-demo'),
      // After switching back to raster over the summit, SwiftShader can take
      // over 30 seconds to present the frames needed for a stable click target.
      timeouts: { action: 90_000 },
    },
    async () => context
  );
  onTestFinished(() => server.close());
  const client = new Client({ name: 'mountain-demo', version: '1' });
  onTestFinished(() => client.close());
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, {
      timeout: 120_000,
    })) as CallToolResult;
    if (r.isError) throw Error(JSON.stringify(r.content));
    return r.content;
  };
  await call('browser_navigate', { url: vite.resolvedUrls!.local[0] });
  const snapshot = async () =>
    (await call('browser_snapshot', {})).find((c) => c.type === 'text')!.text;
  expect(await snapshot()).toContain('combobox "Mountain view"');
  expect(await snapshot()).not.toContain('Mapzen terrain · credits');
  expect(local.size).toBe(0);
  expect(addresses).toHaveLength(0);
  // Hold one overview request across the move to Fuji. Returning 204 or a
  // network error here would let the loader finish without testing cancellation.
  await call('browser_evaluate', {
    function: `() => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (!String(url).includes('elevation-tiles-prod')) return await fetch(url, init);
        window.fetch = fetch;
        window.overview = init.signal;
        return await new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason)));
      };
    }`,
  });
  await call('browser_click', { target: '#terrain-heights' });
  await expect
    .poll(() => addresses.some((path) => Number(path.split('/')[3]) < 8))
    .toBe(true);
  const pickCenter = async () => {
    await call('browser_mouse_click_xy', { x: 440, y: 265 });
    const result = await call('browser_evaluate', {
      function: "() => document.querySelector('#selection').value",
    });
    const point =
      /Longitude (-?[\d.]+)°.*?Latitude (-?[\d.]+)°.*?Surface height (-?[\d.]+) m/s.exec(
        result.find((c) => c.type === 'text')!.text
      );
    return point
      ? { lng: Number(point[1]), lat: Number(point[2]), z: Number(point[3]) }
      : undefined;
  };
  const inspect = async () => (await pickCenter())?.z ?? NaN;
  const video = resolve('artifacts/mountain-demo/mountain-flight.webm');
  for (const [mountain, minimum] of [
    ['fuji', 900],
    ['kilimanjaro', 1800],
    ['matterhorn', 2100],
    ['aconcagua', 3700],
  ] as const) {
    if (mountain === 'matterhorn') {
      await call('browser_start_video', {
        filename: video,
        size: { width: 880, height: 530 },
        fps: 10,
      });
      await call('browser_take_screenshot', { type: 'png' });
    }
    await call('browser_select_option', {
      target: '#mountain-view',
      values: [mountain],
    });
    expect(await snapshot()).toContain('checkbox "Show terrain" [checked]');
    if (mountain === 'fuji') {
      const cancelled = await call('browser_evaluate', {
        function: '() => window.overview.aborted',
      });
      expect(cancelled.find((c) => c.type === 'text')!.text).toContain('true');
      await call('browser_click', { target: '#terrain-attribution summary' });
      const credits = await snapshot();
      expect(credits).toContain('link "Terrain Tiles on AWS"');
      expect(credits).toContain('https://registry.opendata.aws/terrain-tiles/');
      expect(credits).toContain('Norway · © Kartverket');
      await call('browser_click', { target: '#terrain-attribution summary' });
    }
    await expect.poll(inspect, { timeout: 30_000 }).toBeGreaterThan(minimum);
    const eye = mountains.find((preset) => preset.id === mountain)!.view;
    const rad = Math.PI / 180;
    // Measure the sightline to the picked terrain against the camera's local horizontal.
    await expect
      .poll(async () => {
        const hit = await pickCenter();
        if (!hit) return NaN;
        const arc = Math.acos(
          Math.sin(eye.lat * rad) * Math.sin(hit.lat * rad) +
            Math.cos(eye.lat * rad) *
              Math.cos(hit.lat * rad) *
              Math.cos((hit.lng - eye.lng) * rad)
        );
        const radius = RADIUS + hit.z;
        return (
          Math.atan2(
            RADIUS + eye.z - radius * Math.cos(arc),
            radius * Math.sin(arc)
          ) / rad
        );
      })
      .toBeCloseTo(30, 0);
    await call('browser_take_screenshot', {
      type: 'png',
      filename: resolve('artifacts/mountain-demo/' + mountain + '.png'),
    });
    if (mountain === 'matterhorn') {
      await call('browser_stop_video', {});
      // Use the same crop in both screenshots and video to compare the mountain
      // faces, excluding the controls and credits that also change during the jump.
      const terrainFrames = async (path: string) => {
        const { stdout } = await promisify(execFile)(
          'ffmpeg',
          [
            '-v',
            'error',
            '-i',
            path,
            '-vf',
            'crop=440:276:330:54,scale=32:20:flags=area',
            '-threads',
            '1',
            '-f',
            'rawvideo',
            '-pix_fmt',
            'rgb24',
            'pipe:1',
          ],
          { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
        );
        const size = 32 * 20 * 3;
        return Array.from({ length: stdout.length / size }, (_, i) =>
          stdout.subarray(i * size, (i + 1) * size)
        );
      };
      const [start] = await terrainFrames(
        resolve('artifacts/mountain-demo/kilimanjaro.png')
      );
      const [end] = await terrainFrames(
        resolve('artifacts/mountain-demo/matterhorn.png')
      );
      const frames = await terrainFrames(video);
      const difference = (a: Buffer, b: Buffer) =>
        a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
      const separation = difference(start, end);
      expect(separation).toBeGreaterThan(5);
      const first = frames.findIndex(
        (frame) => difference(frame, start) < separation / 3
      );
      expect(first).toBeGreaterThanOrEqual(0);
      expect(
        frames
          .slice(first + 1)
          .some((frame) => difference(frame, end) < separation / 3)
      ).toBe(true);
    }
  }
  expect(local.size).toBe(6);
  await call('browser_select_option', {
    target: '#tile-type',
    values: ['vector'],
  });
  await expect.poll(() => vectorDraws).toBeGreaterThan(0);
  await expect.poll(inspect).toBeGreaterThan(3700);
  await call('browser_select_option', {
    target: '#tile-type',
    values: ['raster'],
  });
  await call('browser_click', { target: '#terrain-heights' });
  expect(await snapshot()).toContain('Click or tap to inspect a location.');
  expect(await snapshot()).not.toContain('Mapzen terrain · credits');
  await expect.poll(inspect).toBe(0);
  offline = true;
  await call('browser_click', { target: '#terrain-heights' });
  await expect
    .poll(async () => await snapshot())
    .toContain('Some terrain could not be loaded');
  await call('browser_click', { target: '#terrain-heights' });
  offline = false;
  online = true;
  // Keep the same terrain active across the flight, mixing the local summit with remote overview tiles.
  await call('browser_select_option', {
    target: '#mountain-view',
    values: ['fuji'],
  });
  await expect.poll(inspect, { timeout: 30_000 }).toBeGreaterThan(900);
  await expect
    .poll(async () => (await snapshot()).includes('Loading terrain…'))
    .toBe(false);
  expect(await snapshot()).not.toContain('Some terrain could not be loaded');
  await call('browser_click', { target: '#station-view' });
  await expect.poll(inspect, { timeout: 30_000 }).toBeCloseTo(120, 0);
  expect(addresses.some((p) => p.endsWith('/8/225/101.png'))).toBe(true);
  expect(addresses.every((p) => Number(p.split('/')[3]) <= 8)).toBe(true);
  await call('browser_click', { target: '#terrain-heights' });
  await expect.poll(inspect).toBe(0);
}, 180_000);
