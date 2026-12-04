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
import { writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

it('keeps terrain coverage and pointer anchors through LOD, delayed grids, dateline and polar navigation', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/terrain.html'),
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
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'terrain-navigation', version: '1.0.0' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // One evaluation covers an entire camera sweep on a software renderer.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 180_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (value) => value.type === 'text'
      )?.text ?? ''
    );
  };
  const resultOf = (text: string) =>
    JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  let recording = false;
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/terrain.html`,
    });
    const results = [];
    for (const wasm of ['scalar', 'simd']) {
      await call('browser_evaluate', {
        function: `async()=>{await terrainHarness.ready;await terrainHarness.mount('${wasm}',true);}`,
      });
      for (const [lng, lat, scheme] of [
        [0, 0, 'equirectangular'],
        [179.99, 0, 'web-mercator'],
        [45, 84.98, 'web-mercator'],
      ]) {
        results.push(
          resultOf(
            await call('browser_evaluate', {
              function: `async()=>{
          const h=terrainHarness,lng=${lng},lat=${lat},scheme='${scheme}';
          await h.view({lng,lat,z:1000000,bearing:0,pitch:0});
          const parent=await h.navigation(lng,lat,'parent',scheme),ready=await h.navigation(lng,lat,'ready',scheme),sweep=[];
          for(const z of [200000,20000,8000,20000])sweep.push(await h.view({z}));
          const pending=await h.navigation(lng,lat,'pending',scheme);
          const screen=h.map.project({lng:lng-.024,lat}),peak=screen?h.map.pickSurface(screen):null;
          return {wasm:'${wasm}',lng,lat,parent,ready,sweep,pending,peak};
        }`,
            })
          )
        );
      }
      results.push(
        resultOf(
          await call('browser_evaluate', {
            function: `async()=>{
        const h=terrainHarness;
        await h.view({lng:0,lat:-.06,z:20000,bearing:13,pitch:40});
        await h.navigation(0,0,'ready','equirectangular');
        const drag=await h.drag(25,17,{x:260,y:230}),zoom=await h.zoom(16000,{x:285,y:247});
        return {wasm:'${wasm}',drag,zoom};
      }`,
          })
        )
      );
    }
    await writeFile(
      'artifacts/step18-terrain-navigation.json',
      JSON.stringify(results, null, 2)
    );
    for (const result of results) {
      if (result.sweep) {
        expect(result.pending.terrain.previousGridCount).toBeGreaterThan(0);
        expect(result.peak).not.toBeNull();
        expect(result.peak.z).toBeGreaterThan(5500);
        for (const sample of [
          result.parent,
          result.ready,
          ...result.sweep,
          result.pending,
        ]) {
          expect(
            sample.errors,
            JSON.stringify({
              wasm: result.wasm,
              lng: result.lng,
              view: sample.view,
            })
          ).toEqual([]);
          expect(sample.glError).toBe(0);
          expect(
            sample.skyPixels,
            JSON.stringify({
              wasm: result.wasm,
              lng: result.lng,
              view: sample.view,
            })
          ).toBe(0);
          expect(sample.centerPick).not.toBeNull();
          expect(sample.centerPick.lng).toBeCloseTo(result.lng, 5);
          expect(sample.centerPick.lat).toBeCloseTo(result.lat, 5);
        }
      } else
        for (const operation of [result.drag, result.zoom]) {
          expect(operation.anchor).not.toBeNull();
          expect(operation.projected).not.toBeNull();
          expect(
            Math.hypot(operation.projected.x - 285, operation.projected.y - 247)
          ).toBeLessThan(1.5);
          expect(operation.errors).toEqual([]);
          expect(operation.glError).toBe(0);
        }
    }
    const box = resultOf(
      await call('browser_evaluate', {
        function: `async()=>{const h=terrainHarness;await h.view({lng:0,lat:0,z:20000,bearing:0,pitch:0});await h.navigation(0,0,'parent','equirectangular');const r=document.querySelector('canvas').getBoundingClientRect();return {x:Math.round(r.x+290),y:Math.round(r.y+190)};}`,
      })
    );
    await call('browser_start_video', {
      filename: 'artifacts/step18-terrain-navigation.webm',
      size: { width: 1000, height: 900 },
      fps: 25,
    });
    recording = true;
    const movement = resultOf(
      await call('browser_evaluate', {
        function: `async()=>{
      const h=terrainHarness,frames=[];
      for(let i=0;i<18;i++) {
        if(i===3)await h.navigation(0,0,'ready','equirectangular');
        if(i===9)await h.navigation(0,0,'pending','equirectangular');
        if(i===13)await h.navigation(0,0,'ready','equirectangular');
        frames.push(await h.zoom(20000+120000*Math.pow(Math.abs(i-8)/9,2),{x:300,y:200}));
      }return frames;
    }`,
      })
    );
    await call('browser_stop_video', {});
    recording = false;
    await writeFile(
      'artifacts/step18-terrain-navigation-movement.json',
      JSON.stringify(movement, null, 2)
    );
    for (const frame of movement) {
      expect(frame.skyPixels).toBe(0);
      expect(frame.glError).toBe(0);
      expect(frame.errors).toEqual([]);
      expect(frame.anchor).not.toBeNull();
      expect(frame.projected).not.toBeNull();
      expect(
        Math.hypot(frame.projected.x - 300, frame.projected.y - 200)
      ).toBeLessThan(1.5);
    }
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-navigation.png',
    });
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step18-terrain-navigation.webm',
        '-vf',
        `fps=12,crop=20:20:${box.x}:${box.y},scale=1:1`,
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 1024 * 1024 }
    );
    const blue = Array.from(stdout).filter((_, index) => index % 3 === 2);
    expect(blue.length).toBeGreaterThan(10);
    expect(Math.min(...blue)).toBeGreaterThan(26);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 600_000);
