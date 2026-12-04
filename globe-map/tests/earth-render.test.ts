// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

it('loads the distributed earth pyramid in Chromium and measures coverage, cache, transfers and release in video', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    publicDir: resolve('tests/fixtures/public'),
    ...fixtureDependencies('tests/lighting.html'),
    server: { host: '127.0.0.1', port: 0, cors: true },
  });
  await vite.listen();
  const origin = vite.resolvedUrls!.local[0];

  const server = await createConnection({
    capabilities: ['core', 'devtools'],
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
  const client = new Client({ name: 'earth-browser', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError, JSON.stringify(r)).not.toBe(true);
    return (
      (r.content as { type: string; text: string }[]).find(
        (x) => x.type === 'text'
      )?.text ?? ''
    );
  };
  const evaluate = async (body: string) => {
    try {
      return JSON.parse(
        (await call('browser_evaluate', { function: body }))
          .split('### Result\n')[1]
          .split('\n###')[0]
      );
    } catch (cause) {
      const state = await client.callTool({
        name: 'browser_evaluate',
        arguments: {
          function:
            '()=>({stage:window.earthStage,errors:window.earthProbe?.errors,state:window.earthSource?.getState()})',
        },
      });
      throw new Error(JSON.stringify(state), { cause });
    }
  };
  let recording = false;
  try {
    await call('browser_navigate', { url: origin + 'tests/lighting.html' });
    await call('browser_evaluate', {
      function: `()=>{
      const bounds=document.querySelector('#globe').getBoundingClientRect();
      if(bounds.right>document.documentElement.clientWidth||bounds.bottom>document.documentElement.clientHeight)throw new Error('The recording viewport clips the globe canvas');
    }`,
    });
    const initial = await evaluate(`async()=>{
      window.earthStage='initial';const h=lightingHarness,gl=h.canvas.getContext('webgl2',{alpha:false,antialias:false});
      const p=window.earthProbe={requests:[],decoded:0,closed:0,live:new Set(),textures:new Map(),uploads:0,peakGPU:0,peakCPU:0,errors:[],mode:'normal',held:[],aborted:0};
      p.objects={Buffer:new Set(),Texture:new Set(),VertexArray:new Set(),Program:new Set()};
      for(const kind of Object.keys(p.objects)){
        const make=gl['create'+kind].bind(gl),remove=gl['delete'+kind].bind(gl);
        gl['create'+kind]=(...args)=>{const object=make(...args);p.objects[kind].add(object);return object;};
        gl['delete'+kind]=object=>{p.objects[kind].delete(object);if(kind==='Texture')p.textures.delete(object);return remove(object);};
      }
      let bound;const bind=gl.bindTexture.bind(gl),upload=gl.texImage2D.bind(gl),mipmap=gl.generateMipmap.bind(gl);
      const bitmapIds=new WeakMap(),textureIds=new WeakMap(),bitmapUploads=new Map();let nextBitmapId=0,nextTextureId=0;
      gl.bindTexture=(target,texture)=>{if(target===gl.TEXTURE_2D)bound=texture;return bind(target,texture);};
      gl.texImage2D=(...args)=>{const image=args[5];if(image instanceof ImageBitmap){const bytes=image.width*image.height*4;p.uploads+=bytes;if(!bitmapIds.has(image))bitmapIds.set(image,++nextBitmapId);if(!textureIds.has(bound))textureIds.set(bound,++nextTextureId);const bitmapId=bitmapIds.get(image),textureId=textureIds.get(bound);bitmapUploads.set(bitmapId,(bitmapUploads.get(bitmapId)??0)+1);p.textures.set(bound,{bytes,mip:false,bitmapId,textureId});}return upload(...args);};
      gl.generateMipmap=target=>{if(p.textures.has(bound))p.textures.get(bound).mip=true;return mipmap(target);};
      p.imageOwnership=()=>[...p.textures.values()].map(({bitmapId,textureId})=>({bitmapId,textureId,uploads:bitmapUploads.get(bitmapId)}));
      const bitmap=window.createImageBitmap;window.createImageBitmap=async(...args)=>{const image=await bitmap(...args);if(image.width===256&&image.height===256){p.decoded++;p.live.add(image);p.peakCPU=Math.max(p.peakCPU,p.live.size);const close=image.close.bind(image);image.close=()=>{if(p.live.delete(image))p.closed++;close();};}return image;};
      const fetch=window.fetch;window.fetch=async(input,init)=>{
        const url=String(input);if(url.includes('/earth-day/')&&url.endsWith('.webp')){
          p.requests.push(url);const z=Number(url.split('/').at(-3));
          if(p.mode==='fail-detail'&&z>0)return new Response('',{status:404});
          if(p.mode==='hold')await new Promise((resolve,reject)=>{p.held.push(resolve);init?.signal?.addEventListener('abort',()=>{p.aborted++;reject(new DOMException('Aborted','AbortError'));},{once:true});});
        }
        return await fetch(input,init);
      };
      p.snapshot=()=>{let bytes=0;for(const texture of p.textures.values())bytes+=texture.mip?349524:texture.bytes;p.peakGPU=Math.max(p.peakGPU,bytes);return{requests:p.requests.length,decoded:p.decoded,live:p.live.size,cpuBytes:p.live.size*262144,gpuTextures:p.textures.size,gpuBytes:bytes,uploads:p.uploads,peakGPU:p.peakGPU,peakCPU:p.peakCPU};};
      const map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:50000000,bearing:0},antialias:false});map.on('error',error=>p.errors.push(error.message));
      const source=window.earthSource=map.data.addSource({id:'earth',type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:'${origin}earth-day/{z}/{x}/{y}.webp',tileSize:256,minZoom:0,maxZoom:4});
      const layer=map.addLayer({id:'earth',type:'raster',source});
      window.earthIdle=action=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});action();});
      await earthIdle(()=>map.resize());const snapshots=[p.snapshot()];
      for(const view of [{lng:0,lat:0,z:12000000},{lng:180,lat:0,z:12000000},{lng:0,lat:85,z:12000000},{lng:0,lat:-85,z:12000000},{lng:139.7,lat:35.7,z:1000000},{lng:139.7,lat:35.7,z:12000000}]){
        await earthIdle(()=>map.setView(view));snapshots.push(p.snapshot());
      }
      const beforeSharing=p.imageOwnership();
      const shared=map.addLayer({id:'shared',type:'raster',source,opacity:0.5});await earthIdle(()=>map.resize());const sharing=p.snapshot(),sharingTextures=p.imageOwnership();
      let refused=false;try{source.release();}catch{refused=true;}if(!refused)throw new Error('Referenced source was disposed');
      await earthIdle(()=>{layer.setState({visible:false});shared.setState({visible:false});});const hidden=p.snapshot();
      await earthIdle(()=>layer.setState({visible:true}));const shown=p.snapshot();
      window.earthStage='restore';const extension=gl.getExtension('WEBGL_lose_context');
      await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});const lost=p.snapshot();
      await new Promise(requestAnimationFrame);await earthIdle(()=>extension.restoreContext());const restored=p.snapshot();
      await earthIdle(()=>map.setView({ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}));
      window.earthMovement=[];window.earthOff=map.on('render',()=>earthMovement.push({view:map.getView(),pixels:h.sample([[380,280],[400,300],[420,320]]),resources:p.snapshot(),geometry:map.getRenderingInfo(),frame:h.frames.at(-1)}));
      return{snapshots,beforeSharing,sharing,sharingTextures,hidden,shown,lost,restored,paths:p.requests,errors:p.errors,maximumTexture:gl.getParameter(gl.MAX_TEXTURE_SIZE)};
    }`);
    expect(initial.errors).toEqual([]);
    expect(
      initial.paths.every((url: string) =>
        url.startsWith(origin + 'earth-day/')
      )
    ).toBe(true);
    expect(
      [
        ...new Set(
          initial.paths.map((url: string) => Number(url.split('/').at(-3)))
        ),
      ].sort()
    ).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(initial.paths).size).toBeGreaterThan(42);
    expect(new Set(initial.paths).size).toBeLessThan(682);
    expect(initial.sharing.live).toBeGreaterThan(42);
    expect(initial.sharing.live).toBeLessThanOrEqual(192);
    expect(initial.sharing.cpuBytes).toBe(initial.sharing.live * 262144);
    // A new display has its own LOD history and can need different ancestor
    // images. Existing images must keep one texture without another upload.
    expect(initial.beforeSharing.length).toBeGreaterThan(0);
    expect(
      new Set(
        initial.sharingTextures.map(
          (entry: { bitmapId: number }) => entry.bitmapId
        )
      ).size
    ).toBe(initial.sharingTextures.length);
    for (const before of initial.beforeSharing)
      expect(
        initial.sharingTextures.find(
          (entry: { bitmapId: number }) => entry.bitmapId === before.bitmapId
        )
      ).toEqual(before);
    expect(initial.hidden.live).toBe(initial.sharing.live);
    expect(initial.hidden.gpuTextures).toBe(0);
    expect(initial.shown.requests).toBe(initial.hidden.requests);
    expect(initial.shown.uploads).toBeGreaterThan(initial.hidden.uploads);
    expect(initial.lost.gpuTextures).toBe(0);
    expect(initial.lost.live).toBe(initial.shown.live);
    expect(initial.restored.requests).toBe(initial.lost.requests);
    expect(initial.restored.uploads).toBeGreaterThan(initial.lost.uploads);
    await call('browser_start_video', {
      filename: 'artifacts/step8-earth-browser.webm',
      size: { width: 800, height: 600 },
      fps: 25,
    });
    recording = true;
    await evaluate(
      `()=>{lightingHarness.beginCameraSequence(40);return true;}`
    );
    for (const target of [
      { lng: 180, lat: 0, z: 50000000 },
      { lng: 0, lat: 85, z: 12000000 },
      { lng: 139.7, lat: 35.7, z: 1000000 },
    ])
      await evaluate(`async()=>{
      earthStage='video';const h=lightingHarness;await earthIdle(()=>h.map.setView(Object.fromEntries(Object.entries(${JSON.stringify(target)}).map(([key,value])=>[key,{value,interpolation:{mode:'feedback',durationMs:1200,easing:{type:'ease',mode:'in-out',power:3}}}])),h.cameraTime()));return true;
    }`);
    await call('browser_stop_video', {});
    recording = false;
    await call('browser_take_screenshot', {
      filename: 'artifacts/step8-earth-browser.png',
    });
    const movement = await evaluate('()=>{earthOff();return earthMovement;}');
    expect(movement.length).toBeGreaterThanOrEqual(90);
    for (const sample of movement) {
      expect(sample.resources.gpuTextures).toBeGreaterThan(0);
      expect(sample.geometry.tileCount).toBeGreaterThan(0);
      for (const pixel of sample.pixels) expect(pixel[3]).toBe(255);
    }
    const lifecycle = await evaluate(`async()=>{
      earthStage='lifecycle';const h=lightingHarness,map=h.map,p=earthProbe;
      map.removeLayer('shared');map.removeLayer('earth');earthSource.release();
      const released=p.snapshot();
      const definition={type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:'${origin}earth-day/{z}/{x}/{y}.webp',tileSize:256,minZoom:0,maxZoom:4};
      await earthIdle(()=>map.setView({ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}));
      const small=map.data.addSource({...definition,id:'small',maxCachedTiles:2});map.addLayer({id:'small',type:'raster',source:small});await earthIdle(()=>map.resize());
      const budget={...p.snapshot(),state:small.getState()};map.removeLayer('small');small.release();
      p.mode='fail-detail';const failure=map.data.addSource({...definition,id:'failure'});map.addLayer({id:'failure',type:'raster',source:failure});await earthIdle(()=>map.resize());
      const fallback={...p.snapshot(),state:failure.getState()};
      p.mode='normal';await earthIdle(()=>failure.retry());const retry={...p.snapshot(),state:failure.getState()};
      map.removeLayer('failure');failure.release();
      p.mode='hold';const delayed=map.data.addSource({...definition,id:'delayed',maxConcurrentRequests:2});map.addLayer({id:'delayed',type:'raster',source:delayed});
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const held=p.held.length;map.removeLayer('delayed');delayed.release();for(const release of p.held)release();
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      map.release();const final=p.snapshot();return{released,budget,fallback,retry,held,aborted:p.aborted,final,objects:Object.fromEntries(Object.entries(p.objects).map(([key,set])=>[key,set.size])),errors:p.errors};
    }`);
    expect(lifecycle.released.live).toBe(0);
    expect(lifecycle.released.gpuTextures).toBe(0);
    expect(lifecycle.budget.state.dataCount).toBe(2);
    expect(lifecycle.budget.gpuTextures).toBe(2);
    expect(lifecycle.fallback.state.error.message).toContain('HTTP 404');
    expect(lifecycle.fallback.live).toBe(2);
    expect(lifecycle.fallback.gpuTextures).toBe(2);
    expect(lifecycle.retry.state.error).toBeUndefined();
    expect(lifecycle.retry.state.dataCount).toBeGreaterThan(2);
    expect(lifecycle.held).toBe(2);
    expect(lifecycle.aborted).toBe(2);
    expect(lifecycle.final.live).toBe(0);
    expect(lifecycle.final.gpuTextures).toBe(0);
    expect(Object.values(lifecycle.objects)).toEqual([0, 0, 0, 0]);
    const videoFile = 'artifacts/step8-earth-browser.webm';
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        videoFile,
        '-vf',
        'fps=12,crop=60:60:370:270,scale=20:20',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
    );
    const means = [],
      changes = [];
    const size = 20 * 20 * 3;
    for (let start = 0; start < stdout.length; start += size) {
      let sum = 0,
        delta = 0;
      for (let i = 0; i < size; i++) {
        sum += stdout[start + i];
        if (start)
          delta += Math.abs(stdout[start + i] - stdout[start - size + i]);
      }
      means.push(sum / size);
      if (start) changes.push(delta / size);
    }
    expect(means.length).toBeGreaterThan(20);
    expect(Math.min(...means)).toBeGreaterThan(20);
    expect(changes.filter((value) => value > 2).length).toBeGreaterThan(5);
    await writeFile(
      'artifacts/step8-earth-browser.json',
      JSON.stringify(
        {
          initial,
          movement,
          lifecycle,
          videoFile,
          videoMeans: means,
          videoChanges: changes,
        },
        null,
        2
      )
    );
  } finally {
    const cleanupErrors: unknown[] = [];
    // Attempt every release even when an earlier cleanup fails.
    for (const release of [
      async () => {
        if (recording)
          await client.callTool({
            name: 'browser_stop_video',
            arguments: {},
          });
      },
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
