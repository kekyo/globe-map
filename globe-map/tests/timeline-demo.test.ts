// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { it, expect, onTestFinished, vi } from 'vitest';
import { build, preview } from 'vite';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { decodeVideoFrames } from './interpolation-ui-video.ts';
import sharp from 'sharp';

it('renders both maps without sample interpolation and plays only the selected map', async () => {
  const dir = resolve('artifacts/timeline');
  const config = {
    root: resolve('../examples/timeline'),
    build: { outDir: resolve(dir, 'site'), emptyOutDir: true },
  };
  vi.stubEnv('NODE_ENV', 'production');
  try {
    await build(config);
  } finally {
    vi.unstubAllEnvs();
  }
  const site = await preview({
    ...config,
    base: '/timeline/',
    preview: { host: '127.0.0.1', port: 0 },
  });
  onTestFinished(() => site.close());
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  onTestFinished(() => browser.close());
  const size = { width: 1200, height: 800 };
  const context = await browser.newContext({
    viewport: size,
    recordVideo: { dir, size },
  });
  // Firefox can offer multisampled buffers without sample interpolation.
  await context.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    gl.getExtension = new Proxy(gl.getExtension, {
      apply: (getExtension, context, args) =>
        args[0] === 'OES_shader_multisample_interpolation'
          ? null
          : Reflect.apply(getExtension, context, args),
    });
  });
  const errors: string[] = [];
  context.on('weberror', (e) => errors.push(e.error().message));
  const tile = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#354968' },
  })
    .png()
    .toBuffer();
  await context.route('https://tile.openstreetmap.org/**', async (route) => {
    await route.fulfill({ body: tile, contentType: 'image/png' });
  });
  const server = await createConnection(
    { outputDir: dir },
    async () => context
  );
  onTestFinished(() => server.close());
  const client = new Client({ name: 'timeline', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  onTestFinished(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw Error(JSON.stringify(result.content));
  };
  await call('browser_navigate', {
    url: site.resolvedUrls!.local[0] + '?test=1',
  });
  const page = context.pages()[0];
  await vi.waitUntil(
    async () =>
      errors.length > 0 || (await page.locator('#previous').isVisible()),
    { timeout: 15_000 }
  );
  expect(errors).toEqual([]);
  for (const id of ['latest', 'past']) {
    const rendered = async () => {
      const image = await page.locator('#' + id).screenshot();
      const pixels = await sharp(image).removeAlpha().raw().toBuffer();
      return {
        tile: pixels.includes(Buffer.from('354968', 'hex')),
        marker: pixels.includes(Buffer.from('ff22ab', 'hex')),
      };
    };
    await expect
      .poll(rendered, { message: id })
      .toEqual({ tile: true, marker: true });
  }
  const read = async () => await page.locator('#past-time').textContent();
  expect(await read()).toContain('00:00:00');
  // Both backends start with the same missing observation at five seconds.
  await call('browser_click', { target: '#next' });
  expect(await read()).toContain('00:00:10');
  await call('browser_click', { target: '#previous' });
  expect(await read()).toContain('00:00:00');
  await call('browser_click', { target: '#play' });
  await expect.poll(read).toMatch(/^00:00:(?!00)\d+ · ready/);
  await call('browser_click', { target: '#play' });
  await call('browser_take_screenshot', { type: 'png' });
  expect(await page.locator('#latest-time').textContent()).toContain('00:01:');
  const select = async (value: string) =>
    await call('browser_select_option', {
      target: '#provider',
      values: [value],
    });
  await select('snapshot');
  await call('browser_click', { target: '#fail' });
  await call('browser_click', { target: '#refresh' });
  await expect.poll(read).toContain('error');
  await call('browser_click', { target: '#fail' });
  await call('browser_click', { target: '#refresh' });
  await expect.poll(read).toMatch(/ready · (49|50)$/);
  await call('browser_click', { target: '#sample' });
  await expect.poll(read).toContain('00:00:02 · ready');
  await call('browser_click', { target: '#pin' });
  await call('browser_click', { target: '#late' });
  await expect.poll(read).toContain('pinned (changed)');
  await call('browser_click', { target: '#pin' });
  await expect.poll(read).not.toContain('pinned');
  await call('browser_click', { target: '#next' });
  await expect.poll(read).toContain('00:00:05 · ready');
  await call('browser_click', { target: '#sample' });
  await call('browser_click', { target: '#offline' });
  await call('browser_click', { target: '#delete' });
  await call('browser_click', { target: '#offline' });
  await expect.poll(read).toContain('00:00:02 · ready');
  await call('browser_click', { target: '#next' });
  await expect.poll(read).toContain('00:00:10 · ready');
  const move = async (value: number) =>
    await call('browser_select_option', {
      target: '#viewpoint',
      values: [String(value)],
    });
  await move(1);
  await expect.poll(read).toMatch(/ready · 2$/);
  await call('browser_click', { target: '#world' });
  await expect.poll(read).toContain('ready · 56');
  await call('browser_click', { target: '#world' });
  await move(4);
  await expect.poll(read).toMatch(/ready · 3$/);
  await move(0);
  await expect.poll(read).toMatch(/ready · (49|50)$/);
  await select('window');
  await expect.poll(read).toMatch(/ready · (49|50)$/);
  await call('browser_click', { target: '#archive' });
  await expect.poll(read).toContain('00:00:04 · ready');
  await call('browser_click', { target: '#previous' });
  await expect.poll(read).toContain('00:00:03 · ready');
  await expect
    .poll(async () => await page.locator('#cache').textContent())
    .toMatch(/[1-9]\d*\.\d% hits/);
  await call('browser_take_screenshot', { type: 'png' });
  await select('custom');
  await call('browser_click', { target: '#sample' });
  await expect.poll(read).toMatch(/00:00:02 · ready · (49|50)$/);
  await call('browser_click', { target: '#pin' });
  await call('browser_click', { target: '#late' });
  await expect.poll(read).toContain('pinned (changed)');
  await call('browser_click', { target: '#pin' });
  await call('browser_click', { target: '#next' });
  await expect.poll(read).toContain('00:00:05 · ready');
  const video = page.video()!;
  await context.close();
  // Opposite motions cancel in a centroid. Count marker pixels that move
  // away from the entire initial footprint, ignoring frames before loading.
  let first: Set<number> | undefined;
  let moved = 0;
  let visitedCity = false;
  await decodeVideoFrames(
    await video.path(),
    'crop=600:540:600:80',
    600 * 540 * 3,
    (frame) => {
      const pixels = new Set<number>();
      for (let i = 0; i < frame.length; i += 3)
        if (frame[i] > 173 && frame[i + 1] < 120 && frame[i + 2] > 118) {
          pixels.add(i);
        }
      if (first && pixels.size >= 60 && pixels.size < 550) visitedCity = true;
      if (pixels.size < 1000) return;
      first ??= pixels;
      moved = Math.max(moved, [...pixels].filter((p) => !first!.has(p)).length);
    }
  );
  expect(moved).toBeGreaterThan(1000);
  expect(visitedCity).toBe(true);
  expect(errors).toEqual([]);
});
