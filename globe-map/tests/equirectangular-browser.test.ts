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

it('renders equirectangular coordinates across seams and poles and measures synthetic marker alignment', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/lighting.html'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  const server = await createConnection({
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'equirectangular', version: '1.0.0' });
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
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    await evaluate(`()=>{
      const original=window.fetch;window.synthetic={mode:'gradient',marker:null,requests:[]};
      window.fetch=async(input,init)=>{
        const path=String(input);
        if(!path.includes('/synthetic/'))return await original(input,init);
        const [z,x,y]=path.split('/').slice(-3).map(part=>parseInt(part,10));synthetic.requests.push([z,x,y]);
        const width=512*2**z,height=256*2**z,canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d');
        if(synthetic.mode==='gradient'){
          const image=ctx.createImageData(256,256);
          for(let row=0;row<256;row++)for(let col=0;col<256;col++){
            const lng=((x*256+col+0.5)/width*360-180)*Math.PI/180,lat=(90-(y*256+row+0.5)/height*180)*Math.PI/180,i=(row*256+col)*4;
            image.data.set([128+100*Math.cos(lng),128+100*Math.sin(lng),128+100*Math.sin(lat),255],i);
          }
          ctx.putImageData(image,0,0);
        }else{
          ctx.fillStyle='black';ctx.fillRect(0,0,256,256);ctx.fillStyle='white';
          const m=synthetic.marker,px=(m.lng+180)/360*width-x*256,py=(90-m.lat)/180*height-y*256,radius=3*2**(z-m.level);
          for(const shift of [-width,0,width]){ctx.beginPath();ctx.ellipse(px+shift,py,radius/Math.max(0.01,Math.cos(m.lat*Math.PI/180)),radius,0,0,2*Math.PI);ctx.fill();}
        }
        return new Response(await canvas.convertToBlob({type:'image/png'}),{headers:{'Content-Type':'image/png'}});
      };return true;
    }`);
    const gradients = [];
    for (const variant of ['scalar', 'simd']) {
      const result = await evaluate(`async()=>{
        const h=lightingHarness,map=await h.mount({wasm:'${variant}',view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0},stars:{enabled:false},antialias:false});
        synthetic.mode='gradient';synthetic.requests=[];
        const source=map.data.addSource({id:'synthetic',type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:'/synthetic/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2});
        const layer=map.addLayer({id:'surface',type:'raster',source});
        const idle=()=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
        await idle();const results=[];
        for(const quality of [{textureFiltering:'linear',anisotropy:1},{textureFiltering:'trilinear',anisotropy:16}])for(const view of [{lng:0,lat:0,bearing:0},{lng:180,lat:0,bearing:60},{lng:540,lat:0,bearing:60},{lng:0,lat:85,bearing:0},{lng:0,lat:-85,bearing:0}]){
          const next=idle();map.setQuality(quality);map.setView(view);await next;
          const sample=await new Promise(resolve=>{const off=map.on('render',()=>{
            off();const coordinates=[];
            for(let y=160;y<=440;y+=7)for(let x=260;x<=540;x+=7){const geo=map.unproject({x:x+0.5,y:y+0.5});if(geo)coordinates.push({x,y,...geo});}
            resolve({view,quality,coordinates,pixels:h.sample(coordinates.map(p=>[p.x,p.y])),geometry:map.getRenderingInfo()});
          });map.resize();});results.push(sample);
        }
        const a=source.getState().dataCount;map.addLayer({id:'shared',type:'raster',source,opacity:0.5});await idle();
        if(source.getState().dataCount!==a)throw new Error('Shared layer duplicated cache data');
        return{results,requests:synthetic.requests,cache:a};
      }`);
      let max = 0;
      let count = 0;
      for (const sample of result.results)
        for (let i = 0; i < sample.coordinates.length; i++) {
          const p = sample.coordinates[i],
            lng = (p.lng * Math.PI) / 180,
            lat = (p.lat * Math.PI) / 180,
            expected = [
              128 + 100 * Math.cos(lng),
              128 + 100 * Math.sin(lng),
              128 + 100 * Math.sin(lat),
            ];
          for (let c = 0; c < 3; c++) {
            const error = Math.abs(sample.pixels[i][c] - expected[c]);
            max = Math.max(max, error);
            expect(
              error,
              JSON.stringify({
                view: sample.view,
                point: p,
                pixel: sample.pixels[i],
                expected,
                filter: sample.quality,
              })
            ).toBeLessThan(3);
          }
          count++;
        }
      expect(
        result.requests.every(
          (tile: number[]) =>
            tile[0] <= 2 &&
            tile[1] < 2 ** (tile[0] + 1) &&
            tile[2] < 2 ** tile[0]
        )
      ).toBe(true);
      expect(
        new Set(
          result.requests
            .filter((tile: number[]) => tile[0] === 0)
            .map((tile: number[]) => tile[1])
        ).size
      ).toBe(2);
      gradients.push({
        variant,
        samples: count,
        maxError: max,
        requests: result.requests,
        cache: result.cache,
      });
    }
    const alignment = [];
    for (const target of [
      {
        pitch: 0,
        lng: 139.7,
        lat: 35.7,
        z: 12000000,
        level: 2,
        offset: 0,
        bearing: 0,
      },
      {
        pitch: 0,
        lng: -74,
        lat: 40.7,
        z: 12000000,
        level: 2,
        offset: 15,
        bearing: 60,
      },
      {
        pitch: 0,
        lng: 179.95,
        lat: 0,
        z: 1000000,
        level: 6,
        offset: 0,
        bearing: 130,
      },
      {
        pitch: 0,
        lng: 0,
        lat: 84.8,
        z: 1000000,
        level: 6,
        offset: 0,
        bearing: 30,
      },
      {
        pitch: 0,
        lng: 139.7,
        lat: 35.7,
        z: 100,
        level: 19,
        offset: 0,
        bearing: 35,
      },
    ]) {
      const result = await evaluate(`async()=>{
        const target=${JSON.stringify(target)},width=512*2**target.level,height=width/2;
        const lng=((Math.round((target.lng+180)/360*width-0.5)+0.5)/width)*360-180,lat=90-((Math.round((90-target.lat)/180*height-0.5)+0.5)/height)*180;
        synthetic.mode='marker';synthetic.marker={lng,lat,level:target.level};
        const h=lightingHarness,map=await h.mount({view:{ pitch: 0, lng:lng+target.offset,lat,z:target.z,bearing:target.bearing},stars:{enabled:false},antialias:false,quality:{textureFiltering:'linear'}});
        const source=map.data.addSource({id:'marker',type:'raster-xyz',tilingScheme:'equirectangular',urlTemplate:'/synthetic/{z}/{x}/{y}.png',tileSize:256,minZoom:target.level,maxZoom:target.level});
        map.addLayer({id:'surface',type:'raster',source});
        await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
        return await new Promise(resolve=>{const off=map.on('render',()=>{
          off();const expected=map.project({lng,lat}),gl=h.canvas.getContext('webgl2'),pixels=new Uint8Array(h.canvas.width*h.canvas.height*4);
          gl.readPixels(0,0,h.canvas.width,h.canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          let weight=0,xsum=0,ysum=0;
          for(let y=Math.floor(expected.y)-12;y<=Math.ceil(expected.y)+12;y++)for(let x=Math.floor(expected.x)-12;x<=Math.ceil(expected.x)+12;x++){
            const value=pixels[((h.canvas.height-y-1)*h.canvas.width+x)*4];weight+=value;xsum+=(x+0.5)*value;ysum+=(y+0.5)*value;
          }
          resolve({target,location:{lng,lat},expected,observed:{x:xsum/weight,y:ysum/weight},weight,geometry:map.getRenderingInfo()});
        });map.resize();});
      }`);
      expect(result.weight).toBeGreaterThan(100);
      const error = Math.hypot(
        result.observed.x - result.expected.x,
        result.observed.y - result.expected.y
      );
      expect(error, JSON.stringify(result)).toBeLessThanOrEqual(0.5);
      alignment.push({ ...result, error });
    }
    await writeFile(
      'artifacts/step8-equirectangular.json',
      JSON.stringify({ gradients, alignment }, null, 2)
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step8-equirectangular.png',
    });
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
