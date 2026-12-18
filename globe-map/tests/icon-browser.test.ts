// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { decodeVideoFrames } from './interpolation-ui-video.ts';

let vite: ViteDevServer, server: Server, client: Client, origin: string;
const call = async (
  name: string,
  args: Record<string, unknown>
): Promise<string> => {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  return (result.content as { type: string; text: string }[])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
};
const evaluate = async (code: string): Promise<any> => {
  const text = await call('browser_evaluate', { function: code });
  return JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
};

it('measures fixed camera poses without adding an interpolation workload to the icon replay', async () => {
  await call('browser_navigate', { url: origin + 'benchmarks/icons.html' });
  const evaluations = await evaluate(`async () => {
    const run = await iconMeasurement.run({
      wasm: 'scalar', count: 1, distribution: 'dense', imageSet: 'single',
      workload: 'camera', warmup: 1, frames: 3,
    });
    return run.samples.map(frame => frame.interpolationEvaluations);
  }`);
  expect(evaluations).toEqual([0, 0, 0]);
});

beforeAll(async () => {
  vite = await createServer({
    configFile: false,
    server: { host: '127.0.0.1', port: 0 },
    optimizeDeps: { noDiscovery: true },
  });
  await vite.listen();
  origin = vite.resolvedUrls!.local[0];
  server = await createConnection({
    capabilities: ['core', 'vision', 'devtools'],
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
      contextOptions: {
        viewport: { width: 1200, height: 800 },
        deviceScaleFactor: 2,
      },
    },
    outputDir: resolve('artifacts'),
  });
  client = new Client({ name: 'step7-icon-tests', version: '1.0.0' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
});
afterAll(async () => {
  if (client) await call('browser_close', {});
  await client?.close();
  await server?.close();
  await vite?.close();
});

it.each(['scalar', 'simd'])(
  'renders immutable transparent images with CSS sizing, edge clipping and lifetimes in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async () => {
    const h=window.harness,map=await h.mount({wasm:'${wasm}',antialias:false,view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0},quality:{renderScale:0.75}});
    const pixels=new ImageData(24,32);
    for(let y=0;y<32;y++) for(let x=0;x<24;x++) if(y<20 ? x>=2&&x<22 : Math.abs(x-11.5)<(32-y)/2) {
      const i=(y*24+x)*4; pixels.data[i]=255; pixels.data[i+1]=y<10?255:0; pixels.data[i+3]=255;
    }
    const icon=await map.data.addIcon({id:'pin',image:pixels}); pixels.data.fill(0);
    const source=map.data.addSource({id:'points',type:'points'});
    const invalid=[];
    for(const patch of [{width:null},{mode:null},{scaleX:null},{anchor:null},{color:null},{image:null}]) {
      try{map.addLayer({id:'invalid',type:'icons',source,style:{image:icon,width:24,height:32,...patch}});invalid.push(false);}catch{invalid.push(true);}
    }
    const layer=map.addLayer({id:'pins',type:'icons',source,style:{image:icon,width:24,height:32,anchor:[0.5,1]}});
    const draw=(action,coordinates)=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample(coordinates));});action();});
    const background=await draw(()=>map.setView(map.getView()),[[400,280],[389,297],[411,297],[400,301],[415,280]]);
    const shown=await draw(()=>source.add([{id:'a',lng:0,lat:0,z:0}]),[[400,272],[400,282],[389,297],[411,297],[400,301],[415,280]]);
    const at=map.unproject({x:450,y:320});
    const moved=await draw(()=>source.update({id:'a',...at}),[[450,292],[400,272]]);
    const old=await draw(()=>source.remove(['a']),[[450,292]]);
    const boundary=map.unproject({x:0,y:300}),inside=map.unproject({x:1,y:300});
    const edge={lng:boundary.lng*6-inside.lng*5,lat:0};
    const clipped=await draw(()=>source.add([{id:'edge',...edge,z:0}]),[[2,280]]);
    let referenced=false;try{icon.release();}catch{referenced=true;}
    layer.release();icon.release();
    let retired=false;try{map.addLayer({id:'retired',type:'icons',source,style:{image:icon,width:24,height:32}});}catch{retired=true;}
    const error=h.canvas.getContext('webgl2').getError();map.release();
    return{background,shown,moved,old,clipped,referenced,retired,invalid,error};
  }`);
    expect(result.shown[0]).toEqual([255, 255, 0, 255]);
    expect(result.shown[1]).toEqual([255, 0, 0, 255]);
    expect(result.shown.slice(2)).toEqual(result.background.slice(1));
    expect(result.moved[0]).toEqual([255, 255, 0, 255]);
    expect(result.moved[1][0]).not.toBe(255);
    expect(result.old[0][0]).not.toBe(255);
    expect(result.clipped[0]).toEqual([255, 0, 0, 255]);
    expect(result.referenced).toBe(true);
    expect(result.retired).toBe(true);
    expect(result.error).toBe(0);
    expect(result.invalid).toEqual(Array(6).fill(true));
  }
);

it('loads the drop-pin URL in the browser driver and shares it across display sizes', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:10000,bearing:0},antialias:false});
    const pin=await h.showPin();
    const source=map.data.addSource({id:'large',type:'points'});
    source.add([{id:1,...map.unproject({x:600,y:300}),z:0}]);
    map.addLayer({id:'large',type:'icons',source,style:{image:pin.image,width:96,height:128,anchor:[0.5,1],color:[0.2,0.6,1,1]}});
    return await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve({size:[pin.image.width,pin.image.height],pixels:h.sample([[400,296],[600,284],[550,180]])});});});
  }`);
  expect(result.size).toEqual([24, 32]);
  expect(result.pixels[0][0]).toBe(255);
  expect(result.pixels[1][2]).toBe(255);
  expect(result.pixels[2][2]).not.toBe(255);
  await call('browser_take_screenshot', {
    filename: 'artifacts/step7-billboard.png',
  });
});

it.each(['scalar', 'simd'])(
  'clips large surface icons against the sphere and the near plane in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async()=>{
    const h=window.harness,map=await h.mount({wasm:'${wasm}',antialias:false,view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},quality:{maxPixelRatio:1}});
    const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)});
    const source=map.data.addSource({id:'surface',type:'points'});
    const layer=map.addLayer({id:'surface',type:'icons',source,style:{image,mode:'surface',sizeUnit:'meters',width:12000000,height:3000000,color:[1,0,0,1]}});
    const coordinates=[];for(const y of [280,300,320])for(let x=636;x<748;x+=4)coordinates.push([x,y]);
    const draw=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample(coordinates));});action();});
    const background=await draw(()=>map.setView(map.getView()));
    const surface=await draw(()=>source.add([{id:1,lng:80,lat:0,z:0}]));
    const picked=coordinates.map(([x,y])=>map.pickSymbol({x:x+.5,y:y+.5})?.id===1);
    const billboard=await draw(()=>layer.setStyle({mode:'billboard'}));
    const radius=6378137,distance=radius+12000000,focal=300/Math.tan(Math.PI/8),angle=80*Math.PI/180;
    const ux=Math.cos(angle),uy=Math.sin(angle);
    const expected=coordinates.map(([x,y])=>{
      const sx=(x+0.5-400)/focal,sy=(300-y-0.5)/focal;
      const t=(radius-distance*ux)/(-ux+uy*sx);
      const q=[distance-t,t*sx,t*sy],a=-(q[0]-radius*ux)*uy+(q[1]-radius*uy)*ux;
      const discriminant=distance*distance-(1+sx*sx+sy*sy)*(distance*distance-radius*radius);
      const hit=discriminant<0?Infinity:(distance*distance-radius*radius)/(distance+Math.sqrt(discriminant));
      return t>1200000&&t<12000000+2*radius&&Math.abs(a)<6000000&&Math.abs(q[2])<1500000&&t<=hit;
    });
    map.release();
    const nearMap=await h.mount({wasm:'${wasm}',antialias:false,fieldOfView:140,view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},quality:{maxPixelRatio:1}});
    const nearImage=await nearMap.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)});
    const nearSource=nearMap.data.addSource({id:'near',type:'points'});
    const nearLayer=nearMap.addLayer({id:'near',type:'icons',source:nearSource,style:{image:nearImage,mode:'surface',sizeUnit:'meters',width:3000000,height:1000000,color:[1,0,0,1]}});
    const near=await new Promise(resolve=>{const off=nearMap.on('render',()=>{off();resolve(h.sample([[700,300],[640,300],[10,10]]));});nearSource.add([{id:1,lng:10,lat:0,z:(distance-1190000)/Math.cos(Math.PI/18)-radius}]);});
    const billboardNear=await new Promise(resolve=>{const off=nearMap.on('render',()=>{off();resolve(h.sample([[700,300]]));});nearLayer.setStyle({mode:'billboard'});});
    const clippingMap=await h.mount({wasm:'${wasm}',antialias:false,fieldOfView:140,view:{pitch:0,lng:0,lat:0,z:1000,bearing:0},quality:{maxPixelRatio:1}});
    const clippingImage=await clippingMap.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)});
    const clippingSource=clippingMap.data.addSource({id:'clipping',type:'points'});
    clippingMap.addLayer({id:'clipping',type:'icons',source:clippingSource,style:{image:clippingImage,mode:'surface',sizeUnit:'meters',width:250000,height:1000,color:[1,0,0,1]}});
    // The camera lies 0.1 m above the plane along its normal. Its left/right
    // ray intersections straddle the elevated scene's actual 0.1 m near plane.
    const crossing=await new Promise(resolve=>{const off=clippingMap.on('render',()=>{off();resolve(h.sample([[100,300],[700,300]]));});clippingSource.add([{id:1,lng:1,lat:0,z:(radius+1000)*Math.cos(Math.PI/180)-0.1-radius}]);});
    const crossingDepths=[100,700].map(x=>0.1/(Math.cos(Math.PI/180)-(x+0.5-400)/(300/Math.tan(70*Math.PI/180))*Math.sin(Math.PI/180)));
    const clippedHits=[100,700].map(x=>clippingMap.pickSymbol({x:x+.5,y:300.5})?.id??null);
    return{surface,billboard,background,expected,picked,near,billboardNear,crossing,crossingDepths,clippedHits,error:h.canvas.getContext('webgl2').getError()};
  }`);
    await call('browser_take_screenshot', {
      filename: `artifacts/step18-icon-clip-${wasm}.png`,
    });
    await writeFile(
      `artifacts/step18-icon-clip-${wasm}.json`,
      JSON.stringify(result, null, 2)
    );
    expect(result.expected.filter(Boolean).length).toBeGreaterThan(10);
    expect(
      result.expected.filter((value: boolean) => !value).length
    ).toBeGreaterThan(10);
    expect(
      result.surface.map(
        (pixel: number[]) => pixel[0] === 255 && pixel[1] === 0
      )
    ).toEqual(result.expected);
    expect(result.picked).toEqual(result.expected);
    expect(result.clippedHits).toEqual([null, 1]);
    expect(result.billboard).toEqual(result.background);
    expect(result.near[0]).toEqual([255, 0, 0, 255]);
    expect(result.near[1]).toEqual([255, 0, 0, 255]);
    expect(result.near[2][0]).not.toBe(255);
    expect(result.billboardNear[0]).toEqual([255, 0, 0, 255]);
    expect(result.crossingDepths[0]).toBeLessThan(0.1);
    expect(result.crossingDepths[1]).toBeGreaterThan(0.1);
    expect(result.crossing[0][0]).not.toBe(255);
    expect(result.crossing[1]).toEqual([255, 0, 0, 255]);
    expect(result.error).toBe(0);
  }
);

it('keeps the sloping edge of an off-centre perspective billboard straight across its two triangles', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const rows: number[] = await evaluate(`async () => {
    const h = window.harness;
    const map = await h.mount({antialias:false, quality:{maxPixelRatio:1}, fieldOfView:75,
      view:{lng:136.9,lat:35.2,z:5000,pitch:45,bearing:20}});
    const { registerSymbols } = await import(${JSON.stringify('/@fs' + resolve('../examples/many-icons/symbols.ts'))});
    const { arrows } = await registerSymbols(map.data);
    const source = map.data.addSource({id:'point',type:'points'});
    const point = map.unproject({x:635,y:350});
    const ahead = map.unproject({x:635,y:349});
    const heading = Math.atan2((ahead.lng-point.lng)*Math.cos(point.lat*Math.PI/180), ahead.lat-point.lat)*180/Math.PI;
    map.addLayer({id:'arrow',type:'icons',source,style:{image:arrows[0][0], width:300, height:360,
      mode:'billboard-perspective', rotationAlignment:'map', rotation:heading}});
    return await new Promise(resolve => {
      const off = map.on('render', () => {
        off();
        const gl = h.canvas.getContext('webgl2'), width=gl.drawingBufferWidth, height=gl.drawingBufferHeight;
        const rgba = new Uint8Array(width*height*4);
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        // The right edge of the arrow head crosses the quad's internal diagonal.
        const rightEdge = [];
        for (let y=230; y<=450; y+=2) {
          let right=-1;
          for (let x=500; x<800; x++) {
            const p=4*((height-1-y)*width+x);
            if (rgba[p]>200 && rgba[p+1]<140) right=x;
          }
          rightEdge.push(right);
        }
        resolve(rightEdge);
      });
      source.add([{id:1,...point,z:0}]);
    });
  }`);
  await call('browser_take_screenshot', {
    filename: 'artifacts/perspective-arrow-edge.png',
  });
  expect(Math.min(...rows)).toBeGreaterThan(600);
  expect(rows.at(-1)! - rows[0]).toBeGreaterThan(60);
  const deviation = rows.map((x, i) =>
    Math.abs(x - (rows[0] + ((rows.at(-1)! - rows[0]) * i) / (rows.length - 1)))
  );
  // The 64-pixel source arrow is magnified. Allow one source texel of
  // rasterization error along the sloping edge.
  expect(Math.max(...deviation)).toBeLessThan(300 / 64);
});

it('displays all three orientations with an asymmetric arrow in the comparison driver', async () => {
  await call('browser_resize', { width: 1280, height: 740 });
  await call('browser_navigate', { url: origin + 'tests/icons.html' });
  await call('browser_wait_for', { text: 'Images ready' });
  const result = await evaluate(`async()=>{
    const {maps,layers}=window.iconDriver;
    const samples=[];
    for(let i=0;i<maps.length;i++)samples.push(await new Promise(resolve=>{const off=maps[i].on('render',()=>{
      off();const gl=document.querySelectorAll('canvas')[i].getContext('webgl2'),pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let count=0,sumX=0,sumY=0;for(let y=0;y<gl.drawingBufferHeight;y++)for(let x=0;x<gl.drawingBufferWidth;x++){const at=(y*gl.drawingBufferWidth+x)*4;if(pixels[at]>200&&pixels[at+1]>100&&pixels[at+2]<100){count++;sumX+=x;sumY+=y;}}
      resolve({mode:layers[i].getState().style.mode,count,sumX,sumY});
    });layers[i].setStyle({rotation:23});}));return samples;
  }`);
  expect(result.map((item: { mode: string }) => item.mode)).toEqual([
    'surface',
    'billboard',
    'billboard-perspective',
  ]);
  expect(result.every((item: { count: number }) => item.count > 500)).toBe(
    true
  );
  expect(
    new Set(
      result.map(
        (item: { sumX: number; sumY: number }) => `${item.sumX},${item.sumY}`
      )
    ).size
  ).toBe(3);
  await call('browser_take_screenshot', {
    filename: 'artifacts/step7-modes.png',
  });
  const individual = await evaluate(`async()=>{
    const {maps,layers}=window.iconDriver;
    const complete=maps.map(map=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});}));
    const checkbox=document.getElementById('individual');checkbox.checked=true;checkbox.dispatchEvent(new Event('change'));
    await Promise.all(complete);
    return layers.map(layer=>({image:layer.getFeatureStyle(1).image.id,rotation:layer.getFeatureStyle(2).rotation,scaleX:layer.getFeatureStyle(3).scaleX}));
  }`);
  expect(individual).toEqual(
    Array(3).fill({ image: 'pin', rotation: 180, scaleX: 1.5 })
  );
  await call('browser_take_screenshot', {
    filename: 'artifacts/step7-features.png',
  });
});

it.each(['scalar', 'simd'])(
  'composites ordered texture pages, reuses slots and restores shared images in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async()=>{
    const h=window.harness,map=await h.mount({wasm:'${wasm}',antialias:false,view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0},quality:{maxPixelRatio:1}}),gl=h.canvas.getContext('webgl2');
    const getParameter=gl.getParameter.bind(gl);gl.getParameter=(parameter)=>parameter===gl.MAX_TEXTURE_SIZE?16:getParameter(parameter);
    const storage=[],uploads=[];let draws=0,colorEnabled=true;
    const allocate=gl.texStorage2D.bind(gl),upload=gl.texSubImage2D.bind(gl),drawElements=gl.drawElements.bind(gl),colorMask=gl.colorMask.bind(gl);
    // Count the forced 16px atlas pages independently of the scene target.
    gl.texStorage2D=(...args)=>{if(args[3]===16&&args[4]===16)storage.push(args.slice(3));allocate(...args);};
    gl.texSubImage2D=(...args)=>{uploads.push(args.slice(2,8));upload(...args);};
    gl.colorMask=(...mask)=>{colorEnabled=mask.some(Boolean);colorMask(...mask);};
    gl.drawElements=(...args)=>{if(colorEnabled)draws++;drawElements(...args);};
    const make=(width,height,rgba)=>{const data=new ImageData(width,height);for(let i=0;i<data.data.length;i+=4)data.data.set(rgba,i);return data;};
    const images=[];
    for(let i=0;i<65;i++)images.push(await map.data.addIcon({id:'image'+i,image:make(2,2,i===0?[255,0,0,128]:i===1?[0,255,0,128]:[0,0,255,128])}));
    const mixed=await map.data.addIcon({id:'mixed',image:make(3,5,[255,255,0,255])});
    const source=map.data.addSource({id:'data',type:'points'});
    const layer=map.addLayer({id:'icons',type:'icons',source,style:{image:images[0],width:40,height:40}});
    const draw=(action,coordinates=[[400,300]])=>new Promise((resolve,reject)=>{const fail=map.on('error',reject);const off=map.on('render',()=>{off();fail();resolve({pixels:h.sample(coordinates),draws});});draws=0;action();});
    const background=await draw(()=>map.setView(map.getView()));
    const shown=await draw(()=>{
      source.add([{id:'a',lng:0,lat:0,z:0},{id:'b',lng:0,lat:0,z:1},{id:'c',lng:0,lat:0,z:2}]);
      layer.setFeatureStyles([{id:'b',image:images[64]},{id:'c',image:images[1]}]);
    });
    const before=layer.getFeatureStyles(['a','b','c']);let invalid=0;
    for(const patches of [[{id:'a',color:[0,0,0,1]},{id:'missing',opacity:0}],[{id:'a',image:images[1]},{id:'c',opacity:2}]])try{layer.setFeatureStyles(patches);}catch{invalid++;}
    const atomic=JSON.stringify(before)===JSON.stringify(layer.getFeatureStyles(['a','b','c']));
    let referenced=false;try{images[64].release();}catch{referenced=true;}
    const oldGeneration=layer.getFeatureStyle('b').generation;
    await draw(()=>source.remove(['b']));images[64].release();images[10].release();
    const slotsBefore=storage.length,replacement=await map.data.addIcon({id:'image64',image:make(2,2,[0,255,255,255])});
    const readded=await draw(()=>source.add([{id:'b',lng:0,lat:0,z:1}]));
    const reset=layer.getFeatureStyle('b');
    const mixedShown=await draw(()=>{layer.setFeatureStyles([{id:'a',image:mixed},{id:'b',opacity:0},{id:'c',opacity:0}]);});
    const shared=map.addLayer({id:'shared',type:'icons',source,visible:false,style:{image:mixed,width:40,height:40,mode:'surface'}});
    const uploadsBefore=uploads.length;
    await draw(()=>shared.setState({visible:true}));
    const uploadsShared=uploads.length-uploadsBefore;
    shared.release();
    const beforeLoss=await draw(()=>layer.setFeatureStyles([{id:'a',image:replacement}]));
    const extension=gl.getExtension('WEBGL_lose_context');
    await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
    // Finish dispatching the loss event before requesting restoration.
    await new Promise(requestAnimationFrame);
    await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
    const restored=await draw(()=>map.setView(map.getView()));
    const error=gl.getError(),stats={storage,uploads:uploads.length,uploadsShared,slotsBefore};
    layer.clearFeatureStyles(['a','b','c']);mixed.release();replacement.release();
    layer.release();images[0].release();map.release();
    return{background,shown,invalid,atomic,referenced,oldGeneration,reset:{generation:reset.generation,image:reset.image.id},mixedShown,beforeLoss,restored,error,stats};
  }`);
    await writeFile(
      `artifacts/step18-icon-pages-${wasm}.json`,
      JSON.stringify(result, null, 2)
    );
    let expected = result.background.pixels[0].slice(0, 3);
    for (const rgb of [
      [255, 0, 0],
      [0, 0, 255],
      [0, 255, 0],
    ])
      expected = rgb.map(
        (value, i) => value * (128 / 255) + expected[i] * (127 / 255)
      );
    result.shown.pixels[0]
      .slice(0, 3)
      .forEach((value: number, i: number) =>
        expect(Math.abs(value - expected[i])).toBeLessThanOrEqual(2)
      );
    expect(result.shown.draws).toBe(3);
    expect(result.invalid).toBe(2);
    expect(result.atomic).toBe(true);
    expect(result.referenced).toBe(true);
    expect(result.reset.image).toBe('image0');
    expect(result.reset.generation).not.toBe(result.oldGeneration);
    expect(result.mixedShown.pixels[0]).toEqual([255, 255, 0, 255]);
    expect(result.beforeLoss.pixels[0]).toEqual([0, 255, 255, 255]);
    expect(result.restored.pixels).toEqual(result.beforeLoss.pixels);
    expect(result.error).toBe(0);
    expect(result.stats.uploadsShared).toBe(0);
    expect(result.stats.storage.slice(0, 2)).toEqual([
      [16, 16],
      [16, 16],
    ]);
    expect(result.stats.slotsBefore).toBe(2);
  }
);

it('owns decoded copies, rejects foreign images, and releases failed or late registrations', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async()=>{
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0}});
    const data=new ImageData(new Uint8ClampedArray(16).fill(255),2,2),borrowed=await createImageBitmap(data);
    const icon=await map.data.addIcon({id:'borrowed',image:borrowed});
    const borrowedWidth=borrowed.width;borrowed.close();
    let failed=false;try{await map.data.addIcon({id:'retry',image:'/tests/absent-icon.png'});}catch{failed=true;}
    const retry=await map.data.addIcon({id:'retry',image:data});
    const {createGlobeData}=await import('/src/index.ts'),otherData=await createGlobeData();
    const foreign=await otherData.addIcon({id:'foreign',image:data});
    const source=map.data.addSource({id:'data',type:'points'});source.add([{id:1,lng:0,lat:0,z:0}]);
    const layer=map.addLayer({id:'icons',type:'icons',source,style:{image:icon,width:24,height:32}});
    let rejected=false;try{layer.setFeatureStyles([{id:1,image:foreign}]);}catch{rejected=true;}
    otherData.release();retry.release();
    let release;const originalFetch=window.fetch;let aborted=false;
    window.fetch=async(input,options)=>{
      if(input==='/delayed-icon'){options.signal.addEventListener('abort',()=>aborted=true);return await new Promise(resolve=>release=resolve);}
      return await originalFetch(input,options);
    };
    const pending=(async()=>{try{await map.data.addIcon({id:'late',image:'/delayed-icon'});return false;}catch{return true;}})();
    const urlCreate=URL.createObjectURL,urlRevoke=URL.revokeObjectURL;let created=0,revoked=0;
    URL.createObjectURL=(blob)=>{created++;return urlCreate(blob);};URL.revokeObjectURL=(url)=>{revoked++;urlRevoke(url);};
    map.release();release(new Response(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><path fill="white" d="M0 0h2v2H0z"/></svg>'],{type:'image/svg+xml'})));
    const lateRejected=await pending;window.fetch=originalFetch;URL.createObjectURL=urlCreate;URL.revokeObjectURL=urlRevoke;
    return{borrowedWidth,failed,rejected,aborted,lateRejected,created,revoked};
  }`);
  expect(result).toEqual({
    borrowedWidth: 2,
    failed: true,
    rejected: true,
    aborted: true,
    lateRejected: true,
    created: 1,
    revoked: 1,
  });
});

it.each(['scalar', 'simd'])(
  'supplies only dirty native ranges and no copies during steady icon rendering in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async()=>{
    const h=window.harness,{createTestGlobe}=await import('/tests/globe-fixture.ts'),{createMeter}=await import('/src/measurement.ts');
    const meter=createMeter(()=>performance.now());let latest;
    const globe=await createTestGlobe(h.canvas,{wasm:'${wasm}',antialias:false,view:{ pitch: 0, lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}},{meter,beforeFrame:()=>{},afterFrame:sample=>{latest=sample;}}),map=globe.map;
    const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)});
    const source=map.data.addSource({id:'source',type:'points'});source.add(Array.from({length:1000},(_,id)=>({id,lng:0,lat:0,z:0})));
    const layer=map.addLayer({id:'layer',type:'icons',source,style:{image,width:24,height:32}});
    const gl=h.canvas.getContext('webgl2'),upload=gl.bufferSubData.bind(gl);let copied=0;
    gl.bufferSubData=(target,offset,data,start,length)=>{if(data.buffer!==globe.core.memory.buffer)copied+=(length??data.length)*data.BYTES_PER_ELEMENT;upload(target,offset,data,start,length);};
    const draw=action=>new Promise((resolve,reject)=>{const fail=map.on('error',reject),off=map.on('render',()=>{off();fail();resolve(latest);});action();});
    await draw(()=>globe.schedule());meter.enabled=true;
    // The initial ResizeObserver selection can grow the shared ground heap
    // after the first render. Begin steady-state assertions after views settle.
    const warmup=[];
    for(let i=0;i<4;i++){const sample=await draw(()=>globe.schedule());warmup.push(sample);if(!sample.memoryGrowths&&!sample.viewRebuilds)break;}
    const unchanged=await draw(()=>globe.schedule());
    const color=await draw(()=>layer.setStyle({color:[1,0,0,0.5]}));
    const position=await draw(()=>source.update({id:5,lng:0.001}));
    const paint=await draw(()=>layer.setFeatureStyles([{id:7,color:[0,1,0,1],opacity:0.5}]));
    const rotated=await draw(()=>layer.setFeatureStyles([{id:7,rotation:90}]));
    const sparse=await draw(()=>source.updateMany(Array.from({length:250},(_,i)=>({id:i*4,lng:0.002}))));
    const memory=globe.core.allocate(globe.core.memory.buffer.byteLength+1024);
    const grown=await draw(()=>globe.schedule());globe.core.api.free(memory);
    const error=gl.getError();map.release();const resources=meter.resources();
    return{warmup,unchanged,color,position,paint,rotated,sparse,grown,copied,error,resources};
  }`);
    await writeFile(
      `artifacts/step18-icon-dirty-${wasm}.json`,
      JSON.stringify(result, null, 2)
    );
    for (const key of ['unchanged', 'color', 'grown'])
      expect(result[key]).toMatchObject({
        computedQuads: 0,
        bufferBytes: 0,
        textureBytes: 0,
        sorts: 0,
      });
    expect(result.position).toMatchObject({
      computedQuads: 1,
      cornerBytes: 64,
      paintBytes: 0,
      orderBytes: 6 * 6 * 4,
    });
    expect(result.paint).toMatchObject({
      computedQuads: 0,
      cornerBytes: 0,
      paintBytes: 160,
      orderBytes: 0,
    });
    expect(result.rotated).toMatchObject({
      computedQuads: 1,
      cornerBytes: 64,
      paintBytes: 0,
      orderBytes: 0,
    });
    expect(result.sparse.computedQuads).toBe(250);
    expect(result.sparse.partialUploads).toBeLessThanOrEqual(3);
    expect(result.sparse.cornerBytes).toBeLessThanOrEqual(1000 * 64);
    expect(result.grown.viewRebuilds).toBe(8);
    expect(result.unchanged.viewRebuilds).toBe(0);
    expect(result.copied).toBe(0);
    expect(result.error).toBe(0);
    expect(result.resources.created).toBe(result.resources.freed);
  }
);

it.each(['scalar', 'simd'])(
  'preserves retained GPU corners through complete, sparse and reused-slot updates in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async () => {
    const h=window.harness,{createTestGlobe}=await import('/tests/globe-fixture.ts'),{createMeter}=await import('/src/measurement.ts');
    const meter=createMeter(()=>performance.now());let latest;
    const globe=await createTestGlobe(h.canvas,{wasm:'${wasm}',antialias:false,view:{pitch:0,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}},{meter,beforeFrame:()=>{},afterFrame:sample=>{latest=sample;}}),map=globe.map;
    const gl=h.canvas.getContext('webgl2'),attribute=gl.vertexAttribPointer.bind(gl),allocate=gl.bufferData.bind(gl),upload=gl.bufferSubData.bind(gl);
    let cornerBuffer,cornerPointer=0,cornerLength=0,allocations=0,payload=0,copied=0;
    gl.vertexAttribPointer=(index,size,type,normalized,stride,offset)=>{
      if(index===0&&size===4&&stride===0&&offset===0)cornerBuffer=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
      attribute(index,size,type,normalized,stride,offset);
    };
    gl.bufferData=(target,data,usage,...rest)=>{
      if(target===gl.ARRAY_BUFFER&&cornerBuffer&&gl.getParameter(gl.ARRAY_BUFFER_BINDING)===cornerBuffer){
        allocations++;
        if(typeof data!=='number'){cornerPointer=data.byteOffset;cornerLength=data.length;}
      }
      allocate(target,data,usage,...rest);
    };
    gl.bufferSubData=(target,offset,data,start,length)=>{
      if(target===gl.ARRAY_BUFFER&&cornerBuffer&&gl.getParameter(gl.ARRAY_BUFFER_BINDING)===cornerBuffer){
        payload+=(length??data.length)*data.BYTES_PER_ELEMENT;
        if(data.buffer!==globe.core.memory.buffer)copied++;
      }
      upload(target,offset,data,start,length);
    };
    const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)}),source=map.data.addSource({id:'source',type:'points'});
    const inputs=Array.from({length:160},(_,id)=>({id,...map.unproject(id===159?{x:660,y:300}:{x:100+(id%8)*65,y:80+Math.floor(id/8)*20}),z:0}));
    source.add(inputs.slice(0,128));
    map.addLayer({id:'layer',type:'icons',source,style:{image,width:24,height:24,anchor:[0.5,0.5],color:[1,0,0,1]}});
    const inspect=()=>{
      if(!cornerBuffer||!cornerLength)throw new Error('Icon corner buffer was not observed.');
      const previous=gl.getParameter(gl.COPY_READ_BUFFER_BINDING);
      gl.bindBuffer(gl.COPY_READ_BUFFER,cornerBuffer);
      const gpu=new Uint32Array(cornerLength);gl.getBufferSubData(gl.COPY_READ_BUFFER,0,gpu);
      const size=gl.getBufferParameter(gl.COPY_READ_BUFFER,gl.BUFFER_SIZE);
      gl.bindBuffer(gl.COPY_READ_BUFFER,previous);
      const native=new Uint32Array(globe.core.memory.buffer,cornerPointer,cornerLength);
      const mismatch=gpu.findIndex((value,index)=>value!==native[index]);
      return{mismatch,size,allocations,payload,copied,measurement:latest};
    };
    const draw=action=>new Promise((resolve,reject)=>{allocations=payload=0;const fail=map.on('error',reject),off=map.on('render',()=>{off();fail();try{resolve(inspect());}catch(error){reject(error);}});action();});
    const initial=await draw(()=>globe.schedule());meter.enabled=true;
    const half=await draw(()=>source.updateMany(inputs.slice(0,128).map(point=>({id:point.id,lng:point.lng+0.0005}))));
    const expanded=await draw(()=>source.add(inputs.slice(128)));
    const full=await draw(()=>source.updateMany(inputs.map(point=>({id:point.id,lng:point.lng+0.001}))));
    const tail={...inputs[159],lng:inputs[159].lng+0.001},tailScreen=map.project(tail);
    const tailPixel=()=>h.sample([[tailScreen.x,tailScreen.y]])[0];
    const beforeRemoval=tailPixel();
    const removed=await draw(()=>source.remove([159]));
    const shortened=await draw(()=>source.updateMany(inputs.slice(0,159).map(point=>({id:point.id,lng:point.lng+0.002}))));
    const restored=await draw(()=>source.add([tail])),afterRestore=tailPixel();
    const hole=await draw(()=>source.remove([4]));
    const spanning=await draw(()=>source.updateMany(inputs.filter(point=>point.id!==4).map(point=>({id:point.id,lng:point.lng+0.003}))));
    const sparse=await draw(()=>source.updateMany([0,159].map(id=>({id,lng:inputs[id].lng+0.004}))));
    const grown=await draw(()=>source.add(Array.from({length:initial.size/64},(_,id)=>({id:1000+id,lng:0,lat:0,z:0}))));
    const unchanged=await draw(()=>globe.schedule());
    const error=gl.getError();map.release();
    return{initial,half,expanded,full,removed,shortened,restored,hole,spanning,sparse,grown,unchanged,beforeRemoval,afterRestore,error,resources:meter.resources()};
  }`);
    await writeFile(
      `artifacts/step19-corner-storage-${wasm}.json`,
      JSON.stringify(result, null, 2)
    );
    for (const key of [
      'initial',
      'half',
      'expanded',
      'full',
      'removed',
      'shortened',
      'restored',
      'hole',
      'spanning',
      'sparse',
      'grown',
      'unchanged',
    ]) {
      expect(result[key].mismatch, key).toBe(-1);
      expect(result[key].copied, key).toBe(0);
    }
    for (const key of [
      'half',
      'expanded',
      'full',
      'removed',
      'shortened',
      'restored',
      'hole',
      'spanning',
      'sparse',
    ])
      expect(result[key].size, key).toBe(result.initial.size);
    expect(result.half).toMatchObject({
      allocations: 0,
      payload: 128 * 64,
      measurement: { fullUploads: 0 },
    });
    expect(result.full).toMatchObject({
      allocations: 1,
      payload: 160 * 64,
      measurement: { cornerBytes: 160 * 64, fullUploads: 1 },
    });
    expect(result.full.measurement.bufferBytes).toBe(
      result.full.measurement.cornerBytes +
        result.full.measurement.paintBytes +
        result.full.measurement.orderBytes
    );
    expect(result.shortened).toMatchObject({
      allocations: 0,
      payload: 159 * 64,
    });
    expect(result.restored).toMatchObject({ allocations: 0, payload: 0 });
    expect(result.spanning).toMatchObject({
      allocations: 1,
      payload: 160 * 64,
    });
    expect(result.sparse).toMatchObject({ allocations: 0, payload: 2 * 64 });
    expect(result.grown.size).toBeGreaterThan(result.initial.size);
    expect(result.unchanged).toMatchObject({ allocations: 0, payload: 0 });
    expect(result.beforeRemoval).toEqual([255, 0, 0, 255]);
    expect(result.afterRestore).toEqual(result.beforeRemoval);
    expect(result.error).toBe(0);
    expect(result.resources.created).toBe(result.resources.freed);
  }
);

it.each(['scalar', 'simd'])(
  'shares matching source icon preparation and uploads while preserving independent draws in %s',
  async (wasm) => {
    await call('browser_navigate', { url: origin + 'tests/browser.html' });
    const result = await evaluate(`async()=>{
    const h=window.harness,{createTestGlobe}=await import('/tests/globe-fixture.ts'),{createMeter}=await import('/src/measurement.ts');
    const meter=createMeter(()=>performance.now());let latest;
    // Each turn measures one changed camera pose, followed by stationary source updates.
    const globe=await createTestGlobe(h.canvas,{wasm:'${wasm}',cameraMotion:false,antialias:false,view:{pitch:0,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}},{meter,beforeFrame:()=>{},afterFrame:sample=>{latest=sample;}}),map=globe.map;
    const gl=h.canvas.getContext('webgl2'),image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)}),blue=await map.data.addIcon({id:'blue',image:new ImageData(new Uint8ClampedArray([0,0,255,255,0,0,255,255,0,0,255,255,0,0,255,255]),2,2)}),source=map.data.addSource({id:'shared',type:'points'});
    source.add([[400,300],[320,300],[480,300]].map(([x,y],id)=>({id,...map.unproject({x,y}),z:id})));
    const first=map.addLayer({id:'first',type:'icons',source,style:{image,width:40,height:40,color:[1,0,0,1]}}),second=map.addLayer({id:'second',type:'icons',source,opacity:0.5,style:{image,width:40,height:40,color:[0,0,1,1]}});
    const frame=action=>new Promise((resolve,reject)=>{const fail=map.on('error',reject),off=map.on('render',()=>{off();fail();resolve({measurement:latest,pixel:h.sample([[400,300]])[0]});});action();});
    const turn=()=>frame(()=>map.setView({...map.getView(),bearing:map.getView().bearing+11}));
    await frame(()=>globe.schedule());meter.enabled=true;
    const shared=await turn();
    const updated=await frame(()=>source.update({id:0,z:1}));
    const differentImage=await frame(()=>second.setStyle({image:blue,color:[1,1,1,1]}));
    const colorOnly=await frame(()=>second.setStyle({image,color:[0,1,1,1]}));
    const reordered=await frame(()=>map.moveLayer('second','first'));
    const diverged=await frame(()=>{second.setStyle({width:48});map.setView({...map.getView(),bearing:map.getView().bearing+11});});
    const rejoined=await frame(()=>{second.setStyle({width:40});map.setView({...map.getView(),bearing:map.getView().bearing+11});});
    const beforeLoss=h.sample([[400,300]])[0],extension=gl.getExtension('WEBGL_lose_context');
    await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
    await new Promise(requestAnimationFrame);
    await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
    const restored=await frame(()=>map.setView(map.getView()));
    const allocation=globe.core.allocate(globe.core.memory.buffer.byteLength+1024);
    const grown=await frame(()=>globe.schedule());globe.core.api.free(allocation);
    const hidden=await frame(()=>first.setState({visible:false}));
    const shown=await frame(()=>{first.setState({visible:true});source.update({id:1,z:2});});
    const third=map.addLayer({id:'third',type:'icons',source,style:{image,width:40,height:40,color:[0,1,0,1]}});
    const withThird=await frame(()=>source.update({id:2,z:3}));
    const afterLeaderRemoved=await frame(()=>{first.release();source.update({id:2,z:4});});
    const afterLeaderSettled=await frame(()=>source.update({id:1,z:3}));
    const featured=await frame(()=>{second.setFeatureStyles([{id:0,opacity:0.5}]);source.update({id:0,z:2});});
    const cleared=await frame(()=>{second.clearFeatureStyles([0]);source.update({id:0,z:3});});
    const error=gl.getError();map.release();
    return{shared,updated,differentImage,colorOnly,reordered,diverged,rejoined,beforeLoss,restored,grown,hidden,shown,withThird,afterLeaderRemoved,afterLeaderSettled,featured,cleared,error,resources:meter.resources()};
  }`);
    await writeFile(
      `artifacts/step18-icon-shared-${wasm}.json`,
      JSON.stringify(result, null, 2)
    );
    expect(result.shared.measurement.computedQuads).toBe(3);
    expect(result.shared.measurement.sorts).toBe(0);
    expect(result.shared.measurement.drawCalls).toBe(2);
    expect(result.shared.measurement.bufferBytes).toBeGreaterThan(0);
    expect(result.shared.measurement.bufferBytes).toBeLessThan(
      result.diverged.measurement.bufferBytes
    );
    result.shared.pixel.forEach((value: number, index: number) =>
      expect(Math.abs(value - [128, 0, 128, 255][index])).toBeLessThanOrEqual(1)
    );
    expect(result.updated.measurement.computedQuads).toBe(1);
    expect(result.updated.measurement.sorts).toBe(1);
    expect(result.updated.measurement.cornerBytes).toBe(64);
    result.differentImage.pixel.forEach((value: number, index: number) =>
      expect(Math.abs(value - [128, 0, 128, 255][index])).toBeLessThanOrEqual(1)
    );
    expect(result.colorOnly.measurement.computedQuads).toBe(0);
    result.colorOnly.pixel.forEach((value: number, index: number) =>
      expect(Math.abs(value - [128, 128, 128, 255][index])).toBeLessThanOrEqual(
        1
      )
    );
    result.reordered.pixel.forEach((value: number, index: number) =>
      expect(Math.abs(value - [255, 0, 0, 255][index])).toBeLessThanOrEqual(1)
    );
    expect(result.diverged.measurement.computedQuads).toBeGreaterThan(
      result.rejoined.measurement.computedQuads
    );
    expect(result.rejoined.measurement.computedQuads).toBe(
      result.shared.measurement.computedQuads
    );
    expect(result.restored.pixel).toEqual(result.beforeLoss);
    expect(result.grown.measurement.viewRebuilds).toBeGreaterThan(0);
    expect(result.grown.measurement.bufferBytes).toBe(0);
    expect(result.hidden.measurement.drawCalls).toBe(1);
    expect(result.shown.measurement.computedQuads).toBe(1);
    expect(result.shown.measurement.drawCalls).toBe(2);
    // Raising the maximum height changes the common clip interval. All three
    // quads are projected once and the result remains shared by all displays.
    expect(result.withThird.measurement.computedQuads).toBe(3);
    expect(result.withThird.measurement.operations.gm_icons_prepare.calls).toBe(
      1
    );
    expect(result.withThird.measurement.drawCalls).toBe(3);
    expect(
      result.afterLeaderRemoved.measurement.computedQuads
    ).toBeLessThanOrEqual(3);
    expect(result.afterLeaderRemoved.measurement.drawCalls).toBe(2);
    expect(result.afterLeaderSettled.measurement.computedQuads).toBe(1);
    expect(
      result.afterLeaderSettled.measurement.operations.gm_icons_prepare.calls
    ).toBe(1);
    expect(result.featured.measurement.computedQuads).toBeGreaterThan(
      result.afterLeaderSettled.measurement.computedQuads
    );
    expect(result.cleared.measurement.computedQuads).toBeGreaterThan(
      result.afterLeaderSettled.measurement.computedQuads
    );
    expect(result.error).toBe(0);
    expect(result.resources.created).toBe(result.resources.freed);
  }
);

it('records shared-layer position and appearance interpolation without losing independent uniforms', async () => {
  await call('browser_resize', { width: 1200, height: 800 });
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  let recording = false;
  try {
    await call('browser_evaluate', {
      function: `async()=>{
      const h=window.harness,map=await h.mount({antialias:false,view:{pitch:0,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}});
      const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(16).fill(255),2,2)}),source=map.data.addSource({id:'moving',type:'points'});
      const start=map.unproject({x:330,y:300}),end=map.unproject({x:470,y:300});source.add([{id:1,...start,z:0}]);
      const first=map.addLayer({id:'first',type:'icons',source,style:{image,width:24,height:24,color:[1,0,0,1]}}),second=map.addLayer({id:'second',type:'icons',source,opacity:0.5,style:{image,width:24,height:24,color:[0,0,1,1]}});
      window.sharedVideo={map,source,first,second,end,frames:[]};
      map.on('render',()=>{const point=source.getPointState(1),p=map.project(point.current),a=first.getState(),b=second.getState();window.sharedVideo.frames.push({lng:point.current.lng,x:p.x,y:p.y,width:a.style.width,first:{color:a.style.color,opacity:a.opacity},second:{color:b.style.color,opacity:b.opacity},pixel:h.sample([[Math.round(p.x),Math.round(p.y)]])[0]});});
    }`,
    });
    expect(await evaluate('()=>[innerWidth,innerHeight]')).toEqual([1200, 800]);
    await call('browser_start_video', {
      filename: 'artifacts/step12-shared-interpolation.webm',
      size: { width: 1200, height: 800 },
      fps: 25,
    });
    recording = true;
    await call('browser_evaluate', {
      function: `async()=>{
      const {map,source,first,second,end}=window.sharedVideo, interpolation={mode:'feedback',durationMs:1500}, timestamp=performance.now();
      source.update({id:1,lng:{value:end.lng,interpolation}},timestamp);
      first.setStyle({width:{value:48,interpolation},color:{value:[0,1,0,1],interpolation}},timestamp);
      second.setStyle({width:{value:48,interpolation},color:{value:[0,1,1,1],interpolation}},timestamp);
      second.setState({opacity:{value:0.25,interpolation}},timestamp);
      while(source.getPointState(1).interpolation.lng.interpolation||first.getInterpolationState().width.interpolation||second.getInterpolationState().opacity.interpolation)await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);return window.sharedVideo.frames;
    }`,
    });
    await call('browser_stop_video', {});
    recording = false;
    const frames = await evaluate('()=>window.sharedVideo.frames');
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
      const alpha = frame.second.color[3] * frame.second.opacity,
        expected = frame.first.color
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
    const final = frames.at(-1);
    expect(final.width).toBe(48);
    expect(final.second.opacity).toBe(0.25);
    expect(final.pixel[1]).toBeGreaterThan(final.pixel[0]);
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'artifacts/step12-shared-interpolation.webm',
        '-vf',
        'crop=300:160:250:220',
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
      widths: number[] = [];
    for (let at = 0; at + size <= stdout.length; at += size) {
      const xs: number[] = [],
        rowWidths: number[] = [];
      for (let y = 0; y < 160; y++) {
        const row: number[] = [];
        for (let x = 0; x < 300; x++) {
          const p = at + (y * 300 + x) * 3,
            r = stdout[p],
            g = stdout[p + 1];
          if (r > 70 || g > 120) {
            xs.push(x);
            row.push(x);
          }
        }
        if (row.length) rowWidths.push(row.at(-1)! - row[0] + 1);
      }
      if (xs.length > 20) {
        centers.push(xs.reduce((a, x) => a + x, 0) / xs.length);
        // Chroma subsampling can tint background grid pixels beside an edge.
        // The median scanline measures the solid rectangle rather than that
        // sparse fringe, while a genuinely wider rectangle still fails.
        rowWidths.sort((a, b) => a - b);
        widths.push(rowWidths[Math.floor(rowWidths.length / 2)]);
      }
    }
    await writeFile(
      'artifacts/step12-shared-interpolation.json',
      JSON.stringify({ frames, centers, widths }, null, 2)
    );
    expect(Math.max(...centers) - Math.min(...centers)).toBeGreaterThan(40);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(22);
    expect(Math.min(...widths)).toBeLessThanOrEqual(27);
    expect(Math.max(...widths)).toBeGreaterThanOrEqual(43);
    expect(Math.max(...widths)).toBeLessThanOrEqual(49);
    expect(widths.some((width) => width > 30 && width < 40)).toBe(true);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await evaluate('()=>{window.sharedVideo?.map.release();return true;}');
  }
});

it('keeps mixed dimensions in one batch across image growth and slot reuse', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async()=>{
    const h=window.harness,map=await h.mount({antialias:false,view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0},quality:{maxPixelRatio:1}}),gl=h.canvas.getContext('webgl2');
    let calls=0,colorEnabled=true;const original=gl.drawElements.bind(gl),colorMask=gl.colorMask.bind(gl);gl.colorMask=(...mask)=>{colorEnabled=mask.some(Boolean);colorMask(...mask);};gl.drawElements=(...args)=>{if(colorEnabled)calls++;original(...args);};
    const make=(w,h,i)=>{const data=new ImageData(w,h);for(let at=0;at<data.data.length;at+=4)data.data.set([i*17,255-i*13,100,255],at);return data;};
    const first=await map.data.addIcon({id:'image0',image:make(24,32,0)}),source=map.data.addSource({id:'data',type:'points'});
    const layer=map.addLayer({id:'data',type:'icons',source,style:{image:first,width:12,height:12}});
    const coordinates=Array.from({length:12},(_,i)=>[100+i*40,300]);
    source.add(coordinates.map(([x,y],id)=>({id,...map.unproject({x,y}),z:0})));
    const draw=action=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve({pixels:h.sample(coordinates),calls});});calls=0;action();});
    await draw(()=>map.setView(map.getView()));
    const images=[first];
    for(let i=1;i<12;i++){const [w,h]=[[24,32],[32,24],[48,48],[96,64]][i%4];images.push(await map.data.addIcon({id:'image'+i,image:make(w,h,i)}));}
    const shown=await draw(()=>layer.setFeatureStyles(images.map((image,id)=>({id,image}))));
    layer.clearFeatureStyles([5]);images[5].release();
    const replacement=await map.data.addIcon({id:'image5',image:make(32,24,5)});
    const reused=await draw(()=>layer.setFeatureStyles([{id:5,image:replacement}]));
    const error=gl.getError();map.release();return {shown,reused,error};
  }`);
  const expected = Array.from({ length: 12 }, (_, i) => [
    i * 17,
    255 - i * 13,
    100,
    255,
  ]);
  expect(result.shown.pixels).toEqual(expected);
  expect(result.reused.pixels).toEqual(expected);
  expect(result.shown.calls).toBe(1);
  expect(result.reused.calls).toBe(1);
  expect(result.error).toBe(0);
});

it('bends an image along a ground line, preserves reading direction, and hides labels that do not fit', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h = window.harness;
    const map = await h.mount({ antialias: false, view: { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 } });
    const base = await h.whiteIcon();
    const pixels = new ImageData(40, 8);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 40; x++) {
      pixels.data.set(x < 20 ? [255, 0, 80, 255] : [0, 255, 80, 255], 4 * (y * 40 + x));
    }
    const image = await map.data.addIcon({ id: 'legend', image: pixels });
    const source = map.data.addSource({ id: 'paths', type: 'points' });
    const layer = map.addLayer({ id: 'labels', type: 'icons', source, style: { image: base, width: 1, height: 1 } });
    const path = [[340,330], [400,270], [460,330]].map(([x,y]) => map.unproject({x,y}));
    const label = { path: map.data.createLineLabelPath(path), image, width: 150, height: 10 };
    const probes = [[370,300],[430,300],[400,270],[400,310]];
    const read = action => new Promise(resolve => {
      const off = map.on('render', () => { off(); resolve(h.sample(probes)); });
      action();
    });
    const background = await read(() => map.setGroundColor('#123456'));
    const shown = await read(() => layer.setLineLabels([label]));
    const reversed = await read(() => layer.setLineLabels([{ ...label, path: map.data.createLineLabelPath([...path].reverse()) }]));
    let retained = false;
    try { image.release(); } catch { retained = true; }
    const short = await read(() => layer.setLineLabels([{ ...label, width: 1000 }]));
    const far = await read(() => { layer.setLineLabels([label]); map.setView({ lng: 180 }); });
    const crossing = await read(() => {
      // Both ends and the midpoint lie beyond the horizon at this altitude.
      map.setView({ lng: 0.5, z: 100 });
      layer.setLineLabels([{ ...label, path: map.data.createLineLabelPath([{ lng: 0, lat: 0 }, { lng: 2, lat: 0 }]) }]);
    });
    layer.release(); image.release();
    const error = h.canvas.getContext('webgl2').getError(); map.release();
    return { background, shown, reversed, retained, short, far, crossing, error };
  }`);
  expect(result.shown[0]).toEqual([255, 0, 80, 255]);
  expect(result.shown[1]).toEqual([0, 255, 80, 255]);
  expect(result.shown[2]).not.toEqual(result.background[2]);
  expect(result.shown[3]).toEqual(result.background[3]);
  expect(result.reversed).toEqual(result.shown);
  expect(result.short).toEqual(result.background);
  expect(result.far).toEqual(result.background);
  expect(result.crossing.slice(0, 2)).toEqual([
    [255, 0, 80, 255],
    [0, 255, 80, 255],
  ]);
  expect(result.retained).toBe(true);
  expect(result.error).toBe(0);
});

it('keeps a line label readable through a pan and rotation on video', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const filename = 'artifacts/step27-line-label-motion.webm';
  let recording = false;
  try {
    await evaluate(`async () => {
      const h = window.harness, map = await h.mount({ antialias: false, quality: { maxPixelRatio: 1 }, view: { lng: 0, lat: 0, z: 1000, bearing: 0, pitch: 0 } });
      map.setGroundColor('#152233');
      const pixels = new ImageData(2, 1);
      pixels.data.set([255,0,0,255, 0,255,0,255]);
      const image = await map.data.addIcon({ id: 'direction', image: pixels });
      const source = map.data.addSource({ id: 'roads', type: 'points' });
      const labels = map.addLayer({ id: 'labels', type: 'icons', source, style: { image, width: 1, height: 1 } });
      const path = [300,500].map(x => map.unproject({ x, y: 300 }));
      labels.setLineLabels([{ path: map.data.createLineLabelPath(path), width: 120, height: 10, image }]);
      window.motionMap = map;
      window.checkRoadModes = async () => {
        map.setView({ lng: 0, lat: 0, bearing: 0 });
        const center = map.unproject({ x: 400, y: 300 });
        const north = map.unproject({ x: 400, y: 90 });
        const road = map.data.createLineLabelPath([{lng:center.lng,lat:2*north.lat-center.lat}, map.unproject({x:400,y:580})]);
        const samples = [];
        for (const layout of [{placement:'fixed',rotation:'map'},{placement:'visible',rotation:'viewport'}]) {
          const frame = new Promise(resolve => {
            const off=map.on('render',()=>{off();resolve(h.sample([[400,200],[400,250],[370,290],[430,290]]));});
          });
          labels.setLineLabels([{ path:road, width:120, height:10, image, ...layout }]);
          samples.push(await frame);
          await new Promise(requestAnimationFrame);
        }
        return samples;
      };
      await new Promise(resolve => { const off = map.on('render', () => { off(); resolve(); }); });
      return true;
    }`);
    await call('browser_start_video', {
      filename,
      size: { width: 1200, height: 800 },
      fps: 25,
    });
    recording = true;
    await evaluate(`async () => {
      const map = window.motionMap;
      for (let i = 0; i <= 24; i++) {
        await new Promise(resolve => {
          const off = map.on('render', () => { off(); resolve(); });
          map.setView({ lng: i * 0.000035, bearing: i * 7 });
        });
        await new Promise(requestAnimationFrame);
      }
      return true;
    }`);
    const [fixed, visible] = await evaluate(
      'async () => await window.checkRoadModes()'
    );
    const ink = (rgb: number[]) => rgb[0] + rgb[1] > 220 && rgb[2] < 15;
    expect(fixed.map(ink)).toEqual([true, true, false, false]);
    expect(visible.map(ink)).toEqual([false, false, true, true]);
    // The map's render event precedes composition of the frame captured by the recorder.
    await call('browser_take_screenshot', {
      filename: 'artifacts/step27-line-label-motion-final.png',
    });
    await call('browser_stop_video', {});
    recording = false;
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        filename,
        '-vf',
        'fps=12,crop=400:280:200:160,scale=200:140',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }
    );
    const centers: number[] = [],
      rises: number[] = [],
      frameBytes = 200 * 140 * 3;
    for (
      let start = 0;
      start + frameBytes <= stdout.length;
      start += frameBytes
    ) {
      const halves = [
        { x: 0, y: 0, n: 0 },
        { x: 0, y: 0, n: 0 },
      ];
      for (let i = 0; i < 200 * 140; i++) {
        const offset = start + 3 * i,
          r = stdout[offset],
          g = stdout[offset + 1];
        const half =
          r > 160 && g < 85
            ? halves[0]
            : g > 160 && r < 85
              ? halves[1]
              : undefined;
        if (half) {
          half.x += i % 200;
          half.y += Math.floor(i / 200);
          half.n++;
        }
      }
      // The recorder can include an empty startup frame.
      if (!halves[0].n && !halves[1].n && !centers.length) continue;
      for (const half of halves) {
        expect(half.n).toBeGreaterThan(35);
        half.x /= half.n;
        half.y /= half.n;
      }
      const [left, right] = halves;
      expect(right.x - left.x).toBeGreaterThanOrEqual(-1);
      expect(Math.hypot(right.x - left.x, right.y - left.y)).toBeGreaterThan(
        20
      );
      centers.push((left.x + right.x) / 2);
      rises.push(Math.abs(right.y - left.y));
    }
    expect(Math.max(...centers) - Math.min(...centers)).toBeGreaterThan(12);
    expect(Math.max(...rises)).toBeGreaterThan(24);
    expect(Math.min(...rises)).toBeLessThan(8);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await evaluate('() => { window.motionMap?.release(); return true; }');
  }
});

it('hides a line label behind an intervening terrain ridge', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h = window.harness;
    const map = await h.mount({ antialias: false, quality: { maxPixelRatio: 1 },
      view: { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 } });
    const image = await h.whiteIcon();
    const source = map.data.addSource({ id: 'paths', type: 'points' });
    const layer = map.addLayer({ id: 'names', type: 'icons', source,
      style: { image, width: 1, height: 1, color: [0,1,0,1] } });
    const center = map.project({ lng: 67, lat: 0 });
    const probes = Array.from({ length: 49 }, (_,i) =>
      [Math.round(center.x) - 3 + i % 7, Math.round(center.y) - 3 + Math.floor(i / 7)]);
    const draw = action => new Promise(resolve => {
      const off = map.on('idle', () => { off(); resolve(h.sample(probes).some(([r,g,b]) => g > 240 && r < 10 && b < 10)); });
      action();
    });
    const label = { image, path: map.data.createLineLabelPath([{ lng: 67, lat: -3 }, { lng: 67, lat: 3 }]), width: 14, height: 4 };
    const sphere = await draw(() => layer.setLineLabels([label]));
    const grid = { sourceId: 'ridge', id: 'ridge', verticalReference: 'sphere', unit: 'meters',
      tilingScheme: 'equirectangular', width: 3, height: 3, halo: 0, sampleLocation: 'nodes',
      bounds: { west: 58, north: 5, east: 66, south: -5 }, validity: new Uint8Array(9).fill(1) };
    const {setFixtureTerrain}=await import('/tests/registered-heights.ts');
    const flat = await draw(() => setFixtureTerrain(map,{ ...grid, revision:'flat', values: new Float32Array(9) }));
    const hidden = await draw(() => setFixtureTerrain(map,{ ...grid, revision:'ridge', values: Float32Array.of(0,0,0,0,1000000,0,0,0,0) }));
    const restored = await draw(() => map.setTerrain(null));
    map.release();
    return { sphere, flat, hidden, restored };
  }`);
  expect(result).toEqual({
    sphere: true,
    flat: true,
    hidden: false,
    restored: true,
  });
});

it('paints linked image graphs from independent pivot and drawing orders', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h=window.harness;
    const map=await h.mount({wasm:'simd',antialias:false,view:{pitch:0,lng:0,lat:0,z:100,bearing:0}});
    const make=async (id,r,g,b)=>{
      const data=new ImageData(2,2);
      for(let i=0;i<4;i++) data.data.set([r,g,b,255],4*i);
      return await map.data.addIcon({id,image:data});
    };
    const red=await make('red',255,0,0), blue=await make('blue',0,0,255), yellow=await make('yellow',255,255,0);
    const points=map.data.addSource({type:'points',id:'fleet'});
    points.add([{id:'car',lng:0,lat:0,z:0}]);
    const layer=map.addLayer({id:'fleet',source:points,type:'icons',style:{image:red,width:24,height:24}});
    const body={id:'body',image:blue,width:12,height:12,distance:60,bearing:90,order:1,leaderLine:{color:[0,1,0,1],width:4}};
    const tag={id:'tag',image:yellow,width:10,height:10,origin:{image:'body',at:'center'},distance:24,bearing:0,order:-1};
    const probes=[[400,300],[430,300],[460,300],[460,276]];
    const draw=(action)=>new Promise((resolve,reject)=>{
      const fail=map.on('error',reject);
      const off=map.on('render',()=>{off();fail();resolve(h.sample(probes));});
      action();
    });
    const initial=await draw(()=>layer.setLinkedImages([tag,body]));
    const featureImage=await draw(()=>layer.setLinkedImages([tag,{...body,featureImages:[{id:'car',image:yellow}]}]));
    await draw(()=>layer.setLinkedImages([tag,body]));
    const faint=await draw(()=>layer.setFeatureStyles([{id:'car',opacity:0.25}]));
    await draw(()=>layer.clearFeatureStyles(['car']));
    const invalid=[];
    for(const defs of [[{...body,origin:{image:'missing'}}],[tag,{...body,origin:{image:'tag'}}],[body,body],[{...body,order:null}],[{...body,distance:null}],[{...body,leaderLine:{...body.leaderLine,count:1}}]]){
      try{layer.setLinkedImages(defs);invalid.push(false);}catch{invalid.push(true);}
    }
    const discontinuity=await draw(()=>layer.updateLinkedImage('body',{bearing:270}));
    const behind=await draw(()=>layer.setLinkedImages([{...body,distance:0,order:-1}]));
    const front=await draw(()=>layer.setLinkedImages([{...body,distance:0,order:1}]));
    await draw(()=>map.setView({pitch:45}));
    const middle=map.unproject({x:400,y:300});
    const tilted=await new Promise(resolve=>{
      const off=map.on('render',()=>{off();resolve(h.sample([[400,297],[400,303]]));});
      points.update({id:'car',lng:middle.lng,lat:middle.lat});
    });
    let held=false;try{blue.release();}catch{held=true;}
    layer.setLinkedImages([]);
    blue.release();yellow.release();
    const error=h.canvas.getContext('webgl2').getError();map.release();
    return {initial,featureImage,faint,invalid,discontinuity,behind,front,tilted,held,error};
  }`);
  expect(result.initial).toEqual([
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
    [255, 255, 0, 255],
  ]);
  expect(result.invalid).toEqual([true, true, true, true, true, true]);
  expect(result.featureImage[2]).toEqual([255, 255, 0, 255]);
  expect(result.faint[1][1]).toBeGreaterThan(60);
  expect(result.faint[1][1]).toBeLessThan(130);
  expect(result.faint[2]).toEqual([0, 0, 255, 255]);
  expect(result.discontinuity[2]).not.toEqual([0, 0, 255, 255]);
  expect(result.behind[0]).toEqual([255, 0, 0, 255]);
  expect(result.front[0]).toEqual([0, 0, 255, 255]);
  expect(result.tilted).toEqual([
    [0, 0, 255, 255],
    [0, 0, 255, 255],
  ]);
  expect(result.held).toBe(true);
  expect(result.error).toBe(0);
});

it('keeps an interpolated leader attached while its image orbits and rotates on video', async () => {
  await call('browser_resize', { width: 1200, height: 800 });
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const filename = 'artifacts/linked-image-orbit.webm';
  let recording = false;
  try {
    await evaluate(`async () => {
      const map=await window.harness.mount({antialias:false,view:{pitch:60,lng:0,lat:0,z:10000,bearing:0},quality:{maxPixelRatio:1}});
      const image=async(id,rgba)=>await map.data.addIcon({id,image:new ImageData(new Uint8ClampedArray(rgba),1,1)});
      const red=await image('red',[255,0,0,255]),blue=await image('blue',[0,0,255,255]), magenta=await image('glyph',[255,0,255,255]);
      const source=map.data.addSource({id:'positions',type:'points'});
      source.add([{id:1,...map.unproject({x:400,y:300}),z:0}]);
      const layer=map.addLayer({type:'icons',id:'icons',source,style:{image:red,width:12,height:12,mode:'surface'}});
      window.orbitVideo={map,layer};
      return await new Promise(resolve=>{
        const off=map.on('idle',()=>{off();resolve(true);});
        layer.setLinkedImages([{id:'badge',image:blue,width:26,height:10,distance:60,mode:'billboard',
          leaderLine:{width:6,color:[0,1,0,1]}},
          {id:'glyph',image:magenta,width:6,height:6,mode:'parent-image',origin:{image:'badge'},distance:8,bearing:90}]);
      });
    }`);
    await call('browser_start_video', {
      filename,
      size: { width: 1200, height: 800 },
      fps: 25,
    });
    recording = true;
    const lastFrame = await evaluate(`async () => {
      const {map,layer}=window.orbitVideo;
      const value={value:90,interpolation:{mode:'feedback',durationMs:1600}};
      return await new Promise(resolve=>{
        let pixel;
        const render=map.on('render',()=>{pixel=window.harness.sample([[460,300]])[0];});
        const off=map.on('idle',()=>{off();render();resolve(pixel);});
        layer.updateLinkedImage('badge',{bearing:value,rotation:value});
      });
    }`);
    expect(lastFrame).toEqual([0, 0, 255, 255]);
    await call('browser_stop_video', {});
    recording = false;
    // Restrict decoding to the orbit; all coordinates below are CSS pixels in this crop.
    const { stdout } = await promisify(execFile)(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        filename,
        '-vf',
        'crop=120:110:370:215',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
    );
    const stride = 120 * 110 * 3;
    let intermediate = false,
      horizontal = false,
      vertical = false;
    for (let at = 0; at + stride <= stdout.length; at += stride) {
      let n = 0,
        sx = 0,
        sy = 0,
        sxx = 0,
        syy = 0,
        sxy = 0,
        glyphX = 0,
        glyphY = 0,
        glyphPixels = 0;
      for (let y = 0; y < 110; y++)
        for (let x = 0; x < 120; x++) {
          const p = at + (y * 120 + x) * 3;
          if (stdout[p] > 165 && stdout[p + 1] < 100 && stdout[p + 2] > 165) {
            glyphX += x;
            glyphY += y;
            glyphPixels++;
          }
          // The magenta glyph covers the right side of the blue badge.
          // Include both and their blended edges to measure the whole badge.
          if (stdout[p + 2] < 150 || stdout[p + 1] > 85) continue;
          n++;
          sx += x;
          sy += y;
          sxx += x * x;
          syy += y * y;
          sxy += x * y;
        }
      if (n < 100) continue;
      const x = sx / n,
        y = sy / n,
        dx = x - 30,
        dy = 85 - y;
      expect(Math.hypot(dx, dy)).toBeCloseTo(60, -1);
      const midpoint =
        at + (Math.round((85 + y) / 2) * 120 + Math.round((30 + x) / 2)) * 3;
      expect(stdout[midpoint + 1]).toBeGreaterThan(140);
      expect(
        stdout[midpoint + 1] - Math.max(stdout[midpoint], stdout[midpoint + 2])
      ).toBeGreaterThan(80);
      // Badge rotation and orbit advance through the same quarter turn.
      // The glyph must stay on its right-hand side in every recorded frame.
      expect(glyphPixels).toBeGreaterThan(8);
      expect(Math.abs(glyphX / glyphPixels - (x + (8 * dy) / 60))).toBeLessThan(
        3
      );
      expect(Math.abs(glyphY / glyphPixels - (y + (8 * dx) / 60))).toBeLessThan(
        3
      );
      const xx = sxx / n - x * x,
        yy = syy / n - y * y,
        xy = sxy / n - x * y;
      if (dx < 8 && xx > yy * 2) horizontal = true;
      if (dy < 8 && yy > xx * 2) vertical = true;
      if (dx > 18 && dy > 18 && xy > 12) intermediate = true;
    }
    expect([horizontal, intermediate, vertical]).toEqual([true, true, true]);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await evaluate('()=>{window.orbitVideo?.map.release();return true;}');
  }
});

it('keeps the nose of a moving perspective billboard on its projected course in a tilted view on video', async () => {
  await call('browser_resize', { width: 1200, height: 800 });
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const filename = 'artifacts/billboard-geographic-course.webm';
  let recording = false;
  try {
    await evaluate(`async () => {
      const map = await window.harness.mount({antialias:false, quality:{maxPixelRatio:1},
        view:{lng:12,lat:48,z:6500,pitch:65,bearing:0}}, 'video');
      const pixels = new ImageData(16, 48);
      for(let y=0;y<48;y++) for(let x=0;x<16;x++) {
        if(y<16 ? Math.abs(x-7.5)>(y+1)/2 : Math.abs(x-7.5)>3.5) continue;
        pixels.data.set(y<16 ? [255,0,0,255] : [0,255,0,255],(y*16+x)*4);
      }
      const image=await map.data.addIcon({id:'course-arrow',image:pixels});
      const source=map.data.addSource({id:'track',type:'points'});
      const start=map.unproject({x:335,y:335}), angle=47*Math.PI/180;
      const end={lng:start.lng+0.024*Math.sin(angle)/Math.cos(start.lat*Math.PI/180),
        lat:start.lat+0.024*Math.cos(angle)};
      source.add([{id:1,...start,z:0}]);
      const layer=map.addLayer({id:'compass',type:'icons',source,style:{image,
        width:16,height:48,mode:'billboard-perspective',rotationAlignment:'map'}});
      window.courseVideo={map,source,end};
      return await new Promise(resolve=>{
        const off=map.on('idle',()=>{off();resolve(true);});
        layer.setFeatureStyles([{id:1,rotation:47}]);
      });
    }`);
    await call('browser_start_video', {
      filename,
      size: { width: 1200, height: 800 },
      fps: 25,
    });
    recording = true;
    await evaluate(`async () => {
      const {map, source, end} = window.courseVideo;
      const interpolation={mode:'feedback',durationMs:1600};
      return await new Promise(resolve=>{
        const off=map.on('idle',()=>{off();resolve(true);});
        source.update({id:1,lng:{value:end.lng,interpolation},lat:{value:end.lat,interpolation}});
      });
    }`);
    await call('browser_stop_video', {});
    recording = false;
    const frames: { x: number; y: number; dx: number; dy: number }[] = [];
    await decodeVideoFrames(
      filename,
      'crop=480:280:200:160',
      480 * 280 * 3,
      (frame) => {
        let headX = 0,
          headY = 0,
          head = 0,
          tailX = 0,
          tailY = 0,
          tail = 0;
        for (let i = 0; i < frame.length; i += 3) {
          const r = frame[i],
            g = frame[i + 1],
            b = frame[i + 2];
          if (b > 85) continue;
          const x = (i / 3) % 480,
            y = Math.floor(i / 3 / 480);
          if (r > 180 && g < 75) {
            headX += x;
            headY += y;
            head++;
          }
          if (g > 180 && r < 75) {
            tailX += x;
            tailY += y;
            tail++;
          }
        }
        if (head < 30 || tail < 50) return;
        const x = tailX / tail,
          y = tailY / tail;
        frames.push({ x, y, dx: headX / head - x, dy: headY / head - y });
      }
    );
    expect(frames.length).toBeGreaterThan(2);
    let previous = frames[0],
      samples = 0;
    for (const frame of frames.slice(1)) {
      const dx = frame.x - previous.x,
        dy = frame.y - previous.y;
      if (Math.hypot(dx, dy) < 12) continue;
      const error = Math.abs(
        (Math.atan2(
          dx * frame.dy - dy * frame.dx,
          dx * frame.dx + dy * frame.dy
        ) *
          180) /
          Math.PI
      );
      expect(error).toBeLessThan(5);
      samples++;
      previous = frame;
    }
    expect(samples).toBeGreaterThanOrEqual(3);
  } finally {
    if (recording)
      await client.callTool({ name: 'browser_stop_video', arguments: {} });
    await evaluate('()=>{window.courseVideo?.map.release();return true;}');
  }
});

it('paints each label background and its nested glyphs together when features overlap', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h = window.harness;
    const map = await h.mount({antialias:false,view:{lng:0,lat:0,z:1000,pitch:0,bearing:0}});
    const image = async (id, rgba) => await map.data.addIcon({id,
      image:new ImageData(new Uint8ClampedArray(rgba),1,1)});
    const red = await image('red',[255,0,0,255]), blue = await image('blue',[0,0,255,255]);
    const white = await image('white',[255,255,255,255]), yellow = await image('yellow',[255,255,0,255]);
    const halfBlue = await image('half-blue',[0,0,255,128]);
    const points = map.data.addSource({type:'points',id:'pins'});
    points.add([{id:26,lng:0,lat:0,z:0},{id:27,...map.unproject({x:416,y:300}),z:20}]);
    const icons = map.addLayer({type:'icons',id:'vehicles',source:points,style:{image:red,width:4,height:4}});
    const badge = {id:'badge',image:red,width:48,height:24,order:1};
    const digit = {id:'digit',origin:{image:'badge'},mode:'parent-image',image:yellow,
      width:8,height:12,order:2,featureImages:[{id:27,image:white}]};
    const labels = (front) => icons.setLinkedImages([digit,{...badge,featureImages:[{id:27,image:front}]}]);
    const read = (action) => new Promise(resolve => {
      const off = map.on('render',()=>{off();resolve(h.sample([[400,300],[416,300]]));});
      action();
    });
    try {
      const near27 = await read(()=>labels(blue));
      const translucent = await read(()=>labels(halfBlue));
      const near26 = await read(()=>points.update({id:26,z:40}));
      return {near27,translucent,near26};
    } finally {map.release();}
  }`);
  expect(result.near27).toEqual([
    [0, 0, 255, 255],
    [255, 255, 255, 255],
  ]);
  expect(result.near26).toEqual([
    [255, 255, 0, 255],
    [255, 0, 0, 255],
  ]);
  for (const value of result.translucent[0].slice(0, 3))
    expect(Math.abs(value - 128)).toBeLessThanOrEqual(1);
});

it('restores the current standalone primary image after removing its decoration', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const pixel = await evaluate(`async () => {
    const h = window.harness;
    const map = await h.mount({antialias:false,view:{lng:0,lat:0,z:1000,pitch:0,bearing:0}});
    const image = await map.data.addIcon({id:'pin',image:new ImageData(new Uint8ClampedArray([255,0,0,255]),1,1)});
    const points = map.data.addSource({id:'points',type:'points'});
    const icons = map.addLayer({id:'icons',source:points,type:'icons',style:{image,width:24,height:24}});
    const observe = (action) => new Promise(resolve => {
      const off = map.on('render',()=>{off();resolve(h.sample([[430,300]])[0]);});
      action();
    });
    try {
      await observe(()=>points.add([{id:0,lng:0,lat:0,z:0}]));
      await observe(()=>icons.setLinkedImages([{id:'decal',mode:'parent-image',width:4,height:4,image}]));
      await observe(()=>points.update({id:0,...map.unproject({x:430,y:300})}));
      return await observe(()=>icons.setLinkedImages([]));
    } finally {map.release();}
  }`);
  expect(pixel).toEqual([255, 0, 0, 255]);
});

it('uploads only drawable icon slots on first use, grouped rendering and recovery', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h = window.harness;
    const {createTestGlobe} = await import('/tests/globe-fixture.ts');
    const {createMeter} = await import('/src/measurement.ts');
    const meter = createMeter(()=>performance.now());
    let latest;
    const globe = await createTestGlobe(h.canvas,{
      antialias:false,cameraMotion:false,view:{lng:0,lat:0,z:1000,pitch:0,bearing:0}
    },{meter,beforeFrame:()=>{},afterFrame:s=>{latest=s}});
    const map=globe.map;
    try {
      const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(4).fill(255),1,1)});
      const src=map.data.addSource({type:'points',id:'fleet'});
      const ids=Array.from({length:64},(_,i)=>i);
      src.add(ids.map(id=>({id,...map.unproject({x:id===63?500:350,y:300}),z:0})));
      const layer=map.addLayer({type:'icons',id:'icons',source:src,style:{image,width:18,height:18,color:[1,0,0,1]}});
      const sample=action=>new Promise((done,reject)=>{
        const fail=map.on('error',reject),off=map.on('render',()=>{
          off(); fail();
          done({corners:latest.cornerBytes,paint:latest.paintBytes,order:latest.orderBytes,draws:latest.drawCalls,pixels:h.sample([[350,300],[500,300]])});
        });
        action(); globe.schedule();
      });
      meter.enabled=true;
      const cold=await sample(()=>layer.setFeatureStyles(ids.slice(0,63).map(id=>({id,opacity:0}))));
      const hidden=await sample(()=>layer.setFeatureStyles([{id:63,opacity:0}]));
      const grouped=await sample(()=>layer.setLinkedImages([{id:'decal',image,mode:'parent-image',width:6,height:6,opacity:0}]));
      // Restore the two endpoints in separate frames after several invisible position/style updates.
      await sample(()=>{src.update({id:63,...map.unproject({x:350,y:300})});layer.setFeatureStyles([{id:63,color:[0,0,1,1]}])});
      const shown=await sample(()=>layer.setFeatureStyles([{id:63,opacity:1}]));
      const decoration=await sample(()=>layer.updateLinkedImage('decal',{opacity:1}));
      const single=await sample(()=>layer.setLinkedImages([]));
      const added=Array.from({length:256},(_,i)=>({id:i+64,lng:0,lat:0,z:0}));
      const grown=await sample(()=>{
        src.add(added);layer.setFeatureStyles(added.map(({id})=>({id,opacity:0})));
      });
      return {cold,hidden,grouped,shown,decoration,single,grown};
    } finally {map.release();}
  }`);
  expect(result.cold).toMatchObject({
    corners: 64,
    paint: 160,
    order: 24,
    draws: 1,
  });
  expect(result.hidden).toMatchObject({
    corners: 0,
    paint: 0,
    order: 0,
    draws: 0,
  });
  expect(result.grouped).toMatchObject({
    corners: 0,
    paint: 0,
    order: 0,
    draws: 0,
  });
  expect(result.shown).toMatchObject({
    corners: 64,
    paint: 160,
    order: 24,
    draws: 1,
  });
  expect(result.shown.pixels[0]).toEqual([0, 0, 255, 255]);
  expect(result.shown.pixels[1]).toEqual(result.hidden.pixels[1]);
  expect(result.decoration.pixels[0]).toEqual([255, 255, 255, 255]);
  expect(result.single).toMatchObject({
    corners: 64,
    paint: 160,
    order: 24,
    draws: 1,
  });
  expect(result.single.pixels).toEqual(result.shown.pixels);
  expect(result.grown).toEqual(result.single);
});

it('fades a point continuously by rendered distance while keeping independent icon layers visible', async () => {
  await call('browser_navigate', { url: origin + 'tests/browser.html' });
  const result = await evaluate(`async () => {
    const h=window.harness, map=await h.mount({antialias:false,view:{lng:0,lat:0,z:850,pitch:0,bearing:0}});
    try {
      const image=await map.data.addIcon({id:'white',image:new ImageData(new Uint8ClampedArray(4).fill(255),1,1)});
      const src=map.data.addSource({type:'points',id:'points'});
      src.add([{id:'vehicle',lng:0,lat:0,z:0}]);
      const add=(id,color)=>map.addLayer({type:'icons',id,source:src,style:{image,width:18,height:18,color}});
      const top=add('fading',[1,0,0,1]); add('plain',[0,0,1,1]);
      map.moveLayer('plain','fading');
      const pixel=action=>new Promise((done,reject)=>{
        const fail=map.on('error',reject),off=map.on('render',()=>{off();fail();done(h.sample([[400,300]])[0])});action();
      });
      const rule={startMeters:850,endMeters:1000};
      const near=await pixel(()=>top.setDistanceFade(rule));
      const mid=await pixel(()=>map.setView({z:925}));
      const far=await pixel(()=>map.setView({z:1000}));
      const moved=await pixel(()=>src.update({id:'vehicle',z:75}));
      const half=await pixel(()=>top.setFeatureStyles([{id:'vehicle',opacity:0.5}]));
      const override=await pixel(()=>top.setDistanceFade({...rule,features:[{id:'vehicle',startMeters:700,endMeters:800}]}));
      let rejected=false;
      try {top.setDistanceFade({...rule,features:[{id:'missing',startMeters:0,endMeters:500}]});} catch {rejected=true;}
      const retained=await pixel(()=>map.setView({z:995}));
      const disabled=await pixel(()=>top.setDistanceFade(null));
      return {near,mid,far,moved,half,override,rejected,retained,disabled};
    } finally {map.release();}
  }`);
  expect(result.near).toEqual([255, 0, 0, 255]);
  expect(result.far).toEqual([0, 0, 255, 255]);
  expect(result.override).toEqual(result.far);
  expect(result.retained).toEqual(result.far);
  expect(result.rejected).toBe(true);
  for (const [sample, red] of [
    [result.mid, 128],
    [result.moved, 128],
    [result.half, 64],
    [result.disabled, 128],
  ] as const) {
    expect(Math.abs(sample[0] - red)).toBeLessThanOrEqual(1);
    expect(Math.abs(sample[2] - (255 - red))).toBeLessThanOrEqual(1);
  }
});
