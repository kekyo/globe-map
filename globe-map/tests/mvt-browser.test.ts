// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createConnection } from '@playwright/mcp';
import { createServer } from 'vite';
import { expect, it, onTestFinished } from 'vitest';
import { fixtureDependencies } from './vite-fixture.ts';
import { decodeVideoFrames } from './interpolation-ui-video.ts';
import { stationTile } from './station-tile.ts';

const openMvtBrowser = async (exposeGc = false) => {
  const vite = await createServer({
    configFile: false,
    ...fixtureDependencies('tests/browser.html'),
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  });
  onTestFinished(() => vite.close());
  await vite.listen();
  const server = await createConnection({
    capabilities: ['core', 'devtools'],
    outputDir: resolve('artifacts/mvt-browser'),
    browser: {
      browserName: 'chromium',
      isolated: true,
      contextOptions: {
        viewport: { width: 800, height: 600 },
        deviceScaleFactor: 1,
      },
      launchOptions: {
        headless: true,
        args: [
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
          ...(exposeGc ? ['--js-flags=--expose-gc'] : []),
        ],
      },
    },
  });
  onTestFinished(() => server.close());
  const client = new Client({ name: 'mvt-browser', version: '1' });
  onTestFinished(() => client.close());
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // The basemap scenario waits for several complete selections and restyles on software WebGL.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 180_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.content as { text: string }[])[0].text;
  };
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const evaluate = async (script: string) => {
    const result = await call('browser_evaluate', { function: script });
    return JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
  };
  return Object.assign(evaluate, { call });
};

it('reuses recently hidden map labels and releases old textures on a long pan', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { createMvtLabelDisplay } = await import('/src/mvt-label-display.ts');
    const { mvtTheme } = await import('/src/mvt-theme.ts');
    const gl = document.createElement('canvas').getContext('webgl2');
    const create = gl.createTexture.bind(gl), drop = gl.deleteTexture.bind(gl);
    let uploads = 0, deletes = 0;
    gl.createTexture = () => { uploads++; return create(); };
    gl.deleteTexture = (texture) => { deletes++; drop(texture); };
    const display = createMvtLabelDisplay(gl);
    const style = mvtTheme('light').style('place', {});
    const camera = { core: {}, viewport: () => ({width:300,height:150}),
      unproject: () => null, projectLine: () => ({x:150,y:75,inverseDepth:1}) };
    const frame = { values: () => new Float32Array(41) };
    const draw = (text) => {
      const caption = { source: {sourceLayer:'place',id:text}, text, style,
        at:{lng:0,lat:0}, priority:0, marker:false, length:Infinity };
      display.render(camera, frame, [{ captions:[caption] }], '#fff',
        {placement:'visible',rotation:'viewport'}, 1, {mode:'ground'}, 0, false);
      return display.placements().map((p) => p.text);
    };
    draw('駅前'); draw('市街地');
    const returned = draw('駅前'), shortUploads = uploads;
    for(let i=0;i<200;i++) draw(String(i));
    const live = uploads-deletes;
    display.lose();
    return {returned,shortUploads,live,remaining:uploads-deletes};
  }`);
  expect(result.returned).toEqual(['駅前']);
  expect(result.shortUploads).toBe(2);
  expect(result.live).toBeLessThanOrEqual(129);
  expect(result.remaining).toBe(0);
});

it('draws a tiled polygon around its hole and draws the companion point icon before idle', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const map=await harness.mount({view:{lng:-45,lat:12,z:11000000,bearing:0,pitch:0},lighting:{mode:'none'}});
    map.setGroundColor('#112233');
    const image=await harness.whiteIcon();
    const source=map.data.addSource({id:'survey',type:'mvt-xyz',urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}',maxZoom:0});
    map.addLayer({id:'areas',type:'fill',source,sourceLayer:'survey areas',paint:{color:'#00cc77'}});
    map.addLayer({id:'streams',type:'line',source,sourceLayer:'water',paint:{color:'#ff0000',width:8,lines:'lines'}});
    map.addLayer({id:'pins',type:'icons',source,sourceLayer:'survey areas',style:{image,width:18,height:18}});
    const errors=[];
    map.on('error',e=>errors.push(e.message));
    const pixels=await new Promise(resolve=>{
      const off=map.on('idle',()=>{
        off();
        const samples=[[-25,5],[-60,5],[-52.55859375,36.59788913],[-39.375,63.70472243]].map(([lng,lat])=>{const p=map.project({lng,lat});return [p.x,p.y];});
        resolve(harness.sample(samples));
      });
    });
    return {pixels,dataCount:source.getState().dataCount,errors};
  }`);
  expect(result).toEqual({
    pixels: [
      [0, 204, 119, 255],
      [17, 34, 51, 255],
      [255, 255, 255, 255],
      [255, 0, 0, 255],
    ],
    dataCount: 4,
    errors: [],
  });
});

// One display consumes the complete inventory, including mixed-geometry layers which no built-in theme names.
it('draws a complete MVT basemap and restyles or filters the same source in place', async () => {
  const evaluate = await openMvtBrowser();
  const data = await evaluate(`async () => {
  const map = await harness.mount({
    view: { lng: -45, lat: 12, z: 11000000, bearing: 0, pitch: 0 },
    lighting: { mode: 'none' },
  });
  const errors = [];
  map.on('error', (e) => errors.push(e.message));
  const source = map.data.addSource({
    id: 'survey',
    type: 'mvt-xyz',
    urlTemplate: '/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}',
    maxZoom: 0,
    attributions: [{ text: 'Survey' }],
  });
  const theme = {
    background: '#112233',
    layers: {
      'survey areas': {
        fillColor: '#00cc77',
        pointColor: '#ff0000',
        pointRadius: 5,
        textColor: '#ff00ff',
        textSize: 20,
        labelFields: ['survey'],
      },
    },
  };
  const base = map.addLayer({ id: 'base', source, type: 'mvt', theme });
  const idle = () =>
    new Promise((resolve) => {
      const off = map.on('idle', () => {
        off();
        resolve();
      });
    });
  const pixel = (lng, lat) => {
    const p = map.project({ lng, lat });
    return harness.sample([[p.x, p.y]])[0].slice(0, 3);
  };
  await idle();
  const first = [pixel(-25, 5), pixel(-60, 5), pixel(-52.55859375, 36.59788913)];
  const anchor = map.project({ lng: -52.55859375, lat: 36.59788913 });
  const area = [];
  for (let dy = -30; dy <= 20; dy++)
    for (let dx = -55; dx <= 55; dx++) area.push([anchor.x + dx, anchor.y + dy]);
  const magenta = harness
    .sample(area)
    .filter(([r, g, b]) => r > 170 && g < 100 && b > 170).length;
  const ids = source.getFeatureIds('survey areas', 0, 100);
  const original = ids.map((id) => source.getFeature('survey areas', id)?.originalId);
  const oldView = map.getView();
  map.setView({ lng: -52.55859375, lat: 36.59788913, z: 25000 });
  await idle();
  const p = map.project({ lng: -52.55859375, lat: 36.59788913 });
  const close = harness
    .sample([
      [p.x, p.y],
      [p.x + 30, p.y],
    ])
    .map((c) => c.slice(0, 3));
  map.setView(oldView);
  await idle();
  base.setTheme({...theme,layers:{'survey areas':{...theme.layers['survey areas'],filter:['!=',['geometry-type'],'polygon']}}});
  await idle();
  const withoutPolygons=pixel(-25,5);
  base.setFilter({ exclude: ['survey areas'] });
  await idle();
  const filtered = pixel(-25, 5),
    remaining = source.getFeatureIds('water', 0, 10).length;
  base.setFilter(null);
  base.setTheme('dark');
  await idle();
  const dark = pixel(-60, 5);
  const manual = map.addLayer({
    id: 'overlay',
    type: 'fill',
    source,
    sourceLayer: 'survey areas',
    paint: { color: '#cc00cc' },
  });
  await idle();
  const over = pixel(-25, 5),
    layers = map.getLayers().map((l) => [l.id, l.type]);
  base.release();
  await idle();
  const independent = source.getFeatureIds('survey areas', 0, 10).length;
  manual.release();
  source.release();
  return {
    first,
    withoutPolygons,
    close,
    magenta,
    original,
    filtered,
    remaining,
    dark,
    over,
    layers,
    independent,
    errors,
  };
}`);
  expect(data).toMatchObject({
    original: [9, 10, 11],
    filtered: [17, 34, 51],
    withoutPolygons: [17, 34, 51],
    remaining: 1,
    over: [204, 0, 204],
    layers: [
      ['base', 'mvt'],
      ['overlay', 'fill'],
    ],
    independent: 3,
    errors: [],
  });
  expect(data.dark).not.toEqual([17, 34, 51]);
  expect(data.magenta).toBeGreaterThan(3);
  expect(data.first.slice(0, 2)).toEqual([
    [0, 204, 119],
    [17, 34, 51],
  ]);
  const red = ([r, g, b]: number[]) => r > 220 && g < 30 && b < 30;
  expect(red(data.first[2])).toBe(true);
  expect(red(data.close[0])).toBe(true);
  expect(red(data.close[1])).toBe(false);
}, 180_000);

it('separates rails, footways and service roads by their painted line patterns', async () => {
  const evaluate = await openMvtBrowser();
  const results = await evaluate(`async () => {
    const { paintTestTile } = await import('/tests/mvt-cartography-fixture.ts');
    const lines = ['rail','footway','service','rail'].map((kind,i) => ({
      kind:'line', properties:i===3?{kind,service:'siding'}:{kind}, points:[[-5,8+10*i],[135,8+10*i]],
    }));
    const result = [];
    for (const theme of ['light','dark']) {
      for (const [z,view] of [[16,{z:16,x:0,y:0}],[15,{z:16,x:1,y:0}],[11,{z:11,x:0,y:0}]]) {
        const pixel = await paintTestTile({streets:lines},theme,z,view);
        const factor = 2**(view.z-z), background = pixel(50,0);
        const rows = [8,18,28,38].map(y=>Array.from({length:128},(_,x)=>pixel(x,y*factor)));
        result.push({detail:view.z>=14, railColors:new Set(rows[0]).size,
          railContinuous:!rows[0].includes(background), footGaps:rows[1].includes(background),
          footVisible:rows[1].some(c=>c!==background), serviceSolid:new Set(rows[2]).size===1 && rows[2][0]!==background,
          sidingSolid:new Set(rows[3]).size===1 && rows[3][0]!==background});
      }
    }
    return result;
  }`);
  for (const row of results) {
    expect(row.sidingSolid).toBe(true);
    expect(row.railContinuous && row.footVisible && row.serviceSolid).toBe(
      true
    );
    if (row.detail) {
      expect(row.railColors).toBeGreaterThan(1);
      expect(row.footGaps).toBe(true);
    } else expect(row.railColors).toBe(1);
  }
});

it('shares one dash setting across a run of footways and restores a solid service road', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { paintTestTile } = await import('/tests/mvt-cartography-fixture.ts');
    const proto = CanvasRenderingContext2D.prototype, original = proto.setLineDash;
    let dashChanges = 0;
    proto.setLineDash = function(pattern) {
      if (pattern.length) dashChanges++;
      return original.call(this,pattern);
    };
    try {
      const streets = ['footway','footway','footway','service'].map((kind,i)=>({
        properties:{kind},kind:'line',points:[[0,10+10*i],[128,10+10*i]],
      }));
      const pixel = await paintTestTile({streets},'light',16);
      const distinct = y => new Set(Array.from({length:100},(_,x)=>pixel(x,y))).size;
      return {dashChanges, rows:[10,20,30,40].map(distinct)};
    } finally { proto.setLineDash = original; }
  }`);
  expect(result.rows.slice(0, 3).every((n: number) => n > 1)).toBe(true);
  expect(result.rows[3]).toBe(1);
  expect(result.dashChanges).toBe(1);
});

it('distinguishes adjacent residential, commercial and green areas with a road above them', async () => {
  const evaluate = await openMvtBrowser();
  const results = await evaluate(`async () => {
    const { paintTestTile } = await import('/tests/mvt-cartography-fixture.ts');
    const land = ['residential','commercial','park','forest','grass'].map((kind,i)=>({
      properties:{kind},kind:'outer',points:[[25*i,10],[25*i+25,10],[25*i+25,110],[25*i,110]],
    }));
    const streets = [{properties:{kind:'primary'},kind:'line',points:[[0,60],[128,60]]}];
    const result = [];
    for (const theme of ['light','dark',{layers:{land:{fillColor:'#aaffaa'}}}]) {
      const pixel = await paintTestTile({land,streets},theme,16);
      result.push({areas:land.map((_,i)=>pixel(25*i+10,30)),road:pixel(10,60)});
    }
    return result;
  }`);
  for (const { areas, road } of results.slice(0, 2)) {
    expect(new Set(areas).size).toBe(5);
    expect(areas).not.toContain(road);
    const green = (color: string) => parseInt(color.slice(3, 5), 16);
    expect(green(areas[3])).toBeLessThan(green(areas[2]));
    expect(green(areas[2])).toBeLessThan(green(areas[4]));
  }
  expect(results[2].areas).toEqual(Array(5).fill('#aaffaa'));
});

it('joins level roads and carries the upper road edges through bridges and tunnels', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { paintTestTile } = await import('/tests/mvt-cartography-fixture.ts');
    const street = (points, attrs={}) => ({kind:'line',properties:{kind:'primary',...attrs},points});
    const streets = [street([[83,8],[83,120]],{bridge:true}),street([[19,8],[19,64]]),
      street([[49,8],[49,120]]),street([[-10,64],[138,64]]),
      street([[109,8],[109,120]],{tunnel:true})];
    const theme={background:'#123456',layers:{streets:{lineColor:'#fff1c4',lineWidth:12}}};
    const pixel=await paintTestTile({streets},theme,16);
    const explicit=await paintTestTile({streets:[
      street([[64,0],[64,128]],{bridge:true,layer:'2'}),street([[0,64],[128,64]],{bridge:true,layer:1})
    ]},theme,16);
    const left=await paintTestTile({streets},theme,15,{z:16,x:0,y:1});
    const right=await paintTestTile({streets},theme,15,{z:16,x:1,y:1});
    return {joined:[[19,59],[24,64],[49,59],[54,64]].map(([x,y])=>pixel(x,y)),
      upper:[pixel(83,69),pixel(114,64),explicit(64,69)],
      edges:[pixel(88,64),pixel(109,69),explicit(69,64)],
      border:[left(127,0),right(0,0)], outside:pixel(70,71)};
  }`);
  expect([...result.joined, ...result.upper, ...result.border]).toEqual(
    Array(9).fill('#fff1c4')
  );
  expect(result.edges).not.toContain('#fff1c4');
  expect(result.edges).not.toContain('#123456');
  expect(result.outside).toBe('#123456');
});

it('paints another child from resident map shapes without reopening unused feature attributes', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { drawMvtTile } = await import('/src/mvt-cartography.ts');
    const { mvtTheme } = await import('/src/mvt-theme.ts');
    const address = {z:0,x:0,y:0};
    const features = [{id:'road',properties:{class:'primary'}}];
    let reads = 0;
    const tile = {part:{group:'transportation',data:{
      space:{...address,extent:4096,projection:'web-mercator'},
      get features(){ reads++; return features; },
      coordinates:new Float64Array([0,1500,0,4096,1500,0]),
      paths:[{kind:'line',feature:0,start:0,count:2,component:[0]}]}},
      tilePoints:new Float64Array(),points:[],featureCount:1,originalIds:new Map()};
    const layers = new Map([['transportation',tile]]), theme = mvtTheme('light');
    const parent = await drawMvtTile(layers,theme,address,256,0,'flat');
    parent.image.close(); reads=0;
    const child = await drawMvtTile(layers,theme,{z:1,x:1,y:0},256,0,'flat');
    child.image.close();
    return {reads, paths:child.painted.map(p=>p.source.id)};
  }`);
  expect(result.paths).toEqual(['road']);
  expect(result.reads).toBe(0);
});

it('limits child tile styling to nearby geometry and retains wide strokes from outside the tile', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { drawMvtTile } = await import('/src/mvt-cartography.ts');
    const { mvtTheme } = await import('/src/mvt-theme.ts');
    const levels=[25,80,127], source={z:15,x:0,y:0,extent:128,projection:'web-mercator'};
    const tile={part:{group:'streets',data:{space:source,
      features:levels.map(y=>({id:y,properties:{kind:'primary',y}})),
      paths:levels.map((_,i)=>({kind:'line',feature:i,start:2*i,count:2})),
      coordinates:Float64Array.from(levels.flatMap(y=>[0,y,0,128,y,0]))}},
      tilePoints:new Float64Array()};
    const theme=mvtTheme({layers:{streets:{lineWidth:120}}});
    const reads=[],style=theme.style;
    theme.style=(name,attrs,z)=>{reads.push(attrs.y);return style(name,attrs,z);};
    const result=await drawMvtTile(new Map([['streets',tile]]),theme,{z:16,x:0,y:0},128,0,'flat');
    result.image.close();
    return {ids:result.painted.map(p=>p.source.id),reads};
  }`);
  expect(result.ids).toEqual([25, 80]);
  expect(result.reads).toEqual([25, 80]);
});

it('places text for label-only layers and keeps crowded POI symbols with their visible names', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {drawMvtTile,layoutMvtCaptions,paintMvtLabel} = await import('/src/mvt-cartography.ts');
    const {mvtTheme} = await import('/src/mvt-theme.ts');
    const address = {z:0,x:0,y:0};
    const points = (positions) => ({
      part: {data:{features:positions.map((p,i)=>({id:i,properties:{name:'Test'}})),
        paths:[],coordinates:new Float64Array(),space:{...address,extent:128}}},
      tilePoints:Float64Array.from(positions.flatMap(([x,y],i)=>[i,x,y])),
    });
    const style={pointColor:'#ff0000',pointRadius:2,textColor:'#ff00ff',textSize:10};
    const theme=mvtTheme({background:'#112233',layers:{place_labels:style,pois:style}});
    const tile=await drawMvtTile(new Map([['place_labels',points([[70,35]])],
      ['pois',points([[20,90],[25,90],[101,90]])]]), theme, address,128,0);
    const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
    const ctx=canvas.getContext('2d');ctx.drawImage(tile.image,0,0);tile.image.close();
    const placed=layoutMvtCaptions(ctx,[tile],p=>({x:(p.lng+180)/360*128,y:(1-Math.asinh(Math.tan(p.lat*Math.PI/180))/Math.PI)*64,inverseDepth:0.25}),128,128,{rotation:'auto',placement:'fixed'},null);
    for(const label of placed){
      ctx.save();ctx.translate(label.x,label.y);ctx.rotate(label.angle);
      paintMvtLabel(ctx,label,theme.halo);ctx.restore();
    }
    const {data}=ctx.getImageData(0,0,128,128);
    const pixel=(x,y)=>Array.from(data.slice((y*128+x)*4,(y*128+x)*4+3));
    let textPixels=0;
    for(let p=0;p<128*60*4;p+=4) if(data[p]>190 && data[p+1]<80 && data[p+2]>190) textPixels++;
    return {placements:placed.map(p=>[p.source.sourceLayer,p.source.id,p.kind,p.inverseDepth,p.corners.length]),place:pixel(70,35),poi:[20,25,101].map(x=>pixel(x,90)),textPixels};
  }`);
  expect(result.placements.filter((p: unknown[]) => p[2] === 'marker')).toEqual(
    [
      ['pois', 0, 'marker', 0.25, 4],
      ['pois', 2, 'marker', 0.25, 4],
    ]
  );
  expect(result.textPixels).toBeGreaterThan(5);
  expect(result.place).toEqual([17, 34, 51]);
  expect(result.poi).toEqual([
    [255, 0, 0],
    [17, 34, 51],
    [255, 0, 0],
  ]);
});

it('publishes inspected features at completion and honors TileJSON inventory and zoom ranges', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const map = await harness.mount({view:{lng:0,lat:0,z:12000000,bearing:0,pitch:0},lighting:{mode:'none'}});
    const fetchTile=window.fetch.bind(window);
    window.fetch=async(input,init)=>{
      if(String(input).endsWith('catalog.json')) return Response.json({
        tilejson:'3.0.0',minzoom:0,maxzoom:0,
        tiles:['/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}'],
        vector_layers:[{id:'survey areas'},{id:'water',minzoom:1,maxzoom:1}],
      });
      return await fetchTile(input,init);
    };
    const source=map.data.addSource({id:'catalog',type:'mvt-xyz',tileJsonUrl:'/catalog.json'});
    const completed=[];
    source.observeState().subscribe(()=>{
      if(!source.getState().loading) completed.push(source.getFeatureIds('survey areas',0,10).length);
    });
    map.addLayer({id:'map',type:'mvt',source});
    await new Promise(done=>{const off=map.on('idle',()=>{off();done();});});
    return {completed,counts:['survey areas','water','contours'].map(n=>source.getFeatureIds(n,0,10).length)};
  }`);
  expect(result.counts).toEqual([3, 0, 0]);
  expect(result.completed.length).toBeGreaterThan(0);
  expect(result.completed).not.toContain(0);
});

it.each([
  { mode: 'extruded', height: 80, workers: 1 },
  { mode: 'flat', height: 80, workers: 0 },
  { mode: 'extruded', height: 0, workers: 1 },
])(
  'highlights only the chosen $mode footprint on the next frame with $height m fallback',
  async ({ mode, height, workers }) => {
    const evaluate = await openMvtBrowser();
    const bytes = Array.from(stationTile(2048, 2048));
    const result = await evaluate(`async () => {
    const ll=(x,y)=>({lng:(8192+x/4096)/16384*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const map=await harness.mount({view:{...ll(2048,2048),z:1100,bearing:0,pitch:0},lighting:{mode:'none'}});
    const original=window.fetch.bind(window);
    window.fetch=async (url,init)=>String(url).includes('/concourse/')
      ? new Response(String(url).endsWith('/14/8192/8192')?Uint8Array.from(${JSON.stringify(bytes)}):new Uint8Array())
      : await original(url,init);
    const source=map.data.addSource({id:'station',type:'mvt-xyz',workerCount:${workers},urlTemplate:'/concourse/{z}/{x}/{y}',maxZoom:14});
    const ready=new Promise(done=>{const off=map.on('idle',()=>{off();done();});});
    const theme={background:'#101010',layers:{buildings:{fillColor:'#ff0000'}}};
    const layer=map.addLayer({id:'map',source,type:'mvt',buildingMode:'${mode}',fallbackHeightMeters:${height},
      filter:{include:['buildings']},tileFadeDurationMs:0,theme});
    await ready;
    const points=[[2048,2048],[2288,2268],[2048,2118]].map(([x,y])=>map.project(ll(x,y)));
    const [a,b]=points.map(p=>layer.pickBuilding(p)?.footprintId);
    let loads=0,jobs=0;
    const unsubscribe=source.observeState().subscribe(()=>{if(source.getState().loading)loads++;});
    const send=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(...args){jobs++;return send.apply(this,args);};
    const frame=action=>new Promise(done=>{
      const off=map.on('render',()=>{
        off();
        const colors=harness.sample(points.map(p=>[p.x,p.y])).map(([r,g,b])=>
          g>120&&g>r*2?'green':b>120&&b>r*2?'blue':r>120?'red':'ground');
        done(colors);
      });
      action();
    });
    try {
      const frames=[];
      frames.push(await frame(()=>layer.setBuildingHighlight(a,'#00ff00')));
      frames.push(await frame(()=>layer.setBuildingHighlight(b,'#00ff00')));
      frames.push(await frame(()=>layer.setBuildingHighlight(b,'#0000ff')));
      frames.push(await frame(()=>{
        layer.setBuildingHighlight(a,'#00ff00');
        layer.setBuildingHighlight(null);
      }));
      frames.push(await frame(()=>layer.setTheme({...theme,buildingHighlight:{footprintId:a,color:'#0000ff'}})));
      frames.push(await frame(()=>layer.setTheme(theme)));
      return {frames,loads,jobs,error:document.querySelector('canvas').getContext('webgl2').getError()};
    } finally {Worker.prototype.postMessage=send;unsubscribe();}
  }`);
    expect(result.frames).toEqual([
      ['green', 'red', 'ground'],
      ['red', 'green', 'ground'],
      ['red', 'blue', 'ground'],
      ['red', 'red', 'ground'],
      ['blue', 'red', 'ground'],
      ['red', 'red', 'ground'],
    ]);
    expect(result.loads).toBe(0);
    expect(result.jobs).toBe(0);
    expect(result.error).toBe(0);
  }
);

it('draws measured roofs and walls above their footprints and applies a fallback only to unmeasured buildings', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const ll = (x,y) => ({lng:(8192+x/4096)/16384*360-180,
      lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const map=await harness.mount({view:{lng:ll(2048,2048).lng,lat:ll(2048,2048).lat-680*Math.tan(46*Math.PI/180)/111319,z:680,bearing:0,pitch:46},lighting:{mode:'none'}});
    const bytes=await (await fetch('/tests/fixtures/mvt/streets-and-buildings.mvt')).arrayBuffer();
    const original=window.fetch.bind(window);let reads=0;
    window.fetch=async(url,init)=>{if(!String(url).includes('/scene/'))return await original(url,init);
      const center=String(url).endsWith('/14/8192/8192');if(center)reads++;return new Response(center?bytes:new Uint8Array());};
    const source=map.data.addSource({id:'scene',type:'mvt-xyz',urlTemplate:'/scene/{z}/{x}/{y}',maxZoom:14});
    const style={fillColor:'#ff1010'},theme={background:'#112233',layers:{building:style,buildings:style}};
    const options={id:'map',type:'mvt',source,theme,tileFadeDurationMs:0,filter:{include:['building','buildings']}};
    const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});
    const above=(x)=>{
      const center=map.project(ll(x,2048));const edge=Math.min(...[2003,2093].map(y=>map.project(ll(x,y)).y));
      const pixels=Array.from({length:120},(_,i)=>[center.x,edge-i-3]);
      return harness.sample(pixels).filter(([r,g,b])=>r>90 && r>3*g && r>3*b).length;
    };
    const sample=()=>[1700,2048,2390].map(above);
    const first=map.addLayer(options);await idle();const standard=sample();first.release();
    const layer=map.addLayer({...options,fallbackHeightMeters:40});await idle();const withFallback=sample();
    const passes=async opacity=>{
      const gl=document.querySelector('canvas').getContext('webgl2'),draw=gl.drawArrays;
      let visible=0,depth=0;
      gl.drawArrays=function(...args){
        const program=gl.getParameter(gl.CURRENT_PROGRAM);
        const flag=program&&gl.getUniformLocation(program,'depthOnly');
        if(flag && args[0]===gl.TRIANGLES){if(gl.getUniform(program,flag))depth++;else visible++;}
        return draw.apply(gl,args);
      };
      try {
        await new Promise(done=>{const off=map.on('render',()=>{off();done();});
          layer.setState({opacity});map.resize();});
        return {visible,depth};
      } finally {gl.drawArrays=draw;}
    };
    const translucentPasses=await passes(0.5),opaquePasses=await passes(1);
    const center=map.project(ll(1700,2048));
    const red=harness.sample(Array.from({length:120},(_,i)=>[center.x,center.y-i]));
    const offsets=red.flatMap(([r,g,b],i)=>r>90&&r>3*g&&r>3*b?[i]:[]);
    const hits=[offsets[1],offsets.at(-2)].map(i=>layer.pickBuilding({x:center.x,y:center.y-i}));
    const detail=hits[0]&&map.getMvtFeatures(source).getFeature(hits[0].sourceLayer,hits[0].id);
    layer.setBuildingMode('flat');await idle();
    const flat=sample(), footprints=harness.sample([1700,2048,2390].map(x=>{
      const p=map.project(ll(x,2048));return [p.x,p.y];
    })).map(([r,g,b])=>r>90 && r>3*g && r>3*b);
    const flatHit=layer.pickBuilding(center), outside=layer.pickBuilding(map.project(ll(1300,2048)));
    layer.setState({opacity:0});const transparent=layer.pickBuilding(center);layer.setState({opacity:1});await idle();
    const color=()=>harness.sample([[center.x,center.y]])[0].slice(0,3);
    const selection=new Set();
    const stop=map.on('render',()=>selection.add(layer.pickBuilding(center)?.footprintId));
    layer.setBuildingHighlight(flatHit.footprintId,'#00ff00');await idle();const green=color();
    layer.setBuildingMode('extruded');await idle();const raised=color();
    layer.setBuildingHighlight(null);await idle();const restored=sample();stop();
    const [id]=source.getFeatureIds('buildings',0,1);const properties=source.getFeature('buildings',id).properties;
    layer.setFilter({exclude:['building','buildings']});await idle();const excluded=sample();
    let invalid=false;try{map.addLayer({...options,id:'bad',fallbackHeightMeters:-1});}catch{invalid=true;}
    return {selection:[...selection],green,raised,hits,detail,flatHit,outside,transparent,standard,withFallback,flat,footprints,restored,properties,excluded,invalid,reads,translucentPasses,opaquePasses};
  }`);
  expect(result.selection).toEqual([result.flatHit.footprintId]);
  for (const [r, g, b] of [result.green, result.raised]) {
    expect(g).toBeGreaterThan(90);
    expect(r + b).toBeLessThan(g);
  }
  expect(result.standard[0]).toBeGreaterThan(20);
  expect(result.opaquePasses.visible).toBeGreaterThan(0);
  expect(result.opaquePasses.depth).toBe(0);
  expect(result.translucentPasses).toEqual({
    visible: result.opaquePasses.visible,
    depth: result.opaquePasses.visible,
  });
  expect(result.standard.slice(1)).toEqual([0, 0]);
  expect(result.withFallback[0]).toBe(result.standard[0]);
  expect(result.withFallback[1]).toBe(0);
  expect(result.withFallback[2]).toBeGreaterThan(8);
  expect(result.withFallback[2]).toBeLessThan(result.withFallback[0]);
  expect(result.hits[0]).toMatchObject({ sourceLayer: 'building' });
  expect(result.hits).toEqual([result.flatHit, result.flatHit]);
  expect(result.detail.id).toBe(result.flatHit.id);
  expect(result.outside).toBeUndefined();
  expect(result.transparent).toBeUndefined();
  expect(result.flat).toEqual([0, 0, 0]);
  expect(result.footprints).toEqual([true, true, true]);
  expect(result.restored).toEqual(result.withFallback);
  expect(result.excluded).toEqual([0, 0, 0]);
  expect(result.properties).toEqual({});
  expect(result.invalid).toBe(true);
  expect(result.reads).toBe(1);
});

it('draws the buildings in adjacent detailed tiles after zooming in and back out', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate(`async () => {
    const bytes = await (await fetch('/tests/fixtures/mvt/streets-and-buildings.mvt')).arrayBuffer();
    const original = window.fetch.bind(window);
    const addresses = [3239, 3240].flatMap(y => [7210, 7211, 7212].map(x => [x,y]));
    addresses.push([7208,3239], [7215,3240], [7211,3237], [7211,3242]);
    const detailed = new Set(addresses.map(([x,y]) => '/zoom-buildings/13/'+x+'/'+y));
    // Like the Nagoya tileset, this scene first supplies buildings at zoom 13.
    window.fetch = async (url, init) => {
      const path = String(url);
      if (!path.includes('/zoom-buildings/')) return await original(url, init);
      return new Response(detailed.has(new URL(path, location.href).pathname) ? bytes : new Uint8Array());
    };
    // Match the tile density and aspect of a 2681 × 1685 view on the smaller test canvas.
    harness.canvas.style.height = '503px';
    const map = await harness.mount({
      view: {lng:136.9193, lat:35.171, z:29540, bearing:0, pitch:0},
      quality: {tileResolutionScale:1685/503}, lighting: {mode:'none'}, antialias:false,
    });
    const source = map.data.addSource({id:'city', type:'mvt-xyz', urlTemplate:'/zoom-buildings/{z}/{x}/{y}', maxZoom:13});
    const sampleRoofs = () => addresses.map(([x,y]) => {
      // Sample the measured roof in the fixture, allowing for subpixel projection.
      const p = map.project({lng:(x+1700/4096)/8192*360-180,
        lat:Math.atan(Math.sinh(Math.PI*(1-2*(y+0.5)/8192)))*180/Math.PI});
      if (!p) return false;
      const patch = [-1,0,1].flatMap(dx => [-1,0,1].map(dy => [p.x+dx,p.y+dy]));
      return harness.sample(patch).some(([r,g,b]) => r>100 && r>3*g && r>3*b);
    });
    const settled = action => new Promise(resolve => {
      const off = map.on('idle', () => { off(); resolve(sampleRoofs()); });
      action();
    });
    const style = {fillColor:'#ff1010'};
    window.zoomRoofs = z => settled(() => map.setView({z}));
    let layer;
    window.constantRoofs = () => settled(() => layer.setPlacement({mode:'constant',heightMeters:5}));
    window.initialRoofs = await settled(() => { layer = map.addLayer({id:'city', type:'mvt', source,
      filter:{include:['building','buildings']}, theme:{background:'#112233',layers:{building:style,buildings:style}},
      fallbackHeightMeters:5}); });
    return true;
  }`);
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/zoom-buildings.webm'),
    size: { width: 800, height: 503 },
    fps: 12,
  });
  let frames;
  try {
    frames = await evaluate(`async () => {
      const before = window.initialRoofs;
      await window.zoomRoofs(14000);
      const after = await window.zoomRoofs(29540);
      const distant = await window.zoomRoofs(70000);
      await window.constantRoofs();
      const returned = await window.zoomRoofs(29540);
      return {before,after,distant,returned};
    }`);
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
  const buildings = Array(10).fill(true);
  expect(frames).toEqual({
    before: buildings,
    after: buildings,
    distant: Array(10).fill(false),
    returned: buildings,
  });
}, 180_000);

it('moves equal-height roofs and shadows to the new centre when a nadir view pans', async () => {
  const evaluate = await openMvtBrowser();
  const sites = [3328, 768].map((x, i) => ({
    tile: 8192 + i,
    x,
    bytes: Array.from(stationTile(x, 1792)),
  }));
  const frames = await evaluate(`async () => {
    const {createTestGlobe} = await import('/tests/globe-fixture.ts');
    const {createMvtBuildingBudget} = await import('/src/mvt-building-detail.ts');
    const sites = ${JSON.stringify(sites)};
    const at = (site, y, x = 0) => ({
      lng:(site.tile + (site.x + x) / 4096) / 16384 * 360 - 180,
      lat:Math.atan(Math.sinh(Math.PI * (1 - 2 * (8192 + (1792 + y) / 4096) / 16384))) * 180 / Math.PI,
    });
    const {map,core} = await createTestGlobe(harness.canvas, {
      view:{...at(sites[0], 0), z:2800, bearing:0, pitch:0}, antialias:false,
      lighting:{mode:'fixed',directionToLight:[1,1,1],ambient:0.2,softness:0,shadowStrength:1},
    });
    const original = window.fetch, reservation = createMvtBuildingBudget(core.memory);
    const capacity = reservation.available();
    try {
      window.fetch = async (url, init) => {
        if (!String(url).includes('/detail-pan/')) return await original(url, init);
        const site = sites.find(s => String(url).endsWith('/14/' + s.tile + '/8192'));
        return new Response(Uint8Array.from(site?.bytes ?? []));
      };
      const source = map.data.addSource({id:'city',type:'mvt-xyz',urlTemplate:'/detail-pan/{z}/{x}/{y}',maxZoom:14});
      const sample = site => {
        // Probe the roof just outside the southern footprint edge, the original
        // footprint, and a shadow cast southwest against undisturbed ground.
        const probes = [at(site,104),at(site,0),at(site,220,-160),at(site,-400)].map(p => map.project(p));
        const [roof,foot,shadow,ground] = harness.sample(probes.map(({x,y}, i) => {
          const scale = i === 0 ? 2800 / (2800 - 400) : 1;
          return [400 + (x - 400) * scale, 300 + (y - 300) * scale];
        }));
        const red = p => p[0] > 100 && p[0] > 3 * p[1];
        return {roof:red(roof), footprint:red(foot), shadow:ground[1] - shadow[1] > 20};
      };
      const settled = action => new Promise((resolve,reject) => {
        const offError = map.on('error',reject);
        const off = map.on('idle',() => {off();offError();resolve(sites.map(sample));});
        action();
      });
      const both = await settled(() => map.addLayer({id:'city',type:'mvt',source,
        fallbackHeightMeters:400,filter:{include:['buildings']},tileFadeDurationMs:0,
        theme:{background:'#dedede',layers:{buildings:{fillColor:'#ff0000'}}}}));
      // Leave room for one of the two identical meshes in this shared heap.
      reservation.reserve(capacity - (capacity - reservation.available()) / 2);
      const west = await settled(() => map.resize());
      const east = await settled(() => map.setView({lng:at(sites[1],0).lng}));
      const back = await settled(() => map.setView({lng:at(sites[0],0).lng}));
      return {both,west,east,back};
    } finally {window.fetch=original;reservation.reserve(0);map.release();}
  }`);
  const solid = { roof: true, footprint: true, shadow: true };
  const flat = { roof: false, footprint: true, shadow: false };
  expect(frames).toEqual({
    both: [solid, solid],
    west: [solid, flat],
    east: [flat, solid],
    back: [solid, flat],
  });
});

it('keeps the nearer inferred roofs across a tile boundary after zooming and panning a tilted view', async () => {
  const evaluate = await openMvtBrowser();
  const tiles = [3840, 256].map((y) => Array.from(stationTile(768, y)));
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/tilted-buildings.webm'),
    size: { width: 800, height: 600 },
    fps: 12,
  });
  let frames;
  try {
    frames = await evaluate(`async () => {
      const {createTestGlobe} = await import('/tests/globe-fixture.ts');
      const {createMvtBuildingBudget} = await import('/src/mvt-building-detail.ts');
      const tiles = ${JSON.stringify(tiles)};
      const lng = (14421 + 768 / 4096) / 16384 * 360 - 180;
      const lat = y => Math.atan(Math.sinh(Math.PI * (1 - (6480 + y / 4096) / 8192))) * 180 / Math.PI;
      const view = {lng,lat:lat(2400),z:1700,pitch:35,bearing:0};
      const {map,core} = await createTestGlobe(harness.canvas, {
        view, antialias:false,
        lighting:{mode:'fixed',directionToLight:[-0.6,0.6,1],ambient:0.25,softness:0.2,shadowStrength:0.75},
      });
      const original = window.fetch, reservation = createMvtBuildingBudget(core.memory);
      const capacity = reservation.available();
      try {
        window.fetch = async (url, init) => {
          if (!String(url).includes('/tilted/')) return await original(url, init);
          const index = [6479,6480].findIndex(y => String(url).endsWith('/14/14421/' + y));
          return new Response(Uint8Array.from(tiles[index] ?? []));
        };
        const source = map.data.addSource({id:'city',type:'mvt-xyz',urlTemplate:'/tilted/{z}/{x}/{y}',maxZoom:14});
        // Just above the north edge, only a raised building can cover the ground.
        const sample = y => {
          const edge = map.project({lng,lat:lat(y-110)}), center = map.project({lng,lat:lat(y)});
          return harness.sample([[edge.x,edge.y-5],[center.x,center.y]]).map(([r,g]) => r > 3*g);
        };
        const settled = action => new Promise((resolve,reject) => {
          const error = map.on('error',reject);
          const off = map.on('idle',() => {off();error();resolve([sample(-256),sample(256)]);});
          action();
        });
        const both = await settled(() => map.addLayer({id:'city',type:'mvt',source,
          fallbackHeightMeters:120,fallbackHeightMode:'density',filter:{include:['buildings']},
          tileFadeDurationMs:0,theme:{background:'#dedede',layers:{buildings:{fillColor:'#ff0000'}}}}));
        // Only one group fits. The more distant group happens to have a taller inferred roof.
        reservation.reserve(capacity - (capacity - reservation.available()) / 2);
        const moved = await settled(() => map.setView({lng:lng+0.001,z:1450}));
        const returned = await settled(() => map.setView(view));
        return {both,moved,returned};
      } finally {window.fetch=original;reservation.reserve(0);map.release();}
    }`);
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
  const raised = [true, true],
    flat = [false, true];
  expect(frames).toEqual({
    both: [raised, raised],
    moved: [flat, raised],
    returned: [flat, raised],
  });
});

it('allocates clipped road paths only for visible placement and shares them across views after heap growth', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {createCore} = await import('/src/core.ts');
    const {indexMvtTile,decodeMvtLayer} = await import('/src/mvt-decoding.ts');
    const {storeMvtTileGeometry} = await import('/src/mvt-geometry.ts');
    const {createMvtPaintCache} = await import('/src/mvt-painted-tile.ts');
    const {layoutMvtCaptions} = await import('/src/mvt-cartography.ts');
    const {mvtTheme} = await import('/src/mvt-theme.ts');
    const core = await createCore('scalar'), address={z:14,x:8192,y:8192};
    const bytes = await (await fetch('/tests/fixtures/mvt/streets-and-buildings.mvt')).arrayBuffer();
    const name='street_labels', block=indexMvtTile(new Uint8Array(bytes)).get(name);
    const owner=storeMvtTileGeometry(core,decodeMvtLayer(block,address,name));
    let allocations=0;
    const paint=createMvtPaintCache({...core,allocate:n=>{allocations++;return core.allocate(n);}});
    const layers=new Map([[name,owner.data]]);
    const load=async()=>await paint(layers,mvtTheme('light'),address,512,0,'flat');
    const first=await load(), second=await load();
    const place=(tile,placement)=>layoutMvtCaptions(
      {measureText:()=>({width:12})},[tile],
      p=>({x:p.lng*16384*512/360,y:100,inverseDepth:1}),
      512,512,{placement,rotation:'auto'},null
    ).map(p=>p.text);
    try {
      const fixed=place(first,'fixed'), initial=allocations;
      first.dispose();
      core.memory.grow(1);
      const visible=place(second,'visible'), materialized=allocations;
      core.memory.grow(1);
      const again=place(second,'visible');
      return {fixed,visible,again,initial,materialized,allocations};
    } finally {first.dispose();second.dispose();owner.dispose();}
  }`);
  expect(result.fixed).toHaveLength(1);
  expect(result.visible).toEqual(result.fixed);
  expect(result.again).toEqual(result.fixed);
  expect(result.initial).toBe(0);
  expect(result.materialized).toBeGreaterThan(0);
  expect(result.allocations).toBe(result.materialized);
});

it('keeps place names upright and road names readable along their projected road through a bearing sweep', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate(`async()=>{
    const map=await harness.mount({view:{lng:0.010986328125,lat:-0.010986328,z:1250,bearing:0,pitch:0},lighting:{mode:'none'}});
    const bytes=await(await fetch('/tests/fixtures/mvt/streets-and-buildings.mvt')).arrayBuffer();
    const original=window.fetch.bind(window);window.fetch=async(url,init)=>String(url).includes('/names/')?
      new Response(String(url).endsWith('/14/8192/8192')?bytes:new Uint8Array()):await original(url,init);
    const source=map.data.addSource({id:'names',type:'mvt-xyz',urlTemplate:'/names/{z}/{x}/{y}',maxZoom:14});
    const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});
    window.nameLayer=map.addLayer({id:'map',type:'mvt',source,filter:{include:['place_labels','street_labels']},theme:{background:'#101010',layers:{
      place_labels:{textColor:'#ff00ff',textSize:17},street_labels:{textColor:'#00ffff',textSize:17}}}});
    await idle();window.rotateNames=async bearing=>{const done=idle();map.setView({bearing});map.resize();await done;
      const c=document.querySelector('canvas'),gl=c.getContext('webgl2');const w=c.width,h=c.height,pixels=new Uint8Array(w*h*4);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return [true,false].map(place=>{let left=w,right=-1,top=h,bottom=-1,count=0;const columns=new Set();
        for(let i=0;i<pixels.length;i+=4){const [r,g,b]=pixels.subarray(i,i+3);
          if(b<160 || (place ? r<160 || g>90 : g<160 || r>90))continue;
          const x=(i/4)%w,y=Math.floor(i/4/w);columns.add(x);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);count++;}
        let previous=-Infinity,groups=0;for(const x of [...columns].sort((a,b)=>a-b)){if(x-previous>25)groups++;previous=x;}
        return {w:right-left+1,h:bottom-top+1,count,groups};});};return true;
  }`);
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/bearing.webm'),
    size: { width: 800, height: 600 },
    fps: 12,
  });
  let frames;
  try {
    frames = await evaluate(
      `async()=>{const frames=[];for(const b of [0,45,90,135,180])frames.push(await window.rotateNames(b));window.nameLayer.setLabelLayout({placement:'visible',rotation:'viewport'});frames.push(await window.rotateNames(90));window.nameLayer.setLabelLayout({placement:'fixed',rotation:'map'});frames.push(await window.rotateNames(90));return frames;}`
    );
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
  for (const [place, road] of frames.slice(0, 6)) {
    expect(place.count).toBeGreaterThan(4);
    expect(road.count).toBeGreaterThan(4);
    expect(place.w).toBeGreaterThan(place.h * 2.5);
  }
  expect(frames[5][1].w).toBeGreaterThan(frames[5][1].h * 2);
  expect(frames[6][0].h).toBeGreaterThan(frames[6][0].w * 2);
  expect(frames[0][1].w).toBeGreaterThan(frames[0][1].h * 2.5);
  expect(frames[2][1].h).toBeGreaterThan(frames[2][1].w * 2.5);
  expect(frames[4][1].w).toBeGreaterThan(frames[4][1].h * 2.5);
  expect(frames[0][1].groups).toBe(1);
});

it('shows an already displayed tile on the first frame after returning to its hemisphere', async () => {
  const evaluate = await openMvtBrowser();
  const pixels = await evaluate(`async () => {
    const h = harness, map = await h.mount({view:{lng:-90,lat:12,z:150000,bearing:0,pitch:0},lighting:{mode:'none'}});
    const next = (event, action) => new Promise(resolve => {
      const off = map.on(event, () => { off(); resolve(h.sample([[400,300]])[0]); });
      action();
    });
    const canvas = new OffscreenCanvas(256,256), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ee2200'; ctx.fillRect(0,0,256,256);
    const url = URL.createObjectURL(await canvas.convertToBlob());
    try {
      const source = map.data.addSource({id:'hemispheres',type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:url+'#{z}/{x}/{y}',tileSize:256,minZoom:0,maxZoom:0});
      const initial = await next('idle', () => map.addLayer({id:'base',type:'raster',source,tileFadeDurationMs:300}));
      await next('idle', () => map.setView({lng:90}));
      const revisited = await next('render', () => map.setView({lng:-90}));
      return [initial, revisited];
    } finally { map.release(); map.data.release(); URL.revokeObjectURL(url); }
  }`);
  expect(pixels).toEqual([
    [238, 34, 0, 255],
    [238, 34, 0, 255],
  ]);
});

it.each([0, 300])(
  'keeps detailed imagery visible while zooming out to delayed tiles with a %i ms fade',
  async (duration) => {
    const evaluate = await openMvtBrowser();
    const before = await evaluate(`async () => {
      const map = await harness.mount({view:{lng:136.885,lat:35.17,z:15000,bearing:0},
        antialias:false, lighting:{mode:'none'}, stars:{enabled:false}}, 'video');
      map.setGroundColor('#0000ff');
      const tile = new OffscreenCanvas(256,256), ctx = tile.getContext('2d');
      const world = await tile.convertToBlob();
      ctx.fillStyle = '#00ff00'; ctx.fillRect(0,0,256,256);
      const detail = await tile.convertToBlob();
      ctx.fillStyle = '#ff0000'; ctx.fillRect(0,0,256,256);
      const parent = await tile.convertToBlob();
      const fetch = window.fetch.bind(window);
      let release, zooming = false;
      const gate = new Promise(resolve => release = resolve);
      window.fetch = async (url, init) => {
        if (!String(url).includes('/zoom-out/')) return await fetch(url, init);
        if (String(url).includes('/zoom-out/0/')) return new Response(world);
        if (!zooming) return new Response(detail);
        await gate;
        return new Response(parent);
      };
      const idle = () => new Promise(resolve => {
        const off = map.on('idle', () => { off(); resolve(); });
      });
      const ready = idle();
      const source = map.data.addSource({id:'zoom',type:'raster-xyz',tilingScheme:'web-mercator',
        urlTemplate:'/zoom-out/{z}/{x}/{y}',tileSize:256,minZoom:0,maxZoom:19});
      map.addLayer({id:'zoom',type:'raster',source,tileFadeDurationMs:${duration}});
      await ready;
      const ground = [[250,200],[400,300],[550,400]].map(([x,y]) => map.unproject({x,y}));
      const sample = () => harness.sample(ground.map(point => {
        const {x,y} = map.project(point); return [x,y];
      }));
      window.zoomOut = async () => {
        const held = [], replacing = [];
        zooming = true;
        harness.startVideoMotion();
        await new Promise(resolve => {
          const off = map.on('render', view => {
            held.push(sample());
            if (view.bearing === 12) { off(); resolve(); }
          });
          // Continue turning after the zoom so the old fade can finish with the parent still held.
          map.setView({z:{value:240000,interpolation:{durationMs:300,mode:'feedback'}},
            bearing:{value:12,interpolation:{durationMs:800,mode:'feedback'}}});
        });
        const uncovered = harness.sample([[40,40]])[0];
        const off = map.on('render', () => replacing.push(sample()));
        const settled = idle(); release(); await settled; off();
        return {held, uncovered, replacing};
      };
      window.finishZoomOut = () => { release(); window.fetch = fetch; map.release(); map.data.release(); return true; };
      return sample();
    }`);
    expect(before).toEqual(Array(3).fill([0, 255, 0, 255]));
    const filename = resolve(
      `artifacts/mvt-browser/zoom-out-tiles-${duration}.webm`
    );
    await evaluate.call('browser_start_video', {
      filename,
      size: { width: 800, height: 600 },
    });
    try {
      const frames = await evaluate('async () => await window.zoomOut()');
      expect(frames.held.length).toBeGreaterThan(1);
      for (const samples of frames.held) expect(samples).toEqual(before);
      expect(frames.uncovered).toEqual([0, 0, 255, 255]);
      for (const samples of frames.replacing)
        for (const [r, g, b] of samples) {
          expect(b).toBe(0);
          expect(Math.abs(r + g - 255)).toBeLessThanOrEqual(1);
        }
      expect(frames.replacing.at(-1)).toEqual(Array(3).fill([255, 0, 0, 255]));
    } finally {
      await evaluate.call('browser_stop_video', {});
      await evaluate('() => window.finishZoomOut()');
    }
    let recorded = 0;
    await decodeVideoFrames(filename, 'crop=2:2:400:300', 12, ([r, g, b]) => {
      expect(b).toBeLessThan(16);
      expect(r + g).toBeGreaterThan(235);
      ++recorded;
    });
    expect(recorded).toBeGreaterThan(1);
  }
);

it('fades translucent tile imagery over the same moving ground and finishes at idle', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/tile-fade.webm'),
  });
  try {
    const frames = await evaluate(`async () => {
      const map = await harness.mount({view:{lng:10,lat:10,z:9000000,bearing:0},lighting:{mode:'none'},stars:{enabled:false}}, 'video');
      map.setGroundColor('#0000ff');
      const tile = new OffscreenCanvas(256,256), ctx = tile.getContext('2d');
      ctx.fillStyle = 'rgba(255,0,0,0.5)'; ctx.fillRect(0,0,256,256);
      const url = URL.createObjectURL(await tile.convertToBlob());
      const source = map.data.addSource({id:'tiles',type:'raster-xyz',tilingScheme:'web-mercator',urlTemplate:url+'#{z}/{x}/{y}',tileSize:256,minZoom:0,maxZoom:0});
      const colors = [];
      harness.startVideoMotion();
      await new Promise(resolve => {
        const off = map.on('render', () => {
          const p = map.project({lng:10,lat:10});
          colors.push(harness.sample([[p.x,p.y]])[0].slice(0,3));
        });
        const done = map.on('idle', () => {off();done();resolve();});
        map.addLayer({id:'tiles',type:'raster',source,opacity:0.5,tileFadeDurationMs:300});
        map.setView({bearing:{value:25,interpolation:{durationMs:500,mode:'feedback'}}});
      });
      URL.revokeObjectURL(url);
      return colors;
    }`);
    expect(frames.at(-1)[0]).toBeCloseTo(64, -0.5);
    expect(
      frames.some(
        ([r, , b]: number[]) => r > 12 && r < 54 && Math.abs(r + b - 255) < 3
      )
    ).toBe(true);
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
});

it('publishes intermediate views and reaches the target with the public camera defaults', async () => {
  const evaluate = await openMvtBrowser();
  const frames = await evaluate(`async () => {
    const {createGlobeData} = await import('/src/index.ts');
    const globeData = await createGlobeData();
    const map=await globeData.createGlobeMap(harness.canvas,{view:{lng:0,lat:0,z:2000000,bearing:0},stars:{enabled:false},antialias:false});
    const time=performance.now()+500, frames=[];
    map.setView({bearing:60},time);
    const initial=map.getView().bearing, half=map.getViewInterpolationState(time+90).bearing.current;
    await new Promise(resolve=>{
      const off=map.on('render',v=>frames.push([v.bearing,map.getView().bearing]));
      const done=map.on('idle',()=>{off();done();resolve();});
    });
    map.release(); map.data.release();
    return {initial,half,frames};
  }`);
  expect(frames.initial).toBe(0);
  expect(frames.half).toBeCloseTo(45);
  expect(frames.frames.at(-1)).toEqual([60, 60]);
  expect(
    frames.frames.every(([event, snapshot]: number[]) => event === snapshot)
  ).toBe(true);
});

it('keeps a picked point under the zoom cursor in intermediate video frames', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/anchored-zoom.webm'),
    fps: 20,
    size: { width: 800, height: 600 },
  });
  try {
    const frames = await evaluate(`async()=>{
      const map=await harness.mount({cameraMotion:{durationMs:400},antialias:false,view:{lng:139.7,lat:35.7,z:1000000,bearing:37,pitch:40},stars:{enabled:false}},'video');
      const cursor={x:600,y:200},ground=map.unproject(cursor);
      const image=await harness.whiteIcon(), points=map.data.addSource({id:'pin',type:'points'});
      points.add([{id:'p',...ground,z:0}]);map.addLayer({id:'pin',type:'icons',source:points,style:{image,width:12,height:12,color:[1,0,1,1]}});
      const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});
      await idle();const colors=[];
      const done=idle(),off=map.on('render',v=>colors.push({z:v.z,p:map.project(ground),rgb:harness.sample([[600,200]])[0]}));
      harness.startVideoMotion();map.zoomTo(250000,cursor);await done;off();return colors;
    }`);
    expect(
      frames.some((f: { z: number }) => f.z > 300000 && f.z < 950000)
    ).toBe(true);
    for (const f of frames) {
      expect(Math.hypot(f.p.x - 600, f.p.y - 200)).toBeLessThan(0.001);
      expect(f.rgb.slice(0, 3)).toEqual([255, 0, 255]);
    }
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
});

it('crossfades the previous parent texture into delayed detail as the camera rotates', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/tile-detail.webm'),
    size: { width: 800, height: 600 },
    fps: 20,
  });
  try {
    const runs = await evaluate(`async()=>{
      const original=window.fetch.bind(window),tile=new OffscreenCanvas(256,256),ctx=tile.getContext('2d');
      const bitmap=async color=>{ctx.clearRect(0,0,256,256);ctx.fillStyle=color;ctx.fillRect(0,0,256,256);return await tile.convertToBlob();};
      const parent=await bitmap('rgba(255,0,0,.5)'),detail=await bitmap('rgba(0,255,0,.5)');
      const results=[];
      for(const duration of [300,0]){
        const map=await harness.mount({antialias:false,view:{lng:45,lat:20,z:5000000,bearing:0},lighting:{mode:'none'}},'video');
        map.setGroundColor('#0000ff');
        let release;const gate=new Promise(r=>release=r);
        window.fetch=async(url,init)=>{const path=String(url);if(!path.includes('/fade-xyz/'))return await original(url,init);
          if(path.includes('/fade-xyz/0/'))return new Response(parent);
          await gate;return new Response(detail);};
        const source=map.data.addSource({id:'held',type:'raster-xyz',tilingScheme:'web-mercator',tileSize:256,minZoom:0,maxZoom:2,urlTemplate:'/fade-xyz/{z}/{x}/{y}'});
        const ground={lng:48,lat:22},colors=[];
        harness.startVideoMotion();
        await new Promise(resolve=>{
          let released=false;
          const off=map.on('render',()=>{
            const p=map.project(ground),rgb=harness.sample([[p.x,p.y]])[0].slice(0,3);
            if(released)colors.push(rgb);
            if(!released && rgb[0]>=63){released=true;colors.push(rgb);release();
              map.setView({bearing:{value:40,interpolation:{durationMs:400,mode:'feedback'}}});}
          });
          const done=map.on('idle',()=>{if(released){off();done();resolve();}});
          map.addLayer({id:'held',type:'raster',source,opacity:0.5,tileFadeDurationMs:duration});
        });
        results.push(colors);
      }
      window.fetch=original;return results;
    }`);
    for (const colors of runs) {
      expect(colors[0].slice(0, 2)).toEqual([64, 0]);
      expect(colors.at(-1).slice(0, 2)).toEqual([0, 64]);
      for (const [r, g, b] of colors) {
        expect(Math.abs(r + g - 64)).toBeLessThanOrEqual(2);
        expect(Math.abs(b - 191)).toBeLessThanOrEqual(2);
      }
    }
    expect(runs[0].some(([r, g]: number[]) => r > 8 && g > 8)).toBe(true);
    expect(runs[1].some(([r, g]: number[]) => r > 0 && g > 0)).toBe(false);
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
});

it('coasts after a quick drag and stops after fine or paused input on video', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/pointer-release.webm'),
    size: { width: 800, height: 600 },
    fps: 20,
  });
  try {
    const result = await evaluate(`async()=>{
      const map=await harness.mount({cameraMotion:{durationMs:0},antialias:false,view:{lng:0,lat:0,z:1000000,bearing:0},stars:{enabled:false}},'video');
      const canvas=harness.canvas;canvas.setPointerCapture=()=>{};canvas.hasPointerCapture=()=>false;
      harness.connect();
      const image=await harness.whiteIcon(), points=map.data.addSource({id:'pin',type:'points'});
      points.add([{id:'p',lng:0,lat:0,z:0}]);map.addLayer({id:'pin',type:'icons',source:points,style:{image,width:12,height:12,color:[1,0,1,1]}});
      const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});
      await idle();
      const send=(type,x,y,stamp,shift=false)=>{const e=new PointerEvent(type,{pointerId:7,isPrimary:true,button:0,clientX:x,clientY:y,shiftKey:shift});Object.defineProperty(e,'timeStamp',{value:stamp});canvas.dispatchEvent(e);};
      const out=[];
      for(const [distance,lag] of [[40,1],[2,1],[40,90]]){
        map.setView({lng:0,lat:0,bearing:0});await idle();harness.startVideoMotion();
        const done=idle();send('pointerdown',400,300,0);for(let i=1;i<=4;i++)send('pointermove',400+distance*i/4,300,i*12);
        send('pointerup',400+distance,300,48+lag);send('lostpointercapture',400+distance,300,48+lag);
        const frames=[],off=map.on('render',()=>{const p=map.project({lng:0,lat:0});frames.push([p.x,harness.sample([[p.x,p.y]])[0]]);});
        await done;off();out.push(frames);
      }
      map.setView({lng:0,lat:0,bearing:0});await idle();harness.startVideoMotion();
      const polar=angle=>[400+100*Math.cos(angle),300+100*Math.sin(angle)];
      send('pointerdown',...polar(0),0,true);
      for(let i=1;i<=4;i++)send('pointermove',...polar(i*.1),12*i,true);
      const end=polar(.4);send('pointerup',...end,49,true);
      const release=map.getView().bearing,rotation=[];
      await new Promise(resolve=>{
        let interrupted=false;
        const finished=map.on('idle',()=>{if(interrupted){off();finished();resolve();}});
        const off=map.on('render',()=>{
          const bearing=map.getView().bearing;rotation.push(bearing);
          if(!interrupted && Math.abs(bearing-release)>1){interrupted=true;send('pointerdown',...end,60,true);send('pointerup',...end,61,true);map.resize();}
        });
      });
      const stopped=map.getView().bearing;
      map.release(); map.data.release();return {out,rotation,release,stopped};
    }`);
    const [quick, fine, paused] = result.out;
    const delta = (a: number, b: number) => ((a - b + 540) % 360) - 180;
    expect(Math.abs(delta(result.rotation[0], result.release))).toBeLessThan(
      45
    );
    expect(Math.abs(delta(result.stopped, result.release))).toBeGreaterThan(1);
    expect(Math.abs(delta(result.stopped, result.release))).toBeLessThanOrEqual(
      ((4 * 0.1 * 180) / Math.PI) * 1.25 + 0.01
    );
    expect(result.rotation.at(-1)).toBeCloseTo(result.stopped, 7);
    expect(quick.at(-1)[0]).toBeGreaterThan(443);
    expect(quick.some(([x]: number[]) => x > 440 && x < quick.at(-1)[0])).toBe(
      true
    );
    expect(fine.at(-1)[0]).toBeCloseTo(402, 3);
    expect(paused.at(-1)[0]).toBeCloseTo(440, 3);
    for (const frames of result.out)
      for (const [, rgb] of frames)
        expect(rgb.slice(0, 3)).toEqual([255, 0, 255]);
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
});

it('reuses painted tiles for the same theme and keeps the survivor usable after its sibling closes', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {createGlobeData} = await import('/src/index.ts');
    const data = await createGlobeData(), maps=[], canvases=[];
    const source=data.addSource({id:'survey',type:'mvt-xyz',workerCount:0,urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}',maxZoom:0});
    const decode=window.createImageBitmap; let paints=0, alphaConversions=0;
    window.createImageBitmap=(...args)=>{
      if(args[0] instanceof HTMLCanvasElement && args[0].width===512) {
        paints++;
        if(args[1]?.premultiplyAlpha === 'none') alphaConversions++;
      }
      return decode(...args);
    };
    const idle=map=>new Promise((resolve,reject)=>{
      const off=map.on('idle',()=>{off();fail();resolve();});
      const fail=map.on('error',e=>{off();fail();reject(e);});
    });
    const open=async()=>{
      const canvas=document.createElement('canvas');canvas.style.cssText='width:160px;height:120px';
      document.body.append(canvas);canvases.push(canvas);
      const map=await data.createGlobeMap(canvas,{view:{lng:-45,lat:12,z:11000000,bearing:0},lighting:{mode:'none'}});
      maps.push(map);const settled=idle(map);
      map.addLayer({id:'base',type:'mvt',source});await settled;return map;
    };
    try {
      const a=await open(), single=paints, b=await open(), same=paints;
      let settled=idle(b);b.getLayer('base').setTheme('dark');await settled;const changed=paints;
      settled=idle(b);b.getLayer('base').setTheme({base:'light'});await settled;const back=paints;
      a.release();settled=idle(b);b.setView({bearing:2});await settled;
      return {single,same,changed,back,alphaConversions,features:b.getMvtFeatures(source).getFeatureIds('survey areas',0,10).length};
    } finally {window.createImageBitmap=decode;maps.forEach(m=>m.release());data.release();canvases.forEach(c=>c.remove());}
  }`);
  expect(result.single).toBeGreaterThan(0);
  expect(result.alphaConversions).toBe(0);
  expect(result.same).toBe(result.single);
  expect(result.changed).toBeGreaterThan(result.same);
  expect(result.back).toBe(result.changed);
  expect(result.features).toBe(3);
});

it.each([false, true])(
  'clips only the part of a path label behind a moving tower (antialias %s)',
  async (antialias) => {
    const evaluate = await openMvtBrowser();
    const filename = resolve(
      'artifacts/mvt-browser/label-depth-' + antialias + '.webm'
    );
    const ready = await evaluate(`async () => {
    const h = harness;
    if (${antialias}) {
      const gl = document.createElement('canvas').getContext('webgl2', {antialias:true});
      if (gl?.getContextAttributes().antialias && !gl.getExtension('OES_shader_multisample_interpolation')) return false;
    }
    const map = await h.mount({antialias:${antialias}, view:{lng:0,lat:0,z:1600,bearing:0,pitch:0}});
    const image=await h.whiteIcon();
    const points=map.data.addSource({id:'points',type:'points'});
    const labels=map.addLayer({id:'labels',type:'icons',source:points,style:{image,width:1,height:1,color:[0,1,0,1]}});
    const ready=new Promise(r=>{const off=map.on('render',()=>{off();r();});});
    map.setGroundColor('#000000'); await ready;
    const coords=(x,y)=>map.unproject({x,y});
    labels.setLineLabels([{path:map.data.createLineLabelPath([coords(240,300),coords(560,300)]),image,width:240,height:20}]);
    const source=map.data.addSource({id:'tower-source',type:'vector'});
    const move=x=>source.replaceGeometry({
      features:[{id:'tower',properties:{top:230}}],
      paths:[{kind:'outer',feature:0,start:0,count:5}],
      coordinates:Float64Array.from([[-20,-24],[20,-24],[20,24],[-20,24],[-20,-24]].flatMap(([a,b])=>{
        const p=coords(x+a,300+b);return [p.lng,p.lat,NaN];
      })),
    });
    move(400);
    const tower=map.addLayer({id:'tower',type:'fill',source,extrusion:{heightProperty:'top'},paint:{color:'#ff0000'}});
    const sample=()=>h.sample([-80,0,80].map(dx=>[h.canvas.clientWidth/2+dx,h.canvas.clientHeight/2])).map(([r,g,b])=>g>160&&g>2*r&&g>2*b);
    const frame=act=>new Promise(r=>{const off=map.on('render',()=>{off();r(sample());});act();});
    window.depthDemo={map,tower,move,sample,frame};
    await frame(()=>map.moveLayer('tower','labels'));
    return true;
  }`);
    if (!ready) return;
    await evaluate.call('browser_start_video', {
      filename,
      size: { width: 800, height: 600 },
      fps: 12,
    });
    let result;
    try {
      result = await evaluate(`async () => {
      const {map,tower,move,sample,frame}=depthDemo;
      const back=await frame(()=>move(400)), overlay=await frame(()=>map.setLabelDepthMode('overlay'));
      const front=await frame(()=>{map.moveLayer('tower');map.setLabelDepthMode('scene');});
      const translucent=await frame(()=>tower.setState({opacity:0.5}));
      const hidden=await frame(()=>tower.setState({visible:false}));
      const clear=await frame(()=>tower.setState({visible:true,opacity:0}));
      const travel=[];
      for(const x of [330,365,400,435,470])
        travel.push(await frame(()=>{tower.setState({opacity:1});move(x);}));
      await frame(()=>move(400));
      const canvas=harness.canvas;
      const resized=await frame(()=>{canvas.style.width='680px';canvas.style.height='520px';map.resize();});
      const loss=canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      const lost=new Promise(r=>{const off=map.on('contextlost',()=>{off();r();});});
      loss.loseContext();await lost;await new Promise(requestAnimationFrame);
      const restored=await frame(()=>loss.restoreContext());
      return {back,overlay,front,translucent,clear,hidden,travel,resized,restored,error:canvas.getContext('webgl2').getError()};
    }`);
    } finally {
      await evaluate.call('browser_stop_video', {});
    }
    const clipped = [true, false, true],
      whole = [true, true, true];
    expect(result).toMatchObject({
      back: clipped,
      overlay: whole,
      front: clipped,
      translucent: clipped,
      hidden: whole,
      clear: whole,
      resized: clipped,
      restored: clipped,
      error: 0,
    });
    expect(result.travel[0]).toEqual([false, true, true]);
    expect(result.travel[2]).toEqual(clipped);
    expect(result.travel.at(-1)).toEqual([true, true, false]);
    const colors: string[] = [];
    await decodeVideoFrames(filename, 'crop=2:2:400:300', 12, ([r, g]) => {
      colors.push(r > 140 ? 'roof' : g > 135 ? 'label' : 'other');
    });
    expect(colors).toContain('roof');
    expect(colors).toContain('label');
  }
);

it('shows an MVT label and marker through their own building while other solids still occlude both', async () => {
  const evaluate = await openMvtBrowser();
  const bytes = Array.from(stationTile(2048, 2048));
  const result = await evaluate(`async () => {
    const {createGlobeData}=await import('/src/index.ts');
    const {sampleCanvasPixels}=await import('/tests/canvas-pixels.ts');
    const data=await createGlobeData();
    const a=document.querySelector('canvas'), b=document.createElement('canvas');
    b.style.cssText='width:800px;height:600px';document.body.append(b);
    const ll=(x,y)=>({lng:(8192+x/4096)/16384*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const view={...ll(2048,2048),z:1500,bearing:0,pitch:0};
    const map=await data.createGlobeMap(a,{view,antialias:false}), flat=await data.createGlobeMap(b,{view,antialias:false});
    const gl=a.getContext('webgl2'),upload=gl.bufferData.bind(gl);
    const indexBytes=[];
    gl.bufferData=(target,values,...rest)=>{
      if(target===gl.ARRAY_BUFFER&&(values instanceof Uint8Array||values instanceof Uint16Array||values instanceof Uint32Array))
        indexBytes.push(values.BYTES_PER_ELEMENT);
      return upload(target,values,...rest);
    };
    const original=window.fetch.bind(window);let requests=0;
    window.fetch=async(url,init)=>{
      if (!String(url).includes('/platform/')) return await original(url,init);
      const center=String(url).endsWith('/14/8192/8192');
      if(center)requests++;
      return new Response(center?Uint8Array.from(${JSON.stringify(bytes)}):new Uint8Array());
    };
    const source=data.addSource({id:'station',type:'mvt-xyz',urlTemplate:'/platform/{z}/{x}/{y}',maxZoom:14});
    const options={id:'base',source,type:'mvt',fallbackHeightMeters:160,tileFadeDurationMs:0,theme:{background:'#081020',layers:{
      buildings:{fillColor:'#ff0000'},pois:{pointRadius:4,pointColor:'#00ff00',textSize:22,textColor:'#ff00ff'}}}};
    const wait=(m,event)=>new Promise(r=>{const off=m.on(event,()=>{off();r();});});
    const ready=[wait(map,'idle'),wait(flat,'idle')],solid=map.addLayer(options),foot=flat.addLayer({...options,buildingMode:'flat'});
    await Promise.all(ready);
    const read=(m,canvas)=>new Promise(resolve=>{
      const off=m.on('render',()=>{
        off();const {x,y}=m.project(ll(2048,2048));
        const points=[];
        for(let dy=-40;dy<0;dy++)for(let dx=-145;dx<=145;dx++)points.push([x+dx,y+dy]);
        const pixels=sampleCanvasPixels(canvas,points);
        const counts=[0,0,0];
        pixels.forEach(([r,g,b],i)=>{if(r>150&&b>150&&g<100){const dx=i%291-145;counts[dx < -32?0:dx > 32?2:1]++;}});
        resolve({counts,marker:sampleCanvasPixels(canvas,[[x,y]])[0].slice(0,3)});
      });
    });
    const frame=async(m,c,act)=>{const pending=read(m,c);act();return await pending;};
    // Change the ground color to schedule the first sample of the default depth mode.
    const scene=await frame(map,a,()=>map.setGroundColor('#010101'));
    const overlay=await frame(map,a,()=>map.setLabelDepthMode('overlay'));
    const flatPixels=await frame(flat,b,()=>flat.setGroundColor('#010101'));
    // The second display has the same footprint IDs. Its roof lies between the
    // label and the owning roof, so skipping just the nearest depth is insufficient.
    const next=wait(map,'idle');
    const other=map.addLayer({...options,id:'other',filter:{include:['buildings']},placement:{mode:'constant',heightMeters:-80}});
    await next;
    const obscured=await frame(map,a,()=>map.setLabelDepthMode('scene'));
    other.release();
    const center=flat.project(ll(2048,2048)),hole=flat.project(ll(2048,2118));
    const hit=foot.pickBuilding(center),courtyard=foot.pickBuilding(hole);
    const neighbor=flat.project(ll(2288,2268));
    const roofs=[solid.pickBuilding(center),solid.pickBuilding(neighbor)];
    const footprints=[hit,foot.pickBuilding(neighbor)];
    const previous=flat.getView();flat.setView({lng:previous.lng+0.005});
    const lastFrameHit=foot.pickBuilding(center);flat.setView(previous);
    const detail=flat.getMvtFeatures(source).getFeature(hit.sourceLayer,hit.id);
    // A label-only display on a raised shell is in front of the roof below it.
    solid.setFilter({include:['buildings']});
    const raised=map.addLayer({...options,id:'raised',filter:{include:['pois']},placement:{mode:'constant',heightMeters:300}});
    map.setLabelDepthMode('scene');await wait(map,'idle');
    const raisedScene=await frame(map,a,()=>map.setGroundColor('#020202'));
    const raisedOverlay=await frame(map,a,()=>map.setLabelDepthMode('overlay'));
    const sharedReads=requests;
    // The POI is on a raised ground surface; the only solid here is below that surface.
    const ground=data.registerTerrain({sourceId:'test',id:'geoid',revision:'1',verticalReference:'sphere',
      unit:'meters',tilingScheme:'equirectangular',width:2,height:2,sampleLocation:'nodes',halo:0,
      bounds:{west:-1,north:1,east:1,south:-1},values:Float32Array.of(37,37,37,37),validity:Uint8Array.of(1,1,1,1)});
    const pitched=wait(flat,'idle');flat.setTerrain(ground);ground.release();
    flat.setView({...view,lat:view.lat-0.0078,z:1537,pitch:30});
    flat.addLayer({...options,id:'below',filter:{include:['buildings']},placement:{mode:'constant',heightMeters:-500}});
    await pitched;
    const markerPixels=mode=>new Promise(resolve=>{
      const off=flat.on('render',()=>{
        off();const point=flat.project(ll(2048,2048)), probes=[];
        for(let y=-5;y<=5;y++)for(let x=-5;x<=5;x++)probes.push([point.x+x,point.y+y]);
        resolve(sampleCanvasPixels(b,probes).filter(([r,g,b])=>r<32&&g>196&&b<32).length);
      });
      flat.setLabelDepthMode(mode);
    });
    const wholeMarker=await markerPixels('overlay'), groundMarker=await markerPixels('scene');
    const error=a.getContext('webgl2').getError();raised.release();map.release();flat.release();data.release();
    return {scene,overlay,obscured,flatPixels,raisedScene,raisedOverlay,wholeMarker,groundMarker,hit,lastFrameHit,courtyard,roofs,footprints,originalId:String(detail.originalId),sharedReads,error,indexBytes};
  }`);
  expect(result.overlay.counts.every((n: number) => n > 0)).toBe(true);
  // The three station buildings fit in one byte per vertex for label occlusion.
  expect(new Set(result.indexBytes)).toEqual(new Set([1]));
  expect(result.scene.marker).toEqual(result.overlay.marker);
  expect(result.scene.counts[0]).toBeLessThan(result.overlay.counts[0]);
  expect(result.scene.counts.slice(1)).toEqual(result.overlay.counts.slice(1));
  expect(result.obscured.counts[2]).toBe(result.overlay.counts[2]);
  expect(result.obscured.counts[1]).toBeLessThan(result.overlay.counts[1]);
  expect(result.overlay.marker).toEqual([0, 255, 0]);
  expect(result.obscured.marker).toEqual([255, 0, 0]);
  expect(result.flatPixels).toEqual(result.overlay);
  expect(result.wholeMarker).toBeGreaterThan(0);
  expect(result.groundMarker).toBe(result.wholeMarker);
  expect(result.raisedScene).toEqual(result.raisedOverlay);
  expect(result.raisedScene.marker).toEqual([0, 255, 0]);
  expect(result.hit.sourceLayer).toBe('buildings');
  expect(result.footprints[1].id).toBe(result.hit.id);
  expect(result.roofs).toEqual(result.footprints);
  expect(result.hit.footprintId).toEqual(expect.any(String));
  expect(result.footprints[1].footprintId).toEqual(expect.any(String));
  expect(result.footprints[1].footprintId).not.toBe(result.hit.footprintId);
  expect(result.lastFrameHit).toEqual(result.hit);
  expect(result.courtyard).toBeUndefined();
  expect(result.originalId).toBe('9007199254740993');
  expect(result.sharedReads).toBe(1);
  expect(result.error).toBe(0);
});

it('associates facility and address anchors only with one containing building exterior', async () => {
  const evaluate = await openMvtBrowser();
  const bytes = Array.from(stationTile(2048, 2048));
  const result = await evaluate(`async () => {
    const {indexMvtTile,decodeMvtLayer}=await import('/src/mvt-decoding.ts');
    const {drawMvtTile}=await import('/src/mvt-cartography.ts');
    const {mvtTheme}=await import('/src/mvt-theme.ts');
    const tile={z:14,x:8192,y:8192};
    const wire=indexMvtTile(Uint8Array.from(${JSON.stringify(bytes)}));
    const building=decodeMvtLayer(wire.get('buildings'),tile,'buildings');
    const point=decodeMvtLayer(wire.get('pois'),tile,'pois');
    // Use twice the building extent for points, as allowed for separate layers.
    const points={...point,part:{...point.part,data:{...point.part.data,space:{...tile,extent:8192}}},
      tilePoints:Float64Array.from([[0,2048,2048],[0,2048,2118],[0,2103,2048],[0,2200,2200],[0,2288,2268]]
        .flatMap(([i,x,y])=>[i,2*x,2*y]))};
    const layers=new Map([['buildings',building],['addresses',points],['pois',points],['place_labels',points]]);
    const paint=async(view)=>{
      const {captions,image}=await drawMvtTile(layers,mvtTheme('light'),view,512,160);
      image.close();
      return Object.fromEntries(['addresses','pois','place_labels'].map(name=>[name,
        captions.filter(p=>p.source.sourceLayer===name).map(p=>p.footprintId??null)]));
    };
    const whole=await paint(tile);
    const child=await paint({z:15,x:tile.x*2+1,y:tile.y*2+1});
    layers.set('building',decodeMvtLayer(wire.get('buildings'),tile,'building'));
    return {whole,child,ambiguous:await paint(tile)};
  }`);
  const [concourse, courtyard, edge, outside, other] = result.whole.pois;
  expect(concourse).toEqual(expect.any(String));
  expect([courtyard, edge, outside]).toEqual([null, null, null]);
  expect(other).toEqual(expect.any(String));
  expect(other).not.toBe(concourse);
  expect(result.whole.addresses).toEqual(result.whole.pois);
  expect(result.whole.place_labels).toEqual(Array(5).fill(null));
  expect(result.child).toEqual(result.whole);
  expect(result.ambiguous.pois).toEqual(Array(5).fill(null));
});

it('shows the panned center on the first frame while new tiles load and honors a view change from a source listener', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { createObservedGlobeData } = await import('/src/benchmark.ts');
    const data = await createObservedGlobeData();
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2');
    let attempts = 0;
    const lng = 136.8815;
    const { map } = data.createObservedView(canvas, {
      cameraMotion: false, antialias: false, lighting: { mode: 'none' },
      view: { lng, lat: 35.167, z: 420, bearing: 0, pitch: 48 }
    }, () => {}, () => { attempts++; });
    const next = event => new Promise(done => {
      const off = map.on(event, () => { off(); done(); });
    });
    try {
      const source = data.addSource({id:'survey', type:'mvt-xyz', maxZoom:14,
        urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}'});
      const idle = next('idle');
      map.addLayer({id:'base', source, type:'mvt', buildingMode:'flat', tileFadeDurationMs:0,
        theme:{background:'#007700', layers:{'survey areas':{fillColor:'#007700'}}}});
      await idle;
      const settled = next('idle');
      const first = next('render');
      attempts = 0;
      map.setView({lng:lng+0.00525});
      await first;
      const pixel = new Uint8Array(4);
      gl.readPixels(400,300,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      const observed = {attempts, loading:source.getState().loading, center:map.getView().lng,
        pixel:[...pixel].slice(0,3)};
      await settled;
      let redirected = false;
      source.observeState().subscribe(() => {
        if(!redirected && source.getState().loading) {
          redirected = true;
          map.setView({lng});
        }
      });
      const rendered = new Promise(done => {
        const off = map.on('render', view => { off(); done(view.lng); });
      });
      map.setView({lng:lng+0.025});
      return {...observed, nextCenter:await rendered, redirected};
    } finally { map.release(); data.release(); }
  }`);
  expect(result.attempts).toBe(1);
  expect(result.loading).toBe(true);
  expect(result.center).toBeCloseTo(136.88675, 6);
  expect(result.pixel).toEqual([0, 119, 0]);
  expect(result.redirected).toBe(true);
  expect(result.nextCenter).toBeCloseTo(136.8815, 6);
});

it('submits the completed center tile in the frame that publishes its features while neighboring requests are held', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { createObservedGlobeData } = await import('/src/benchmark.ts');
    const bytes = await (await fetch('/tests/fixtures/mvt/survey.mvt')).arrayBuffer();
    const data = await createObservedGlobeData();
    const canvas = document.querySelector('canvas');
    const gl = canvas.getContext('webgl2');
    let attempt = 0, published = null, held = 0;
    const { map } = data.createObservedView(canvas, {
      antialias: false, cameraMotion: false, lighting: { mode: 'none' },
      view: { lng: 136.8815, lat: 35.167, z: 4200, pitch: 0, bearing: 0 }
    }, () => {}, () => { attempt++; });
    const settled = new Promise(done => { const off = map.on('idle', () => { off(); done(); }); });
    map.setGroundColor('#ff00ff');
    await settled;
    const at = map.unproject({x:400, y:300}), size = 2 ** 14;
    const x = Math.floor((at.lng + 180) / 360 * size);
    const y = Math.floor((1 - Math.asinh(Math.tan(at.lat * Math.PI / 180)) / Math.PI) / 2 * size);
    const previousFetch = window.fetch;
    let release;
    const neighbors = new Promise(done => { release = done; });
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (!path.startsWith('/held-tiles/')) return await previousFetch(input, init);
      if (path !== '/held-tiles/14/' + x + '/' + y) { held++; await neighbors; }
      return new Response(bytes);
    };
    try {
      const source = data.addSource({id:'survey', type:'mvt-xyz', urlTemplate:'/held-tiles/{z}/{x}/{y}', maxZoom:14});
      source.observeState().subscribe(() => {
        if (published === null && source.getState().dataCount) published = attempt;
      });
      const visible = new Promise((done, fail) => {
        map.on('error', fail);
        const off = map.on('render', () => {
          if (published === null) return;
          const pixel = new Uint8Array(4);
          gl.readPixels(400, 300, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          off();
          done({ sameFrame: attempt === published, held, pixel: [...pixel].slice(0,3) });
        });
      });
      map.addLayer({id:'base', source, type:'mvt', buildingMode:'flat', tileFadeDurationMs:0,
        theme: { background:'#007700', layers:{'survey areas':{fillColor:'#007700'}} }});
      const result = await visible;
      const finished = new Promise(done => { const off=map.on('idle', () => {off(); done();}); });
      release();
      await finished;
      return {...result, loading:source.getState().loading};
    } finally { release(); window.fetch=previousFetch; map.release(); data.release(); }
  }`);
  expect(result.held).toBeGreaterThan(0);
  expect(result.loading).toBe(false);
  expect(result.pixel).toEqual([0, 119, 0]);
  expect(result.sameFrame).toBe(true);
});

it('has the caption painter ready when the first cartographic bitmap is built', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const map = await harness.mount({view:{lng:-45,lat:12,z:11000000,bearing:0,pitch:0}, lighting:{mode:'none'}});
    const original = window.createImageBitmap;
    let ready;
    window.createImageBitmap = async (...args) => {
      const image = await original(...args);
      if (args[0] instanceof HTMLCanvasElement && args[0].width === 512 && ready === undefined) {
        ready = performance.getEntriesByType('resource').some((entry) =>
          new URL(entry.name).pathname === '/src/mvt-label-display.ts');
      }
      return image;
    };
    try {
      const source=map.data.addSource({id:'pins',type:'mvt-xyz',workerCount:0,
        urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}', maxZoom:0});
      const settled = new Promise((resolve,reject) => { map.on('idle',resolve); map.on('error',reject); });
      map.addLayer({id:'base', type:'mvt', source, tileFadeDurationMs:0,
        theme:{layers:{'survey areas':{labelFields:['survey']}}}});
      await settled;
      return {ready, visible:source.getFeatureIds('survey areas',0,1).length};
    } finally { window.createImageBitmap = original; }
  }`);
  expect(result.visible).toBe(1);
  expect(result.ready).toBe(true);
});

it('keeps a subpixel building visible and pickable and restores its mesh when its shadow is visible', async () => {
  const evaluate = await openMvtBrowser();
  const bytes = Array.from(stationTile(2048, 2048));
  const result = await evaluate(`async () => {
    const at={lng:0.5/16384*360,lat:Math.atan(Math.sinh(-Math.PI/16384))*180/Math.PI};
    let rejectBuilding=false, rejected=0;
    const instantiate=WebAssembly.instantiate;
    WebAssembly.instantiate=async (...args)=>{
      const result=await instantiate(...args), raw=result.instance.exports;
      return {...result,instance:{exports:{...raw,gm_vector_build:(...args)=>{
        if(rejectBuilding){rejected++;return -1;}return raw.gm_vector_build(...args);
      }}}};
    };
    let map;
    try { map=await harness.mount({view:{...at,z:4300,pitch:0,bearing:0},lighting:{mode:'none'}}); } finally {WebAssembly.instantiate=instantiate;}
    const original=window.fetch.bind(window);
    window.fetch=async (url,init)=>String(url).includes('/lod/')
      ? new Response(String(url).endsWith('/14/8192/8192')?Uint8Array.from(${JSON.stringify(bytes)}):new Uint8Array())
      : await original(url,init);
    const source=map.data.addSource({id:'buildings',type:'mvt-xyz',urlTemplate:'/lod/{z}/{x}/{y}',maxZoom:14});
    const idle=new Promise(done=>{const off=map.on('idle',()=>{off();done();});});
    const layer=map.addLayer({id:'map',source,type:'mvt',fallbackHeightMeters:5,filter:{include:['buildings']},
      tileFadeDurationMs:0,theme:{background:'#101010',layers:{buildings:{fillColor:'#ff0000'}}}});
    await idle;
    const gl=document.querySelector('canvas').getContext('webgl2'),draw=gl.drawArrays;
    let meshes=0;
    gl.drawArrays=function(...args){
      const program=gl.getParameter(gl.CURRENT_PROGRAM);
      if(program && gl.getUniformLocation(program,'depthOnly')) meshes++;
      return draw.apply(this,args);
    };
    const frame=async action=>{
      meshes=0;
      await new Promise((done,reject)=>{
        const fail=e=>{off();reject(e.error);};
        const off=map.on('render',()=>{off();window.removeEventListener('error',fail);done();});
        window.addEventListener('error',fail,{once:true});
        action();
      });
      const p=map.project(at);
      const [red,green]=harness.sample([[p.x,p.y]])[0];
      return {solid:meshes>0,hit:layer.pickBuilding(p)?.footprintId,red,green};
    };
    try {
      const shadows={mode:'fixed',directionToLight:[1,0,0.2],ambient:1,softness:0,shadowStrength:0.7};
      const frames=[await frame(()=>map.resize()),await frame(()=>map.setLighting(shadows)),
        await frame(()=>map.setLighting({mode:'none'}))];
      rejectBuilding=true;
      frames.push(await frame(()=>map.setLighting(shadows)));
      const lng=map.getView().lng;
      frames.push(await frame(()=>map.setView({lng:lng+0.0001})));
      rejectBuilding=false;
      frames.push(await frame(()=>map.setView({lng})));
      const solid=await frame(()=>layer.setBuildingHighlight(frames[0].hit,'#00ff00'));
      // If even the fallback fill exceeds the budget the map must remain pickable.
      rejectBuilding=true;
      const limited=await frame(()=>map.setLighting({mode:'none'}));
      rejectBuilding=false;
      const flat=await frame(()=>map.setView({lng:lng+0.0001}));
      const raised=await frame(()=>map.setLighting(shadows));
      return {frames,rejected,limited,selection:[solid,flat,raised]};
    } finally {gl.drawArrays=draw;}
  }`);
  expect(result.rejected).toBeGreaterThan(0);
  expect(result.limited.hit).toBe(result.frames[0].hit);
  expect(result.limited.red).toBeGreaterThan(100);
  expect(result.selection.map((v: { solid: boolean }) => v.solid)).toEqual([
    true,
    false,
    true,
  ]);
  for (const frame of result.selection) {
    expect(frame.hit).toBe(result.frames[0].hit);
    expect(frame.green).toBeGreaterThan(100);
    expect(frame.green).toBeGreaterThan(frame.red);
  }
  expect(result.frames.map((v: { solid: boolean }) => v.solid)).toEqual([
    false,
    true,
    false,
    false,
    false,
    true,
  ]);
  expect(result.frames[0].hit).toEqual(expect.any(String));
  expect(
    result.frames.every(
      (v: { hit: string; red: number }) =>
        v.hit === result.frames[0].hit && v.red > 100
    )
  ).toBe(true);
});

it('outlines land and building exteriors and courtyards without tracing tile cuts', async () => {
  const evaluate = await openMvtBrowser();
  const samples = await evaluate(`async () => {
    const { paintTestTile } = await import('/tests/mvt-cartography-fixture.ts');
    const result = [];
    for (const theme of ['light','dark']) for (const group of ['park','water_polygons','buildings']) {
      for (const mode of ['flat','extruded']) {
        const shapes = {[group]:[{kind:'outer',properties:{height:12},
          points:[[0,15],[105,15],[105,115],[0,115]],
          holes:[[[35,35],[35,75],[75,75],[75,35]]]}]};
        const pixel = await paintTestTile(shapes, theme, 16, undefined, mode);
        const west = await paintTestTile(shapes, theme, 16, {z:17,x:0,y:1}, mode);
        const east = await paintTestTile(shapes, theme, 16, {z:17,x:1,y:1}, mode);
        result.push([pixel(90,40),pixel(104,40),pixel(34,50),pixel(0,40),west(127,60),east(0,60)]);
      }
    }
    return result;
  }`);
  for (const [inside, outsideEdge, courtyardEdge, cut, west, east] of samples) {
    expect(outsideEdge).not.toBe(inside);
    expect(courtyardEdge).not.toBe(inside);
    expect(cut).toBe(inside);
    expect(west).toBe(inside);
    expect(east).toBe(inside);
  }
});

it('uses each inferred building colour and configured height consistently on the roof and footprint', async () => {
  const evaluate = await openMvtBrowser();
  const bytes = Array.from(stationTile(2048, 2048));
  const samples = await evaluate(`async () => {
    const ll=(x,y)=>({lng:(8192+x/4096)/16384*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const map=await harness.mount({view:{...ll(2048,2048),z:900,bearing:0,pitch:0},lighting:{mode:'none'},antialias:false});
    const fetchTile=window.fetch.bind(window);
    window.fetch=async (url,init)=>String(url).includes('/inferred/') ?
      new Response(String(url).endsWith('/14/8192/8192')?Uint8Array.from(${JSON.stringify(bytes)}):new Uint8Array()) : await fetchTile(url,init);
    const source=map.data.addSource({id:'s',type:'mvt-xyz',urlTemplate:'/inferred/{z}/{x}/{y}',maxZoom:14});
    const idle=()=>new Promise(ok=>{const off=map.on('idle',()=>{off();ok();});});
    let next=idle();
    const layer=map.addLayer({id:'b',type:'mvt',source,buildingMode:'flat',fallbackHeightMeters:45,fallbackHeightMode:'density',
      tileFadeDurationMs:0,filter:{include:['buildings']}});
    await next;
    const sample=()=>[[2048,2048],[2288,2268],[1853,2023]].map(([x,y])=>{
      const p=map.project(ll(x,y));
      return {color:harness.sample([[p.x,p.y]])[0].slice(0,3),height:layer.pickBuilding(p)?.height};
    });
    const result=[];
    for(const theme of ['light','dark']){
      next=idle();layer.setTheme(theme);layer.setBuildingMode('flat');map.resize();await next;
      const flat=sample();next=idle();layer.setBuildingMode('extruded');await next;
      result.push([flat,sample()]);
    }
    return result;
  }`);
  for (const [flat, roof] of samples) {
    expect(
      new Set(flat.map((p: { color: number[] }) => p.color.join(','))).size
    ).toBeGreaterThan(1);
    expect(
      flat.every(
        (p: { height: { estimated: boolean; roofMeters: number } }) =>
          p.height.estimated &&
          p.height.roofMeters >= 22.5 &&
          p.height.roofMeters <= 67.5
      )
    ).toBe(true);
    expect(roof).toEqual(flat);
  }
});

it('draws outlines on the raised outer and courtyard roof edges and keeps the roof interior clear', async () => {
  const evaluate = await openMvtBrowser();
  const bytes = Array.from(stationTile(2048, 2048));
  const samples = await evaluate(`async()=>{
    const {createCore}=await import('/src/core.ts'),{createCamera}=await import('/src/camera.ts');
    const {createDrawFrame}=await import('/src/draw-frame.ts'),{globePosition}=await import('/src/extrusion-mesh.ts');
    const ll=(x,y)=>({lng:(8192+x/4096)/16384*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const view={...ll(2048,2048),z:650,bearing:0,pitch:0};
    const map=await harness.mount({view,lighting:{mode:'none'},antialias:false});
    const original=window.fetch.bind(window);
    window.fetch=async (url,init)=>String(url).includes('/rim/') ?
      new Response(String(url).endsWith('/14/8192/8192')?Uint8Array.from(${JSON.stringify(bytes)}):new Uint8Array()) : await original(url,init);
    const source=map.data.addSource({id:'s',type:'mvt-xyz',urlTemplate:'/rim/{z}/{x}/{y}',maxZoom:14});
    const idle=()=>new Promise(ok=>{const off=map.on('idle',()=>{off();ok();});});
    const ready=idle();
    map.addLayer({id:'b',type:'mvt',source,filter:{include:['buildings']},tileFadeDurationMs:0,
      fallbackHeightMeters:140,theme:{background:'#101010',layers:{buildings:{fillColor:'#eeeeee'}}}});
    await ready;
    const core=await createCore('scalar'),camera=createCamera(core,view,800,600,45),draw=createDrawFrame(core);
    try {
      const results=[];
      for(const [pitch,z] of [[0,650],[37,650],[37,2100]]){
        const next=idle();map.setView({...view,z,pitch,lat:view.lat-(z-140)*Math.tan(pitch*Math.PI/180)/111319});map.resize();await next;
        camera.update(map.getView(),800,600);
        const f=draw.prepare(camera,{mode:'none'}).values(0,41);
        const probe=(x,y)=>{
          const at=ll(x,y);
          const d=globePosition(at.lng,at.lat,140).map((v,i)=>v-f[35+i]-f[38+i]);
          const axis=i=>d[0]*f[i]+d[1]*f[i+3]+d[2]*f[i+6];
          const sx=400*(1+axis(0)/(-axis(2)*f[18])),sy=300*(1-axis(1)/(-axis(2)*f[19]));
          const square=[];for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++)square.push([sx+i,sy+j]);
          return harness.sample(square);
        };
        const pixels=await new Promise(ok=>{const off=map.on('render',()=>{off();ok([probe(2103,2048),probe(2018,2118),probe(2048,2048)]);});map.resize();});
        results.push(pixels.map(row=>Math.max(...row.map(([r,g,b])=>r-b))));
      }
      return results;
    } finally {draw.dispose();camera.dispose();}
  }`);
  for (const [outer, courtyard, interior] of samples.slice(0, 2)) {
    expect(outer).toBeGreaterThan(15);
    expect(courtyard).toBeGreaterThan(15);
    expect(interior).toBe(0);
  }
  const [farEdge] = samples[2];
  expect(farEdge).toBeGreaterThan(0);
  expect(farEdge).toBeLessThan(samples[1][0] - 5);
});

it('preserves overlapping fills, courtyards and their paint order when buildings share a source record', async () => {
  const evaluate = await openMvtBrowser();
  const differences = await evaluate(`async()=>{
    const {drawMvtTile}=await import('/src/mvt-cartography.ts'),{mvtTheme}=await import('/src/mvt-theme.ts');
    const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
    const components=[[rect(14,14,78,78),rect(28,28,45,45).reverse()],[rect(40,21,65,60)],[rect(101,18,10,81)]];
    const at={z:16,x:50,y:70},space={...at,extent:128,projection:'web-mercator'};
    const render=async(grouped)=>{
      const paths=[],xyz=[],features=[];
      const building=(rings)=>{
        if(!grouped || !features.length)features.push({id:features.length,properties:{}});
        for(const [i,ring] of rings.entries()){
          paths.push({feature:features.length-1,kind:i?'hole':'outer',start:xyz.length/3,count:ring.length});
          for(const [x,y] of ring)xyz.push(x,y,0);
        }
      };
      components.forEach(building);
      if(grouped)for(let i=0;i<300;i++)building([rect(135+i,140,1,1)]);
      const tile={part:{group:'buildings',data:{space,features,paths,coordinates:new Float64Array(xyz)}},
        featureCount:features.length,points:[],tilePoints:new Float64Array(),originalIds:new Map()};
      const {image}=await drawMvtTile(new Map([['buildings',tile]]),mvtTheme('light'),at,128,5,'flat','density');
      const c=document.createElement('canvas');c.width=c.height=128;
      const ctx=c.getContext('2d');ctx.drawImage(image,0,0);image.close();
      return ctx.getImageData(0,0,128,128).data;
    };
    const reference=await render(false),grouped=await render(true);
    let differences=0;for(let i=0;i<reference.length;i++)if(Math.abs(reference[i]-grouped[i])>1)differences++;
    return differences;
  }`);
  expect(differences).toBe(0);
});

it('materializes only the building paths needed for the current child and reuses them on return', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const { drawMvtTile } = await import('/src/mvt-cartography.ts');
    const { mvtTheme } = await import('/src/mvt-theme.ts');
    const features=[], paths=[], xyz=[];
    const add=(id,x,y)=>{
      paths.push({kind:'outer',feature:features.length,start:xyz.length/3,count:5});
      features.push({id,properties:{}});
      for(const [a,b] of [[0,0],[4,0],[4,4],[0,4],[0,0]])xyz.push(x+a,y+b,0);
    };
    add('west',8,8);
    for(let i=0;i<100;i++)add(i,450+(i%10)*5,3+Math.floor(i/10)*5);
    const space={z:14,x:0,y:0,extent:512,projection:'web-mercator'};
    const data={space,features,paths,coordinates:new Float64Array(xyz)};
    const tile={part:{group:'buildings',data},featureCount:features.length,tilePoints:new Float64Array()};
    const layers=new Map([['buildings',tile]]), theme=mvtTheme('light'), rows=[];
    const move=Path2D.prototype.moveTo;
    let subpaths=0;
    Path2D.prototype.moveTo=function(x,y){subpaths++;move.call(this,x,y);};
    try {
      for(const x of [0,7,0]){
        subpaths=0;
        const {image,painted}=await drawMvtTile(layers,theme,{z:17,x,y:0},128,0,'flat');
        rows.push({shown:painted.length,first:painted[0].source.id,subpaths});
        image.close();
      }
    } finally { Path2D.prototype.moveTo=move; }
    return rows;
  }`);
  expect(result).toEqual([
    { shown: 1, first: 'west', subpaths: 1 },
    { shown: 100, first: 0, subpaths: 100 },
    { shown: 1, first: 'west', subpaths: 0 },
  ]);
});

it('draws dense coloured footprints and their outlines without copying every contour twice', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {drawMvtTile}=await import('/src/mvt-cartography.ts'), {mvtTheme}=await import('/src/mvt-theme.ts');
    const at={z:14,x:0,y:0}, space={...at,extent:512,projection:'web-mercator'};
    const xyz=[],paths=[];
    for(let i=0;i<400;i++){
      const x=i===0?0:8+(i%20)*24, y=8+Math.floor(i/20)*24;
      paths.push({kind:'outer',feature:i<2?0:1,start:xyz.length/3,count:5});
      for(const [a,b] of [[0,0],[10,0],[10,10],[0,10],[0,0]])xyz.push(x+a,y+b,0);
    }
    const features=[{id:1,properties:{height:10}},{id:2,properties:{}}];
    const tile={part:{group:'buildings',data:{space,features,paths,coordinates:new Float64Array(xyz)}},
      featureCount:features.length,tilePoints:new Float64Array()};
    const layers=new Map([['buildings',tile]]), theme=mvtTheme('light'), add=Path2D.prototype.addPath;
    const originalFill=CanvasRenderingContext2D.prototype.fill, tintFills=new Set();
    let copies=0,repeatedTint=false;
    Path2D.prototype.addPath=function(...args){copies++;return add.apply(this,args);};
    CanvasRenderingContext2D.prototype.fill=function(...args){
      if(args[1]==='evenodd'){
        if(tintFills.has(this.fillStyle))repeatedTint=true;
        tintFills.add(this.fillStyle);
      }
      return originalFill.apply(this,args);
    };
    try{
      const {image,painted}=await drawMvtTile(layers,theme,at,512,5,'flat','density');
      const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d');
      ctx.drawImage(image,0,0);image.close();
      const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data).join(',');
      const colours=new Set(Array.from({length:19},(_,i)=>pixel(37+24*i,12)));
      return {copies,shown:painted.length,variations:colours.size,repeatedTint,cut:pixel(0,12),interior:pixel(5,12),rim:pixel(9,12)};
    } finally {Path2D.prototype.addPath=add;CanvasRenderingContext2D.prototype.fill=originalFill;}
  }`);
  expect(result.shown).toBe(400);
  expect(result.variations).toBeGreaterThan(1);
  expect(result.repeatedTint).toBe(false);
  expect(result.cut).toBe(result.interior);
  expect(result.rim).not.toBe(result.interior);
  expect(result.copies).toBeLessThan(result.shown * 1.2);
});

it('paints dense buildings once and keeps individual courtyards pickable past the original coordinate lease', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {drawMvtTile,pickMvtFootprint}=await import('/src/mvt-cartography.ts');
    const {mvtTheme}=await import('/src/mvt-theme.ts');
    const view={z:14,x:1,y:1}, xyz=[], paths=[], features=[];
    const add=(feature,kind,x,y,d)=>{
      paths.push({feature,kind,start:xyz.length/3,count:5});
      for(const [u,v] of [[0,0],[d,0],[d,d],[0,d],[0,0]]) xyz.push(x+u,y+v,0);
    };
    for(let i=0;i<400;i++) {
      const x=i===0?0:4+(i%20)*24,y=4+Math.floor(i/20)*24;
      features.push({id:i,properties:{height:10}});
      add(i,'outer',x,y,16);
      add(i,'hole',x+4,y+4,8);
    }
    const coordinates=new Float64Array(xyz);
    const data={coordinates,features,paths,space:{...view,extent:512,projection:'web-mercator'}};
    const layer={part:{group:'building',data},featureCount:features.length,tilePoints:new Float64Array()};
    const move=Path2D.prototype.moveTo;
    let traversals=0;
    Path2D.prototype.moveTo=new Proxy(move,{apply:(fn,self,args)=>{traversals++;return Reflect.apply(fn,self,args);}});
    try {
      const {image,painted}=await drawMvtTile(new Map([['building',layer]]),mvtTheme('light'),view,512,5,'flat');
      image.close();
      coordinates.fill(0);
      const initial=traversals;
      const ctx=document.createElement('canvas').getContext('2d');
      const pick=(x,y)=>pickMvtFootprint(painted,ctx,x,y)?.id;
      return {initial, hits:[pick(2,6),pick(10,12),pick(30,6),pick(2,6)], traversals};
    } finally {Path2D.prototype.moveTo=move;}
  }`);
  expect(result.hits).toEqual([0, null, 1, 0]);
  // Two additional open contours omit the producer edge at x=0.
  expect(result.initial).toBe(802);
  expect(result.traversals).toBeLessThanOrEqual(806);
});

it('bounds the number of contours appended to a growing path without splitting one flat colour into many fills', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async () => {
    const {createFootprintPaintBatch}=await import('/src/mvt-footprint-paint.ts');
    const count=new WeakMap();
    let longest=0, fills=0;
    const batch=createFootprintPaintBatch(512,1,0,0,1,(path,shape)=>{
      path.rect(shape.left,shape.top,3,3);
      const n=(count.get(path)??0)+1;
      count.set(path,n);
      longest=Math.max(longest,n);
    },()=>fills++,()=>{});
    for(let i=0;i<1600;i++){
      const x=1+(i%40)*12,y=1+Math.floor(i/40)*12;
      batch.add({left:x,right:x+3,top:y,bottom:y+3},'#888',undefined);
    }
    batch.flush();
    return {longest,fills};
  }`);
  expect(result.fills).toBe(1);
  expect(result.longest).toBeLessThanOrEqual(32);
});

it('resumes a partial street tile across coordinate relocation and never publishes an aborted canvas', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {drawMvtTile}=await import('/src/mvt-cartography.ts'),{mvtTheme}=await import('/src/mvt-theme.ts');
    const at={z:14,x:0,y:0},features=[],paths=[],xyz=[];
    for(let i=0;i<1024;i++) {
      features.push({id:i,properties:{}});
      paths.push({kind:'line',feature:i,start:xyz.length/3,count:2});
      xyz.push(0,i%256,0,256,i%256,0);
    }
    let coordinates=new Float64Array(xyz), checks=0;
    const layer={part:{group:'streets',data:{space:{...at,extent:256},features,paths,get coordinates(){return coordinates;}}},tilePoints:new Float64Array()};
    const run=async (pause)=>await drawMvtTile(new Map([['streets',layer]]),mvtTheme('light'),at,256,5,'flat','fixed',undefined,pause);
    const painted=await run(async()=>{checks++; coordinates=structuredClone(coordinates,{transfer:[coordinates.buffer]});});
    const ctx=document.createElement('canvas').getContext('2d');
    const last=ctx.isPointInStroke(painted.painted.at(-1).path,20,255);
    painted.image.close();
    let cancelled=false;
    try { (await run(async()=>{throw new DOMException('cancelled','AbortError');})).image.close(); }
    catch(e){cancelled=e.name==='AbortError';}
    return {checks,last,cancelled};
  }`);
  expect(result.cancelled).toBe(true);
  expect(result.last).toBe(true);
  expect(result.checks).toBeGreaterThan(6);
});

it('decodes real tiles on one worker without detaching the source cache', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {createMvtPool}=await import('/src/mvt-pool.ts');
    const {default:TileWorker}=await import('/src/mvt-worker.ts?worker&inline');
    const wire=new Uint8Array(await(await fetch('/tests/fixtures/mvt/survey.mvt')).arrayBuffer());
    const pool=createMvtPool(1,()=>new TileWorker());
    try {
      const original=wire.byteLength;
      const data=await pool.run({wire,address:{z:0,x:0,y:0},names:['survey areas'],style:undefined},new AbortController().signal,()=>0);
      const layer=data?.layers.get('survey areas');
      return {size:wire.byteLength,original,features:layer?.featureCount,kinds:layer?.part.data.paths.map(p=>p.kind),ids:[...layer.originalIds.values()]};
    } finally {pool.dispose();}
  }`);
  expect(result.size).toBe(result.original);
  expect(result.ids).toEqual([9, 10, 11]);
  expect(result.kinds).toEqual(['line', 'line', 'outer', 'hole', 'outer']);
});

it('publishes shared worker imagery and inspection data across views and recovers from a worker launch error', async () => {
  const evaluate = await openMvtBrowser();
  const results = await evaluate(`async()=>{
    const {createGlobeData}=await import('/src/index.ts');
    const {sampleCanvasPixels}=await import('/tests/canvas-pixels.ts');
    const original=window.Worker;
    const theme=(geometry,survey)=>({
      background:'#112233',
      layers:{'survey areas':{
        fillColor:'#00cc77',pointColor:'#ff0000',pointRadius:12,labelFields:[],
        filter:['all',['==',['geometry-type'],geometry],['==',['get','survey'],survey]],
      }},
    });
    const idle=map=>new Promise((resolve,reject)=>{
      const off=map.on('idle',()=>{off();fail();resolve();});
      const fail=map.on('error',e=>{off();fail();reject(e);});
    });
    const results=[];
    for(const [workerCount,fail] of [[1,false],[0,false],[1,true]]) {
      const data=await createGlobeData(),views=[],canvases=[];
      let starts=0, sent=0, received=0, stops=0;
      window.Worker=new Proxy(original,{construct:(target,args)=>{
        starts++;
        if(fail) throw new Error('worker disabled');
        const w=Reflect.construct(target,args);
        const post=w.postMessage.bind(w),stop=w.terminate.bind(w);
        w.postMessage=(message,transfer)=>{if(message.wire) sent++;post(message,transfer);};
        w.addEventListener('message',e=>{if(e.data.result?.image instanceof ImageBitmap) received++;});
        w.terminate=()=>{stops++;stop();};
        return w;
      }});
      const source=data.addSource({id:'survey',type:'mvt-xyz',workerCount,urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}',maxZoom:0});
      const open=async()=>{
        const canvas=document.createElement('canvas');
        canvas.style.cssText='width:160px;height:120px';document.body.append(canvas);canvases.push(canvas);
        const map=await data.createGlobeMap(canvas,{view:{lng:-45,lat:12,z:11000000,bearing:0},lighting:{mode:'none'}});
        views.push(map);
        const settled=idle(map);
        map.addLayer({id:'base',type:'mvt',source,tileFadeDurationMs:0,theme:theme('polygon','local')});
        await settled;
        return map;
      };
      let single,shared;
      const frames=[];
      try{
        const a=await open();
        single=sent;
        const b=await open();
        shared=sent;
        a.release();
        const query=b.getMvtFeatures(source);
        const locations=[[-25,5],[-52.55859375,36.59788913]].map(([lng,lat])=>{
          const p=b.project({lng,lat});
          return [p.x,p.y];
        });
        const inspect=()=>{
          const pixels=sampleCanvasPixels(canvases[1],locations).map(pixel=>pixel.slice(0,3));
          const features=query.getFeatureIds('survey areas',0,10).map(id=>{
            const feature=query.getFeature('survey areas',id);
            return [feature.originalId,feature.properties.survey,feature.paths.length];
          });
          frames.push({pixels,features});
        };
        inspect();
        for(const next of [theme('point','local'),theme('point','regional')]){
          const settled=idle(b);
          b.getLayer('base').setTheme(next);
          await settled;
          inspect();
        }
      } finally {
        window.Worker=original;
        views.forEach(v=>v.release());data.release();canvases.forEach(c=>c.remove());
      }
      results.push({starts,single,shared,sent,received,stops,frames});
    }
    return results;
  }`);
  const background = [17, 34, 51];
  const features = [
    [9, 'local', 0],
    [10, 'local', 2],
    [11, 'local', 3],
  ];
  for (const row of results) {
    expect(row.shared).toBe(row.single);
    expect(row.frames).toEqual([
      { pixels: [[0, 204, 119], background], features },
      { pixels: [background, [255, 0, 0]], features },
      { pixels: [background, background], features },
    ]);
  }
  expect(results[0].single).toBeGreaterThan(0);
  expect(results[0].sent).toBeGreaterThan(results[0].shared);
  expect(results[0].received).toBe(results[0].sent);
  expect(results[0].stops).toBe(results[0].starts);
  expect(results[1]).toMatchObject({ starts: 0, sent: 0 });
  expect(results[2]).toMatchObject({ starts: 1, sent: 0 });
});

it('matches street imagery, restored road names and footprint identities with and without workers', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {createCore} = await import('/src/core.ts');
    const {mvtTheme} = await import('/src/mvt-theme.ts');
    const {createMvtSourceState} = await import('/src/mvt-source.ts');
    const address = {z:14,x:8192,y:8192};
    const noop = ()=>{};
    const run = async workerCount=>{
      const core=await createCore('scalar');
      const source=createMvtSourceState({
        type:'mvt-xyz',id:'streets',workerCount,
        urlTemplate:'/tests/fixtures/mvt/streets-and-buildings.mvt?z={z}&x={x}&y={y}'
      },core,noop,noop,noop,noop);
      const display=source.attach(noop,noop);
      const signal=new AbortController().signal;
      const theme=mvtTheme({base:'dark',layers:{buildings:{fillColor:'#cc88aa'}}});
      const surface=document.createElement('canvas');
      surface.width=surface.height=512;
      const ctx=surface.getContext('2d');
      try{
        const reader=await display.readTile(address,signal);
        const tile=await display.paint({reader,names:[...reader.names]},theme,address,512,5,'flat','density',signal,()=>0);
        ctx.drawImage(tile.image,0,0);
        const pixels=ctx.getImageData(0,0,512,512).data;
        core.memory.grow(1);
        const captions=tile.captions.map(c=>[c.text,c.at,c.priority,c.paths?.().map(p=>[p.length,p.at(0)])]);
        const pick=tile.pick;
        tile.dispose();
        // The fade can keep this hit test after the resident layer has gone.
        core.memory.grow(1);
        const hits=[1300,1700,2048,2390].map(x=>pick(ctx,x/8,256));
        return {pixels,captions,hits};
      }finally{display.dispose();source.dispose();}
    };
    const a=await run(0),workers=[];
    for(const count of [2,4]){
      const b=await run(count);
      let difference=0;
      for(let i=0;i<a.pixels.length;i++) difference+=Math.abs(a.pixels[i]-b.pixels[i]);
      workers.push({delta:difference/a.pixels.length,captions:b.captions,hits:b.hits});
    }
    return {local:a.captions,hits:a.hits,workers};
  }`);
  expect(result.local.some((c: unknown[]) => c[3])).toBe(true);
  expect(result.hits[0]).toBeNull();
  expect(result.hits.filter(Boolean)).toHaveLength(3);
  for (const worker of result.workers) {
    expect(worker.delta).toBeLessThan(0.2);
    expect(worker.captions).toEqual(result.local);
    expect(worker.hits).toEqual(result.hits);
  }
});

it('retires in-flight worker requests on layer removal and map release and lets a new display finish', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {createGlobeData}=await import('/src/index.ts');
    const data=await createGlobeData(), original=Worker;
    const canvas=document.querySelector('canvas');
    let cancellations=0, stops=0, started, map;
    window.Worker=new Proxy(original,{construct:(target,args)=>{
      const w=Reflect.construct(target,args), post=w.postMessage.bind(w), terminate=w.terminate.bind(w);
      w.postMessage=(message,transfer)=>{
        if(message.cancel) cancellations++;
        post(message,transfer);
        if(message.wire) started?.();
      };
      w.terminate=()=>{stops++;terminate();};
      return w;
    }});
    const source=data.addSource({id:'area',type:'mvt-xyz',workerCount:1,urlTemplate:'/tests/fixtures/mvt/survey.mvt?z={z}&x={x}&y={y}',maxZoom:0});
    const add=()=>map.addLayer({id:'base',type:'mvt',source,tileFadeDurationMs:0});
    const inFlight=()=>new Promise(resolve=>{started=resolve;});
    try {
      map=await data.createGlobeMap(canvas,{view:{lng:0,lat:10,z:11000000,bearing:0}});
      const first=inFlight();
      const base=add();
      await first;
      base.release();
      const second=inFlight();
      add();
      await second;
      map.release();
      const afterRemoval=cancellations;
      const replacement=document.createElement('canvas');
      document.body.append(replacement);
      map=await data.createGlobeMap(replacement,{view:{lng:0,lat:10,z:11000000,bearing:0}});
      const settled=new Promise((resolve,reject)=>{map.on('idle',resolve);map.on('error',reject);});
      add();
      await settled;
      const count=map.getMvtFeatures(source).getFeatureIds('survey areas',0,8).length;
      const loading=source.getState().loading;
      map.release();
      data.release();
      return {afterRemoval,stops,count,loading};
    }finally{
      window.Worker=original;
      map?.release(); data.release();
    }
  }`);
  expect(result).toEqual({
    afterRemoval: 2,
    stops: 1,
    count: 3,
    loading: false,
  });
});

it('reprojects visible names, shows new stations during motion and fills in lower priorities when stationary', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {createMvtLabelDisplay}=await import('/src/mvt-label-display.ts');
    const {mvtTheme}=await import('/src/mvt-theme.ts');
    const display=createMvtLabelDisplay(document.createElement('canvas').getContext('webgl2'));
    const style=mvtTheme('light').style('place',{});
    const caption=(text,lng)=>({source:{sourceLayer:'place',id:text},text,style,
       at:{lng,lat:0},priority:3,marker:false,length:Infinity});
    const a=caption('A',60), b=caption('B',180), c=caption('C',300);
    const station={...caption('station',240),priority:mvtTheme('light').style('poi',{railway:'station'}).priority};
    let inspected=0;
    const hidden={...caption('hidden',-100),get priority(){inspected++;return 3}};
    const stable={captions:[hidden]};
    const first=[{captions:[a,b]},stable], moved=[stable,{captions:[b,c,station]}];
    const layout={placement:'visible',rotation:'viewport'};
    const values=new Float32Array(41), frame={values:()=>values};
    const camera={core:{},viewport:()=>({width:300,height:150}),unproject:()=>null,
      projectLine:p=>({x:p.lng-values[0],y:75,inverseDepth:1})};
    const draw=(tiles,offset,moving)=>{
      values[0]=offset;
      display.render(camera,frame,tiles,'#fff',layout,1,{mode:'ground'},0,false,moving);
      return display.placements().map(p=>[p.text,p.x]);
    };
    try {
      const start=draw(first,0,false);
      inspected=0;
      const moving=draw(moved,90,true);
      const repeated=inspected;
      return {repeated,frames:[start,moving,draw(moved,90,false)]};
    }
    finally {display.lose();}
  }`);
  expect(result.repeated).toBe(0);
  expect(result.frames).toEqual([
    [
      ['A', 60],
      ['B', 180],
    ],
    [
      ['station', 150],
      ['B', 90],
    ],
    [
      ['station', 150],
      ['B', 90],
      ['C', 210],
    ],
  ]);
});

it('keeps cached names while refining a crowded destination and drops unfinished names on the next move', async () => {
  const evaluate = await openMvtBrowser();
  const result = await evaluate(`async()=>{
    const {createMvtLabelDisplay}=await import('/src/mvt-label-display.ts');
    const {mvtTheme}=await import('/src/mvt-theme.ts');
    const canvas=document.createElement('canvas');
    canvas.width=800;canvas.height=600;
    const display=createMvtLabelDisplay(canvas.getContext('webgl2'));
    const style=mvtTheme('light').style('place',{});
    const caption=(text,id)=>({source:{sourceLayer:'place',id:text},text,style,
      at:{lng:40+id%10*80,lat:45+Math.floor(id/10)*50},priority:3,marker:false,length:Infinity});
    const known=caption('known',99);
    const first=[{captions:[known]}],dense=[{captions:[...Array.from({length:99},(_,i)=>caption('n'+i,i)),known]}];
    const layout={placement:'visible',rotation:'viewport'};
    const values=new Float32Array(41),frame={values:()=>values};
    let projections=0;
    const camera={core:{},viewport:()=>({width:800,height:600}),unproject:()=>null,
      projectLine:p=>{projections++;return {x:p.lng-values[0],y:p.lat,inverseDepth:1}}};
    const draw=(tiles,offset,moving)=>{
      values[0]=offset;
      display.render(camera,frame,tiles,'#fff',layout,1,{mode:'ground'},0,false,moving);
      return display.placements().map(p=>p.text);
    };
    try {
      draw(first,0,false);
      draw(dense,10,true);
      const partial=draw(dense,10,false),pending=display.pending();
      const back=draw(first,0,true);
      draw(first,0,false);
      const cancelled=!display.pending();
      draw(dense,10,true);
      projections=0;
      let all=draw(dense,10,false);
      for(let i=0;i<100&&display.pending();i++) all=draw(dense,10,false);
      return {partial,pending,back,cancelled,all,projections,done:!display.pending()};
    } finally {display.lose();}
  }`);
  expect(result.partial).toContain('known');
  expect(result.partial.length).toBeGreaterThan(1);
  expect(result.partial.length).toBeLessThan(100);
  expect(result.pending).toBe(true);
  expect(result.back).toEqual(['known']);
  expect(result.cancelled).toBe(true);
  expect(result.all).toEqual([
    ...Array.from({ length: 99 }, (_, i) => 'n' + i),
    'known',
  ]);
  expect(result.projections).toBe(100);
  expect(result.done).toBe(true);
});

it('releases transferred road coordinates while the bitmap and lazy labels are still resident', async () => {
  const evaluate = await openMvtBrowser(true);
  const result = await evaluate(`async()=>{
    const {createCore}=await import('/src/core.ts');
    const {createMvtSourceState}=await import('/src/mvt-source.ts');
    const {createMvtPaintCache}=await import('/src/mvt-painted-tile.ts');
    const {createMvtPool}=await import('/src/mvt-pool.ts');
    const {default:TileWorker}=await import('/src/mvt-worker.ts?worker&inline');
    const {mvtTheme}=await import('/src/mvt-theme.ts');
    const core=await createCore('scalar'),noop=()=>{};
    const state=createMvtSourceState({type:'mvt-xyz',id:'roads',workerCount:0,
      urlTemplate:'/tests/fixtures/mvt/streets-and-buildings.mvt?z={z}&x={x}&y={y}'},core,noop,noop,noop,noop);
    const view=state.attach(noop,noop),pool=createMvtPool(1,()=>new TileWorker());
    let temporary, tile;
    const paint=createMvtPaintCache(core,undefined,async(...args)=>{
      const result=await pool.run(...args);
      temporary=new WeakRef(result.layers.get('street_labels').part.data.coordinates.buffer);
      return result;
    });
    try {
      const address={z:14,x:8192,y:8192},signal=new AbortController().signal;
      const reader=await view.readTile(address,signal);
      tile=await paint({reader,names:[...reader.names]},mvtTheme('light'),address,512,5,'flat','fixed',signal);
      await new Promise(requestAnimationFrame);
      window.gc();
      return {released:!temporary.deref(),width:tile.image.width,
        path:tile.captions.some(c=>c.paths?.().length>0)};
    } finally {tile?.dispose();pool.dispose();view.dispose();state.dispose();}
  }`);
  expect(result).toEqual({ released: true, width: 512, path: true });
});

it('picks only drawn symbols on the last frame and lets selection override priority across layers', async () => {
  const evaluate = await openMvtBrowser();
  const hits = await evaluate(`async()=>{
 const map=await harness.mount({view:{lng:0,lat:0,z:12000000,bearing:0,pitch:0}});
 const image=await harness.whiteIcon();
 const next=()=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve();});});
 const at={x:400,y:300};
 const draw=async(action)=>{const pending=next();action();await pending;return map.pickSymbol(at)?.id??null;};
 const add=(id,key,priority)=>{
 const source=map.data.addSource({type:'points',id});
 source.add([{id:key,lng:0,lat:0,z:0}]);
 const layer=map.addLayer({type:'icons',source,id,style:{image,width:30,height:30,anchor:[.5,.5]}});
 map.setSymbolLayout(id,{group:'places',priority});
 return layer;
 };
 const city=add('cities',17,10),town=add('towns','town',1);
 await next();
 const result=[map.pickSymbol(at)?.id,await draw(()=>map.setSymbolLayout('towns',{group:'places',preferredId:'town'})),
 await draw(()=>town.setState({visible:false})),await draw(()=>city.setState({opacity:0}))];
 return result;
 }`);
  expect(hits).toEqual([17, 'town', 17, null]);
});

it('keeps a selected roof pickable through an animated reversal on video', async () => {
  const evaluate = await openMvtBrowser();
  await evaluate(`async()=>{
    const ll = (x,y) => ({lng:(8192+x/4096)/16384*360-180,
      lat:Math.atan(Math.sinh(Math.PI*(1-2*(8192+y/4096)/16384)))*180/Math.PI});
    const map=await harness.mount({view:{lng:ll(2048,2048).lng,lat:ll(2048,2048).lat-680*Math.tan(46*Math.PI/180)/111319,z:680,bearing:0,pitch:46},lighting:{mode:'none'}},'video');
    const bytes=await (await fetch('/tests/fixtures/mvt/streets-and-buildings.mvt')).arrayBuffer();
    const original=window.fetch.bind(window);let reads=0;
    window.fetch=async(url,init)=>{if(!String(url).includes('/scene/'))return await original(url,init);
      const center=String(url).endsWith('/14/8192/8192');if(center)reads++;return new Response(center?bytes:new Uint8Array());};
    const source=map.data.addSource({id:'scene',type:'mvt-xyz',urlTemplate:'/scene/{z}/{x}/{y}',maxZoom:14});
    const style={fillColor:'#ff1010'},theme={background:'#112233',layers:{building:style,buildings:style}};
    const options={id:'map',type:'mvt',source,theme,tileFadeDurationMs:300,filter:{include:['building','buildings']}};
    const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});

 const layer=map.addLayer(options);
 await idle();
 const p=map.project(ll(1700,2048));
 window.reverseRoof=async()=>{
   const values=[];
   let reversed=false;
   const animation={mode:'feedback',durationMs:600};
   const start=harness.startVideoMotion();
   const done=idle();
   const off=map.on('render',()=>{
     const scale=layer.getBuildingScale();
     const hit=layer.pickBuilding(p);
     const [pixel]=harness.sample([[p.x,p.y]]);
     values.push([scale,hit?.footprintId,pixel[0]]);
     if(!reversed&&scale<.6){
       reversed=true;
       layer.setBuildingMode('extruded',animation,start+(1-scale)*animation.durationMs);
     }
   });
   layer.setBuildingMode('flat',animation,start);
   await done;off();
   const cycles=[];
   const column=Array.from({length:110},(_,i)=>[p.x,p.y-i]);
   for (const mode of ['flat','extruded']) {
     const frames=[];
     const stop=map.on('render',()=>{
       const pixels=harness.sample(column);
       const roof=pixels.findLastIndex(([r,g,b])=>r>90 && r>3*g && r>3*b);
       frames.push([layer.getBuildingScale(),layer.pickBuilding(p)?.footprintId,pixels[0][0],roof]);
     });
     const settled=idle();
     layer.setBuildingMode(mode,animation,harness.startVideoMotion());
     await settled;stop();
     cycles.push(frames);
   }
   return [values,...cycles];
 };
 return true;
 }`);
  await evaluate.call('browser_start_video', {
    filename: resolve('artifacts/mvt-browser/reverse-height.webm'),
    size: { width: 800, height: 600 },
    fps: 12,
  });
  try {
    const [frames, down, up] = await evaluate(
      'async()=>await window.reverseRoof()'
    );
    expect(frames.length).toBeGreaterThan(5);
    expect(frames.at(-1)[0]).toBe(1);
    expect(Math.min(...frames.map(([scale]: number[]) => scale))).toBeLessThan(
      0.6
    );
    expect(frames[0][1]).toBeTruthy();
    expect(down.at(-1)[0]).toBe(0);
    expect(up.at(-1)[0]).toBe(1);
    const flat = down.at(-1)[3],
      raised = up.at(-1)[3];
    expect(raised - flat).toBeGreaterThan(20);
    for (const [scale, , , roof] of [...down, ...up]) {
      // The roof should move with the reported height, even if the new tiles are slow.
      expect(Math.abs((roof - flat) / (raised - flat) - scale)).toBeLessThan(
        0.15
      );
    }
    for (const cycle of [frames, down, up]) {
      for (const [i, [scale, id, r]] of cycle.entries()) {
        expect(id).toBe(frames[0][1]);
        expect(r).toBeGreaterThan(90);
        if (i) expect(Math.abs(scale - cycle[i - 1][0])).toBeLessThan(0.15);
      }
    }
  } finally {
    await evaluate.call('browser_stop_video', {});
  }
}, 180000);

it.each(['scalar', 'simd'])(
  'picks one joined Lake Biwa label and a moving point while turning the %s map on video',
  async (wasm) => {
    const evaluate = await openMvtBrowser();
    const result = await evaluate(`async()=>{
      const lng=899.5/1024*360-180,lat=Math.atan(Math.sinh(Math.PI*(1-2*404.5/1024)))*180/Math.PI;
      const map=await harness.mount({wasm:'${wasm}',view:{lng,lat,z:115000,bearing:0,pitch:0},
        lighting:{mode:'none'},stars:{enabled:false}},'video');
      map.setGroundColor('#122437');
      // One horizontal line from (0,2048) to (4096,2048) in each adjacent tile.
      const text='琵琶湖',name=new TextEncoder().encode(text);
      const feature=[8,1,18,2,0,0,24,2,34,8,9,0,128,32,10,128,64,0];
      const layer=[120,2,10,5,...new TextEncoder().encode('water'),18,feature.length,...feature,
        26,4,...new TextEncoder().encode('name'),34,2+name.length,10,name.length,...name,40,128,32];
      const bytes=Uint8Array.of(26,layer.length,...layer);
      const original=window.fetch.bind(window);
      window.fetch=async(url,init)=>{
        if(!String(url).includes('/lake/'))return await original(url,init);
        return new Response(/[/]10[/](898|899|900)[/]404$/.test(String(url))?bytes:new Uint8Array());
      };
      const idle=()=>new Promise(r=>{const off=map.on('idle',()=>{off();r();});});
      const source=map.data.addSource({id:'lake',type:'mvt-xyz',urlTemplate:'/lake/{z}/{x}/{y}',minZoom:10,maxZoom:10});
      const water=map.addLayer({id:'water',type:'line',source,sourceLayer:'water',
        joinBy:['name'],paint:{color:'#4088dd',width:3,dash:[6,3]}});
      const points=map.data.addSource({id:'boat',type:'points'});
      points.add([{id:17,lng:lng-.2,lat:lat-.15,z:0}]);
      map.addLayer({id:'boat',type:'icons',source:points,style:{image:await harness.whiteIcon(),width:20,height:20,anchor:[.5,.5],color:[1,0,1,1]}});
      const ink=document.createElement('canvas');
      ink.width=80;ink.height=24;
      const pen=ink.getContext('2d');
      pen.fillStyle='#00ffff';pen.fillRect(0,0,80,24);
      pen.fillStyle='black';pen.font='bold 16px sans-serif';pen.textAlign='center';pen.fillText(text,40,18);
      const image=await map.data.addIcon({id:'lake-name',image:pen.getImageData(0,0,80,24)});
      const labels=map.addLayer({id:'names',type:'icons',source:map.data.addSource({id:'names',type:'points'}),style:{image,width:80,height:24}});
      await idle();
      const lines=water.getJoinedLines();
      const paths=lines.map(({vertices})=>map.data.createLineLabelPath(vertices));
      labels.setLineLabels(paths.map(path=>({id:text,path,image,width:80,height:24,placement:'fixed'})));
      for(const path of paths)path.release();
      await idle();
      window.moveLake=async()=>{
        const frames=[],start=harness.startVideoMotion(),interpolation={mode:'feedback',durationMs:900};
        const off=map.on('render',()=>{
          const p=map.project(points.getPointState(17).current),mid=map.project({lng,lat});
          const pixel=harness.sample([[p.x,p.y]])[0];
          frames.push([map.pickSymbol(mid)?.id,map.pickSymbol(p)?.id,p.x,pixel[0],pixel[2],water.getJoinedLines().length]);
        });
        points.update({id:17,lng:{value:lng+.2,interpolation}},start);
        map.setView({lng:{value:lng+.08,interpolation},bearing:{value:32,interpolation}},start);
        await idle();off();return frames;
      };
      return lines.map(line=>line.featureIds.map(id=>source.getFeature('water',id).properties.name));
    }`);
    expect(result).toEqual([['琵琶湖', '琵琶湖', '琵琶湖']]);
    const filename = resolve('artifacts/mvt-browser/lake-' + wasm + '.webm');
    await evaluate.call('browser_start_video', {
      filename,
      size: { width: 800, height: 600 },
      fps: 12,
    });
    try {
      const frames = await evaluate('async()=>await window.moveLake()');
      expect(frames.length).toBeGreaterThan(5);
      expect(frames.at(-1)[2] - frames[0][2]).toBeGreaterThan(80);
      for (const [label, point, , red, blue, count] of frames) {
        expect([label, point, count]).toEqual(['琵琶湖', 17, 1]);
        expect(Math.min(red, blue)).toBeGreaterThan(240);
      }
    } finally {
      await evaluate.call('browser_stop_video', {});
    }
    const centers: number[] = [];
    await decodeVideoFrames(
      filename,
      'scale=400:300',
      400 * 300 * 3,
      (frame) => {
        let cyan = 0,
          magenta = 0,
          x = 0;
        for (let i = 0; i < frame.length; i += 3) {
          const r = frame[i],
            g = frame[i + 1],
            b = frame[i + 2];
          if (r < 80 && g > 185 && b > 185) cyan++;
          if (r > 180 && g < 90 && b > 180) {
            magenta++;
            x += (i / 3) % 400;
          }
        }
        if (!magenta && !cyan) return;
        // One 80 x 24 label at half resolution, less text and compression at the edges.
        expect(cyan).toBeGreaterThan(200);
        expect(cyan).toBeLessThan(550);
        expect(magenta).toBeGreaterThan(30);
        centers.push(x / magenta);
      }
    );
    expect(Math.max(...centers) - Math.min(...centers)).toBeGreaterThan(35);
  },
  180000
);
