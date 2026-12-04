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
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { TerrainLocalSample } from './terrain-local-harness.ts';

it('preserves terrain geometry after local edits and recovery, adapts the mesh to viewport size, and shares icon geometry in Chromium', async () => {
  const startedAtUtc = new Date().toISOString();
  const output =
    process.env.STEP19_GEOMETRY_OUTPUT ?? 'artifacts/step19-geometry-browser';
  await mkdir(output, { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [
      {
        name: 'geometry-fixture-favicon',
        configureServer: (server) => {
          server.middlewares.use('/favicon.ico', (_request, response) => {
            response.statusCode = 204;
            response.end();
          });
        },
      },
    ],
    ...fixtureDependencies(
      'tests/terrain-local.html',
      'tests/terrain.html',
      'tests/browser.html'
    ),
    server: { host: '127.0.0.1', port: 0, watch: null },
  });
  await vite.listen();
  const origin = vite.resolvedUrls!.local[0];
  const startPage = origin + 'tests/terrain-local.html';
  let server: Awaited<ReturnType<typeof createConnection>> | undefined;
  let client: Client | undefined;
  let recording = false;
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client!.callTool(
      { name, arguments: args },
      undefined,
      { timeout: 180000 }
    );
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
  const stopVideo = async () => {
    const result = await call('browser_stop_video', {});
    recording = false;
    const files = [...result.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g)].map(
      (match) => match[1]
    );
    expect(files.length, result).toBeGreaterThan(0);
    return files;
  };
  try {
    server = await createConnection({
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
      outputDir: resolve(output),
    });
    client = new Client({ name: 'geometry-browser', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    // Await navigation before using the terrain fixture.
    await call('browser_navigate', { url: startPage });
    const local: (Record<
      'initial' | 'same' | 'edited' | 'idle' | 'restored' | 'settled',
      TerrainLocalSample
    > & { variant: string; aa: boolean })[] = [];
    for (const variant of ['scalar', 'simd'])
      for (const aa of [false, true]) {
        const result = await evaluate(`async()=>{
          const h=terrainLocal,initial=await h.mount('${variant}',${aa});
          const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2'),info=gl.getExtension('WEBGL_debug_renderer_info');
          const environment={sampledAtUtc:new Date().toISOString(),timeOriginMs:performance.timeOrigin,
            userAgent:navigator.userAgent,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},
            rendering:{width:canvas.width,height:canvas.height,contextLost:gl.isContextLost(),
              gpu:info?{vendor:gl.getParameter(info.UNMASKED_VENDOR_WEBGL),renderer:gl.getParameter(info.UNMASKED_RENDERER_WEBGL)}:null}};
          const pixels=()=>{const data=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;};
          const initialPixels=pixels(),same=await h.same(),samePixels=pixels(),edited=await h.edit(),editedPixels=pixels(),
            idle=await h.idle(),idlePixels=pixels(),restored=await h.restore(),restoredPixels=pixels(),settled=await h.idle(),settledPixels=pixels();
          const difference=(before,after,rightOnly=false)=>{
            let changedPixels=0,changedChannels=0,maximumDifference=0;
            for(let i=0;i<before.length;i+=4){
              if(rightOnly&&(i/4)%canvas.width<canvas.width/2)continue;
              let changed=false;for(let c=0;c<4;c++){const value=Math.abs(before[i+c]-after[i+c]);if(value){changed=true;changedChannels++;}maximumDifference=Math.max(maximumDifference,value);}if(changed)changedPixels++;
            }return {changedPixels,changedChannels,maximumDifference};
          };
          return {variant:'${variant}',aa:${aa},environment,initial,same,edited,idle,restored,settled,
            differences:{same:difference(initialPixels,samePixels),idle:difference(editedPixels,idlePixels),
              recovery:difference(idlePixels,restoredPixels),settled:difference(restoredPixels,settledPixels),right:difference(initialPixels,editedPixels,true)}};
        }`);
        if (variant === 'scalar' && !aa)
          await writeFile(
            `${output}/environment.json`,
            JSON.stringify(
              {
                startedAtUtc,
                sampledAfterInitialFrame: true,
                ...result.environment,
              },
              null,
              2
            )
          );
        local.push(result);
        await writeFile(
          `${output}/local.json`,
          JSON.stringify({ local }, null, 2)
        );
        const { initial, same, edited, idle, restored, settled } = result;
        if (!aa) {
          expect(same.wholeHash).toBe(initial.wholeHash);
          expect(edited.rightHash).toBe(initial.rightHash);
          for (const state of [idle, restored, settled])
            expect(state.wholeHash).toBe(edited.wholeHash);
        }
        // Antialiased pixels can differ by one channel level between redraws.
        // With antialiasing disabled, the idle and recovered pixels must match exactly.
        for (const delta of Object.values(result.differences) as {
          maximumDifference: number;
        }[])
          expect(delta.maximumDifference).toBeLessThanOrEqual(aa ? 1 : 0);
        for (const state of [same, idle, settled]) {
          expect(state.geometry.createdMeshes).toBe(0);
          expect(state.geometry.surfaceReplaceCalls).toBe(0);
          expect(state.bufferBytes).toBe(0);
          expect(state.textureBytes).toBe(0);
          expect(state.packets.uvBuilds).toBe(0);
          expect(state.packets.intersectionTests).toBe(0);
          expect(state.draw.framePrepares).toBeGreaterThan(0);
          expect(state.composition.clipCalls).toBeGreaterThan(0);
          expect(state.composition.allocations).toBe(0);
          expect(state.frame).toBeDefined();
          expect(
            state.frame!.operations.gm_points_height_bounds
          ).toBeUndefined();
          expect(state.frame!.operations.gm_camera_set_clip).toBeUndefined();
          expect(state.calls.gm_camera_local ?? 0).toBe(0);
          expect(state.rightNotifications).toBe(0);
        }
        expect(edited.geometry.createdMeshes).toBeGreaterThan(0);
        expect(edited.geometry.createdMeshes).toBeLessThan(
          edited.rendering.tileCount
        );
        expect(edited.packets.uvBuilds).toBeGreaterThan(0);
        expect(edited.packets.uvBuilds).toBeLessThan(
          initial.packetTotals.uvBuilds
        );
        expect(edited.textureBytes).toBe(0);
        expect(edited.frame.computedQuads).toBe(1);
        expect(edited.wholeHash).not.toBe(initial.wholeHash);
        expect(edited.rightNotifications).toBe(0);
        expect(edited.height[1]).toEqual(initial.height[1]);
        expect(edited.height[0].position.z).toBeGreaterThan(
          initial.height[0].position.z + 100000
        );
        expect(edited.raw).toEqual(initial.raw);
        expect(restored.bufferBytes).toBeGreaterThan(0);
        expect(restored.textureBytes).toBeGreaterThan(0);
        for (const state of [idle, restored, settled]) {
          expect(state.view).toEqual(edited.view);
          expect(state.rendering.tileCount).toBe(edited.rendering.tileCount);
          expect(state.rendering.vertexCount).toBe(
            edited.rendering.vertexCount
          );
        }
        for (const state of [initial, same, edited, idle, restored, settled]) {
          expect(state.errors).toEqual([]);
          expect(state.glError).toBe(0);
        }
      }
    await call('browser_take_screenshot', {
      filename: `${output}/local.png`,
    });
    const released = await evaluate('()=>terrainLocal.dispose()');
    expect(Object.values(released.geometry)).toEqual([0, 0, 0, 0]);
    expect(Object.values(released.meshes)).toEqual([0, 0]);
    expect(Object.values(released.requests)).toEqual([0, 0, 0, 0]);
    expect(Object.values(released.images)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(released.packets)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(Object.values(released.draw)).toEqual([0, 0]);
    expect(Object.values(released.composition)).toEqual([0, 0, 0, 0]);
    await writeFile(
      `${output}/local.json`,
      JSON.stringify({ local, released }, null, 2)
    );

    await call('browser_navigate', { url: origin + 'tests/terrain.html' });
    await evaluate(
      "async()=>{await terrainHarness.ready;await terrainHarness.mount('simd',true);return true;}"
    );
    const sizing = await evaluate(`async()=>{
        const h=terrainHarness,map=h.map,canvas=document.querySelector('canvas'),quality=map.getQuality();
        await h.view({lng:0,lat:0,z:12000000,bearing:0,pitch:0});
        await h.navigation(0,0,'parent','equirectangular');map.setTerrain(null);
        const sample=async(width,height,error)=>{
          canvas.style.width=width+'px';canvas.style.height=height+'px';map.setQuality({geometryErrorPixels:error});
          const state=await h.flush();return {...state,centerPick:map.pickSurface({x:width/2,y:height/2})};
        };
        try{return {small:await sample(600,400,4),large:await sample(900,600,4),detailed:await sample(900,600,.3)};}
        finally{canvas.style.width='600px';canvas.style.height='400px';map.setQuality(quality);await h.navigation(0,0,'parent','equirectangular');}
      }`);
    await writeFile(`${output}/sizing.json`, JSON.stringify(sizing, null, 2));
    expect(sizing.small.rendering).toMatchObject({
      width: 600,
      height: 400,
      geometryLimited: false,
    });
    for (const state of [sizing.large, sizing.detailed])
      expect(state.rendering).toMatchObject({
        width: 900,
        height: 600,
        geometryLimited: false,
      });
    // Resizing may trade patch count against grid density, so total vertices
    // need not increase monotonically. Compare quality at one fixed size below.
    expect(sizing.large.rendering.vertexCount).not.toBe(
      sizing.small.rendering.vertexCount
    );
    expect(sizing.detailed.rendering.vertexCount).toBeGreaterThan(
      sizing.large.rendering.vertexCount
    );
    for (const state of [sizing.small, sizing.large, sizing.detailed]) {
      expect(state.view).toEqual({
        lng: 0,
        lat: 0,
        z: 12000000,
        bearing: 0,
        pitch: 0,
      });
      expect(state.centerPick).not.toBeNull();
      expect(state.centerPick.lng).toBeCloseTo(0, 8);
      expect(state.centerPick.lat).toBeCloseTo(0, 8);
      expect(state.errors).toEqual([]);
      expect(state.glError).toBe(0);
    }
    await evaluate('()=>{terrainHarness.map.release();return true;}');

    // Exercise the same public icon fixture across the geometry transitions.
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    for (const variant of ['scalar', 'simd']) {
      const shared = await evaluate(`async()=>{
          const h=window.harness,{createObservedTestView}=await import('/tests/globe-fixture.ts');
          let latest;
          const observed=await createObservedTestView(h.canvas,{wasm:'${variant}',antialias:false,cameraMotion:false,
            view:{pitch:0,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}},sample=>{latest=sample;},()=>{}),map=observed.map;
          window.sharedIcons={observed,map};
          const gl=h.canvas.getContext('webgl2'),image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)});
          const source=map.data.addSource({id:'shared',type:'points'});
          source.add([[400,300],[320,300],[480,300]].map(([x,y],id)=>({id,...map.unproject({x,y}),z:0})));
          const first=map.addLayer({id:'first',type:'icons',source,style:{image,width:40,height:40,color:[1,0,0,1]}});
          const second=map.addLayer({id:'second',type:'icons',source,opacity:.5,style:{image,width:40,height:40,color:[0,0,1,1]}});
          const pixels=()=>{
            const data=new Uint8Array(h.canvas.width*h.canvas.height*4);gl.readPixels(0,0,h.canvas.width,h.canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);
            let hash=2166136261;for(const value of data)hash=Math.imul(hash^value,16777619);return hash;
          };
          const frame=action=>new Promise((resolve,reject)=>{
            const failed=map.on('error',reject),off=map.on('render',()=>{off();failed();resolve({measurement:latest,pixel:h.sample([[400,300]])[0],hash:pixels()});});action();
          });
          await frame(()=>map.setView(map.getView()));observed.setRecording(true);
          const turn=()=>map.setView({...map.getView(),bearing:map.getView().bearing+11});
          const matching=await frame(turn);
          const uniforms=await frame(()=>{second.setStyle({color:[0,1,1,1]});second.setState({opacity:.25});});
          const diverged=await frame(()=>{second.setStyle({width:48});turn();});
          const rejoined=await frame(()=>{second.setStyle({width:40});turn();});
          const independent=await frame(()=>{second.setFeatureStyles([{id:0,opacity:1}]);second.clearFeatureStyles([0]);});
          const reordered=await frame(()=>map.moveLayer('second','first'));
          return {variant:'${variant}',matching,uniforms,diverged,rejoined,independent,reordered,error:gl.getError(),composition:observed.compositionStatistics()};
        }`);
      expect(shared.matching.measurement.computedQuads).toBe(3);
      expect(shared.matching.measurement.drawCalls).toBe(2);
      expect(
        shared.matching.measurement.operations.gm_icons_prepare.calls
      ).toBe(1);
      expect(shared.uniforms.measurement.computedQuads).toBe(0);
      expect(shared.diverged.measurement.computedQuads).toBeGreaterThan(
        shared.rejoined.measurement.computedQuads
      );
      expect(shared.rejoined.measurement.computedQuads).toBe(3);
      expect(
        shared.rejoined.measurement.operations.gm_icons_prepare.calls
      ).toBe(1);
      expect(
        shared.independent.measurement.operations.gm_icons_prepare.calls
      ).toBe(2);
      expect(shared.independent.hash).toBe(shared.rejoined.hash);
      expect(shared.composition.shapeComparisons).toBeGreaterThan(0);
      for (const [state, color] of [
        [shared.matching, [128, 0, 128, 255]],
        [shared.uniforms, [191, 64, 64, 255]],
        [shared.reordered, [255, 0, 0, 255]],
      ] as const)
        color.forEach((value, index) =>
          expect(Math.abs(state.pixel[index] - value)).toBeLessThanOrEqual(1)
        );
      expect(shared.error).toBe(0);
      await call('browser_take_screenshot', {
        filename: `${output}/shared-icons-${variant}.png`,
      });
      const resources = await evaluate(
        '()=>{sharedIcons.map.release();return sharedIcons.observed.resources();}'
      );
      expect(resources.created).toBe(resources.freed);
      expect(Object.values(resources.composition)).toEqual([0, 0, 0, 0]);
      expect(Object.values(resources.draw)).toEqual([0, 0]);
      await writeFile(
        `${output}/shared-icons-${variant}.json`,
        JSON.stringify({ ...shared, resources }, null, 2)
      );
    }

    const iconBox = await evaluate(`async()=>{
        const h=window.harness,{createObservedTestView}=await import('/tests/globe-fixture.ts');
        let latest;
        const observed=await createObservedTestView(h.canvas,{wasm:'simd',antialias:false,
          view:{pitch:0,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}},sample=>{latest=sample;},()=>{}),map=observed.map;
        observed.setRecording(true);
        const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)}),source=map.data.addSource({id:'moving',type:'points'});
        const start=map.unproject({x:330,y:300}),end=map.unproject({x:470,y:300});source.add([{id:1,...start,z:0}]);
        const first=map.addLayer({id:'first',type:'icons',source,style:{image,width:24,height:24,color:[1,0,0,1]}});
        const second=map.addLayer({id:'second',type:'icons',source,opacity:.5,style:{image,width:24,height:24,color:[0,0,1,1]}});
        window.sharedVideo={map,observed,source,first,second,end,frames:[]};
        map.on('render',()=>{
          const point=source.getPointState(1),p=map.project(point.current),a=first.getState(),b=second.getState();
          sharedVideo.frames.push({lng:point.current.lng,x:p.x,y:p.y,width:a.style.width,secondWidth:b.style.width,
            first:{color:a.style.color,opacity:a.opacity},second:{color:b.style.color,opacity:b.opacity},
            pixel:h.sample([[Math.round(p.x),Math.round(p.y)]])[0],measurement:latest});
        });
        await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve();});map.setView(map.getView());});
        const box=h.canvas.getBoundingClientRect();return {x:Math.round(box.x+250),y:Math.round(box.y+220),width:300,height:160,
          viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},capture:{width:1000,height:900},
          canvas:{x:box.x,y:box.y,width:box.width,height:box.height,bufferWidth:h.canvas.width,bufferHeight:h.canvas.height}};
      }`);
    // The video size matches CSS viewport pixels. Derive the crop from the
    // actual canvas position; maxPixelRatio:1 makes pixel sampling independent of DPR.
    expect(iconBox.viewport).toMatchObject({ width: 1000, height: 900 });
    expect(iconBox.canvas).toMatchObject({
      width: 800,
      height: 600,
      bufferWidth: 800,
      bufferHeight: 600,
    });
    await call('browser_start_video', {
      filename: `${output}/shared-icons.webm`,
      size: { width: 1000, height: 900 },
      fps: 25,
    });
    recording = true;
    const frames = await evaluate(`async()=>{
        const {map,source,first,second,end}=sharedVideo,interpolation={mode:'feedback',durationMs:1500},timestamp=performance.now();
        source.update({id:1,lng:{value:end.lng,interpolation}},timestamp);
        first.setStyle({width:{value:48,interpolation},color:{value:[0,1,0,1],interpolation}},timestamp);
        second.setStyle({width:{value:48,interpolation},color:{value:[0,1,1,1],interpolation}},timestamp);
        second.setState({opacity:{value:.25,interpolation}},timestamp);
        while(source.getPointState(1).interpolation.lng.interpolation||first.getInterpolationState().width.interpolation||second.getInterpolationState().opacity.interpolation)
          await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);return sharedVideo.frames;
      }`);
    const iconFiles = await stopVideo();
    expect(
      frames.some(
        (frame: any) =>
          frame.lng > frames[0].lng && frame.lng < frames.at(-1).lng
      )
    ).toBe(true);
    expect(
      frames.some(
        (frame: any) =>
          frame.width > 24 &&
          frame.width < 48 &&
          frame.second.opacity < 0.5 &&
          frame.second.opacity > 0.25
      )
    ).toBe(true);
    for (const frame of frames) {
      expect(frame.first.opacity).toBe(1);
      expect(frame.secondWidth).toBe(frame.width);
      expect(frame.measurement.operations.gm_icons_prepare.calls).toBe(1);
      const alpha = frame.second.color[3] * frame.second.opacity;
      const expected = frame.first.color
        .slice(0, 3)
        .map((value: number, index: number) =>
          Math.round(
            255 * (value * (1 - alpha) + frame.second.color[index] * alpha)
          )
        );
      expected.push(255);
      expected.forEach((value: number, index: number) =>
        expect(Math.abs(frame.pixel[index] - value)).toBeLessThanOrEqual(2)
      );
    }
    expect(frames.at(-1).width).toBe(48);
    expect(frames.at(-1).second.opacity).toBe(0.25);

    const candidates: {
      file: string;
      centers: number[];
      widths: number[];
      indexes: number[];
    }[] = [];
    for (const file of iconFiles) {
      const { stdout } = await promisify(execFile)(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          file,
          '-vf',
          `fps=25,crop=300:160:${iconBox.x}:${iconBox.y}`,
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
      );
      const size = 300 * 160 * 3,
        centers: number[] = [],
        widths: number[] = [],
        indexes: number[] = [];
      for (let at = 0; at + size <= stdout.length; at += size) {
        let count = 0,
          sum = 0;
        const rowWidths: number[] = [];
        for (let y = 0; y < 160; y++) {
          let minimum = 300,
            maximum = -1;
          for (let x = 0; x < 300; x++) {
            const p = at + (y * 300 + x) * 3;
            if (stdout[p] > 70 || stdout[p + 1] > 120) {
              count++;
              sum += x;
              minimum = Math.min(minimum, x);
              maximum = Math.max(maximum, x);
            }
          }
          if (maximum >= minimum) rowWidths.push(maximum - minimum + 1);
        }
        if (count > 20) {
          centers.push(sum / count);
          // Chroma subsampling can color a few background-grid pixels at
          // the edges. Measure the opaque rectangle across its rows.
          rowWidths.sort((a, b) => a - b);
          const middle = Math.floor(rowWidths.length / 2);
          widths.push(
            rowWidths.length % 2
              ? rowWidths[middle]
              : (rowWidths[middle - 1] + rowWidths[middle]) / 2
          );
          indexes.push(at / size);
        }
      }
      // Identify the content by the moving colored icon in the canvas crop.
      if (
        centers.length > 10 &&
        Math.max(...centers) - Math.min(...centers) > 40
      )
        candidates.push({ file, centers, widths, indexes });
    }
    expect(candidates, 'one shared-icon content recording').toHaveLength(1);
    const iconVideo = candidates[0];
    expect(Math.min(...iconVideo.widths)).toBeGreaterThanOrEqual(22);
    expect(Math.min(...iconVideo.widths)).toBeLessThanOrEqual(27);
    expect(Math.max(...iconVideo.widths)).toBeGreaterThanOrEqual(43);
    expect(Math.max(...iconVideo.widths)).toBeLessThanOrEqual(49);
    expect(iconVideo.widths.some((width) => width > 30 && width < 40)).toBe(
      true
    );
    await promisify(execFile)('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      iconVideo.file,
      '-vf',
      `fps=25,select='${[0, 1, 2, 3].map((index) => `eq(n,${iconVideo.indexes[Math.floor(((iconVideo.indexes.length - 1) * index) / 3)]})`).join('+')}',scale=500:450,tile=2x2`,
      '-frames:v',
      '1',
      `${output}/shared-icons-contact.png`,
    ]);
    await call('browser_take_screenshot', {
      filename: `${output}/shared-icons-final.png`,
    });
    const iconRelease = await evaluate(
      '()=>{const error=harness.canvas.getContext("webgl2").getError();sharedVideo.map.release();return {error,resources:sharedVideo.observed.resources()};}'
    );
    expect(iconRelease.error).toBe(0);
    expect(iconRelease.resources.created).toBe(iconRelease.resources.freed);
    expect(Object.values(iconRelease.resources.composition)).toEqual([
      0, 0, 0, 0,
    ]);
    expect(Object.values(iconRelease.resources.draw)).toEqual([0, 0]);
    await writeFile(
      `${output}/shared-icons-video.json`,
      JSON.stringify(
        {
          frames,
          box: iconBox,
          files: iconFiles,
          video: iconVideo,
          released: iconRelease,
        },
        null,
        2
      )
    );
    expect(
      await call('browser_console_messages', { level: 'error' })
    ).toContain('Errors: 0');
  } finally {
    const cleanupErrors: unknown[] = [];
    // Attempt every release even when an earlier cleanup fails.
    for (const release of [
      async () => {
        if (recording)
          await client?.callTool({
            name: 'browser_stop_video',
            arguments: {},
          });
      },
      async () => {
        if (client) await call('browser_close', {});
      },
      async () => {
        await client?.close();
      },
      async () => {
        await server?.close();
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
