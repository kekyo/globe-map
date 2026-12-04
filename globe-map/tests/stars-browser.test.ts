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

it('keeps deterministic stars behind the opaque globe, rotates them continuously and releases GPU resources', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/lighting.html', 'tests/terrain-gpu-probe.ts'),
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
      contextOptions: { viewport: { width: 800, height: 600 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'stars-render', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  const evaluate = async (body: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: body }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  let recording = false;
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    const baseline = await evaluate(`async()=>{
      const h=lightingHarness,gl=h.canvas.getContext('webgl2',{alpha:false,antialias:false});
      const {createTerrainGPUProbe}=await import('/tests/terrain-gpu-probe.ts');
      const gpu=window.starGPU=createTerrainGPUProbe(gl),upload=gl.bufferData,draw=gl.drawArraysInstanced,pending=new Map();let starBytes=0,starDraws=0;
      gl.bufferData=(target,data,...args)=>{if(target===gl.ARRAY_BUFFER&&ArrayBuffer.isView(data)){const buffer=gl.getParameter(gl.ARRAY_BUFFER_BINDING);pending.set(buffer,(pending.get(buffer)??0)+data.byteLength);}return upload.call(gl,target,data,...args);};
      gl.drawArraysInstanced=(...args)=>{
        // This scene's instanced strips are stars. Follow the bound attribute
        // buffer rather than including the separate ground mesh transfers.
        if(args[0]===gl.TRIANGLE_STRIP&&args[2]===4){const buffer=gl.getVertexAttrib(0,gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING);starBytes+=pending.get(buffer)??0;pending.delete(buffer);starDraws++;}
        return draw.apply(gl,args);
      };
      window.starWork=()=>({bufferBytes:starBytes,drawCalls:starDraws});
      window.resetStarWork=()=>{pending.clear();starBytes=starDraws=0;};
      window.restoreStarProbe=()=>{gl.bufferData=upload;gl.drawArraysInstanced=draw;gpu.restore();};
      const map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:50000000,bearing:0},antialias:false,lighting:{mode:'fixed',directionToLight:[0,0,-1],ambient:0,softness:0}});
      window.starRead=()=>{
        const gl=h.canvas.getContext('webgl2'),w=h.canvas.width,height=h.canvas.height,bytes=new Uint8Array(w*height*4);
        gl.readPixels(0,0,w,height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        const pixels=[],inside=[];let hash=2166136261;
        for(let y=0;y<height;y++)for(let x=0;x<w;x++){
          const r=bytes[(y*w+x)*4],cx=(x+0.5)*800/w,cy=600-(y+0.5)*600/height;
          if(r>40&&Math.hypot(cx-400,cy-300)>110)pixels.push([cx,cy,r]);
          if(Math.hypot(cx-400,cy-300)<70)inside.push(r);
          hash=Math.imul(hash^r,16777619);
        }
        return{pixels,insideMax:Math.max(...inside),hash:hash>>>0};
      };
      window.starCapture=action=>new Promise(resolve=>{resetStarWork();const off=map.on('render',()=>{off();resolve({...starRead(),starWork:starWork()});});action();});
      await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const initial=await starCapture(()=>map.resize()),settings=map.getStars(),observer=map.observeStars();
      let notices=0;observer.subscribe(()=>notices++);
      const off=await starCapture(()=>map.setStars({...settings,enabled:false}));
      const on=await starCapture(()=>map.setStars(settings));const onWork=h.frames.at(-1);
      const dim=await starCapture(()=>map.setStars({...settings,brightness:0.5}));const dimWork=h.frames.at(-1);
      const large=await starCapture(()=>map.setStars({...settings,maxDiameter:7}));const largeWork=h.frames.at(-1);
      const fewer=await starCapture(()=>map.setStars({...settings,count:500}));const fewerWork=h.frames.at(-1);
      const empty=await starCapture(()=>map.setStars({...settings,count:0}));
      const scaled=await starCapture(()=>{map.setStars(settings);map.setQuality({renderScale:2});});
      const original=await starCapture(()=>map.setQuality({renderScale:1}));
      const noLight=await starCapture(()=>map.setLighting({mode:'none'}));
      await starCapture(()=>map.setLighting({mode:'fixed',directionToLight:[0,0,-1],ambient:0,softness:0}));
      const frames=h.frames.length,before=notices;
      map.setStars(settings);
      for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);
      if(h.frames.length!==frames||notices!==before)throw new Error('Static stars kept drawing or notifying');
      const beforeGPU=gpu.snapshot().live,extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
      const lostResources=h.resources(),lostGPU=gpu.snapshot().live;
      await new Promise(requestAnimationFrame);const restored=await starCapture(()=>extension.restoreContext());const restoreWork=h.frames.at(-1);
      window.starTracked=initial.pixels.filter(p=>Math.hypot(p[0]-400,p[1]-300)>130&&Math.hypot(p[0]-400,p[1]-300)<260&&p[2]>100);
      window.starMovement=[];
      return{initial,off,on,dim,large,largeWork,fewer,fewerWork,empty,scaled,original,noLight,restored,onWork,dimWork,restoreWork,lostResources,beforeGPU,lostGPU,restoredGPU:gpu.snapshot().live,resources:h.resources(),tracked:starTracked.length};
    }`);
    expect(baseline.initial.pixels.length).toBeGreaterThan(20);
    expect(baseline.initial.insideMax).toBe(0);
    expect(baseline.off.pixels).toEqual([]);
    expect(baseline.on.hash).toBe(baseline.initial.hash);
    expect(baseline.original.hash).toBe(baseline.initial.hash);
    expect(baseline.restored.hash).toBe(baseline.initial.hash);
    expect(baseline.noLight.pixels).toEqual(baseline.initial.pixels);
    expect(
      baseline.dim.pixels.reduce((sum: number, p: number[]) => sum + p[2], 0)
    ).toBeLessThan(
      baseline.initial.pixels.reduce(
        (sum: number, p: number[]) => sum + p[2],
        0
      )
    );
    expect(
      baseline.scaled.pixels.length / baseline.initial.pixels.length
    ).toBeGreaterThan(2.5);
    expect(
      baseline.scaled.pixels.length / baseline.initial.pixels.length
    ).toBeLessThan(5.5);
    expect(baseline.large.pixels.length).toBeGreaterThan(
      baseline.initial.pixels.length * 2
    );
    expect(baseline.large.insideMax).toBe(0);
    expect(baseline.fewer.pixels.length).toBeGreaterThan(0);
    expect(baseline.fewer.pixels.length).toBeLessThan(
      baseline.initial.pixels.length
    );
    expect(baseline.fewer.starWork).toEqual({
      bufferBytes: 10000,
      drawCalls: 1,
    });
    expect(baseline.empty.pixels).toEqual([]);
    for (const work of [
      baseline.onWork,
      baseline.dimWork,
      baseline.largeWork,
    ]) {
      expect(work.bufferBytes).toBe(0);
      expect(work.operations.gm_stars_generate).toBeUndefined();
    }
    expect(baseline.restored.starWork).toEqual({
      bufferBytes: 20000,
      drawCalls: 1,
    });
    expect(baseline.restoreWork.operations.gm_stars_generate).toBeUndefined();
    expect(baseline.restoredGPU).toEqual(baseline.beforeGPU);
    for (const value of Object.values(baseline.lostGPU) as {
      count: number;
      bytes: number;
    }[])
      expect(value).toMatchObject({ count: 0, bytes: 0 });
    // The existing meter counts the star program/VAO/buffer; the independent
    // GPU probe above also covers shared ground and scene-target allocations.
    expect(baseline.lostResources).toEqual({ created: 3, freed: 3 });
    expect(baseline.resources).toEqual({ created: 6, freed: 3 });
    expect(baseline.tracked).toBeGreaterThan(3);
    await call('browser_start_video', {
      filename: 'artifacts/step8-stars.webm',
      size: { width: 800, height: 600 },
      fps: 25,
    });
    recording = true;
    const movement = await evaluate(`async()=>{
      const h=lightingHarness,map=h.map;
      const off=map.on('render',()=>{
        const sample=starRead(),angle=map.getView().bearing*Math.PI/180;
        const distances=starTracked.map(([x,y])=>{
          const dx=x-400,dy=300-y,px=400+dx*Math.cos(angle)-dy*Math.sin(angle),py=300-dx*Math.sin(angle)-dy*Math.cos(angle);
          return Math.min(...sample.pixels.map(p=>Math.hypot(p[0]-px,p[1]-py)));
        });
        starMovement.push({bearing:map.getView().bearing,count:sample.pixels.length,insideMax:sample.insideMax,maxDistance:Math.max(...distances),work:h.frames.at(-1),starWork:starWork()});resetStarWork();
      });
      resetStarWork();
      h.beginCameraSequence(40);
      await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});map.setView({bearing:{value:30,interpolation:{mode:'feedback',durationMs:1200,easing:{type:'ease',mode:'in-out',power:3}}}},h.cameraTime());});
      off();return starMovement;
    }`);
    await call('browser_stop_video', {});
    recording = false;
    expect(movement.length).toBeGreaterThanOrEqual(30);
    for (const sample of movement) {
      expect(sample.count).toBeGreaterThan(20);
      expect(sample.insideMax).toBe(0);
      expect(sample.maxDistance).toBeLessThan(2);
      expect(sample.starWork).toEqual({ bufferBytes: 0, drawCalls: 1 });
      expect(sample.work.operations.gm_stars_generate).toBeUndefined();
    }
    await call('browser_take_screenshot', {
      filename: 'artifacts/step8-stars.png',
    });
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step8-stars.webm',
        '-vf',
        'fps=12',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 192 * 1024 * 1024 }
    );
    const counts = [],
      differences = [];
    const size = 800 * 600 * 3;
    for (let start = 0; start < stdout.length; start += size) {
      let count = 0,
        changed = 0;
      for (let y = 0; y < 600; y++)
        for (let x = 0; x < 800; x++)
          if (Math.hypot(x - 400, y - 300) > 110) {
            const i = (y * 800 + x) * 3;
            if (stdout[start + i] > 40) count++;
            if (
              start &&
              Math.abs(stdout[start + i] - stdout[start - size + i]) > 10
            )
              changed++;
          }
      counts.push(count);
      if (start) differences.push(changed);
    }
    expect(counts.length).toBeGreaterThan(10);
    expect(Math.min(...counts)).toBeGreaterThan(20);
    expect(differences.filter((count) => count > 5).length).toBeGreaterThan(5);
    const released = await evaluate(
      '()=>{lightingHarness.map.release();const result={...lightingHarness.resources(),gpu:starGPU.snapshot().live};restoreStarProbe();return result;}'
    );
    expect(released.created).toBe(released.freed);
    for (const value of Object.values(released.gpu) as {
      count: number;
      bytes: number;
    }[])
      expect(value).toMatchObject({ count: 0, bytes: 0 });
    await writeFile(
      'artifacts/step8-stars.json',
      JSON.stringify(
        {
          baseline,
          movement,
          videoStarPixels: counts,
          videoChangedPixels: differences,
          released,
        },
        null,
        2
      )
    );
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
