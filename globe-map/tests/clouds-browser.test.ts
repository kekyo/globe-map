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

it('composites bundled transparent clouds over earth imagery in Chromium and restores cached local tiles', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    publicDir: resolve('tests/fixtures/public'),
    ...fixtureDependencies('tests/lighting.html'),
    server: { watch: null, host: '127.0.0.1', port: 0, cors: true },
  });
  await vite.listen();
  const origin = vite.resolvedUrls!.local[0];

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
  const client = new Client({ name: 'clouds-render', version: '1.0.0' });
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
    await call('browser_navigate', { url: origin + 'tests/lighting.html' });
    await evaluate(`()=>{
      const gl=lightingHarness.canvas.getContext('webgl2',{alpha:false,antialias:false});window.cloudObjects={Buffer:new Set(),Texture:new Set(),VertexArray:new Set(),Program:new Set()};
      for(const kind of Object.keys(cloudObjects)){const make=gl['create'+kind].bind(gl),remove=gl['delete'+kind].bind(gl);gl['create'+kind]=(...args)=>{const item=make(...args);cloudObjects[kind].add(item);return item;};gl['delete'+kind]=item=>{cloudObjects[kind].delete(item);return remove(item);};}
      window.cloudBitmaps=new Set();const bitmap=window.createImageBitmap;window.createImageBitmap=async(...args)=>{const image=await bitmap(...args);cloudBitmaps.add(image);const close=image.close.bind(image);image.close=()=>{cloudBitmaps.delete(image);close();};return image;};
      window.cloudRequests=[];const fetch=window.fetch;window.fetch=async(input,init)=>{const url=String(input);if(url.includes('/earth-clouds/'))cloudRequests.push(url);return await fetch(input,init);};return true;
    }`);
    for (const wasm of ['scalar', 'simd']) {
      const result = await evaluate(`async()=>{
        cloudRequests.length=0;const h=lightingHarness,map=await h.mount({wasm:'${wasm}',view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},antialias:false,stars:{enabled:false},lighting:{mode:'none'}});
        const idle=action=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});action();});
        const errors=[];map.on('error',error=>errors.push(error.message));
        const samples=[];for(let y=160;y<=440;y+=8)for(let x=260;x<=540;x+=8)samples.push([x,y]);
        const capture=async action=>{let pixels;const off=map.on('render',()=>{pixels=h.sample(samples);});await idle(action);off();return pixels;};
        const definition={type:'raster-xyz',tilingScheme:'equirectangular',tileSize:256,minZoom:0,maxZoom:4};
        const ground=map.data.addSource({...definition,id:'earth',urlTemplate:'${origin}earth-day/{z}/{x}/{y}.webp'});map.addLayer({id:'earth',type:'raster',source:ground});
        const source=map.data.addSource({...definition,id:'clouds',urlTemplate:'${origin}earth-clouds/{z}/{x}/{y}.webp'}),layer=map.addLayer({id:'clouds',type:'raster',source,visible:false});
        const earth=await capture(()=>map.resize());
        const full=await capture(()=>layer.setState({visible:true}));
        const half=await capture(()=>layer.setState({opacity:0.5}));
        const hidden=await capture(()=>layer.setState({visible:false}));
        let clearer=0,covered=0,darkened=0,opacityError=0,hiddenError=0;
        for(let p=0;p<samples.length;p++){
          const difference=Math.max(...earth[p].slice(0,3).map((c,i)=>full[p][i]-c));
          if(difference<3)clearer++;if(difference>20)covered++;
          for(let c=0;c<3;c++){if(full[p][c]<earth[p][c]-2)darkened++;opacityError=Math.max(opacityError,Math.abs(half[p][c]-(earth[p][c]+full[p][c])/2));hiddenError=Math.max(hiddenError,Math.abs(hidden[p][c]-earth[p][c]));}
        }
        await idle(()=>layer.setState({visible:true,opacity:1}));
        for(const view of [{lng:0,lat:0,z:50000000},{lng:180,lat:0,z:12000000},{lng:0,lat:85,z:12000000},{lng:0,lat:-85,z:12000000},{lng:139.7,lat:35.7,z:1000000},{lng:139.7,lat:35.7,z:12000000}])await idle(()=>map.setView(view));
        const before=await capture(()=>h.redraw()),requests=cloudRequests.length;
        const extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});await new Promise(requestAnimationFrame);
        const restored=await capture(()=>extension.restoreContext());
        let restoreError=0;for(let p=0;p<samples.length;p++)for(let c=0;c<4;c++)restoreError=Math.max(restoreError,Math.abs(before[p][c]-restored[p][c]));
        const paths=[...new Set(cloudRequests)];return{wasm:'${wasm}',clearer,covered,darkened,opacityError,hiddenError,restoreError,requestsAfterRestore:cloudRequests.length,requests,paths,errors,state:source.getState()};
      }`);
      expect(result.errors).toEqual([]);
      expect(result.state.error).toBeUndefined();
      expect(result.state.dataCount).toBeGreaterThan(42);
      expect(result.state.dataCount).toBeLessThanOrEqual(192);
      expect(result.clearer).toBeGreaterThan(20);
      expect(result.covered).toBeGreaterThan(100);
      expect(result.darkened).toBe(0);
      expect(result.opacityError).toBeLessThanOrEqual(2);
      expect(result.hiddenError).toBe(0);
      expect(result.restoreError).toBe(0);
      expect(
        [
          ...new Set(
            result.paths.map((url: string) => Number(url.split('/').at(-3)))
          ),
        ].sort()
      ).toEqual([0, 1, 2, 3, 4]);
      expect(result.paths.length).toBeGreaterThan(42);
      expect(result.paths.length).toBeLessThan(682);
      expect(
        result.paths.every((url: string) =>
          url.startsWith(origin + 'earth-clouds/')
        )
      ).toBe(true);
      expect(result.requestsAfterRestore).toBe(result.requests);
      await call('browser_take_screenshot', {
        filename: `artifacts/step8-clouds-browser-${wasm}.png`,
      });
      const released = await evaluate(
        `()=>{lightingHarness.map.release();return{gpu:Object.values(cloudObjects).map(set=>set.size),bitmaps:cloudBitmaps.size};}`
      );
      expect(released).toEqual({ gpu: [0, 0, 0, 0], bitmaps: 0 });
      results.push({ ...result, released });
    }
    await writeFile(
      'artifacts/step8-clouds-browser.json',
      JSON.stringify(results, null, 2)
    );
  } finally {
    const cleanupErrors: unknown[] = [];
    // Attempt every release even when an earlier cleanup fails.
    for (const release of [
      async () => {
        await client.callTool({ name: 'browser_close', arguments: {} });
      },
      async () => {
        await client.close();
      },
      async () => {
        await server.close();
      },
      async () => {
        await vite.close();
      },
    ]) {
      try {
        await release();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length)
      throw new AggregateError(cleanupErrors, 'Fixture cleanup failed.');
  }
}, 600_000);
