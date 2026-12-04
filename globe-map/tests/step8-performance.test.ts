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
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

it('compares lighting, stars and earth imagery at the same camera, resolution and point count without redundant uploads', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    publicDir: resolve('tests/fixtures/public'),
    ...fixtureDependencies('tests/lighting.html'),
    server: { host: '127.0.0.1', port: 0 },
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
      contextOptions: { viewport: { width: 800, height: 600 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'step8-performance', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (x) => x.type === 'text'
      )?.text ?? ''
    );
  };
  const evaluate = async (body: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: body }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  const results = [];
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    for (const wasm of ['scalar', 'simd']) {
      const setup = await evaluate(`async()=>{
        const h=lightingHarness,map=await h.mount({wasm:'${wasm}',view:{ pitch: 0, lng:139.7,lat:35.7,z:12000000,bearing:0},antialias:false,stars:{enabled:false}});
        const gl=h.canvas.getContext('webgl2');window.perfDraws=0;
        if(!window.perfInstrumented)for(const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']){
          const original=gl[key].bind(gl);gl[key]=(...args)=>{perfDraws++;return original(...args);};
        }
        window.perfInstrumented=true;
        window.perfIdle=action=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});action();});
        const image=await map.data.addIcon({id:'point',image:new ImageData(new Uint8ClampedArray(8*8*4).fill(255),8,8)});
        const points=map.data.addSource({id:'points',type:'points'});points.add(Array.from({length:1000},(_,id)=>({id,lng:100+(id%40)*2,lat:10+Math.floor(id/40)*2,z:0})));
        const raster=map.data.addSource({id:'grid',type:'raster-xyz',tilingScheme:'web-mercator',urlTemplate:'/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2});
        window.perfGrid=map.addLayer({id:'grid',type:'raster',source:raster});
        const photo=map.data.addSource({id:'photo',type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:'/earth-day/{z}/{x}/{y}.webp',tileSize:256,minZoom:0,maxZoom:2});
        window.perfPhoto=map.addLayer({id:'photo',type:'raster',source:photo,visible:false});
        map.addLayer({id:'points',type:'icons',source:points,style:{image,width:8,height:8}});
        await perfIdle(()=>map.resize());
        return{viewport:[h.canvas.width,h.canvas.height],pointCount:points.getPointCount(),gpuMs:null,gpuTimingReason:'Not measured; CPU submission time is reported separately.',userAgent:navigator.userAgent};
      }`);
      expect(setup.viewport).toEqual([800, 600]);
      expect(setup.pointCount).toBe(1000);
      const conditions = [];
      for (const mode of [
        'none',
        'fixed',
        'sunlight-current',
        'stars',
        'photo',
        'combined',
      ]) {
        const sample = await evaluate(`async()=>{
          const h=lightingHarness,map=h.map,mode='${mode}',start=h.frames.length;
          await perfIdle(()=>{
            map.setLighting(mode==='fixed'||mode==='combined'?{mode:'fixed',directionToLight:[-0.3,0.5,1],ambient:0.12,softness:0.2}:mode==='sunlight-current'?{mode:'sunlight',utcTimeMs:Date.now(),ambient:0.12,softness:0.2}:{mode:'none'});
            map.setStars({...map.getStars(),enabled:mode==='stars'||mode==='combined'});
            perfGrid.setState({visible:mode!=='photo'&&mode!=='combined'});perfPhoto.setState({visible:mode==='photo'||mode==='combined'});h.redraw();
          });
          const preparation=h.frames.slice(start);const frames=[];
          for(let i=0;i<25;i++){
            const draws=perfDraws;
            await perfIdle(()=>{if(mode==='sunlight-current')map.setSunlightTime(Date.now());h.redraw();});
            if(i>=5)frames.push({...h.frames.at(-1),totalDrawCalls:perfDraws-draws});
          }
          const settled=h.frames.length;for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);
          return{mode,preparation,frames,idleExtra:h.frames.length-settled,view:map.getView(),geometry:map.getRenderingInfo()};
        }`);
        expect(sample.idleExtra).toBe(0);
        expect(sample.frames).toHaveLength(20);
        for (const frame of sample.frames) {
          expect(frame.pointCount).toBe(1000);
          expect(frame.textureBytes).toBe(0);
          expect(frame.bufferBytes).toBe(0);
          expect(frame.computedQuads).toBe(0);
          expect(frame.geometry.selectionCalls).toBe(0);
          expect(frame.geometry.createdMeshes).toBe(0);
          expect(frame.operations.gm_stars_generate?.calls ?? 0).toBe(0);
        }
        conditions.push(sample);
      }
      const base = conditions[0].frames[0].totalDrawCalls;
      expect(conditions[1].frames[0].totalDrawCalls).toBe(base);
      expect(conditions[2].frames[0].totalDrawCalls).toBe(base);
      expect(conditions[3].frames[0].totalDrawCalls).toBe(base + 1);
      expect(conditions[5].frames[0].totalDrawCalls).toBe(
        conditions[4].frames[0].totalDrawCalls + 1
      );
      const resources = await evaluate(
        '()=>{lightingHarness.map.release();return lightingHarness.resources();}'
      );
      expect(resources.created).toBe(resources.freed);
      results.push({ wasm, setup, conditions, resources });
    }
    await writeFile(
      'artifacts/step8-performance.json',
      JSON.stringify(results, null, 2)
    );
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 180000);
