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
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

it('keeps nearby imagery detailed throughout recorded pitched pan and zoom transitions', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/browser.html'),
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
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
      contextOptions: {
        viewport: { width: 1508, height: 810 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({
    name: 'raster-relative-resolution',
    version: '1.0.0',
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (entry) => entry.type === 'text'
      )?.text ?? ''
    );
  };
  let recording = false;
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
    });
    await call('browser_evaluate', {
      function: String.raw`async () => {
        const h = window.harness;
        h.canvas.style.width = '1508px';
        h.canvas.style.height = '810px';
        const fixture = document.createElement('canvas');
        fixture.width = fixture.height = 256;
        const context = fixture.getContext('2d');
        const colors = [[224,32,32], [128,64,160], [224,176,32], [32,128,224], [32,192,96]];
        const blobs = [];
        for (const color of colors) {
          context.fillStyle = 'rgb(' + color.join(',') + ')';
          context.fillRect(0, 0, 256, 256);
          blobs.push(await new Promise(resolve => fixture.toBlob(resolve)));
        }
        const probe = window.relativeResolutionProbe = { frames: [], errors: [], requests: 0, watch: false };
        const originalFetch = window.fetch;
        window.fetch = async (input, init) => {
          const tile = /^\/relative-resolution\/(\d+)\/\d+\/\d+\.png$/.exec(String(input));
          if (!tile) return await originalFetch(input, init);
          ++probe.requests;
          // Complete requests on rendered frames during movement so intermediate
          // fallback behavior is observable without relying on network timing.
          if (probe.watch) await new Promise(requestAnimationFrame);
          if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          const z = Number(tile[1]);
          const index = z === 0 ? 0 : z < 15 ? 1 : z === 15 ? 2 : z === 16 ? 3 : 4;
          return new Response(blobs[index], { headers: { 'Content-Type': 'image/png' } });
        };
        const map = probe.map = await h.mount({
          wasm: 'scalar', antialias: false, lighting: { mode: 'none' },
          view: { lng: 138.295, lat: 35.9055, z: 500, bearing: 0, pitch: 59 },
        });
        const near = [[600,780], [754,780], [900,780]];
        const coverage = [];
        for (let y = 150; y <= 650; y += 125)
          for (let x = 300; x <= 1200; x += 150) coverage.push([x,y]);
        probe.sample = () => ({ near: h.sample(near), coverage: h.sample(coverage) });
        map.on('error', error => probe.errors.push(error.message));
        map.on('render', view => {
          if (probe.watch) probe.frames.push({ view, ...probe.sample() });
        });
        await new Promise(resolve => {
          const off = map.on('idle', () => { off(); probe.initial = probe.sample(); resolve(); });
          map.addLayer({ id: 'relative-resolution', type: 'raster', source: map.data.addSource({
            id: 'relative-resolution', type: 'raster-xyz', tilingScheme: 'web-mercator',
            urlTemplate: '/relative-resolution/{z}/{x}/{y}.png',
            tileSize: 256, minZoom: 0, maxZoom: 19, maxCachedTiles: 192,
          }) });
        });
      }`,
    });
    await call('browser_start_video', {
      filename: 'artifacts/raster-relative-resolution.webm',
      size: { width: 1508, height: 810 },
      fps: 25,
    });
    recording = true;
    const content = await call('browser_evaluate', {
      function: `async () => {
        const probe = window.relativeResolutionProbe;
        const marker = document.createElement('div');
        marker.style.cssText = 'position:fixed;left:8px;top:764px;width:24px;height:32px;background:rgb(0,255,255)';
        document.body.append(marker);
        probe.watch = true;
        const interpolation = { mode: 'feedback', durationMs: 400 };
        for (const [lng,z] of [[138.296,450], [138.295,500]]) {
          await new Promise(resolve => {
            const off = probe.map.on('idle', () => { off(); resolve(); });
            probe.map.setView({ lng: { value: lng, interpolation }, z: { value: z, interpolation } });
          });
        }
        const requestsBefore = probe.requests;
        for (let frame = 0; frame < 3; ++frame) {
          await new Promise(resolve => {
            const off = probe.map.on('idle', () => { off(); resolve(); });
            probe.map.resize();
          });
        }
        return { initial: probe.initial, frames: probe.frames, errors: probe.errors,
          requestsBefore, requestsAfter: probe.requests,
          glError: window.harness.canvas.getContext('webgl2').getError() };
      }`,
    });
    const result = JSON.parse(
      content.split('### Result\n')[1].split('\n###')[0]
    ) as {
      initial: { near: number[][]; coverage: number[][] };
      frames: {
        view: { lng: number; z: number };
        near: number[][];
        coverage: number[][];
      }[];
      errors: string[];
      requestsBefore: number;
      requestsAfter: number;
      glError: number;
    };
    await call('browser_take_screenshot', {
      filename: 'artifacts/raster-relative-resolution.png',
    });
    await call('browser_stop_video', {});
    recording = false;
    await writeFile(
      'artifacts/raster-relative-resolution-frames.json',
      JSON.stringify(result, null, 2)
    );
    expect(result.errors).toEqual([]);
    expect(result.glError).toBe(0);
    expect(result.requestsAfter).toBe(result.requestsBefore);
    expect(result.frames.length).toBeGreaterThan(3);
    expect(
      Math.min(...result.frames.map((frame) => frame.view.z))
    ).toBeLessThanOrEqual(450);
    expect(result.frames.at(-1)?.view.z).toBe(500);
    for (const frame of [result.initial, ...result.frames]) {
      // Green identifies imagery at zoom 17 or finer. A world fallback is red;
      // other known colors represent usable imagery at lower zoom levels.
      for (const pixel of frame.near) expect(pixel).toEqual([32, 192, 96, 255]);
      for (const pixel of frame.coverage)
        expect([
          [128, 64, 160, 255],
          [224, 176, 32, 255],
          [32, 128, 224, 255],
          [32, 192, 96, 255],
        ]).toContainEqual(pixel);
    }
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/raster-relative-resolution.webm',
        '-vf',
        'crop=1508:2:0:780',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
    );
    const videoFrames: { frame: number; detailed: boolean }[] = [];
    for (let at = 0; at < stdout.length; at += 1508 * 2 * 3) {
      const marker = at + 20 * 3;
      if (!(
        stdout[marker] < 60 &&
        stdout[marker + 1] > 170 &&
        stdout[marker + 2] > 170
      ))
        continue;
      const detailed = [600, 754, 900].every((x) => {
        const p = at + x * 3;
        return (
          stdout[p] < 90 &&
          stdout[p + 1] > 160 &&
          stdout[p + 2] > 40 &&
          stdout[p + 2] < 140
        );
      });
      videoFrames.push({ frame: at / (1508 * 2 * 3), detailed });
    }
    await writeFile(
      'artifacts/raster-relative-resolution-video.json',
      JSON.stringify(videoFrames, null, 2)
    );
    expect(videoFrames.length).toBeGreaterThan(0);
    expect(videoFrames.every((frame) => frame.detailed)).toBe(true);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
