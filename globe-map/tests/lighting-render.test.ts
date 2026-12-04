// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { decodeVideoFrames } from './interpolation-ui-video.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

it('lights supplied normals on the GPU, preserves fixed screen shading in video and redraws without geometry or image work', async () => {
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
  const client = new Client({ name: 'lighting-render', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // A single evaluation waits for a full sequence of software-rendered frames.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 300_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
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
    } catch (error) {
      const diagnostic = await client.callTool({
        name: 'browser_evaluate',
        arguments: {
          function: `()=>({step:window.lightingStep,errors:window.lightingErrors,sources:window.lightingHarness?.map?.data.getSources().map(source=>source.getState()),frames:window.lightingHarness?.frames.length})`,
        },
      });
      throw new Error(`${String(error)}\n${JSON.stringify(diagnostic)}`, {
        cause: error,
      });
    }
  };
  const srgb = (value: number) =>
    value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  const linear = (value: number) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  let recording = false;
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    const formula = await evaluate('() => lightingHarness.formulaSamples()');
    for (const sample of formula) {
      const w = sample.softness / 4,
        mu = sample.mu;
      const diffuse =
        w === 0
          ? Math.max(mu, 0)
          : mu <= -w
            ? 0
            : mu >= w
              ? mu
              : (mu + w) ** 2 / (4 * w);
      const factor = sample.ambient + (1 - sample.ambient) * diffuse;
      for (const [i, value] of [0.02, 0.4, 0.8].entries())
        expect(
          Math.abs(
            sample.pixel[i] -
              255 * (sample.enabled ? srgb(linear(value) * factor) : value)
          ),
          JSON.stringify(sample)
        ).toBeLessThanOrEqual(1);
      expect(Math.abs(sample.pixel[3] - 255 * 0.37)).toBeLessThanOrEqual(1);
    }
    const background = await evaluate(`async()=>{
      const h=lightingHarness,map=await h.mount({view:{ pitch: 0, lng:17,lat:23,z:12000000,bearing:0}});
      const sample=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[300,300],[500,300]]));});action();});
      const plain=await sample(()=>map.resize());
      const dark=await sample(()=>map.setLighting({mode:'fixed',directionToLight:[0,0,-1],ambient:0.25,softness:0}));
      return{plain,dark};
    }`);
    for (let p = 0; p < 3; p++)
      for (let c = 0; c < 3; c++)
        expect(
          Math.abs(
            background.dark[p][c] -
              255 * srgb(linear(background.plain[p][c] / 255) * 0.25)
          )
        ).toBeLessThanOrEqual(1.5);
    const normals = [];
    for (const variant of ['scalar', 'simd']) {
      const samples = await evaluate(
        `()=>lightingHarness.normalSurface('${variant}')`
      );
      normals.push({ variant, samples });
      for (const sample of samples) {
        const factor = !sample.normal || sample.normal[0] === 1 ? 1 : 0.12;
        for (const [i, value] of [160, 120, 80].entries())
          expect(
            Math.abs(
              sample.pixel[i] -
                255 * srgb(linear(value / 255) * factor) * sample.opacity
            ),
            JSON.stringify(sample)
          ).toBeLessThanOrEqual(1.5);
        expect(
          Math.abs(sample.pixel[3] - 255 * sample.opacity)
        ).toBeLessThanOrEqual(1);
      }
    }
    const maps = [];
    for (const variant of ['scalar', 'simd']) {
      const data = await evaluate(`async()=>{
        window.lightingStep='mount';window.lightingErrors=[];window.addEventListener('error',event=>lightingErrors.push(event.message));
        const h=lightingHarness,map=await h.mount({wasm:'${variant}',view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},antialias:false,quality:{geometryErrorPixels:0.025}});
        map.on('error',error=>lightingErrors.push(error.message));
        lightingStep='sources';
        const surface=await h.solid([160,120,80]);map.addLayer({id:'shared',type:'raster',source:surface.source,opacity:0.3});
        const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray([255,255,255,255]),1,1)});
        const points=map.data.addSource({id:'points',type:'points'});points.add([{id:1,lng:15,lat:15,z:0}]);
        map.addLayer({id:'icons',type:'icons',source:points,style:{image,width:12,height:12,anchor:[0.5,0.5],color:[1,0.2,0.1,1]}});
        lightingStep='initial idle';await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
        await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
        const positions=[[400,300],[250,300],[550,300],[400,200],[400,400]];
        const seams=[];
        for(let d=-2;d<=2;d++)for(let p=200;p<=600;p+=20){seams.push([p,300+d],[400+d,p-100]);}
        const icon=map.project({lng:15,lat:15});
        const capture=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([...positions,[icon.x,icon.y]]));});action();});
        lightingStep='plain';const plain=await capture(()=>map.resize());
        const fixedSetting={mode:'fixed',directionToLight:[-0.3,0.5,1],ambient:0.12,softness:0.2};
        lightingStep='fixed';const fixed=await capture(()=>map.setLighting(fixedSetting));const work=h.frames.at(-1);
        const seamPixels=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample(seams));});map.resize();});
        const seamNormals=seams.map(([x,y])=>{
          const point=map.unproject({x:x+0.5,y:y+0.5}),lat=point.lat*Math.PI/180,lng=point.lng*Math.PI/180;
          return[Math.cos(lat)*Math.cos(lng),Math.cos(lat)*Math.sin(lng),Math.sin(lat)];
        });
        const rotated=[];
        for(const view of [{lng:120,lat:20,bearing:90},{lng:-74,lat:-30,bearing:210},{lng:540,lat:0,bearing:0}]){lightingStep='rotate '+JSON.stringify(view);rotated.push(await capture(()=>map.setView(view)));}
        lightingStep='plain again';const plainAgain=await capture(()=>map.setLighting({mode:'none'}));
        await capture(()=>map.setView({lng:0,lat:0,bearing:0}));
        const extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
        lightingStep='loss';await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
        map.setLighting({mode:'fixed',directionToLight:[0,0,-1],ambient:0.25,softness:1});
        const retained=map.getLighting();
        // The loss event must finish before WEBGL_lose_context permits restoration.
        await new Promise(requestAnimationFrame);
        lightingStep='restore';const restored=await capture(()=>extension.restoreContext());
        const restoredSetting=map.getLighting();
        lightingStep='reset light';await capture(()=>map.setLighting(fixedSetting));
        await capture(()=>map.getLayer('icons').setState({visible:false}));
        window.fixedSamples=[];window.fixedViews=[];
        window.fixedOff=map.on('render',()=>{fixedSamples.push(h.sample(positions));fixedViews.push(map.getView());});
        return{variant:'${variant}',plain,fixed,rotated,plainAgain,work,retained,restored,restoredSetting,seamPixels,seamNormals};
      }`);
      for (const color of [
        ...data.plain.slice(0, 5),
        ...data.plainAgain.slice(0, 5),
      ])
        expect(color).toEqual([160, 120, 80, 255]);
      expect(data.fixed[5]).toEqual(data.plain[5]);
      for (const pixels of data.rotated)
        for (let i = 0; i < 5; i++)
          for (let channel = 0; channel < 3; channel++)
            expect(
              Math.abs(pixels[i][channel] - data.fixed[i][channel])
            ).toBeLessThanOrEqual(2);
      expect(data.work).toMatchObject({
        textureBytes: 0,
        bufferBytes: 0,
        computedQuads: 0,
        updatedPoints: 0,
      });
      expect(data.work.geometry.selectionCalls).toBe(0);
      expect(data.work.geometry.createdMeshes).toBe(0);
      expect(data.work.operations.gm_draw_frame_prepare.calls).toBe(1);
      expect(data.work.operations.gm_lighting_fixed).toBeUndefined();
      expect(data.work.operations.gm_camera_local).toBeUndefined();
      expect(data.work.draw.framePrepares).toBe(1);
      expect(data.restoredSetting).toEqual(data.retained);
      for (const pixel of data.restored.slice(0, 5))
        for (const [i, value] of [160, 120, 80].entries())
          expect(
            Math.abs(pixel[i] - 255 * srgb(linear(value / 255) * 0.25))
          ).toBeLessThanOrEqual(1.5);
      expect(data.restored[5]).toEqual(data.plain[5]);
      maps.push(data);
      for (let p = 0; p < data.seamPixels.length; p++) {
        const normal = data.seamNormals[p],
          mu =
            (normal[0] - 0.3 * normal[1] + 0.5 * normal[2]) /
            Math.hypot(1, 0.3, 0.5);
        const diffuse =
          mu <= -0.05 ? 0 : mu >= 0.05 ? mu : (mu + 0.05) ** 2 / 0.2;
        for (const [c, value] of [160, 120, 80].entries())
          expect(
            Math.abs(
              data.seamPixels[p][c] -
                255 * srgb(linear(value / 255) * (0.12 + 0.88 * diffuse))
            )
          ).toBeLessThanOrEqual(2);
      }
    }
    await call('browser_start_video', {
      filename: 'artifacts/step8-fixed-light.webm',
      size: { width: 800, height: 600 },
      fps: 25,
    });
    recording = true;
    const targets = [
      { lng: 120, lat: 20, bearing: 90 },
      { lng: -74, lat: -30, bearing: 210 },
      { lng: 0, lat: 0, bearing: 0 },
    ];
    for (const [index, target] of targets.entries()) {
      await evaluate(`async()=>{
        const map=lightingHarness.map,target=${JSON.stringify(target)};
        lightingStep='camera target ${index + 1} start '+JSON.stringify(target);
        if(${index}===0)lightingHarness.beginCameraSequence(40);
        const setting={mode:'feedback',durationMs:1200,easing:{type:'ease',mode:'in-out',power:3}};
        await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});map.setView(Object.fromEntries(Object.entries(target).map(([key,value])=>[key,{value,interpolation:setting}])),lightingHarness.cameraTime());});
        lightingStep='camera target ${index + 1} idle';
        if(${index}===${targets.length - 1})fixedOff();return true;
      }`);
    }
    await call('browser_stop_video', {});
    recording = false;
    const movement = await evaluate(
      '()=>({pixels:fixedSamples,views:fixedViews})'
    );
    await writeFile(
      'artifacts/step18-lighting-movement.json',
      JSON.stringify({ maps, movement }, null, 2)
    );
    expect(movement.views.length).toBeGreaterThanOrEqual(90);
    expect(
      movement.views.some(
        (view: { lng: number }) => view.lng > 20 && view.lng < 100
      )
    ).toBe(true);
    for (const [frame, pixels] of movement.pixels.entries())
      for (let i = 0; i < 5; i++)
        for (let c = 0; c < 3; c++)
          expect(
            Math.abs(pixels[i][c] - maps[1].fixed[i][c]),
            JSON.stringify({
              frame,
              view: movement.views[frame],
              pixel: i,
              actual: pixels[i],
              expected: maps[1].fixed[i],
            })
          ).toBeLessThanOrEqual(3);
    await call('browser_take_screenshot', {
      filename: 'artifacts/step8-fixed-light.png',
    });
    const differences: number[] = [];
    let firstFrame: Buffer | undefined;
    await decodeVideoFrames(
      'artifacts/step8-fixed-light.webm',
      'fps=12,crop=180:180:310:210,scale=60:60',
      60 * 60 * 3,
      (frame) => {
        if (!firstFrame) {
          firstFrame = Buffer.from(frame);
          return;
        }
        let difference = 0;
        for (let i = 0; i < frame.length; i++)
          difference += Math.abs(frame[i] - firstFrame[i]);
        differences.push(difference / frame.length);
      }
    );
    expect(differences.length).toBeGreaterThan(15);
    expect(Math.max(...differences)).toBeLessThan(2);
    await writeFile(
      'artifacts/step8-fixed-light.json',
      JSON.stringify(
        {
          formula,
          background,
          normals,
          maps,
          movement,
          videoFrameDifferences: differences,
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
  // Software rendering of the three camera movements and decoding their video can take over ten minutes.
}, 1_200_000);
