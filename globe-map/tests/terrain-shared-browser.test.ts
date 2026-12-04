// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { brotliDecompressSync } from 'node:zlib';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let vite: Awaited<ReturnType<typeof createServer>>;
let server: Awaited<ReturnType<typeof createConnection>>;
let client: Client;
let directory: string;
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  return (
    (result.content as { text?: string }[]).find((item) => item.text)?.text ??
    ''
  );
};
const evaluate = async (code: string) => {
  const text = await call('browser_evaluate', { function: code });
  return JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
};

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-shared-terrain-browser-'));
  vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [
      {
        name: 'recorded-road-input',
        configureServer(server) {
          server.middlewares.use(
            '/shared-measurement-roads.json',
            async (_req, res, next) => {
              try {
                const file = await readFile(
                  new URL(
                    './fixtures/vector/transportation-index.json.br',
                    import.meta.url
                  )
                );
                res.setHeader('Content-Type', 'application/json');
                res.end(brotliDecompressSync(file));
              } catch (error) {
                next(error);
              }
            }
          );
        },
      },
    ],
    ...fixtureDependencies('tests/browser.html'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
  });
  await vite.listen();
  server = await createConnection({
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH,
        args: [
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
          '--js-flags=--expose-gc',
        ],
      },
      contextOptions: { viewport: { width: 1220, height: 440 } },
    },
    outputDir: directory,
  });
  client = new Client({ name: 'terrain-shared', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  console.info(`Shared terrain browser records: ${directory}`);
});
afterAll(async () => {
  try {
    if (client) {
      try {
        await client.callTool({ name: 'browser_close', arguments: {} });
      } finally {
        await client.close();
      }
    }
  } finally {
    try {
      await server?.close();
    } finally {
      await vite?.close();
    }
  }
});

it('draws one registered road and elevation grid on two canvases with independent cameras and paint', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const result = await evaluate(`async () => {
    const {createGlobeData} = await import('/src/index.ts');
    const data = await createGlobeData();
    const roads = data.addSource({type:'vector',id:'roads'});
    const road = lat => ({
      features:[{id:'road', properties:{name:'Main Street'}}],
      paths:[{feature:0,kind:'line',start:0,count:2}],
      coordinates:Float64Array.of(-.04,lat,NaN,.04,lat,NaN),
    });
    roads.replaceGeometry(road(0));
    const bytes = new TextEncoder().encode('100,100\\n100,100');
    const job = data.heightGrids.createTxt(2,2,bytes.length);
    job.write(bytes);
    while (!job.step(100,4)) {}
    const samples = job.take(); job.release();
    const grid = data.heightGrids.createGrid(samples,{
      width:2,height:2,sampleLocation:'nodes',halo:0,tilingScheme:'equirectangular',
      bounds:{west:-1,east:1,north:1,south:-1},
    });
    const terrain = data.registerTerrain({sourceId:'hills', id:'local', revision:'1', verticalReference:'sphere', unit:'meters', data:grid});
    const maps = [], canvases = [], errors = [];
    const draw = (map, index) => new Promise(resolve => {
      const off = map.on('render', () => {
        off();
        const canvas = canvases[index], gl = canvas.getContext('webgl2');
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        let red = 0, green = 0;
        for (let i=0; i<pixels.length; i+=4) {
          if (pixels[i] > 100 && pixels[i] > 2*pixels[i+1]) red++;
          if (pixels[i+1] > 100 && pixels[i+1] > 2*pixels[i]) green++;
        }
        resolve({red,green,height:map.pickSurface({x:120,y:90})?.z, glError:gl.getError()});
      });
    });
    try {
      for (const lng of [-.02,.02]) {
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'width:240px;height:180px';
        document.body.append(canvas); canvases.push(canvas);
        const map = await data.createGlobeMap(canvas,{view:{lng,lat:0,z:3200,bearing:0}, stars:{enabled:false}});
        map.on('error',e => errors.push(e.message)); maps.push(map);
        map.setGroundColor('#000000');
        map.setTerrain(terrain);
        map.addLayer({id:'streets',type:'line',source:roads,paint:{width:6,color:lng<0?'#ff0000':'#00ff00'}});
      }
      const initial = await Promise.all(maps.map(draw));
      const updated = Promise.all(maps.map(draw));
      roads.replaceGeometry(road(2));
      const cleared = await updated;
      maps[0].release();
      const next = draw(maps[1],1);
      roads.replaceGeometry(road(0));
      return {initial,cleared,afterClose:await next,name:roads.getFeatureProperties('road').name,errors};
    } finally {
      maps.forEach(map => map.release()); grid.release(); samples.release(); data.release();
      canvases.forEach(canvas => canvas.remove());
    }
  }`);
  expect(result.errors).toEqual([]);
  expect(result.initial[0].red).toBeGreaterThan(100);
  expect(result.initial[0].green).toBe(0);
  expect(result.initial[1].green).toBeGreaterThan(100);
  expect(result.initial[1].red).toBe(0);
  for (const sample of result.initial) {
    expect(sample.height).toBeCloseTo(100, 0);
    expect(sample.glError).toBe(0);
  }
  for (const sample of result.cleared)
    expect([sample.red, sample.green]).toEqual([0, 0]);
  expect(result.afterClose.green).toBeGreaterThan(100);
  expect(result.name).toBe('Main Street');
});

it.each(['scalar', 'simd'] as const)(
  'renders identical %s legacy, shared and reused tile terrain, keeps a second map alive and releases all owners',
  async (wasm) => {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
    });
    try {
      const result = await evaluate(`async () => {
        const { createTestGlobe } = await import('/tests/globe-fixture.ts');
        const { setFixtureTerrain } = await import('/tests/registered-heights.ts');
        const { createHeightGridFactory } = await import('/src/height-grid-factory.ts');
        const factory = await createHeightGridFactory({ wasm: '${wasm}' });
        const geometry = { width: 2, height: 2, sampleLocation: 'nodes', halo: 0,
          tilingScheme: 'equirectangular', bounds: { west: -1, east: 1, north: 1, south: -1 } };
        const bytes = new TextEncoder().encode('5000,5000\\n5000,5000');
        const decoder = factory.createTxt(2, 2, bytes.length); decoder.write(bytes);
        while (!decoder.step(65536, 16384)) {}
        const raw = decoder.take(); decoder.release();
        const normalization = factory.createNormalize(raw, 5000, 5000);
        while (!normalization.step(16384)) {}
        const normalized = normalization.take(); normalization.release(); raw.release();
        const data = factory.createGrid(normalized, geometry);
        const grid = { sourceId: 'shared', id: 'flat', revision: '1', verticalReference: 'sphere', unit: 'meters', data };
        const errors = [], maps = [];
        document.body.style.display = 'flex'; document.body.style.gap = '12px';
        const a = window.harness.canvas, b = document.createElement('canvas');
        document.body.append(b);
        for (const canvas of [a, b]) {
          canvas.style.width = '600px'; canvas.style.height = '400px';
          const globe = await createTestGlobe(canvas, { heightGridFactory: factory, stars: { enabled: false },
            view: { lng: 0, lat: 0, z: 20000, bearing: 0, pitch: 0 } }, undefined);
          globe.map.on('error', error => errors.push(error.message)); maps.push(globe);
        }
        const paint = async (globe, action) => {
          let pixels, rendered = 0;
          const canvas = globe === maps[0] ? a : b, gl = canvas.getContext('webgl2');
          const off = globe.map.on('render', () => {
            rendered++;
            pixels = new Uint8Array(canvas.width * canvas.height * 4);
            gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          });
          try {
            const pending = new Promise(resolve => {
              const idle = globe.map.on('idle', () => { idle(); resolve(); });
            });
            await action(); globe.schedule(); await pending;
            let hash = 2166136261, colored = 0;
            for (let i = 0; i < pixels.length; i++) hash = Math.imul(hash ^ pixels[i], 16777619) >>> 0;
            for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i+1] + pixels[i+2] > 100) colored++;
            return { hash, colored, rendered, pick: globe.map.pickSurface({ x: 300, y: 200 }),
              terrain: globe.map.getTerrainState(), glError: gl.getError() };
          } finally { off(); }
        };
        window.sharedTerrainRuntime = { factory, maps, paint, errors, data };
        const baseline = await paint(maps[0], () => setFixtureTerrain(maps[0].map, {
          sourceId: 'shared', id: 'flat', revision: '1', verticalReference: 'sphere', unit: 'meters',
          ...geometry, values: new Float32Array(4).fill(5000), validity: new Uint8Array(4).fill(1),
        }));
        const shared = await paint(maps[0], () => {
          const descriptor = factory.createGrid(normalized, geometry);
          try {
            setFixtureTerrain(maps[0].map, {
              sourceId: 'sample', id: 'hill', revision: '1',
              verticalReference: 'sphere', unit: 'meters', data: descriptor,
            });
          } finally {
            descriptor.release();
          }
        });
        const sharedAgain = await paint(maps[0], () => setFixtureTerrain(maps[0].map, { ...grid, revision: 'same payload' }));
        const second = await paint(maps[1], () => {
          const terrain = maps[1].map.data.registerTerrain(grid);
          try { maps[1].map.setHeightScene({ verticalReference: 'sphere', terrain, corrections: [] }); }
          finally { terrain.release(); }
        });
        const tileGeometry = { width: 2, height: 2, tilingScheme: 'web-mercator', sampleLocation: 'nodes' };
        const tileInputs = [{ z: 0, x: 0, y: 0, samples: normalized,
          bounds: { west: -180, north: 85.05112877980659, east: 180, south: -85.05112877980659 } }];
        const previousTiles = factory.createTiles(tileGeometry, tileInputs, null);
        while (!previousTiles.step(4)) {}
        const reused = factory.createTiles(tileGeometry, tileInputs, previousTiles);
        while (!reused.step(4)) {}
        const reuse = reused.info(); reused.release();
        const tiles = await paint(maps[0], async () => {
          const prepared = factory.createTiles(tileGeometry, tileInputs, previousTiles);
          try {
            while (!prepared.step(16384))
              await new Promise(resolve => setTimeout(resolve, 0));
            const descriptor = prepared.getGrid(0);
            if (descriptor !== null) {
              try {
                setFixtureTerrain(maps[0].map, {
                  sourceId: 'sample', id: 'tile', revision: '1',
                  verticalReference: 'sphere', unit: 'meters', data: descriptor,
                });
              } finally {
                descriptor.release();
              }
            }
          } finally {
            prepared.release();
          }
        });
        previousTiles.release(); normalized.release();
        factory.release();
        const afterRoot = await paint(maps[0], () => {});
        return { baseline, shared, sharedAgain, second, tiles, reuse, afterRoot, errors,
          sameHeap: maps[0].core.memory === maps[1].core.memory,
          memory: maps[0].core.getElevationMemory(), grids: maps[0].core.getHeightGridMemory() };
      }`);
      expect(result.sameHeap).toBe(true);
      expect(result.errors).toEqual([]);
      for (const frame of [
        result.baseline,
        result.shared,
        result.sharedAgain,
        result.second,
        result.tiles,
        result.afterRoot,
      ]) {
        expect(frame.rendered).toBeGreaterThan(0);
        expect(frame.colored).toBeGreaterThan(1000);
        expect(frame.hash).toBe(result.baseline.hash);
        expect(frame.pick.z).toBeCloseTo(5000, 0);
        expect(frame.terrain).toMatchObject({
          active: true,
          minimumMeters: 5000,
          maximumMeters: 5000,
        });
        expect(frame.glError).toBe(0);
      }
      expect(result.reuse).toMatchObject({
        status: 1,
        reusedGrids: 1,
        descriptorValidations: 0,
        copiedInterior: 0,
        copiedBoundary: 0,
      });
      expect(result.memory).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 2,
        sampleBytes: 20,
      });
      expect(result.grids).toMatchObject({
        descriptors: 2,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 40,
      });
      await call('browser_take_screenshot', {
        filename: join(directory, `${wasm}-shared.png`),
      });
      const released = await evaluate(`async () => {
        const r = window.sharedTerrainRuntime, core = r.maps[1].core;
        r.maps[0].map.release();
        const afterFirst = await r.paint(r.maps[1], () => {}), memory = core.getElevationMemory();
        r.maps[1].map.release();
        return { afterFirst, memory, elevation: core.getElevationMemory(), grids: core.getHeightGridMemory(), errors: r.errors };
      }`);
      expect(released.afterFirst.hash).toBe(result.baseline.hash);
      expect(released.afterFirst.pick.z).toBeCloseTo(5000, 0);
      expect(released.memory.sampleReferences).toBe(1);
      expect(released.elevation.currentBytes).toBe(0);
      expect(Object.values(released.grids).every((value) => value === 0)).toBe(
        true
      );
      expect(released.errors).toEqual([]);
      await writeFile(
        join(directory, `${wasm}.json`),
        JSON.stringify({ result, released }, null, 2)
      );
    } finally {
      await call('browser_evaluate', {
        function: `() => {
        const r = window.sharedTerrainRuntime;
        if (r) { for (const globe of r.maps) globe.map.release(); r.factory.release(); }
      }`,
      });
    }
  }
);

it('measures separate heaps, shared elevation and one shared dataset across overlapping and disjoint views', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const measurements = [];
  for (const overlap of [true, false])
    for (const count of [1, 2, 4]) {
      const group = [];
      for (const mode of ['separate', 'shared-samples', 'shared-data']) {
        const row = await evaluate(
          `async () => (await import('/tests/shared-data-measurement.ts')).measureSharedData(${JSON.stringify(mode)},${count},${overlap})`
        );
        measurements.push(row);
        group.push(row);
        expect(row.builds).toBe(15 * (mode === 'shared-data' ? 1 : count));
        expect(row.elevationBytes).toBe(
          5120 * (mode === 'separate' ? count : 1)
        );
        expect(row.retainedInputBytes).toBe(0);
        expect(row.decodes).toBe(row.requests);
        expect(row.frames).toBeGreaterThanOrEqual(count * 6);
        expect(Math.min(...row.gpu)).toBeGreaterThan(0);
      }
      expect(group[0].roadBytes).toBe(group[2].roadBytes * count);
      expect(group[1].roadBytes).toBe(group[0].roadBytes);
      expect(group[2].requests).toBe(group[2].distinct);
      if (overlap) expect(group[0].requests).toBe(group[2].requests * count);
    }
  await writeFile(
    join(directory, 'shared-data-measurements.json'),
    JSON.stringify(measurements, null, 2)
  );
}, 180000);

it('draws shared moving markers against each selected terrain and switches only one canvas to playback', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const result = await evaluate(`async()=>{
    const {createGlobeData}=await import('/src/index.ts');
    const data=await createGlobeData(), maps=[], canvases=[];
    const source=data.addSource({id:'cars',type:'points'});
    source.add([{id:'car',lng:0,lat:0,z:20,placement:{mode:'relative-to-terrain'}}]);
    const icon=await data.addIcon({id:'vehicle',image:new ImageData(new Uint8ClampedArray([255,0,0,255]),1,1)});
    const history=data.createPointHistory([{kind:'sample',id:'car',utcTimeMs:0,endUtcTimeMs:null,segment:null,
      point:{id:'car',lng:-.012,lat:0,z:500,attributes:{}}}]);
    const sample=(map,i)=>new Promise((resolve,reject)=>{
      const fail=map.on('error',e=>{stop();fail();reject(e);});
      const stop=map.on('idle',()=>{
        stop();fail();
        const p=map.getPointView(source),state=p.getPointHeight('car'),gl=canvases[i].getContext('webgl2');
        const screen=map.project(state.position);
        const pixel=new Uint8Array(4);
        gl.readPixels(Math.floor(screen.x),canvases[i].height-1-Math.floor(screen.y),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        resolve({height:state.position.z,ground:map.pickSurface(screen)?.z,lng:p.getPoint('car').lng,red:pixel[0]>200 && pixel[1]<30 && pixel[2]<30});
      });
    });
    const both=()=>Promise.all(maps.map(sample));
    try {
      for (const altitude of [80,260]) {
        const canvas=document.createElement('canvas'); canvas.style.cssText='width:240px;height:180px';
        document.body.append(canvas);canvases.push(canvas);
        const map=await data.createGlobeMap(canvas,{antialias:false,stars:{enabled:false},lighting:{mode:'none'},
          view:{lng:0,lat:0,z:10000,bearing:0}});maps.push(map);
        const ground=data.registerTerrain({sourceId:'survey',id:'hill',revision:String(altitude),unit:'meters',
          verticalReference:'sphere',width:2,height:2,sampleLocation:'nodes',halo:0,tilingScheme:'equirectangular',
          bounds:{west:-1,east:1,north:1,south:-1},values:new Float32Array(4).fill(altitude),validity:new Uint8Array(4).fill(1)});
        map.setTerrain(ground);ground.release();map.setGroundColor('#000000');
        map.addLayer({id:'cars',type:'icons',source,style:{image:icon,width:18,height:18}});
      }
      const first=await both();
      const moved=both();source.update({id:'car',lng:.014});const movement=await moved;
      const selected=sample(maps[0],0);maps[0].getPointView(source).createHistoryDisplay().seek(history,0);
      const past=await selected;
      const latest=sample(maps[1],1);maps[0].release();source.update({id:'car',lng:.018});
      return {first,movement,past,latest:await latest};
    } finally {maps.forEach(m=>m.release());data.release();canvases.forEach(c=>c.remove());}
  }`);
  for (const pair of [result.first, result.movement]) {
    for (const point of pair)
      expect(point.height - point.ground).toBeCloseTo(20, 0);
    expect(pair[1].height - pair[0].height).toBeCloseTo(180, 0);
    expect(pair.map((row: { red: boolean }) => row.red)).toEqual([true, true]);
  }
  for (const row of result.movement) expect(row.lng).toBeCloseTo(0.014, 8);
  expect(result.past).toMatchObject({ height: 500, red: true });
  expect(result.past.lng).toBeCloseTo(-0.012, 8);
  expect(result.latest.lng).toBeCloseTo(0.018);
  expect(result.latest.red).toBe(true);
});
