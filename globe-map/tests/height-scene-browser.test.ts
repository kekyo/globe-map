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

it('renders only the accepted height scene through datum changes and context restoration', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/terrain.html'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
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
      contextOptions: { viewport: { width: 1000, height: 900 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'height-scene', version: '1' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/terrain.html',
    });
    const output = await call('browser_evaluate', {
      function: `async()=>{
      const h=terrainHarness; await h.ready; const results=[];
      const grid=(reference,height)=>({sourceId:'scene-test',id:'flat',revision:'1',verticalReference:reference,unit:'meters',tilingScheme:'equirectangular',width:2,height:2,sampleLocation:'nodes',halo:0,bounds:{west:-1,east:1,north:1,south:-1},values:new Float32Array(4).fill(height),validity:new Uint8Array(4).fill(1)});
      for(const wasm of ['scalar','simd']) {
        await h.mount(wasm,true); const before=await h.point('mountain',6500,false,false,'billboard',{mode:'absolute',reference:'sphere'});
        const cloud=h.map.getLayer('cloud').getState().placement;
        h.map.setHeightScene({verticalReference:'new',terrain:h.map.data.registerTerrain(grid('new',5000)),corrections:[]});
        const immediate=h.map.getPointView(h.map.data.getSource('point')).getPointHeight('point'); const changed=await h.flush();
        h.map.setHeightScene({verticalReference:'new',terrain:h.map.data.registerTerrain(grid('new',5000)),corrections:[],reinterpretReferences:['sphere']}); const reinterpreted=await h.flush();
        h.map.setHeightCorrections([]); const retainedAlias=await h.flush();
        h.map.setHeightScene({verticalReference:'sphere',terrain:h.map.data.registerTerrain(grid('sphere',1000)),corrections:[]}); const restored=await h.flush();
        await h.point('mountain',1000,false,false,'billboard',{mode:'relative-to-terrain'});
        const relativeRaw=h.map.data.getSource('point').getPointState('point');
        h.map.setHeightScene({verticalReference:'third',terrain:h.map.data.registerTerrain(grid('third',3000)),corrections:[]});
        const pending=h.map.getPointView(h.map.data.getSource('point')).getPointHeight('point');const relative=await h.flush(),context=await h.restore();
        results.push({wasm,before,immediate,changed,reinterpreted,retainedAlias,restored,pending,relative,relativeRaw,context,cloud,afterCloud:h.map.getLayer('cloud').getState().placement});
      }return results;}`,
    });
    const results = JSON.parse(
      output.split('### Result\n')[1].split('\n###')[0]
    );
    await writeFile(
      'artifacts/step18-height-scene.json',
      JSON.stringify(results, null, 2)
    );
    for (const row of results) {
      expect(row.before.redPixels).toBeGreaterThan(100);
      expect(row.immediate.status).toBe('reference-mismatch');
      expect(row.changed.redPixels).toBe(0);
      expect(row.reinterpreted.redPixels).toBeGreaterThan(100);
      expect(row.retainedAlias.redPixels).toBeGreaterThan(100);
      expect(row.reinterpreted.rawPoint).toEqual(row.before.rawPoint);
      expect(row.changed.centerPick.z).toBeCloseTo(5000, 0);
      expect(row.restored.centerPick.z).toBeCloseTo(1000, 0);
      expect(row.restored.redPixels).toBeGreaterThan(100);
      expect(row.changed.rawPoint).toEqual(row.before.rawPoint);
      expect(row.restored.rawPoint).toEqual(row.before.rawPoint);
      expect(row.pending.status).toBe('surface-unavailable');
      expect(row.relative.pointHeight.status).toBe('resolved');
      expect(row.relative.pointHeight.position.z).toBeCloseTo(4000, 0);
      expect(row.relative.rawPoint).toEqual(row.relativeRaw);
      expect(row.context.pointHeight).toEqual(row.relative.pointHeight);
      expect(row.context.redPixels).toBeGreaterThan(100);
      expect(row.afterCloud).toEqual(row.cloud);
      for (const state of [
        row.changed,
        row.restored,
        row.relative,
        row.context,
      ]) {
        expect(state.glError).toBe(0);
        expect(state.errors).toEqual([]);
      }
    }
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-height-scene.png',
    });
    expect(
      await call('browser_console_messages', { level: 'error' })
    ).toContain('Errors: 0');
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 180000);
