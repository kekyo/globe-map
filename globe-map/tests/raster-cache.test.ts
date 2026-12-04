// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { decodeVideoFrames } from './interpolation-ui-video.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

it('keeps previously loaded raster coverage throughout a recorded 4K zoom transition', async () => {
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
      contextOptions: { viewport: { width: 3840, height: 2124 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'raster-cache-video', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // Each recorded 4K zoom waits until the map has drawn all requested tiles.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 300_000,
    });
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
      h.canvas.style.width = '3840px';
      h.canvas.style.height = '2124px';
      const fixture = document.createElement('canvas');
      fixture.width = fixture.height = 256;
      const context = fixture.getContext('2d');
      const blobs = [];
      // Nearby tiles are green; a world-scale fallback is visibly blank.
      for (const color of ['rgb(242,239,233)', 'rgb(112,184,120)']) {
        context.fillStyle = color;
        context.fillRect(0, 0, 256, 256);
        blobs.push(await new Promise(resolve => fixture.toBlob(resolve)));
      }
      const originalFetch = window.fetch;
      window.fetch = async (input, init) => {
        const tile = /^\/cache-tiles\/(\d+)\/\d+\/\d+\.png$/.exec(String(input));
        if (!tile) return await originalFetch(input, init);
        // Stage responses only during recorded zooms. Initial loading must not
        // enqueue a full 4K draw for every artificial request batch.
        if (probe.watch) await new Promise(requestAnimationFrame);
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        return new Response(blobs[Number(tile[1]) >= 16 ? 1 : 0], {
          status: 200, headers: { 'Content-Type': 'image/png' },
        });
      };
      const globeData = await createGlobeData();
      const map = await globeData.createGlobeMap(h.canvas, {
        view: { pitch: 0,  lng: 139.7, lat: 35.7, z: 1200, bearing: 0 },
      });
      const probe = window.cacheProbe = { map, frames: [], errors: [], watch: false };
      const points = [];
      for (let y = 0.2; y < 0.81; y += 0.1)
        for (let x = 0.2; x < 0.81; x += 0.1)
          points.push([x * 3840, y * 2124]);
      map.on('error', error => probe.errors.push(error.message));
      map.on('render', view => {
        // Only recorded zoom frames need intermediate coverage samples.
        if (!probe.watch) return;
        const colors = h.sample(points);
        probe.frames.push({ altitude: view.z, colors });
      });
      await new Promise(resolve => {
        const off = map.on('idle', () => {
          off();
          // Idle follows render in the same frame, before the framebuffer is discarded.
          probe.initial = h.sample(points);
          resolve();
        });
        map.addLayer({id:'cache-fixture',type:'raster',source:map.data.addSource({id:'cache-fixture',type:'raster-xyz',...{ tilingScheme:'web-mercator',urlTemplate: '/cache-tiles/{z}/{x}/{y}.png', tileSize: 256, minZoom: 0, maxZoom: 19 }})});
      });
    }`,
    });
    await call('browser_start_video', {
      filename: 'artifacts/step4-tile-cache.webm',
      size: { width: 1280, height: 708 },
      fps: 25,
    });
    const content = await call('browser_evaluate', {
      function: `async () => {
      const probe = window.cacheProbe;
      const marker = document.createElement('div');
      marker.style.cssText = 'position:fixed;left:12px;top:1056px;width:32px;height:32px;z-index:9999;background:rgb(0,255,255)';
      document.body.append(marker);
      probe.watch = true;
      // Zooming in retains fine geometry when zooming back out via LOD hysteresis.
      for (const z of [900, 1200]) {
        await new Promise(resolve => {
          const off = probe.map.on('idle', () => { off(); resolve(); });
          probe.map.setView({ pitch: 0,  lng: 139.7, lat: 35.7, z, bearing: 0 });
        });
      }
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
      return {
        initial: probe.initial, frames: probe.frames, errors: probe.errors,
        glError: window.harness.canvas.getContext('webgl2').getError(),
      };
    }`,
    });
    const result = JSON.parse(
      content.split('### Result\n')[1].split('\n###')[0]
    ) as {
      initial: number[][];
      frames: { altitude: number; colors: number[][] }[];
      errors: string[];
      glError: number;
    };
    await call('browser_take_screenshot', {
      filename: 'artifacts/step4-tile-cache.png',
    });
    await call('browser_stop_video', {});
    await writeFile(
      'artifacts/step4-tile-cache-frames.json',
      JSON.stringify(result, null, 2)
    );
    const green = (r: number, g: number, b: number): boolean =>
      r < 160 && g > 150 && g - r > 30 && b < 190;
    const videoFrames: { frame: number; blankSamples: number }[] = [];
    let frameIndex = 0;
    await decodeVideoFrames(
      'artifacts/step4-tile-cache.webm',
      'crop=1280:2:0:354',
      1280 * 2 * 3,
      (pixels) => {
        const frame = frameIndex++;
        const marker = 8 * 3;
        if (!(
          pixels[marker] < 40 &&
          pixels[marker + 1] > 190 &&
          pixels[marker + 2] > 190
        ))
          return;
        let blankSamples = 0;
        for (let x = 320; x <= 960; x += 8) {
          const p = x * 3;
          if (!green(pixels[p], pixels[p + 1], pixels[p + 2])) blankSamples++;
        }
        videoFrames.push({ frame, blankSamples });
      }
    );
    await writeFile(
      'artifacts/step4-tile-cache-video.json',
      JSON.stringify(videoFrames, null, 2)
    );
    expect(result.errors).toEqual([]);
    expect(result.glError).toBe(0);
    expect(result.initial.every(([r, g, b]) => green(r, g, b))).toBe(true);
    expect(result.frames.length).toBeGreaterThan(2);
    expect(
      result.frames
        .map((frame, index) => ({
          frame: index,
          altitude: frame.altitude,
          blankSamples: frame.colors.filter(([r, g, b]) => !green(r, g, b))
            .length,
        }))
        .filter((frame) => frame.blankSamples > 0),
      'Previously displayed detail fell back to blank world imagery during loading'
    ).toEqual([]);
    expect(videoFrames.length).toBeGreaterThan(4);
    expect(
      videoFrames.filter((frame) => frame.blankSamples > 0),
      'A recorded zoom frame lost previously loaded map coverage'
    ).toEqual([]);
    await call('browser_evaluate', {
      function: '() => window.cacheProbe.map.release()',
    });
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 600_000);
