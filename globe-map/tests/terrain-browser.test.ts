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

// Budget setup, screenshots and cleanup around the 120-second matrix request.
it('renders mountains and negative valleys with shared image depth, icon occlusion and independent constant-height clouds', async () => {
  const output = resolve(process.env.STEP19_TERRAIN_OUTPUT ?? 'artifacts');
  if (process.env.STEP19_TERRAIN_OUTPUT)
    await mkdir(output, { recursive: true });
  const artifact = (name: string) => resolve(output, name);
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/terrain.html'),
    server: { watch: null, host: '127.0.0.1', port: 0 },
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
  const client = new Client({ name: 'terrain', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // Each backend/AA scenario includes per-sample software rasterization.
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
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/terrain.html`,
    });
    const results = [];
    for (const wasm of ['scalar', 'simd']) {
      for (const antialias of [false, true]) {
        const text = await call('browser_evaluate', {
          function: `async () => {
      const h=terrainHarness; await h.ready;
      // Read the below-cloud band immediately after idle, before another RAF can clear the drawing buffer.
      const cloudCoverage=()=>{
        const canvas=document.querySelector('#globe'),gl=canvas.getContext('webgl2');
        const bytes=new Uint8Array(30*20*4),expected=[128,144,160,255],missing=[];
        gl.readPixels(160,canvas.height-155,30,20,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        for(let row=0;row<20;row++) for(let column=0;column<30;column++) {
          const offset=(row*30+column)*4,pixel=Array.from(bytes.subarray(offset,offset+4));
          if(pixel.some((value,index)=>value!==expected[index])) missing.push({x:160+column,y:154-row,pixel});
        }
        return {bounds:{left:160,top:135,width:30,height:20},pixels:600,expected,missing,glError:gl.getError()};
      };
        const wasm=${JSON.stringify(wasm)},antialias=${antialias};
        const initial=await h.mount(wasm,antialias),points=[];
        for(const mode of ['billboard','surface','billboard-perspective']) {
          points.push({mode,below:await h.point('mountain',5500,false,false,mode),above:await h.point('mountain',6500,false,false,mode),negative:await h.point('valley',-500,false,false,mode),buried:await h.point('valley',-2000,false,false,mode)});
        }
        const after=await h.point('valley',-500,true,false,'billboard'),afterCloudCoverage=cloudCoverage();
        const before=await h.point('valley',-500,true,true,'billboard'),beforeCloudCoverage=cloudCoverage();
        const overlays=await h.layers(false,false),reversed=await h.layers(true,false),zero=await h.layers(false,true);
        const bare=await h.bare(false),lit=await h.bare(true),missing=await h.replace(true),restored=await h.replace(false),context=await h.restore(),cleared=await h.clear();
        return {wasm,antialias,initial,points,after,before,afterCloudCoverage,beforeCloudCoverage,overlays,reversed,zero,bare,lit,missing,restored,context,cleared};
    }`,
        });
        results.push(
          JSON.parse(text.split('### Result\n')[1].split('\n###')[0])
        );
      }
    }
    await writeFile(
      artifact('step18-terrain.json'),
      JSON.stringify(results, null, 2)
    );
    for (const result of results) {
      expect(result.initial.terrain).toMatchObject({
        active: true,
        minimumMeters: -1500,
        maximumMeters: 6000,
      });
      expect(result.initial.mountain).toEqual([0, 32, 64, 255]);
      expect(result.initial.valley[0]).toBeGreaterThanOrEqual(127);
      for (const samples of result.points) {
        expect(samples.below.symbolAtAnchor, samples.mode).toBeNull();
        expect(samples.buried.symbolAtAnchor, samples.mode).toBeNull();
        expect(samples.above.symbolAtAnchor, samples.mode).toBe('point');
        expect(samples.negative.symbolAtAnchor, samples.mode).toBe('point');
        expect(samples.below.redPixels, samples.mode).toBe(0);
        expect(samples.buried.redPixels, samples.mode).toBe(0);
        expect(samples.above.redPixels, samples.mode).toBeGreaterThan(100);
        expect(samples.negative.redPixels, samples.mode).toBeGreaterThan(50);
      }
      expect(result.after.redPixels).toBeGreaterThan(100);
      expect(result.before.redPixels).toBe(0);
      for (const [stage, coverage] of [
        ['after', result.afterCloudCoverage],
        ['before', result.beforeCloudCoverage],
      ] as const) {
        const label = `${result.wasm} AA=${result.antialias} ${stage}`;
        expect(coverage.pixels, label).toBe(600);
        expect(coverage.missing, label).toEqual([]);
        expect(coverage.glError, label).toBe(0);
      }
      expect(result.overlays.mountain).toEqual([64, 136, 16, 255]);
      expect(result.reversed.mountain).toEqual([128, 72, 16, 255]);
      expect(result.zero.mountain).toEqual([0, 32, 64, 255]);
      expect(result.zero.valley[0]).toBeGreaterThanOrEqual(127);
      expect(result.bare.valley).toEqual([14, 46, 61, 255]);
      expect(result.bare.mountain).toEqual([14, 46, 61, 255]);
      expect(result.lit.mountain).not.toEqual(result.bare.mountain);
      expect(result.lit.shadeStripeSpread).toBeLessThanOrEqual(2);
      expect(result.missing.terrain).toMatchObject({
        active: true,
        validSamples: 0,
        minimumMeters: null,
      });
      expect(result.missing.center).toEqual([0, 32, 64, 255]);
      expect(result.context.mountain).toEqual(result.restored.mountain);
      expect(result.cleared.terrain).toMatchObject({
        active: false,
        allocatedBytes: 0,
      });
      for (const [key, value] of Object.entries(result))
        if (
          value &&
          typeof value === 'object' &&
          'errors' in value &&
          'glError' in value
        ) {
          expect(value.errors, key).toEqual([]);
          expect(value.glError, key).toBe(0);
        }
    }
    await call('browser_evaluate', {
      function: `async()=>{await terrainHarness.replace(false);await terrainHarness.point('mountain',6500,true,false,'billboard');}`,
    });
    await call('browser_take_screenshot', {
      filename: artifact('step18-terrain.png'),
    });
    await call('browser_evaluate', {
      function: `async()=>{await terrainHarness.bare(true);}`,
    });
    await call('browser_take_screenshot', {
      filename: artifact('step18-terrain-lit.png'),
    });
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
  // Each Wasm variant runs the complete scene with and without multisampling.
}, 1_200_000);
