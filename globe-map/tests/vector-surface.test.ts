// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { VectorScenario } from '../benchmarks/vectors.ts';
import {
  vectorFragment,
  vectorPacketRowWidth,
} from '../src/vector-fragment.ts';

const hardware = process.env.CD_VECTOR_GPU === 'hardware';
const output = resolve(
  process.env.CD_VECTOR_ARTIFACTS ?? 'artifacts/step21-vector'
);
const all: VectorScenario[] = [];
const client = new Client({ name: 'vector-surface', version: '1.0.0' });
let vite: Awaited<ReturnType<typeof createServer>>,
  server: Awaited<ReturnType<typeof createConnection>>;
beforeAll(async () => {
  await mkdir(output, { recursive: true });
  vite = await createServer({
    configFile: false,
    root: process.cwd(),
    optimizeDeps: { entries: ['benchmarks/vectors.html'] },
    cacheDir: resolve(output, 'vite-cache'),
    server: { hmr: false, host: '127.0.0.1', port: 0 },
    plugins: [
      {
        name: 'reference-vector-tiles',
        configureServer: (server) => {
          server.middlewares.use('/step21-mask', async (req, res) => {
            const match = /^\/(ff000[01])\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(
              req.url ?? ''
            );
            if (!match) {
              res.statusCode = 404;
              res.end();
              return;
            }
            const [z, x, y] = match.slice(2).map(Number),
              span = 180 / 2 ** z,
              west = x * span - 180,
              north = 90 - y * span;
            const path = 'M-4 -4 H4 V4 H-4 Z M-1 -1 H1 V1 H-1 Z';
            const svg =
              '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="' +
              [west, -north, span, span].join(' ') +
              '"><path d="' +
              path +
              '" fill="#' +
              match[1] +
              '" fill-opacity=".7" fill-rule="evenodd" stroke="white" stroke-width="' +
              16000 / 111319 +
              '" stroke-linejoin="round"/></svg>';
            res.setHeader('Content-Type', 'image/png');
            res.end(await sharp(Buffer.from(svg)).png().toBuffer());
          });
        },
      },
    ],
  });
  await vite.listen();
  server = await createConnection({
    capabilities: ['core', 'devtools'],
    browser: {
      browserName: 'chromium',
      isolated: true,
      contextOptions: {
        viewport: { width: 640, height: 480 },
        deviceScaleFactor: 1,
      },
      launchOptions: {
        headless: true,
        ...(hardware
          ? {
              channel: 'chromium',
              args: [
                '--enable-gpu',
                '--ignore-gpu-blocklist',
                '--use-gl=angle',
                '--use-angle=gl',
              ],
            }
          : {
              args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
            }),
      },
    },
    outputDir: output,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'benchmarks/vectors.html',
  });
});
afterAll(async () => {
  try {
    if (server) await client.callTool({ name: 'browser_close', arguments: {} });
  } finally {
    await client.close();
    await server?.close();
    await vite?.close();
  }
});
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    // A software MSAA scenario includes several pixel readbacks and context recovery.
    timeout: 600_000,
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  return (
    (result.content as { text: string }[]).find((item) => item.text)?.text ?? ''
  );
};

it('reads short and multirow vector packets without querying their dimensions for each texel', async () => {
  const vertex = `#version 300 es
    void main() {
      vec2 p[3] = vec2[3](vec2(-1), vec2(3,-1), vec2(-1,3));
      gl_Position = vec4(p[gl_VertexID],0,1);
    }`;
  // Return the number of metadata reads alongside the sampled value from the real packet shader.
  const fragment = `#version 300 es
    precision highp float;
    precision highp int;
    vec2 vectorUV;
    out vec4 color;
    uniform int address;
    int metadataReads;
    ivec2 observedSize(highp sampler2D image, int level) {
      metadataReads++;
      return textureSize(image,level);
    }
    #define textureSize observedSize
    ${vectorFragment}
    void main() {
      metadataReads = 0;
      vec4 sampleValue = readRow(address);
      color = vec4(sampleValue.rg, float(metadataReads)/255., 1.);
    }`;
  const result = await call('browser_evaluate', {
    function: `async()=>{
      const {createProgram} = await import('/src/renderer.ts');
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=1;
      const gl=canvas.getContext('webgl2',{antialias:false});
      const program=createProgram(gl,${JSON.stringify(vertex)},${JSON.stringify(fragment)});
      gl.useProgram(program);
      gl.disable(gl.DITHER);
      const address=gl.getUniformLocation(program,'address'), results=[];
      const stride=${vectorPacketRowWidth};
      try {
        for(const [width,height,indices] of [[4,1,[0,3]],[stride,2,[stride-1,stride,stride+3]]]){
          const texture=gl.createTexture();
          try {
            gl.bindTexture(gl.TEXTURE_2D,texture);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
            const data=new Float32Array(width*height*4);
            indices.forEach((n,i)=>{data[4*n]=(i+1)*32/255;});
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,width,height,0,gl.RGBA,gl.FLOAT,data);
            for(const n of indices){
              gl.uniform1i(address,n);
              gl.drawArrays(gl.TRIANGLES,0,3);
              const pixel=new Uint8Array(4);
              gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
              results.push([pixel[0],pixel[2]]);
            }
          } finally {gl.deleteTexture(texture);}
        }
        if(gl.getError()!==gl.NO_ERROR)throw Error('Packet sampling failed.');
        return results;
      } finally {gl.deleteProgram(program);}
    }`,
  });
  const samples = JSON.parse(
    result.split('### Result\n')[1].split('\n###')[0]
  ) as number[][];
  expect(samples.map(([value]) => value)).toEqual([32, 64, 32, 64, 96]);
  expect(samples.map(([, reads]) => reads)).toEqual([0, 0, 0, 0, 0]);
});

it.each([
  ['scalar', false, 'regional', false],
  ['simd', true, 'regional', false],
  ['simd', true, 'regional', true],
  ['simd', false, 'projected', false],
  ['simd', true, 'outside', false],
  ['simd', true, 'holes', false],
  ['simd', true, 'many', false],
  ['simd', true, 'long', false],
] as const)(
  'draws %s geometry (MSAA %s, %s, raster reference %s) and releases its resources',
  async (wasm, aa, workload, reference) => {
    const movie = wasm === 'scalar' && workload === 'regional';
    const video = resolve(output, 'terrain-motion.webm');
    if (movie)
      await call('browser_start_video', {
        filename: video,
        size: { width: 640, height: 480 },
        fps: 12,
      });
    const text = await call('browser_evaluate', {
      function: `async()=>await vectorDriver.run(${JSON.stringify(wasm)},${aa},${JSON.stringify(workload)},${reference})`,
    });
    if (movie) {
      await call('browser_stop_video', {});
      const { stdout } = await promisify(execFile)(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          video,
          '-vf',
          'fps=12,scale=160:120',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
      );
      const frame = 160 * 120 * 3,
        centers: number[] = [];
      for (let i = 0; i + frame <= stdout.length; i += frame) {
        let sum = 0,
          count = 0;
        for (let j = 0; j < frame; j += 3) {
          if (
            stdout[i + j] > 120 &&
            stdout[i + j + 1] < 70 &&
            stdout[i + j + 2] < 70
          ) {
            sum += (j / 3) % 160;
            count++;
          }
        }
        if (count > 20) centers.push(sum / count);
      }
      expect(centers.length).toBeGreaterThan(2);
      expect(Math.max(...centers) - Math.min(...centers)).toBeGreaterThan(1);
    }
    const run = JSON.parse(
      text.split('### Result\n')[1].split('\n###')[0]
    ) as VectorScenario;
    all.push(run);
    await writeFile(
      resolve(output, 'surface-results.json'),
      JSON.stringify(all, null, 2)
    );
    expect(run.errors).toEqual([]);
    if (hardware)
      expect(run.renderer).not.toMatch(
        /swiftshader|llvmpipe|software|^webkit webgl$/i
      );
    else expect(run.renderer).toMatch(/swiftshader/i);
    expect(run.terrain[0][0]).toBeGreaterThan(140);
    expect(run.terrain[1][0]).toBeLessThan(100);
    expect(run.updated[0][0]).toBeGreaterThan(140);
    expect(run.updated[1][0]).toBeLessThan(100);
    expect(run.idleFrames).toBe(0);
    const initial = run.samples[0],
      release = run.samples.at(-1)!;
    expect(release.shapes.bytes).toBe(run.base.bytes);
    // The main RGBA8 resolve texture outlives all layers until the view closes.
    expect(release.gpuStorage.bytes).toBe(run.sceneColorBytes);
    expect(initial.gpuStorage.bytes).toBeGreaterThan(run.sceneColorBytes);
    expect(initial.indexedDraws).toBeGreaterThan(0);
    const repeat = run.samples.filter((s) => s.label === 'redraw');
    expect(repeat.every((s) => s.textureBytes === 0)).toBe(true);
    if (!reference && workload === 'regional') {
      expect(run.occluded[0][0]).toBeLessThan(100);
      expect(run.restored[0][0]).toBeGreaterThan(140);
    }
    if (!reference) {
      expect(repeat.map((s) => s.uniformLookups)).toEqual([0, 0, 0]);
      expect(
        run.samples.find((s) => s.label === 'reload')!.programCreations
      ).toBe(0);
      const color = run.samples.find((s) => s.label === 'color')!;
      const change = run.samples.find((s) => s.label === 'terrain')!;
      const camera = run.samples.find((s) => s.label === 'camera')!;
      expect(initial.triangles).toBeGreaterThan(0);
      expect(initial.segments).toBeGreaterThan(0);
      expect(color.shapes.builds).toBe(repeat[0].shapes.builds);
      expect(color.textureBytes).toBe(0);
      expect(change.shapes.queries).toBe(camera.shapes.queries);
    }
    if (movie) {
      expect(run.order[0][2]).toBeGreaterThan(run.order[1][2]);
      expect(run.order[0][0]).toBeLessThan(run.order[1][0]);
      expect(run.farSide[0]).toBeLessThan(100);
      const bright = (values: number[]) => values.map((value) => value > 140);
      expect(bright(run.strokes.round)).toEqual([
        true,
        false,
        true,
        false,
        true,
        false,
      ]);
      expect(bright(run.strokes.square)).toEqual([
        true,
        true,
        true,
        true,
        true,
        false,
      ]);
      expect(bright(run.strokes.butt)).toEqual([
        false,
        false,
        false,
        false,
        true,
        false,
      ]);
      expect(bright(run.strokes.meters)).toEqual([false]);
      expect(bright(run.strokes.nearMeters)).toEqual([true]);
      expect(bright(run.strokes.nearPixels)).toEqual([true, false]);
      expect(bright(run.strokes.acute)).toEqual([false, true]);
      expect(run.horizon[0][0]).toBeGreaterThan(140);
      expect(run.horizon[1][0]).toBeLessThan(100);
      expect(run.oblique[0][0]).toBeGreaterThan(140);
      expect(run.oblique[1][0]).toBeLessThan(100);
    }
  },
  660_000
);

it('lights opposite walls of an extrusion when the light moves across the map', async () => {
  const result = await call('browser_evaluate', {
    function:
      "async () => (await import('/tests/extrusion-shadow-scene.ts')).observeWallLighting()",
  });
  const { counts, shadedSides, changedWhileDisabled, grazingDarkening, error } =
    JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
  expect(error).toBe(0);
  expect(changedWhileDisabled).toBe(0);
  expect(Math.min(...counts)).toBeGreaterThan(100);
  expect(Math.abs(shadedSides[0] - shadedSides[1])).toBeGreaterThan(5);
  expect(Math.max(...grazingDarkening)).toBeLessThanOrEqual(1);
});

it.each([false, true])(
  'casts directional shadows onto the ground, another layer and a courtyard wall (antialias %s)',
  async (antialias) => {
    const result = await call('browser_evaluate', {
      function: `async () => (await import('/tests/extrusion-shadow-scene.ts')).observeCastShadows(${antialias})`,
    });
    const observation = JSON.parse(
      result.split('### Result\n')[1].split('\n###')[0]
    );
    const {
      unshadowed,
      shadowed,
      softer,
      reversed,
      flat,
      collapsed,
      reset,
      error,
    } = observation;
    expect(error).toBe(0);
    expect(unshadowed.shadowDraws).toBe(0);
    expect(reset.shadowDraws).toBe(0);
    expect(shadowed.shadowDraws).toBeGreaterThan(0);
    expect(observation.defaultQuality).toBe('standard');
    expect(shadowed.shadowSize).toBe(1024);
    expect(observation.high.shadowSize).toBe(2048);
    expect(observation.high.ground).toBeLessThan(unshadowed.ground - 30);
    expect(observation.restored).toEqual(observation.high);
    expect(observation.standard).toEqual(shadowed);
    for (const surface of ['ground', 'roof', 'lowWall', 'pavement']) {
      expect(shadowed[surface], JSON.stringify(observation)).toBeLessThan(
        unshadowed[surface] - 30
      );
      expect(softer[surface]).toBeGreaterThan(shadowed[surface] + 10);
      expect(softer[surface]).toBeLessThan(unshadowed[surface] - 10);
    }
    for (const surface of ['clear', 'highWall', 'tower'])
      expect(shadowed[surface]).toBe(unshadowed[surface]);
    expect(reversed.ground).toBe(unshadowed.ground);
    expect(reversed.roof).toBe(unshadowed.roof);
    expect(flat.ground).toBe(shadowed.ground);
    expect(flat.roof, JSON.stringify(observation)).toBeLessThan(
      collapsed.roof - 30
    );
    expect(collapsed.ground).toBe(unshadowed.ground);
    expect(observation.basinShadow.ground).toBeLessThan(
      observation.belowSeaLevel.ground - 30
    );
    expect(reset).toMatchObject({
      ground: unshadowed.ground,
      roof: unshadowed.roof,
      lowWall: unshadowed.lowWall,
    });
  }
);

it('renders and picks the elevated roof and sides of a polygon', async () => {
  const result = await call('browser_evaluate', {
    function: `async () => {
      const { createGlobeData } = await import('/src/index.ts');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:320px;height:240px;position:fixed;inset:0';
      document.body.append(canvas);
      const globeData = await createGlobeData();
      const map = await globeData.createGlobeMap(canvas, {
        view: { lng: 0, lat: 0, z: 1600, pitch: 40, bearing: 0 },
        antialias: false,
      });
      const frame = () => new Promise(resolve => {
        const off = map.on('render', () => { off(); resolve(); });
      });
      try {
        const ready = frame();
        map.setGroundColor('#000000');
        await ready;
        const center = map.unproject({x:160,y:120});
        const source = map.data.addSource({type:'vector',id:'footprints'});
        const xy = [[-1,-1],[1,-1],[1,1],[-1,1],[-1,-1]];
        source.replaceGeometry({
          features:[{id:'tower',properties:{top:300,base:40}}],
          paths:[{kind:'outer',feature:0,start:0,count:5}],
          coordinates:Float64Array.from(xy.flatMap(([x,y])=>[
            center.lng+x*.001,center.lat+y*.001,NaN])),
        });
        const gl = canvas.getContext('webgl2');
        const observed = new Promise(resolve => {
          const off = map.on('render', () => {
            off();
            const pixels = new Uint8Array(canvas.width*canvas.height*4);
            gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            resolve(pixels);
          });
        });
        const layer = map.addLayer({id:'towers',type:'fill',source,
          extrusion:{heightProperty:'top',baseProperty:'base'},paint:{color:'#ff0000'}});
        const pixels = await observed;
        const faces = {};
        for (let y=0;y<canvas.height;y++) for(let x=0;x<canvas.width;x++){
          const i=4*(y*canvas.width+x);
          if(pixels[i]>100 && pixels[i+1]<10 && pixels[i+2]<10){
            const face=pixels[i]>230?'roof':'wall';
            if(!faces[face])faces[face]=layer.pickExtrusion?.({
              x:(x+.5)*320/canvas.width,y:240-(y+.5)*240/canvas.height});
          }
        }
        const grid = elevation => ({
          sourceId:'survey',id:'station',revision:String(elevation),verticalReference:'sphere',unit:'meters',
          tilingScheme:'equirectangular',sampleLocation:'nodes',width:2,height:2,halo:0,
          bounds:{west:-1,east:1,south:-1,north:1},
          values:new Float32Array(4).fill(elevation),validity:new Uint8Array(4).fill(1),
        });
        // Read the lowest wall pixel and highest roof pixel in the same column.
        const extent = action => new Promise(resolve => {
          const off=map.on('idle',()=>{
            off();
            const column=new Uint8Array(canvas.height*4), ys=[];
            gl.readPixels(canvas.width>>1,0,1,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,column);
            for(let y=0;y<canvas.height;y++){
              const i=4*y;
              if(column[i]>100 && column[i+1]<10 && column[i+2]<10) ys.push(y);
            }
            resolve([ys[0],ys.at(-1)]);
          });
          action();
        });
        const {setFixtureTerrain}=await import('/tests/registered-heights.ts');
        const initial=await extent(()=>setFixtureTerrain(map,grid(0)));
        const lifted=await extent(()=>setFixtureTerrain(map,grid(100)));
        const reference=await extent(()=>layer.setPlacement({mode:'constant',heightMeters:100}));
        const restored=await extent(()=>{layer.setPlacement({mode:'terrain'});setFixtureTerrain(map,grid(0));});
        await extent(()=>layer.setPlacement({mode:'constant',heightMeters:100}));
        const uploads = gl.bufferData.bind(gl);
        let meshUploads = 0;
        gl.bufferData = (...args) => {
          if (args[1] instanceof Float32Array && args[2] === gl.STATIC_DRAW) meshUploads++;
          return uploads(...args);
        };
        const reduced=await extent(()=>layer.setExtrusionScale(.5));
        const y=reduced[1]-1;
        const pick=()=>layer.pickExtrusion({x:160,y:240-(y+.5)*240/canvas.height}) ?? null;
        const halfHit=pick();
        const collapsed=await extent(()=>layer.setExtrusionScale(0));
        const missed=pick();
        const raised=await extent(()=>layer.setExtrusionScale(1));
        gl.bufferData = uploads;
        return {faces:[faces.roof,faces.wall],initial,lifted,reference,restored,reduced,collapsed,raised,halfHit,missed,meshUploads,error:gl.getError()};
      } finally {map.release(); map.data.release();canvas.remove();}
    }`,
  });
  const data = JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
  expect(data.faces).toEqual(['tower', 'tower']);
  expect(data.halfHit).toBe('tower');
  expect(data.missed).toBeNull();
  expect(data.collapsed[1]).toBeLessThan(data.reduced[1]);
  expect(data.reduced[1]).toBeLessThan(data.raised[1]);
  expect(data.collapsed[0]).toBeLessThan(data.reduced[0]);
  expect(data.reduced[0]).toBeLessThan(data.raised[0]);
  expect(data.raised).toEqual(data.reference);
  expect(data.meshUploads).toBe(0);
  expect(data.lifted).toEqual(data.reference);
  expect(data.restored).toEqual(data.initial);
  expect(data.lifted[0] - data.initial[0]).toBeGreaterThan(4);
  expect(data.lifted[1] - data.initial[1]).toBeGreaterThan(4);
  expect(data.error).toBe(0);
});

it('preserves the visible dash cycle across two clipped XYZ tiles and during a pan', async () => {
  const result = await call('browser_evaluate', {
    function: `async () => {
      const { createGlobeData } = await import('/src/index.ts');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:320px;height:240px;position:fixed;inset:0';
      document.body.append(canvas);
      const lat = Math.atan(Math.sinh(-2*Math.PI*500/(4096*16384)))*180/Math.PI;
      const globeData = await createGlobeData();
      const map = await globeData.createGlobeMap(canvas, {view:{lng:0,lat,z:1300,pitch:0,bearing:0}, antialias:false});
      try {
        map.setGroundColor('#000000');
        const source = map.data.addSource({id:'boundaries',type:'vector'});
        const layer = map.addLayer({id:'border',type:'line',source,
          paint:{color:'#ff0000',width:4,dash:[3,2]}});
        const part = (x,from,to,clipToTile,distanceOffsetMeters) => ({
          group:'border',
          data:{
            space:{projection:'web-mercator',z:14,x,y:8192,extent:4096},
            clipToTile,features:[{id:x,properties:{}}],
            paths:[{feature:0,kind:'line',start:0,count:2,distanceOffsetMeters}],
            coordinates:Float64Array.of(from,500,NaN,to,500,NaN),
          }
        });
        const whole=[part(8191,1024,7168,false,0)];
        const offset=3072/4096*2*Math.PI*6378137/16384*Math.cos(lat*Math.PI/180);
        const tiles=[part(8191,1024,4096,true,0),part(8192,0,3072,true,offset)];
        const gl=canvas.getContext('webgl2');
        const row=parts=>new Promise(resolve=>{
          // Compare both geometries at exactly the same point in the pan.
          const off=map.on('idle',()=>{
            off();
            const pixels=new Uint8Array(canvas.width*4);
            gl.readPixels(0,Math.floor(canvas.height/2),canvas.width,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            resolve(Array.from({length:280},(_,i)=>pixels[4*Math.floor((i+20)*canvas.width/320)]>128));
          });
          source.replaceGeometryParts(parts);
        });
        const counts=[];
        for(const lng of [0,.00053]) {
          map.setView({lng});
          const reference=await row(whole);
          const clipped=await row(tiles);
          const runs=[];
          for(let i=1;i<reference.length;i++) if(reference[i]!==reference[i-1])runs.push(i);
          const lengths=runs.slice(1).map((v,i)=>v-runs[i]);
          counts.push({mismatch:reference.filter((v,i)=>v!==clipped[i]).length,
            gaps:lengths.filter(v=>v>=7 && v<=9).length,ink:lengths.filter(v=>v>=11 && v<=13).length});
        }
        layer.setGroupPaints({border:{dash:null}});
        const solid=await row(whole);
        return {counts,solid:solid.every(Boolean),error:gl.getError()};
      } finally {map.release(); map.data.release();canvas.remove();}
    }`,
  });
  const data = JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
  for (const row of data.counts) {
    expect(row.mismatch).toBeLessThanOrEqual(1);
    expect(row.gaps).toBeGreaterThan(10);
    expect(row.ink).toBeGreaterThan(10);
  }
  expect(data.solid).toBe(true);
  expect(data.error).toBe(0);
});

it('paints a high-latitude meridian dash at its measured ground distance', async () => {
  const result = await call('browser_evaluate', {
    function: `async () => {
    const {createGlobeData}=await import('/src/index.ts');
    const canvas=document.createElement('canvas');
    canvas.style.cssText='position:fixed;inset:0;width:320px;height:240px';document.body.append(canvas);
    const globeData = await createGlobeData();
    const map=await globeData.createGlobeMap(canvas,{view:{lng:0,lat:75,z:1250000,bearing:0,pitch:0},antialias:false});
    try {
      map.setGroundColor('#000000');
      const source=map.data.addSource({id:'meridian',type:'vector'});
      source.replaceGeometry({space:{projection:'web-mercator',z:0,x:0,y:0,extent:360000},
        features:[{id:1,properties:{}}],paths:[{feature:0,kind:'line',start:0,count:2}],
        coordinates:Float64Array.of(180000,100000,NaN,180000,20000,NaN)});
      const frame=new Promise(resolve=>{const off=map.on('idle',()=>{
        off();const gl=canvas.getContext('webgl2'),pixels=new Uint8Array(canvas.height*4);
        gl.readPixels(canvas.width>>1,0,1,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const radius=6378137, radians=Math.PI/180, start=Math.atan(Math.sinh(80*radians));
        let checked=0,failed=0,inked=0;
        for(let y=15;y<225;y++){
          const at=map.unproject({x:160.5,y:y+.5}), next=map.unproject({x:160.5,y:y+1.5});
          const phase=(radius*(at.lat*radians-start))%70000;
          const margin=Math.abs(at.lat-next.lat)*radians*radius*1.5;
          if(Math.min(phase,70000-phase,Math.abs(phase-42000))<=margin)continue;
          checked++;if(phase<42000)inked++;
          if((pixels[4*(canvas.height-1-y)]>128)!==(phase<42000))failed++;
        }
        resolve({checked,failed,inked,error:gl.getError()});
      });});
      map.addLayer({id:'meridian',type:'line',source,paint:{color:'#ff0000',width:14000,unit:'meters',dash:[3,2]}});
      return await frame;
    } finally {map.release(); map.data.release();canvas.remove();}
  }`,
  });
  const data = JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
  expect(data.checked).toBeGreaterThan(90);
  expect(data.inked).toBeGreaterThan(20);
  expect(data.checked - data.inked).toBeGreaterThan(20);
  expect(data.failed).toBe(0);
  expect(data.error).toBe(0);
});

it('drapes a polygon with missing extrusion height across the curved ground', async () => {
  const result = await call('browser_evaluate', {
    function: `async () => {
      const {createGlobeData}=await import('/src/index.ts');
      const canvas=document.createElement('canvas');
      canvas.style.cssText='position:fixed;inset:0;width:320px;height:240px';
      document.body.append(canvas);
      const globeData = await createGlobeData();
      const map=await globeData.createGlobeMap(canvas,{view:{lng:0,lat:0,z:20000,bearing:0,pitch:0},antialias:false});
      try {
        map.setGroundColor('#000000');
        const source=map.data.addSource({id:'regions',type:'vector'});
        const geometry = properties => ({
          features:[{id:'plateau',properties:{}},{id:'raised',properties}],
          paths:[{feature:0,kind:'outer',start:0,count:5},{feature:1,kind:'outer',start:5,count:5}],
          coordinates:Float64Array.from([-1,0].flatMap(west =>
            [[west,-1],[west+1,-1],[west+1,1],[west,1],[west,-1]].flatMap(([x,y]) => [x,y,NaN])))});
        // The right half has a footprint below our view, with its entire solid above the camera.
        source.replaceGeometry(geometry({height:40000,base:30000}));
        const gl=canvas.getContext('webgl2');
        const observe=()=>new Promise(resolve=>{
          const off=map.on('render',()=>{
            off();
            const pixels=new Uint8Array(canvas.width*4);
            gl.readPixels(0,canvas.height>>1,canvas.width,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            resolve([pixels[4*(canvas.width>>2)],pixels[4*(3*canvas.width>>2)]]);
          });
        });
        const mixed=observe();
        map.addLayer({id:'plateaus',type:'fill',source,
          extrusion:{heightProperty:'height',baseProperty:'base'},paint:{color:'#ff0000'}});
        const first=await mixed;
        const replaced=observe();
        source.replaceGeometry(geometry({height:20,base:40}));
        return [first,await replaced,gl.getError()];
      } finally {map.release(); map.data.release();canvas.remove();}
    }`,
  });
  expect(JSON.parse(result.split('### Result\n')[1].split('\n###')[0])).toEqual(
    [[255, 0], [255, 255], 0]
  );
});

it('keeps a wide screen-space stroke even across oblique multisampled surface triangles', async () => {
  const result = await call('browser_evaluate', {
    function: `async () => {
      const {createGlobeData}=await import('/src/index.ts');
      const canvas=document.createElement('canvas');
      canvas.style.cssText='width:860px;height:480px;position:fixed;inset:0';
      document.body.append(canvas);
      const globeData = await createGlobeData();
      const map=await globeData.createGlobeMap(canvas,{antialias:true,view:{lng:139.75,lat:35.67,z:1150,pitch:42,bearing:-12}});
      try {
        const painted=new Promise(resolve=>{const off=map.on('render',()=>{off();resolve()})});
        map.setGroundColor('#000000');
        await painted;
        const source=map.data.addSource({type:'vector',id:'road'});
        const ends=[[5,383],[155,348]].map(([x,y])=>map.unproject({x,y}));
        source.replaceGeometry({features:[{id:'road',properties:{}}],
          paths:[{kind:'line',feature:0,start:0,count:2}],
          coordinates:Float64Array.from(ends.flatMap(p=>[p.lng,p.lat,NaN]))});
        const measured=new Promise(resolve=>{
          const off=map.on('render',()=>{
            off();
            const gl=canvas.getContext('webgl2'),pixels=new Uint8Array(860*480*4);
            gl.readPixels(0,0,860,480,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            const widths=[];
            for(let x=30;x<143;x++){
              let width=0;
              for(let y=300;y<402;y++)if(pixels[4*((479-y)*860+x)]>128)width++;
              widths.push(width);
            }
            resolve([Math.min(...widths),Math.max(...widths)]);
          });
        });
        map.addLayer({id:'avenue',type:'line',source,paint:{width:21,color:'#ffffff'}});
        return await measured;
      } finally {map.release(); map.data.release();canvas.remove();}
    }`,
  });
  const [minimum, maximum] = JSON.parse(
    result.split('### Result\n')[1].split('\n###')[0]
  );
  // A 21 px stroke with this slope covers 21 or 22 pixels in a vertical section.
  expect(minimum).toBeGreaterThanOrEqual(20);
  expect(maximum).toBeLessThanOrEqual(23);
});

it('animates two buildings on independent clocks and picks their visible roofs and walls', async () => {
  const video = resolve(output, 'feature-heights.webm');
  await call('browser_start_video', {
    filename: video,
    size: { width: 640, height: 480 },
    fps: 15,
  });
  let result: string;
  try {
    result = await call('browser_evaluate', {
      function:
        "async () => (await import('/tests/feature-height-harness.ts')).observeBuildingPair()",
    });
  } finally {
    await call('browser_stop_video', {});
  }
  type Observations = Awaited<
    ReturnType<typeof import('./feature-height-harness.ts').observeBuildingPair>
  >;
  const data: Observations = JSON.parse(
    result.split('### Result\n')[1].split('\n###')[0]
  );
  const [a, b] = data.initial.map((x) => x.top),
    [high, mid] = data.animated.at(-1)!.map((x) => x.top);
  expect(high).toBeLessThan(mid - 3);
  expect(mid).toBeLessThan(b - 3);
  expect(
    data.animated.some(
      ([l, r]) =>
        l.top < a - 2 &&
        l.top > high + 2 &&
        Math.abs(r.top - b) < 2 &&
        l.roofId === 7 &&
        l.wallId === 7
    )
  ).toBe(true);
  expect(
    data.animated.some(
      ([l, r]) =>
        Math.abs(l.top - high) < 2 &&
        r.top < b - 2 &&
        r.top > mid + 2 &&
        r.roofId === '7' &&
        r.wallId === '7'
    )
  ).toBe(true);
  expect(Math.abs(data.combined[0].top - mid)).toBeLessThan(2);
  expect(data.combined[1].top).toBeGreaterThan(mid + 2);
  expect(Math.abs(data.cleared[1].top - mid)).toBeLessThan(2);
  expect(data.error).toBe(0);

  const { stdout } = await promisify(execFile)(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      video,
      '-vf',
      'fps=15,scale=160:120',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024 }
  );
  const tops: number[][] = [];
  for (
    let frame = 0;
    frame + 160 * 120 * 3 <= stdout.length;
    frame += 160 * 120 * 3
  ) {
    const pair = [120, 120];
    for (let y = 0; y < 120; y++)
      for (let x = 0; x < 160; x++) {
        const i = frame + (y * 160 + x) * 3,
          side = Number(x >= 80);
        if (stdout[i] > 120 && stdout[i + 1] < 65 && stdout[i + 2] < 65)
          pair[side] = Math.min(pair[side], y);
      }
    if (pair.every((y) => y < 120)) tops.push(pair);
  }
  expect(tops.some(([l, r]) => l < r - 3)).toBe(true);
  expect(new Set(tops.map((p) => p[0])).size).toBeGreaterThan(3);
  expect(new Set(tops.map((p) => p[1])).size).toBeGreaterThan(3);
});

it('animates 1024 opaque buildings with one scalar per building and one draw call per frame', async () => {
  const result = await call('browser_evaluate', {
    function:
      "async () => (await import('/tests/feature-height-harness.ts')).observeBuildingBatch()",
  });
  type Batch = Awaited<
    ReturnType<
      typeof import('./feature-height-harness.ts').observeBuildingBatch
    >
  >;
  const report: Batch = JSON.parse(
    result.split('### Result\n')[1].split('\n###')[0]
  );
  await writeFile(
    resolve(output, 'feature-batch.json'),
    JSON.stringify(report, null, 2)
  );
  expect(report.error).toBe(0);
  expect(report.meshBytes).toBe(report.features * 30 * 32);
  expect(report.defaultIndexBytes).toBe(0);
  expect(report.indexBytes).toBe(report.features * 30 * 2);
  expect(report.initialScales).toBe(report.features * 4);
  expect(report.meshDuringAnimation).toBe(0);
  expect(report.indicesDuringAnimation).toBe(0);
  expect(report.activeFrameBytes.length).toBeGreaterThan(0);
  expect(new Set(report.activeFrameBytes)).toEqual(
    new Set([report.features * 4])
  );
  expect(report.draws).toBe(report.frames);
});

it('wakes a dormant map at the next scheduled height and respects manual frame control', async () => {
  const result = await call('browser_evaluate', {
    function:
      "async () => (await import('/tests/feature-wakeup-harness.ts')).observeHeightWakeups()",
  });
  const { browser, manual } = JSON.parse(
    result.split('### Result\n')[1].split('\n###')[0]
  );
  expect(browser.waiting).toEqual({
    frames: 0,
    due: [5000],
    renders: 1,
    idles: 0,
  });
  expect(browser.before).toEqual(browser.waiting);
  expect(browser.first).toEqual({
    frames: 0,
    due: [9000],
    renders: 2,
    idles: 0,
    scale: 2,
  });
  expect(browser.last).toEqual({
    frames: 0,
    due: [],
    renders: 3,
    idles: 1,
    scale: 3,
  });
  expect(browser.armed.due).toEqual([30000]);
  expect(browser.lost).toMatchObject({ frames: 0, due: [] });
  expect(browser.restored.due).toEqual([30000]);
  expect(browser.disposed).toMatchObject({ frames: 0, due: [] });
  expect(manual.scheduled).toMatchObject({ frames: 1, due: [], idles: 0 });
  expect(manual.paused).toMatchObject({ frames: 0, due: [], idles: 0 });
});
