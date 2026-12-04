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
import { decodePointTerrainVideo } from './point-terrain-video.ts';

// Both backends and the complete recorded movement can exceed two minutes on software GPUs.
it('keeps moving point anchors on rendered terrain, distinguishes relative and absolute heights, and preserves input on delayed DEM updates', async () => {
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
        viewport: { width: 1100, height: 950 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'point-terrain', version: '1.0.0' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // Each terrain evaluation renders all placements or a complete recorded motion.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 180_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  const evaluate = async (code: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: code }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  let recording = false;
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/terrain.html`,
    });
    await evaluate('async()=>{await terrainHarness.ready;return true;}');
    const results = [];
    for (const wasm of ['scalar', 'simd']) {
      const result = await evaluate(`async()=>{
        const h=terrainHarness;await h.mount('${wasm}',true);const samples=[];
        for(const mode of ['billboard','surface','billboard-perspective']) {
          const ground=await h.point('mountain',0,false,false,mode,{mode:'clamp-to-terrain'});
          const relative=await h.point('mountain',500,false,false,mode,{mode:'relative-to-terrain'});
          const buried=await h.point('mountain',-500,false,false,mode,{mode:'relative-to-terrain'});
          const absolute=await h.point('mountain',500,false,false,mode,{mode:'absolute'});
          const valley=await h.point('valley',0,false,false,mode,{mode:'clamp-to-terrain'});
          samples.push({mode,ground,relative,buried,absolute,valley});
        }
        await h.point('mountain',100,false,false,'billboard',{mode:'relative-to-terrain'});
        const source=h.map.data.getSource('point'),raw=source.getPointState('point');
        h.map.setTerrain(null);const absent=await h.flush();await h.replace(false);const arrived=await h.flush();
        return {wasm:'${wasm}',samples,raw,absent,arrived,after:source.getPointState('point')};
      }`);
      results.push(result);
      for (const sample of result.samples) {
        expect(sample.ground.pointHeight.position.z, sample.mode).toBeCloseTo(
          6000,
          1
        );
        expect(sample.relative.pointHeight.position.z, sample.mode).toBeCloseTo(
          6500,
          1
        );
        expect(sample.buried.pointHeight.position.z, sample.mode).toBeCloseTo(
          5500,
          1
        );
        expect(sample.absolute.pointHeight.position.z, sample.mode).toBe(500);
        expect(sample.valley.pointHeight.position.z, sample.mode).toBeCloseTo(
          -1500,
          1
        );
        expect(sample.ground.redPixels, sample.mode).toBeGreaterThan(30);
        expect(sample.relative.redPixels, sample.mode).toBeGreaterThan(100);
        expect(sample.valley.redPixels, sample.mode).toBeGreaterThan(30);
        expect(sample.buried.redPixels, sample.mode).toBe(0);
        expect(sample.absolute.redPixels, sample.mode).toBe(0);
        for (const state of [
          sample.ground,
          sample.relative,
          sample.buried,
          sample.absolute,
          sample.valley,
        ]) {
          expect(state.glError).toBe(0);
          expect(state.errors).toEqual([]);
        }
      }
      expect(result.absent.pointHeight.position.z).toBe(100);
      expect(result.absent.pointHeight.surfaceStatus).toBe('base');
      expect(result.arrived.pointHeight.position.z).toBeCloseTo(6100, 1);
      expect(result.after).toEqual(result.raw);
    }
    const box = await evaluate(
      '()=>{const r=document.querySelector("canvas").getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y)};}'
    );
    await call('browser_start_video', {
      filename: 'artifacts/step18-point-terrain.webm',
      size: { width: 1100, height: 950 },
      fps: 25,
    });
    recording = true;
    const frames = await evaluate(`async()=>{
      const h=terrainHarness,source=h.map.data.getSource('point');
      await h.point('mountain',0,false,false,'billboard',{mode:'clamp-to-terrain'});
      source.update({id:'point',lng:-.05});await h.flush();
      const samples=[],start=performance.now();await h.atTime(start);
      source.update({id:'point',lng:{value:.05,interpolation:{mode:'feedback',durationMs:1000,easing:{type:'linear'}}}},start);
      for(let i=0;i<=20;i++) {
        const image=await h.atTime(start+i*50);
        const raw=source.getPointState('point'),height=h.map.getPointView(source).getPointHeight('point');
        const screen=h.map.project(raw.current),surface=screen?h.map.pickSurface(screen):null;
        samples.push({lng:raw.current.lng,z:raw.current.z,height:height.position?.z,
          surface:surface?.z,redPixels:image.redPixels,glError:image.glError});
      }await h.atTime(null);return samples;
    }`);
    await call('browser_stop_video', {});
    recording = false;
    await writeFile(
      'artifacts/step18-point-terrain.json',
      JSON.stringify({ results, frames }, null, 2)
    );
    expect(frames.length).toBeGreaterThan(10);
    expect(
      frames.some((sample: { height: number }) => sample.height > 5900)
    ).toBe(true);
    expect(
      frames.some((sample: { height: number }) => sample.height < -1400)
    ).toBe(true);
    for (const sample of frames) {
      expect(sample.z).toBe(0);
      expect(sample.height).toBeCloseTo(sample.surface, 3);
      expect(sample.redPixels).toBeGreaterThan(0);
      expect(sample.glError).toBe(0);
    }
    const videoRedPixels = await decodePointTerrainVideo(
      'artifacts/step18-point-terrain.webm',
      box
    );
    expect(videoRedPixels.length).toBeGreaterThan(10);
    expect(Math.min(...videoRedPixels)).toBeGreaterThan(0);
    const horizon = await evaluate(`async()=>({
      absolute:await terrainHarness.horizon('absolute'),ground:await terrainHarness.horizon('clamp-to-terrain')
    })`);
    // A 16px billboard extends past the limb even when its anchor is occluded.
    // The mountain must hide most of that card, while its summit stays visible.
    expect(horizon.absolute.redPixels).toBeLessThan(64);
    expect(horizon.ground.pointHeight.position.z).toBeGreaterThan(900000);
    expect(horizon.ground.redPixels).toBeGreaterThan(20);
    expect(horizon.ground.glError).toBe(0);
    expect(horizon.ground.errors).toEqual([]);
    const comparison = await evaluate(`async()=>{
      const h=terrainHarness,result=await h.placements();
      return {...result,ground:result.placements.map(point=>{
        const screen=h.map.project(point.position);return screen?h.map.pickSurface(screen):null;
      })};
    }`);
    expect(comparison.ground[0]).not.toBeNull();
    expect(comparison.ground[1]).not.toBeNull();
    expect(comparison.placements[0].position.z).toBeCloseTo(
      comparison.ground[0].z,
      3
    );
    expect(comparison.placements[1].position.z).toBeCloseTo(
      comparison.ground[1].z + 1000,
      3
    );
    expect(comparison.placements[2].position.z).toBe(6500);
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-point-terrain.png',
    });
    await writeFile(
      'artifacts/step18-point-terrain.json',
      JSON.stringify(
        { results, frames, videoRedPixels, horizon, comparison },
        null,
        2
      )
    );
    expect(
      await call('browser_console_messages', { level: 'error' })
    ).toContain('Errors: 0');
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
  // The scalar and SIMD placement sweeps precede the recorded motion and horizon checks.
}, 600_000);
