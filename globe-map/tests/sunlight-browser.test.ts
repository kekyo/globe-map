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

it('renders explicit UTC day/night changes and keeps world illumination, idle and GPU resources stable', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/lighting.html'),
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
      contextOptions: { viewport: { width: 800, height: 660 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'sunlight', version: '1.0.0' });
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
    await evaluate(`async()=>{
      if(!document.querySelector('#sunlight-utc'))throw new Error('Missing explicit UTC driver');
      const h=lightingHarness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},quality:{geometryErrorPixels:0.025},antialias:false});
      await h.solid([160,120,80]);
      await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      window.sunlightSamples=[];window.sunlightNotices=0;
      map.observeLighting().subscribe(()=>sunlightNotices++);
      map.on('render',()=>sunlightSamples.push({time:map.getLighting().utcTimeMs,pixels:h.sample([[400,300],[300,300],[500,300]])}));
      return true;
    }`);
    await call('browser_evaluate', {
      function: `()=>{document.querySelector('#sunlight-utc').value='2024-03-20T12:00:00Z';document.querySelector('#sunlight-apply').click();}`,
    });
    const data = await evaluate(`async()=>{
      const h=lightingHarness,map=h.map;
      const capture=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();const point=map.project({lng:13,lat:11});resolve(h.sample([[point.x,point.y]])[0]);});action();});
      const noon=await capture(()=>map.resize());
      const rotations=[];
      for(const view of [{lng:20,lat:20,bearing:90},{lng:-20,lat:0,bearing:180},{lng:0,lat:0,bearing:0}])rotations.push(await capture(()=>map.setView(view)));
      const midnight=await capture(()=>map.setSunlightTime(Date.parse('2024-03-20T00:00:00Z')));
      const work=h.frames.at(-1);
      const before=map.getLighting(),notices=sunlightNotices,frames=h.frames.length;
      map.setSunlightTime(before.utcTimeMs);
      for(const invalid of [NaN,Infinity,8640000000000001]){
        try{map.setSunlightTime(invalid);throw new Error('Accepted invalid UTC');}catch(error){if(!(error instanceof RangeError))throw error;}
      }
      for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);
      if(map.getLighting()!==before||sunlightNotices!==notices||h.frames.length!==frames)throw new Error('Unchanged UTC caused notifications or rendering');
      await capture(()=>map.setSunlightTime(Date.parse('2024-03-20T12:00:00Z')));
      const extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
      map.setSunlightTime(Date.parse('2024-03-20T00:00:00Z'));
      await new Promise(requestAnimationFrame);
      const restored=await capture(()=>extension.restoreContext());
      return{noon,rotations,midnight,restored,work,lighting:map.getLighting()};
    }`);
    for (const pixel of data.rotations)
      for (let c = 0; c < 3; c++)
        expect(Math.abs(pixel[c] - data.noon[c])).toBeLessThanOrEqual(2);
    expect(data.noon[0] - data.midnight[0]).toBeGreaterThan(80);
    expect(data.restored).toEqual(data.midnight);
    expect(data.work).toMatchObject({
      textureBytes: 0,
      bufferBytes: 0,
      computedQuads: 0,
      updatedPoints: 0,
    });
    expect(data.work.geometry.selectionCalls).toBe(0);
    expect(data.work.geometry.createdMeshes).toBe(0);
    expect(data.work.operations.gm_draw_frame_prepare.calls).toBe(1);
    expect(data.work.operations.gm_lighting_sunlight).toBeUndefined();
    expect(data.work.draw.framePrepares).toBe(1);
    await call('browser_start_video', {
      filename: 'artifacts/step8-sunlight.webm',
      size: { width: 800, height: 660 },
      fps: 25,
    });
    recording = true;
    await evaluate(`async()=>{
      const map=lightingHarness.map,start=Date.parse('2024-03-20T00:00:00Z');
      for(let hour=1;hour<=24;hour++)await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});map.setSunlightTime(start+hour*3600000);});
      return true;
    }`);
    await call('browser_stop_video', {});
    recording = false;
    const samples = await evaluate('()=>sunlightSamples');
    expect(samples.length).toBeGreaterThanOrEqual(24);
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step8-sunlight.webm',
        '-vf',
        'fps=12,crop=120:120:340:240,scale=30:30',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
    );
    const brightness = [];
    const size = 30 * 30 * 3;
    for (let start = 0; start < stdout.length; start += size) {
      let sum = 0;
      for (let i = 0; i < size; i++) sum += stdout[start + i];
      brightness.push(sum / size);
    }
    expect(brightness.length).toBeGreaterThan(10);
    expect(Math.max(...brightness) - Math.min(...brightness)).toBeGreaterThan(
      50
    );
    await writeFile(
      'artifacts/step8-sunlight.json',
      JSON.stringify({ data, samples, videoBrightness: brightness }, null, 2)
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
