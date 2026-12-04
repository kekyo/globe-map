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

it('renders pitched ground, imagery and all icon modes together and keeps Earth visible throughout a recorded altitude arc', async () => {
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
      contextOptions: { viewport: { width: 800, height: 600 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'pitch-render', version: '1.0.0' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text: string }[]).find((item) => item.text)?.text ??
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
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    const observations = [];
    for (const variant of ['scalar', 'simd']) {
      const result = await evaluate(`async()=>{
        const h=lightingHarness;
        const map=await h.mount({wasm:'${variant}',view:{lng:0,lat:0,z:12000000,bearing:37,pitch:90},antialias:false,stars:{enabled:true,count:1000,seed:7,brightness:1,maxDiameter:3}});
        const render=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300]])[0]);});action();});
        const background=await render(()=>map.resize());
        await h.solid([160,120,80]);
        await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
        const image=await map.data.addIcon({id:'red',image:new ImageData(new Uint8ClampedArray([255,0,0,255]),1,1)});
        const points=map.data.addSource({id:'pin',type:'points'});
        const icons=map.addLayer({id:'pin',type:'icons',source:points,style:{image,width:32,height:32,anchor:[0.5,0.5]}});
        const samples=[];
        for(const z of [100,1000000,12000000,50000000]) {
          await render(()=>map.setView({lng:0,lat:0,z,bearing:37,pitch:90}));
          const ground=await render(()=>map.resize());
          // Read the sampled pixel's center. A surface icon is subpixel-thin
          // when the view is almost tangent at 100 m.
          const picked=map.unproject({x:400.5,y:300.5});
          if(!picked)throw new Error('Center ray missed Earth');
          points.add([{id:'anchor',...picked,z:0}]);
          const modes=[];
          for(const mode of ['billboard','billboard-perspective','surface']) {
            const pixel=await render(()=>icons.setStyle({mode}));
            modes.push({mode,pixel});
          }
          const hidden=await render(()=>points.update({id:'anchor',lng:picked.lng+180,lat:-picked.lat}));
          points.remove(['anchor']);
          samples.push({z,view:map.getView(),picked,ground,modes,hidden,geometryLimited:map.getRenderingInfo().geometryLimited});
        }
        return{variant:'${variant}',background,samples};
      }`);
      observations.push(result);
      await writeFile(
        'artifacts/step11-pitch-static.json',
        JSON.stringify(observations, null, 2)
      );
      expect(result.background[2]).toBeGreaterThan(25);
      for (const sample of result.samples) {
        expect(sample.ground).toEqual([160, 120, 80, 255]);
        for (const mode of sample.modes)
          expect(
            mode.pixel,
            JSON.stringify({ z: sample.z, mode: mode.mode })
          ).toEqual([255, 0, 0, 255]);
        expect(sample.hidden).toEqual(sample.ground);
      }
    }
    await call('browser_start_video', {
      filename: 'artifacts/step11-pitch.webm',
      size: { width: 800, height: 600 },
      fps: 25,
    });
    recording = true;
    const frames = await evaluate(`async()=>{
      const h=lightingHarness,map=h.map;
      map.setView({lng:0,lat:0,z:{value:1000000,interpolation:null},pitch:{value:40,interpolation:null}});
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const frames=[];
      await new Promise(resolve=>{
        const off=map.on('render',()=>{
          const view=map.getView(),center=map.unproject({x:400,y:300});
          frames.push({time:performance.now(),...view,center,pixel:h.sample([[400,300]])[0]});
          if(!map.getViewInterpolationState().z.interpolation){off();resolve();}
        });
        map.setView({z:{value:1000000,interpolation:{mode:'feedback',durationMs:1600,path:{type:'arc',height:49000000},easing:{type:'ease',power:3,mode:'in-out'}}}});
      });
      return frames;
    }`);
    await call('browser_stop_video', {});
    recording = false;
    expect(frames.length).toBeGreaterThan(12);
    expect(Math.max(...frames.map((f: { z: number }) => f.z))).toBeGreaterThan(
      45_000_000
    );
    for (const frame of frames) {
      expect(frame.center).not.toBeNull();
      expect(frame.pixel).toEqual([160, 120, 80, 255]);
      expect(frame.pitch).toBeLessThanOrEqual(
        (Math.asin(6378137 / (6378137 + frame.z)) * 180) / Math.PI - 0.1 + 1e-10
      );
      expect(frame.lng).toBe(0);
      expect(frame.lat).toBe(0);
    }
    for (let i = 1; i < frames.length; i++) {
      // The cubic easing bounds dz/dt by 3*4H/duration. Sparse slow frames
      // remain valid; a discontinuous jump beyond that bound does not.
      expect(Math.abs(frames[i].z - frames[i - 1].z)).toBeLessThanOrEqual(
        ((3 * 4 * 49_000_000) / 1600) *
          (frames[i].time - frames[i - 1].time + 20)
      );
    }
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step11-pitch.webm',
        '-vf',
        'fps=12,scale=80:60',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
    );
    const differences = [];
    for (let at = 80 * 60 * 3; at < stdout.length; at += 80 * 60 * 3) {
      let difference = 0;
      for (let i = 0; i < 80 * 60 * 3; i++)
        difference += Math.abs(stdout[at + i] - stdout[at + i - 80 * 60 * 3]);
      differences.push(difference / (80 * 60 * 3));
    }
    expect(differences.filter((d) => d > 0.2).length).toBeGreaterThan(4);
    await writeFile(
      'artifacts/step11-pitch.json',
      JSON.stringify({ observations, frames, differences }, null, 2)
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step11-pitch.png',
    });
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
