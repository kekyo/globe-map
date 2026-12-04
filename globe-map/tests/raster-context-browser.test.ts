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

it('renders only the active raster time and releases obsolete GPU images during a recorded switch', async () => {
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
      contextOptions: { viewport: { width: 800, height: 600 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'raster-context', version: '1.0.0' });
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
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
    });
    await call('browser_evaluate', {
      function: String.raw`async () => {
        const { createGlobeData } = await import('/dist/index.mjs');
        const h = window.harness;
        const globeData = await createGlobeData();
        const map = await globeData.createGlobeMap(h.canvas, {
          view: { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
          stars: { enabled: false },
        });
        const gl = h.canvas.getContext('webgl2');
        const textures = new Set(), bitmaps = new Set();
        const createTexture = gl.createTexture.bind(gl), deleteTexture = gl.deleteTexture.bind(gl);
        gl.createTexture = () => { const texture = createTexture(); textures.add(texture); return texture; };
        gl.deleteTexture = texture => { textures.delete(texture); deleteTexture(texture); };
        // The shared scene target owns a texture independently of source images.
        // Initialize it first so image eviction counts exclude that live target;
        // the final disposal assertion still includes every tracked texture.
        await new Promise(resolve => {
          const off = map.on('idle', () => { off(); resolve(); }); map.resize();
        });
        const sceneTextures = textures.size;
        const createBitmap = window.createImageBitmap.bind(window);
        let decoded = 0, lateClosed;
        const lateReleased = new Promise(resolve => lateClosed = resolve);
        window.createImageBitmap = async (...args) => {
          const image = await createBitmap(...args), index = ++decoded;
          bitmaps.add(image);
          const close = image.close.bind(image);
          image.close = () => { bitmaps.delete(image); close(); if (index === 3) lateClosed(); };
          return image;
        };
        const fixture = document.createElement('canvas'); fixture.width = fixture.height = 256;
        const context = fixture.getContext('2d'), blobs = [];
        for (const color of ['rgb(230,20,30)', 'rgb(10,210,30)', 'rgb(20,40,230)']) {
          context.fillStyle = color; context.fillRect(0, 0, 256, 256);
          blobs.push(await new Promise(resolve => fixture.toBlob(resolve)));
        }
        const requests = { a: 0, b: 0, c: 0 }, fetch = window.fetch.bind(window);
        let releaseB;
        window.fetch = async (input, init) => {
          const match = /^\/raster-time\/([abc])\//.exec(String(input));
          if (!match) return await fetch(input, init);
          const key = match[1]; requests[key]++;
          // Deliberately ignore abort to verify generation checks after decoding.
          if (key === 'b') await new Promise(resolve => releaseB = resolve);
          return new Response(blobs[key === 'a' || key === 'b' ? 0 : requests.c === 1 ? 1 : 2]);
        };
        const probe = window.rasterTimeProbe = {
          map, gl, textures, sceneTextures, bitmaps, requests, lateReleased,
          releaseB: () => releaseB(), frames: [], phase: 'a', errors: [],
          idle: async action => await new Promise(resolve => {
            const off = map.on('idle', () => { off(); resolve(); }); action();
          }),
          context: key => ({ urlTemplate: '/raster-time/' + key + '/{z}/{x}/{y}', cacheKey: key }),
        };
        map.on('error', error => probe.errors.push(error.message));
        map.on('render', () => {
          probe.pixel = h.sample([[400, 300]])[0];
          probe.frames.push({ phase: probe.phase, pixel: probe.pixel });
        });
        await probe.idle(() => {
          probe.source = map.data.addSource({ id: 'time', type: 'raster-xyz',
            tilingScheme: 'web-mercator', urlTemplate: '/raster-time/a/{z}/{x}/{y}',
            tileSize: 256, minZoom: 0, maxZoom: 0, maxConcurrentRequests: 2, maxCachedTiles: 2 });
          map.addLayer({ id: 'time', type: 'raster', source: probe.source });
        });
        probe.initial = probe.pixel;
        probe.initialTextures = textures.size - sceneTextures;
      }`,
    });
    await call('browser_start_video', {
      filename: 'artifacts/step13-raster-context.webm',
      size: { width: 800, height: 600 },
      fps: 25,
    });
    const content = await call('browser_evaluate', {
      function: String.raw`async () => {
        const p = window.rasterTimeProbe;
        const marker = document.createElement('div');
        marker.style.cssText = 'position:fixed;left:0;top:290px;width:32px;height:32px;background:rgb(255,255,0)';
        document.body.append(marker);
        const visibleFrames = async () => { for(let i = 0; i < 12; i++) await new Promise(requestAnimationFrame); };
        p.phase = 'b'; p.source.setContext(p.context('b'));
        const releasedOnSwitch = p.textures.size - p.sceneTextures;
        await visibleFrames();
        const unavailable = p.pixel;
        marker.style.background = 'rgb(0,255,255)';
        p.phase = 'c'; await p.idle(() => p.source.setContext(p.context('c')));
        const current = p.pixel; await visibleFrames();
        p.releaseB(); await p.lateReleased; await visibleFrames();
        const afterLate = p.pixel, cachedImages = p.bitmaps.size;
        marker.style.background = 'rgb(255,255,255)';
        p.phase = 'a'; await p.idle(() => p.source.setContext({ ...p.context('a'), cacheKey: '' }));
        const restored = p.pixel, restoredRequests = p.requests.a;
        p.phase = 'null'; await p.idle(() => p.source.setContext(null));
        const hidden = p.pixel, releasedOnNull = p.textures.size - p.sceneTextures;
        marker.style.background = 'rgb(0,255,255)';
        p.phase = 'c'; await p.idle(() => p.source.setContext(p.context('c')));
        const beforeReload = p.requests.c;
        marker.style.background = 'rgb(255,0,255)';
        p.phase = 'reload'; await p.idle(() => p.source.reload()); await visibleFrames();
        const reloaded = p.pixel;
        p.phase = 'clear'; await p.idle(() => p.source.clearCache('all'));
        const afterClear = p.bitmaps.size;
        const data = p.map.data;
        p.map.release();
        const cachedAfterView = p.bitmaps.size, texturesAfterView = p.textures.size;
        data.release();
        return {
          initial: p.initial, initialTextures: p.initialTextures, releasedOnSwitch,
          unavailable, current, afterLate, cachedImages, restored, restoredRequests,
          hidden, releasedOnNull, beforeReload, reloaded, afterClear,
          requests: p.requests, cachedAfterView, texturesAfterView, finalImages: p.bitmaps.size, finalTextures: p.textures.size,
          frames: p.frames, errors: p.errors, glError: p.gl.getError(),
        };
      }`,
    });
    const result = JSON.parse(
      content.split('### Result\n')[1].split('\n###')[0]
    );
    await call('browser_stop_video', {});
    await writeFile(
      'artifacts/step13-raster-context-frames.json',
      JSON.stringify(result, null, 2)
    );
    expect(result.initial).toEqual([230, 20, 30, 255]);
    expect(result.initialTextures).toBe(1);
    expect(result.releasedOnSwitch).toBe(0);
    expect(result.unavailable).not.toEqual(result.initial);
    expect(result.current).toEqual([10, 210, 30, 255]);
    expect(result.afterLate).toEqual(result.current);
    expect(result.cachedImages).toBe(2);
    expect(result.restored).toEqual(result.initial);
    expect(result.restoredRequests).toBe(1);
    expect(result.hidden).not.toEqual(result.initial);
    expect(result.releasedOnNull).toBe(0);
    expect(result.beforeReload).toBe(1);
    expect(result.reloaded).toEqual([20, 40, 230, 255]);
    expect(result.afterClear).toBe(1);
    expect(result.requests).toEqual({ a: 1, b: 1, c: 3 });
    expect(result.cachedAfterView).toBe(1);
    expect(result.texturesAfterView).toBe(0);
    expect(result.finalImages).toBe(0);
    expect(result.finalTextures).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.glError).toBe(0);
    expect(
      result.frames.filter(
        (frame: { phase: string; pixel: number[] }) =>
          frame.phase === 'b' && frame.pixel[0] > 150
      )
    ).toEqual([]);
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step13-raster-context.webm',
        '-vf',
        'crop=800:2:0:300',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }
    );
    const samples: { phase: 'current' | 'reload'; pixel: number[] }[] = [];
    for (let at = 0; at < stdout.length; at += 800 * 2 * 3) {
      const marker = stdout.subarray(at + 10 * 3, at + 10 * 3 + 3);
      const pixel = [...stdout.subarray(at + 400 * 3, at + 400 * 3 + 3)];
      if (marker[0] < 40 && marker[1] > 190 && marker[2] > 190)
        samples.push({ phase: 'current', pixel });
      if (marker[0] > 190 && marker[1] < 40 && marker[2] > 190)
        samples.push({ phase: 'reload', pixel });
    }
    expect(
      samples.some(
        ({ phase, pixel: [r, g, b] }) =>
          phase === 'current' && r < 60 && g > 160 && b < 80
      )
    ).toBe(true);
    expect(
      samples.filter(
        ({ phase, pixel: [r, g] }) => phase === 'current' && r > 150 && g < 80
      )
    ).toEqual([]);
    expect(
      samples.some(
        ({ phase, pixel: [r, g, b] }) =>
          phase === 'reload' && r < 60 && g < 80 && b > 180
      )
    ).toBe(true);
    await writeFile(
      'artifacts/step13-raster-context-video.json',
      JSON.stringify(samples)
    );
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 120000);
