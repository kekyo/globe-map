// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import type { ViteDevServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { decodeVideoFrames } from './interpolation-ui-video.ts';

let vite: ViteDevServer;
let server: Server;
let client: Client;
let origin: string;
let tileMode: 'hold' | 'failure' = 'hold';
const heldResponses: (() => Promise<void>)[] = [];

it('can open a view after a failed dataset close and releases its live-history results on retry', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const { createGlobeDataRuntime } = await import('/src/globe-data.ts');
    const { createMeter } = await import('/src/measurement.ts');
    const h = window.harness;
    const meter = createMeter(() => performance.now());
    const { data, open } = await createGlobeDataRuntime({ wasm: 'scalar' }, meter);
    const options = { stars: { enabled: false }, view: { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 } };
    const { map: first, core } = open(h.canvas, options, undefined);
    let map = first;
    const api = core.api, call = meter.call;
    let fail = true;
    meter.call = (name, operation) => name === 'gm_live_history_close' && fail ? 1 : call(name, operation);
    try {
      const source = data.addSource({ id: 'display', type: 'points' });
      source.add([{ id: 'unchanged', lng: 20, lat: 30, z: 0 }]);
      const budget = data.createPointLiveHistoryBudget(100000);
      const history = data.createPointLiveHistory({}, budget);
      history.accept({ receivedUtcTimeMs: 10, eventUtcTimeMs: 10, points: [{ id: 'a', lng: 1, lat: 2, z: 3, observedUtcTimeMs: null, attributes: {}, height: { value: 4, unit: 'feet', reference: 'custom', placement: 'absolute' } }] });
      const selection = history.selectLatest(null, false, false), evaluation = history.selectAt(10, null);
      const detached = evaluation.read();
      let failure = '';
      first.release();
      try { data.release(); } catch (error) { failure = error.message; }
      const alive = evaluation.read()[0].point.height.reference;
      map = await data.createGlobeMap(h.canvas, options);
      const count = map.getPointView(source).getPointCount();
      await new Promise(resolve => {
        const off = map.on('idle', () => { off(); resolve(); });
        map.setView({ lng: 10 });
      });
      const view = map.getView().lng;
      fail = false;
      map.release(); data.release();
      const disposed = [];
      for (const read of [() => history.selectAt(10, null), () => selection.read(), () => evaluation.read(), () => budget.getState(), () => data.createPointLiveHistoryBudget(1), () => map.setView({ lng: 20 })]) {
        try { read(); disposed.push(false); } catch (error) { disposed.push(/disposed/.test(error.message)); }
      }
      return { failure, alive, count, view, detached, disposed,
        historyMemory: Array.from(core.doubles(api.gm_live_history_memory(), 6)),
        evaluationMemory: Array.from(core.doubles(api.gm_live_evaluation_memory(), 5)),
        storeMemory: Array.from(core.doubles(api.gm_live_store_memory(), 10)) };
    } finally { fail = false; map.release(); data.release(); meter.call = call; }
  }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text =
    (output.content as { text?: string }[]).find((item) => item.text)?.text ??
    '';
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(result.failure).toMatch(/allocation/);
  expect(result).toMatchObject({
    alive: 'custom',
    count: 1,
    view: 10,
    disposed: Array(6).fill(true),
  });
  expect(result.detached[0].point.height.reference).toBe('custom');
  expect(result.historyMemory).toEqual(Array(6).fill(0));
  expect(result.evaluationMemory).toEqual(Array(5).fill(0));
  expect(result.storeMemory).toEqual(Array(10).fill(0));
});

it('finishes globe disposal when a terminal display observer throws', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const map = await window.harness.mount({ view: { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 } });
    const source = map.data.addSource({ id: 'points', type: 'points' });
    source.add([{ id: 'a', lng: 1, lat: 2, z: 3 }]);
    const failure = new Error('terminal display observer');
    map.observeLayers().subscribe(() => { throw failure; });
    let caught = false, disposed = false;
    try { map.release(); map.data.release(); } catch (error) { caught = error === failure; }
    try { map.on('idle', () => {}); } catch (error) { disposed = /disposed/.test(error.message); }
    map.release(); map.data.release();
    return { caught, disposed, sourceDisposed: source.observeState().getSnapshot().disposed };
  }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text =
    (output.content as { text?: string }[]).find((item) => item.text)?.text ??
    '';
  expect(JSON.parse(text.split('### Result\n')[1].split('\n###')[0])).toEqual({
    caught: true,
    disposed: true,
    sourceDisposed: true,
  });
});

it('keeps observer queries on one snapshot and aborts the render that accepts deferred scene changes', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async()=>{
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    const a=map.data.addSource({id:'trigger',type:'points'}),b=map.data.addSource({id:'visible',type:'points'});
    a.add([{id:1,lng:0,lat:0,z:0}]);b.add([{id:1,lng:-10,lat:0,z:0}]);
    const layer=map.addLayer({id:'visible',type:'icons',source:b,style:{image:await window.harness.whiteIcon(),width:20,height:20,color:[1,0,0,1]}});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    const start=performance.now(),settings={mode:'feedback',durationMs:1000},frames=[],observations=[];
    let invalidated=-1,after;
    const trigger=a.observePoint(1,['current']);
    const offA=trigger.subscribe(()=>{
      const state=trigger.getSnapshot();if(!state||invalidated>=0||state.timestampMs<start+200)return;
      invalidated=state.timestampMs;
      b.update({id:1,lng:20},invalidated);map.setView({lng:20},invalidated);layer.setStyle({color:[0,0,1,1]},invalidated);
      after={point:b.getPointState(1).target.lng,camera:map.getViewInterpolationState().lng.target,color:layer.getState().style.color};
    });
    const observation=b.observePoint(1,['current']);
    const offB=observation.subscribe(()=>{const state=observation.getSnapshot();if(state&&state.timestampMs===invalidated)observations.push({point:b.getPointState(1).target.lng,camera:map.getViewInterpolationState().lng.target,color:layer.getState().style.color});});
    const off=map.on('render',()=>{
      const state=b.getPointState(1),p=map.project(state.current);
      frames.push({time:state.timestampMs,pixel:h.sample([[p.x,p.y]])[0],color:layer.getState().style.color});
    });
    a.update({id:1,z:{value:1000,interpolation:settings}},start);b.update({id:1,lng:{value:10,interpolation:settings}},start);map.setView({lng:{value:10,interpolation:settings}},start);
    await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});});
    off();offA();offB();return{frames,after,observations,invalidated,view:map.getView(),point:b.getPointState(1)};
  }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text = (output.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(result.invalidated).toBeGreaterThan(0);
  expect(result.after).toEqual({ point: 10, camera: 10, color: [1, 0, 0, 1] });
  expect(result.observations).toEqual([result.after]);
  expect(
    result.frames.some(
      (frame: { time: number }) => frame.time === result.invalidated
    )
  ).toBe(false);
  expect(
    result.frames.every((frame: { pixel: number[]; color: number[] }) =>
      frame.pixel
        .slice(0, 3)
        .every((value, i) => Math.abs(value - frame.color[i] * 255) < 4)
    )
  ).toBe(true);
  expect(result.view.lng).toBe(20);
  expect(result.point.current.lng).toBe(20);
});

it('aborts the frame that disposes the map from a camera observer without borrowing retired native resources', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async()=>{
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    const errors=[];window.addEventListener('error',e=>errors.push(e.message));
    let disposed=false;const frames=[];
    map.on('render',view=>frames.push({lng:view.lng,afterDisposal:disposed}));
    const observation=map.observeViewInterpolation();
    await new Promise(resolve=>{
      observation.subscribe(()=>{if(observation.getSnapshot().lng.current>0){disposed=true;map.release(); map.data.release();resolve();}});
      map.setView({lng:{value:10,interpolation:{mode:'feedback',durationMs:1000}}});
    });
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    let rejected=false;try{map.setView({lng:20});}catch{rejected=true;}
    return{frames,errors,rejected};
  }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text = (output.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  // A frame at the accepted command time may still show the initial camera.
  expect(
    result.frames.every(
      (frame: { lng: number; afterDisposal: boolean }) =>
        frame.lng === 0 && !frame.afterDisposal
    )
  ).toBe(true);
  expect(result.errors).toEqual([]);
  expect(result.rejected).toBe(true);
});

it.each(['resize', 'publication'])(
  'aborts a %s frame when context loss precedes its event and restores icon pixels',
  async (stage) => {
    await client.callTool({
      name: 'browser_navigate',
      arguments: { url: origin + '/tests/browser.html' },
    });
    const output = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async()=>{
    const {createTestGlobe}=await import('/tests/globe-fixture.ts');
    const {createMeter}=await import('/src/measurement.ts');
    const h=window.harness;let fire=()=>{};
    const {map}=await createTestGlobe(h.canvas,{view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}},{meter:createMeter(()=>0),beforeFrame:()=>fire(),afterFrame:()=>{}});
    const pixels=new ImageData(1,1);pixels.data.fill(255);
    const image=await map.data.addIcon({id:'white',image:pixels});
    const source=map.data.addSource({id:'points',type:'points'});
    map.addLayer({id:'pin',type:'icons',source,style:{image,width:24,height:32,color:[1,0,0,1]}});
    source.add([{id:1,lng:0,lat:0,z:0}]);
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    const errors=[],frames=[];let requested=false,delivered=false,beforeEvent=false;
    const onError=event=>{errors.push(event.message);event.preventDefault();};window.addEventListener('error',onError);
    const gl=h.canvas.getContext('webgl2'),loss=gl.getExtension('WEBGL_lose_context');
    const offRender=map.on('render',()=>{if(requested&&!delivered)frames.push(map.getView());});
    const lost=new Promise(resolve=>{const off=map.on('contextlost',()=>{off();delivered=true;resolve();});});
    const lose=()=>{if(requested)return;requested=true;loss.loseContext();beforeEvent=gl.isContextLost()&&!delivered;};
    let offView=()=>{};
    if('${stage}'==='resize') fire=lose;
    else{
      const observation=map.observeViewInterpolation();
      offView=observation.subscribe(()=>{if(observation.getSnapshot().lng.current>0)lose();});
      map.setView({lng:{value:10,interpolation:{mode:'feedback',durationMs:1000}}});
    }
    h.canvas.style.width='900px';h.canvas.style.height='650px';map.resize();
    await lost;offView();await new Promise(requestAnimationFrame);
    map.setView({lng:{value:0,interpolation:null}});
    const restored=new Promise(resolve=>{const off=map.on('render',()=>{off();resolve({size:[h.canvas.width,h.canvas.height],pixel:h.sample([[450,325]])[0]});});});
    loss.restoreContext();const result=await restored;
    offRender();window.removeEventListener('error',onError);map.release(); map.data.release();
    return{errors,frames,beforeEvent,...result};
  }`,
      },
    });
    expect(output.isError, JSON.stringify(output)).not.toBe(true);
    const text = (output.content as { type: string; text: string }[]).find(
      (c) => c.type === 'text'
    )!.text;
    const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    expect(result.beforeEvent).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.frames).toEqual([]);
    expect(result.size).toEqual([900, 650]);
    expect(result.pixel.slice(0, 3)).toEqual([255, 0, 0]);
  }
);

it('renders a synchronized camera and point through gesture interruption, resize and context restoration', async () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 240_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  await call('browser_navigate', { url: origin + '/tests/browser.html' });
  await call('browser_evaluate', {
    function: `async()=>{
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:-10,lat:0,z:12000000,bearing:350}},'video');
    const source=map.data.addSource({id:'moving',type:'points'});source.add([{id:1,lng:-20,lat:0,z:0}]);
    map.addLayer({id:'moving',type:'icons',source,style:{image:await window.harness.whiteIcon(),width:20,height:20,color:[1,0,1,1]}});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
  }`,
  });
  await call('browser_start_video', {
    filename: 'artifacts/step6-camera-driver.webm',
    size: { width: 1200, height: 800 },
    fps: 25,
  });
  let text: string;
  try {
    text = await call('browser_evaluate', {
      function: `async()=>{
      const h=window.harness,map=h.map,source=map.data.getSource('moving'),frames=[],publications=[];
      const settings={mode:'feedback',durationMs:1600},start=h.startVideoMotion();
      source.update({id:1,lng:{value:20,interpolation:settings}},start);
      map.setView({lng:{value:10,interpolation:settings},z:{value:8000000,interpolation:{mode:'feedback',durationMs:800}},bearing:{value:10,interpolation:settings}},start);
      const observation=source.observePoint(1,['current']);
      const offPoint=observation.subscribe(()=>{
        const p=observation.getSnapshot();if(!p)return;
        publications.push({time:p.timestampMs,point:p.current,view:map.getView(),interpolation:map.getViewInterpolationState()});
      });
      let keptIntervals=false,panned=false,resized=false,lossRequested=false,lost=false,restored=false;
      const extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      const offLost=map.on('contextlost',()=>{lost=true;requestAnimationFrame(()=>extension.restoreContext());});
      const offRestored=map.on('contextrestored',()=>{restored=true;});
      const off=map.on('render',()=>{
        const point=source.getPointState(1),view=map.getView(),p=map.project(point.current);
        const width=h.canvas.clientWidth,height=h.canvas.clientHeight,rad=Math.PI/180,R=6378137;
        const longitude=view.lng*rad,latitude=view.lat*rad,heading=view.bearing*rad;
        const normal=[Math.cos(latitude)*Math.cos(longitude),Math.cos(latitude)*Math.sin(longitude),Math.sin(latitude)];
        const east=[-Math.sin(longitude),Math.cos(longitude),0],north=[-Math.sin(latitude)*Math.cos(longitude),-Math.sin(latitude)*Math.sin(longitude),Math.cos(latitude)];
        const world=[R*Math.cos(point.current.lng*rad),R*Math.sin(point.current.lng*rad),0],delta=world.map((v,i)=>v-(R+view.z)*normal[i]);
        const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0),focal=height/(2*Math.tan(Math.PI/8)),depth=-dot(delta,normal);
        const right=east.map((v,i)=>v*Math.cos(heading)-north[i]*Math.sin(heading)),up=north.map((v,i)=>v*Math.cos(heading)+east[i]*Math.sin(heading));
        const expected={x:width/2+dot(delta,right)*focal/depth,y:height/2-dot(delta,up)*focal/depth};
        frames.push({time:point.timestampMs-start,point:point.current,view,p,expected,pixel:h.sample([[expected.x,expected.y]])[0],width,height});
        if(!panned && point.timestampMs>=start+400){panned=true;map.panBy(30,10,{x:width/2,y:height/2},point.timestampMs);
          const state=map.getViewInterpolationState(point.timestampMs);keptIntervals=!state.lng.configuration && !state.lat.configuration && state.z.interpolation?.startTimeMs===start && state.bearing.interpolation?.startTimeMs===start;}
        if(!resized && point.timestampMs>=start+650){resized=true;h.canvas.style.width='900px';h.canvas.style.height='650px';map.resize();}
        if(!lossRequested && point.timestampMs>=start+850){lossRequested=true;extension.loseContext();}
      });
      await new Promise(resolve=>{const stop=map.on('idle',()=>{if(!restored)return;stop();resolve();});});
      off();offPoint();offLost();offRestored();
      return{frames,publications,keptIntervals,panned,resized,lost,restored,final:map.getViewInterpolationState(),point:source.getPointState(1)};
    }`,
    });
  } finally {
    await call('browser_stop_video', {});
  }
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect([result.panned, result.resized, result.lost, result.restored]).toEqual(
    [true, true, true, true]
  );
  expect(result.keptIntervals).toBe(true);
  expect(result.frames.length).toBeGreaterThan(3);
  expect(result.point.current.lng).toBe(20);
  expect(result.final.bearing.current).toBe(370);
  expect(result.final.z.current).toBe(8000000);
  for (const frame of result.frames) {
    expect(frame.point.lng).toBeCloseTo(
      -20 + 40 * Math.min(frame.time / 1600, 1),
      8
    );
    expect(frame.view.bearing).toBeCloseTo(
      350 + 20 * Math.min(frame.time / 1600, 1),
      8
    );
    expect(frame.view.z).toBeCloseTo(
      12000000 - 4000000 * Math.min(frame.time / 800, 1),
      6
    );
    expect(frame.p.x).toBeCloseTo(frame.expected.x, 7);
    expect(frame.p.y).toBeCloseTo(frame.expected.y, 7);
    expect(
      frame.pixel[0] > 240 && frame.pixel[1] < 15 && frame.pixel[2] > 240
    ).toBe(true);
  }
  for (const publication of result.publications)
    for (const key of ['lng', 'lat', 'z', 'bearing'])
      expect(publication.view[key]).toBe(
        publication.interpolation[key].current
      );
  const centers: number[][] = [];
  await decodeVideoFrames(
    'artifacts/step6-camera-driver.webm',
    'crop=900:650:0:0,scale=450:325',
    450 * 325 * 3,
    (rgb) => {
      let xsum = 0,
        ysum = 0,
        count = 0;
      for (let y = 80; y < 240; y++)
        for (let x = 100; x < 350; x++) {
          const p = (y * 450 + x) * 3;
          if (rgb[p] > 170 && rgb[p + 1] < 80 && rgb[p + 2] > 170) {
            xsum += x;
            ysum += y;
            count++;
          }
        }
      if (count >= 5) centers.push([xsum / count, ysum / count]);
    }
  );
  await writeFile(
    'artifacts/step6-camera-driver.json',
    JSON.stringify({ ...result, videoCenters: centers }, null, 2)
  );
  expect(centers.length).toBeGreaterThan(3);
  expect(
    Math.max(...centers.map((p) => p[0])) -
      Math.min(...centers.map((p) => p[0]))
  ).toBeGreaterThan(30);
}, 300_000);

it('renders shared-source appearance, raster fading and observed numeric attributes through the driver', async () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 240_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  await call('browser_navigate', { url: origin + '/tests/browser.html' });
  await call('browser_evaluate', {
    function: `async () => {
    const h = window.harness;
    const map = await h.mount({ view: { pitch: 0,  lng: 0, lat: 0, z: 12000000, bearing: 0 } }, 'video');
    const locations = [[400,300],[320,300]];
    window.appearanceBase = await new Promise(resolve => { const off=map.on('render',()=>{off();resolve(h.sample(locations));}); });
    const tiles=map.data.addSource({id:'tiles',type:'raster-xyz',tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:0});
    map.addLayer({id:'tiles',type:'raster',source:tiles});
    let raster;
    const off=map.on('render',()=>{raster=h.sample(locations);});
    await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});}); off();
    window.appearanceRaster=raster;
    const source=map.data.addSource({id:'points',type:'points'});
    source.add([{id:1,lng:0,lat:0,z:0,attributes:{score:{value:0,interpolation:{mode:'feedback',durationMs:1200}}}}]);
    map.addLayer({id:'bottom',type:'icons',source,style:{image:await window.harness.whiteIcon(),width:80,height:80,color:[0,0,1,1]}});
    map.addLayer({id:'top',type:'icons',source,style:{image:await window.harness.whiteIcon(),width:20,height:20,color:[1,0,0,1]}});
    const output=document.createElement('output'); output.id='score'; document.body.append(output);
    const observation=source.observePoint(1,['attributes']);
    observation.subscribe(()=>{output.textContent=String(observation.getSnapshot().attributes.score);});
    await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});});
  }`,
  });
  await call('browser_start_video', {
    filename: 'artifacts/step6-appearance-driver.webm',
    size: { width: 1200, height: 800 },
    fps: 25,
  });
  let text: string;
  try {
    text = await call('browser_evaluate', {
      function: `async () => {
      const h=window.harness,map=h.map,source=map.data.getSource('points');
      const bottom=map.getLayer('bottom'),top=map.getLayer('top'),tiles=map.getLayer('tiles');
      const settings={mode:'feedback',durationMs:1200},start=h.startVideoMotion(),frames=[];
      tiles.setState({opacity:{value:0,interpolation:settings}},start);
      bottom.setState({opacity:{value:0.8,interpolation:settings}},start);
      bottom.setStyle({width:{value:60,interpolation:settings},color:{value:[0,1,1,1],interpolation:settings}},start);
      top.setState({opacity:{value:0.5,interpolation:settings}},start);
      top.setStyle({width:{value:40,interpolation:{mode:'feedback',durationMs:600}},color:{value:[0,1,0,0.5],interpolation:settings}},start);
      source.update({id:1,attributes:{score:100}},start);
      let retargeted=false;
      const off=map.on('render',()=>{
        const point=source.getPointState(1),a=bottom.getState(),b=top.getState(),opacity=tiles.getState().opacity;
        const blend=(under,color,alpha)=>under.map((value,i)=>i<3?value*(1-alpha)+255*color[i]*alpha:255);
        const backgrounds=window.appearanceBase.map((pixel,j)=>pixel.map((value,i)=>value*(1-opacity)+window.appearanceRaster[j][i]*opacity));
        let expected=blend(backgrounds[0],a.style.color,a.opacity*a.style.color[3]);
        if(b.style.width>2) expected=blend(expected,b.style.color,b.opacity*b.style.color[3]);
        const pixel=h.sample([[400,300],[320,300]]);
        const row=h.sample(Array.from({length:140},(_,i)=>[330+i,300]));
        const blue=row.map((p,i)=>p[2]>180?i:-1).filter(i=>i>=0);
        frames.push({time:point.timestampMs-start,bottom:a,top:b,opacity,score:point.attributes.score,observed:Number(document.querySelector('#score').textContent),pixel,expected,rasterExpected:backgrounds[1],width:Math.max(...blue)-Math.min(...blue)+1});
        if(!retargeted && point.timestampMs>=start+300){retargeted=true;top.setStyle({width:0},point.timestampMs);}
      });
      await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});}); off();
      return {frames,retargeted,final:source.getPointState(1),top:top.getState(),tiles:tiles.getState()};
    }`,
    });
  } finally {
    await call('browser_stop_video', {});
  }
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(result.retargeted).toBe(true);
  expect(result.frames.length).toBeGreaterThan(3);
  expect(result.final.attributes.score).toBe(100);
  expect(result.top.style.width).toBe(0);
  expect(result.tiles.opacity).toBe(0);
  for (const frame of result.frames) {
    expect(frame.observed).toBe(frame.score);
    if (frame.top.style.width === 0 || frame.top.style.width > 4) {
      for (let channel = 0; channel < 3; channel++)
        expect(
          Math.abs(frame.pixel[0][channel] - frame.expected[channel]),
          JSON.stringify(frame)
        ).toBeLessThan(4);
    }
    for (let channel = 0; channel < 3; channel++)
      expect(
        Math.abs(frame.pixel[1][channel] - frame.rasterExpected[channel])
      ).toBeLessThan(4);
    expect(Math.abs(frame.width - frame.bottom.style.width)).toBeLessThan(3);
  }
  const video: { center: number[]; width: number }[] = [];
  await decodeVideoFrames(
    'artifacts/step6-appearance-driver.webm',
    'crop=800:600:0:0,scale=400:300',
    400 * 300 * 3,
    (rgb) => {
      const blue: number[] = [];
      for (let x = 170; x < 230; x++)
        if (rgb[(150 * 400 + x) * 3 + 2] > 180) blue.push(x);
      if (blue.length)
        video.push({
          center: [
            ...rgb.subarray((150 * 400 + 200) * 3, (150 * 400 + 200) * 3 + 3),
          ],
          width: Math.max(...blue) - Math.min(...blue) + 1,
        });
    }
  );
  await writeFile(
    'artifacts/step6-appearance-driver.json',
    JSON.stringify({ ...result, video }, null, 2)
  );
  expect(
    video.some((frame) => frame.center[0] > 160 && frame.center[1] < 100)
  ).toBe(true);
  expect(
    video.some((frame) => frame.center[1] > 160 && frame.center[2] > 180)
  ).toBe(true);
  expect(Math.max(...video.map((frame) => frame.width))).toBeGreaterThan(36);
  expect(Math.min(...video.map((frame) => frame.width))).toBeLessThan(33);
}, 300_000);

it('renders independently timed longitude and height with a continuous height-only retarget', async () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  await call('browser_navigate', { url: origin + '/tests/browser.html' });
  await call('browser_evaluate', {
    function: `async () => {
    const h = window.harness;
    const map = await h.mount({ view: { pitch: 0,  lng: 0, lat: 0, z: 12000000, bearing: 0 } }, 'video');
    const source = map.data.addSource({ id: 'motion', type: 'points' });
    source.add([{ id: 1, lng: -20, lat: 0, z: 0 }]);
    map.addLayer({ id: 'motion', type:'icons', source, style:{image:await window.harness.whiteIcon(),width:20,height:20,  color: [1, 0, 1, 1] } });
    await new Promise(resolve => { const off = map.on('idle', () => { off(); resolve(); }); });
  }`,
  });
  await call('browser_start_video', {
    filename: 'artifacts/step6-coordinate-driver.webm',
    size: { width: 1200, height: 800 },
    fps: 25,
  });
  let text: string;
  try {
    text = await call('browser_evaluate', {
      function: `async () => {
      const h = window.harness, map = h.map, source = map.data.getSource('motion');
      const frames = []; let retargeted = false;
      const start = h.startVideoMotion();
      source.update({ id: 1,
        lng: { value: 20, interpolation: { mode: 'feedback', durationMs: 1200 } },
        z: { value: 400000, interpolation: { mode: 'feedback', durationMs: 600, easing: { type: 'quadratic', mode: 'in' } } }
      }, start);
      const off = map.on('render', () => {
        const state = source.getPointState(1), p = state.current;
        const angle = p.lng * Math.PI / 180, radius = 6378137 + p.z;
        const x = 400 + 300 / Math.tan(Math.PI / 8) * radius * Math.sin(angle) / (18378137 - radius * Math.cos(angle));
        frames.push({ time: state.timestampMs - start, lng: p.lng, z: p.z, x, pixel: h.sample([[x, 300]])[0] });
        if (!retargeted && state.timestampMs >= start + 250) {
          retargeted = true;
          source.update({ id: 1, z: { value: 800000 } }, state.timestampMs);
          const next = source.getPointState(1);
          if (next.interpolation.lng.interpolation.startTimeMs !== start) throw new Error('Height update restarted longitude');
          if (next.interpolation.z.interpolation.from !== p.z) throw new Error('Height jumped on retarget');
        }
      });
      await new Promise(resolve => { const stop = map.on('idle', () => { stop(); resolve(); }); });
      off();
      return { frames, retargeted, final: source.getPointState(1) };
    }`,
    });
  } finally {
    await call('browser_stop_video', {});
  }
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(result.retargeted).toBe(true);
  expect(result.frames.length).toBeGreaterThan(3);
  expect(result.final.current).toEqual({ lng: 20, lat: 0, z: 800000 });
  expect(
    result.frames.every(
      (frame: { pixel: number[] }) =>
        frame.pixel[0] > 240 && frame.pixel[1] < 15 && frame.pixel[2] > 240
    )
  ).toBe(true);
  expect(
    result.frames.every(
      (frame: { x: number; time: number }, i: number) =>
        !i ||
        (frame.x >= result.frames[i - 1].x &&
          frame.time >= result.frames[i - 1].time)
    )
  ).toBe(true);
  const centers: number[] = [];
  await decodeVideoFrames(
    'artifacts/step6-coordinate-driver.webm',
    'crop=800:600:0:0,scale=400:300',
    400 * 300 * 3,
    (rgb) => {
      let sum = 0,
        count = 0;
      for (let y = 140; y < 160; y++)
        for (let x = 100; x < 300; x++) {
          const p = (y * 400 + x) * 3;
          if (rgb[p] > 170 && rgb[p + 1] < 80 && rgb[p + 2] > 170) {
            sum += x;
            count++;
          }
        }
      if (count >= 5) centers.push(sum / count);
    }
  );
  await writeFile(
    'artifacts/step6-coordinate-driver.json',
    JSON.stringify({ ...result, videoCenters: centers }, null, 2)
  );
  expect(centers.length).toBeGreaterThan(3);
  expect(centers.at(-1)! - centers[0]).toBeGreaterThan(70);
  // Check the recorded movement as well as every submitted frame above. Video
  // sampling is independent of the renderer's notification cadence.
  expect(centers.some((x) => x > 170 && x < 210)).toBe(true);
  expect(centers.some((x) => x > 210 && x < 250)).toBe(true);
  expect(centers.every((x) => x >= 130 && x <= 280)).toBe(true);
});

it('honors camera and stack changes made by synchronous source observers during tile selection', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const map=await window.harness.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    await new Promise(requestAnimationFrame);
    const definition={type:'raster-xyz',tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:0};
    const first=map.data.addSource({...definition,id:'first'});
    map.addLayer({id:'first',type:'raster',source:first});
    let second;
    first.observeState().subscribe(()=>{
      if(!first.getState().loading || second) return;
      second=map.data.addSource({...definition,id:'second'});
      map.addLayer({id:'second',type:'raster',source:second});
      map.setView({...map.getView(),lng:70});
    });
    const result=await new Promise((resolve,reject)=>{
      window.addEventListener('error',event=>reject(event.error),{once:true});
      const off=map.on('idle',()=>{off();resolve({first:first.getState().dataCount,second:second?.getState().dataCount,view:map.getView()});});
    });
    map.release(); map.data.release();return result;
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const text = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  expect(
    JSON.parse(text.split('### Result\n')[1].split('\n###')[0])
  ).toMatchObject({ first: 1, second: 1, view: { lng: 70 } });
});

it('renders spherical dateline, polar, antipodal and elevated prediction paths through the driver', async () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 240_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  await call('browser_navigate', { url: origin + '/tests/browser.html' });
  await call('browser_start_video', {
    filename: 'artifacts/step6-spherical-driver.webm',
    size: { width: 1200, height: 800 },
    fps: 25,
  });
  let text: string;
  try {
    text = await call('browser_evaluate', {
      function: `async () => {
      const scenarios = [
        { view: [180, 0], from: [179, 0], to: [-179, 0], mode: 'feedback', z: 0 },
        { view: [90, 85], from: [0, 89], to: [180, 89], mode: 'feedback', z: 0 },
        { view: [90, 0], from: [0, 0], to: [180, 0], mode: 'feedback', z: 0 },
        { view: [100, 0], from: [0, 0], to: [100, 0], mode: 'feedforward', z: 500000 },
      ];
      const marker = document.createElement('div');
      marker.style.cssText = 'position:fixed;left:1000px;top:0;width:40px;height:40px';
      document.body.append(marker);
      const results = [];
      for (const [index, scene] of scenarios.entries()) {
        marker.style.background = 'rgb(' + (32 * (index + 1)) + ',255,0)';
        const h = window.harness, map = await h.mount({ view: { pitch: 0,  lng: scene.view[0], lat: scene.view[1], z: 12000000, bearing: 0 } }, 'video');
        const source = map.data.addSource({ id: 'motion', type: 'points' });
        source.add([{ id: 1, lng: scene.from[0], lat: scene.from[1], z: 0 }]);
        map.addLayer({ id: 'motion', type:'icons', source, style:{image:await window.harness.whiteIcon(),width:20,height:20,  color: [1, 0, 1, 1] } });
        await new Promise(resolve => { const off = map.on('idle', () => { off(); resolve(); }); });
        const frames = [];
        const off = map.on('render', () => {
          const state = source.getPointState(1), p = state.current;
          const r = 6378137 + p.z, l = p.lng * Math.PI / 180, a = p.lat * Math.PI / 180;
          const vl = scene.view[0] * Math.PI / 180, va = scene.view[1] * Math.PI / 180;
          const n = [Math.cos(va) * Math.cos(vl), Math.cos(va) * Math.sin(vl), Math.sin(va)];
          const delta = [r * Math.cos(a) * Math.cos(l), r * Math.cos(a) * Math.sin(l), r * Math.sin(a)].map((v, i) => v - 18378137 * n[i]);
          const dot = (v, w) => v.reduce((sum, x, i) => sum + x * w[i], 0);
          const scale = 300 / Math.tan(Math.PI / 8) / -dot(delta, n);
          const x = 400 + scale * dot(delta, [-Math.sin(vl), Math.cos(vl), 0]);
          const y = 300 - scale * dot(delta, [-Math.sin(va) * Math.cos(vl), -Math.sin(va) * Math.sin(vl), Math.cos(va)]);
          const pixel = x >= 0 && x < 800 && y >= 0 && y < 600 ? h.sample([[x, y]])[0] : [0, 0, 0];
          frames.push({ ...p, time: state.timestampMs, visible: pixel[0] > 240 && pixel[1] < 15 && pixel[2] > 240 });
        });
        source.update({ id: 1, horizontal: { path: 'great-circle', value: { lng: scene.to[0], lat: scene.to[1] }, interpolation: { mode: scene.mode, durationMs: 1200 } }, z: { value: scene.z, interpolation: { mode: 'feedback', durationMs: 600 } } }, h.startVideoMotion());
        await new Promise(resolve => { const done = map.on('idle', () => { done(); resolve(); }); });
        off();
        results.push({ frames, final: source.getPointState(1) });
      }
      return results;
    }`,
    });
  } finally {
    await call('browser_stop_video', {});
  }
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(
    result.map((scene: { final: { current: { lng: number } } }) =>
      Math.round(scene.final.current.lng)
    )
  ).toEqual([181, 180, 180, 200]);
  for (const scene of result) {
    expect(
      scene.frames.filter((frame: { visible: boolean }) => frame.visible).length
    ).toBeGreaterThan(3);
    expect(scene.final.interpolation.horizontal.interpolation).toBeUndefined();
  }
  const visible = [0, 0, 0, 0];
  await decodeVideoFrames(
    'artifacts/step6-spherical-driver.webm',
    'scale=600:400',
    600 * 400 * 3,
    (rgb) => {
      const tag = (10 * 600 + 510) * 3;
      const scene = Math.round(rgb[tag] / 32) - 1;
      if (scene < 0 || scene > 3 || rgb[tag + 1] < 220 || rgb[tag + 2] > 30)
        return;
      let pixels = 0;
      for (let y = 0; y < 300; y++)
        for (let x = 0; x < 400; x++) {
          const pixel = (y * 600 + x) * 3;
          if (rgb[pixel] > 170 && rgb[pixel + 1] < 80 && rgb[pixel + 2] > 170)
            pixels++;
        }
      if (pixels > 5) visible[scene]++;
    }
  );
  expect(visible.every((count) => count > 3)).toBe(true);
  await writeFile(
    'artifacts/step6-spherical-driver.json',
    JSON.stringify({ scenes: result, videoVisibleFrames: visible }, null, 2)
  );
}, 300_000);

it('composites mixed layers by stack order with opacity, visibility and restored settings', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    const points=map.data.addSource({id:'points',type:'points'});
    points.add([{id:'surface',lng:0,lat:0,z:0}]);
    const high=map.data.addSource({id:'high',type:'points'}); high.add([{id:'high',lng:0,lat:0,z:2000000}]);
    map.addLayer({id:'high',type:'icons',source:high,style:{image:await window.harness.whiteIcon(),width:24,height:24,color:[1,0,0,1]}});
    const upper=map.addLayer({id:'surface',type:'icons',source:points,style:{image:await window.harness.whiteIcon(),width:16,height:16,color:[0,0,1,1]}});
    const sample=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300]])[0]);});action();});
    const ordered=await sample(()=>map.setView(map.getView()));
    const image=document.createElement('canvas');image.width=image.height=256;
    const ctx=image.getContext('2d');ctx.fillStyle='#00ff00';ctx.fillRect(0,0,256,256);
    const url=URL.createObjectURL(await new Promise(resolve=>image.toBlob(resolve)));
    const raster=map.data.addSource({id:'tiles',type:'raster-xyz',tilingScheme:'web-mercator',urlTemplate:url+'#{z}/{x}/{y}',tileSize:256,minZoom:0,maxZoom:0});
    const tile=map.addLayer({id:'overlay',type:'raster',source:raster,opacity:0.5});
    const blended=await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve(h.sample([[400,300]])[0]);});});
    const hidden=await sample(()=>tile.setState({visible:false}));
    const transparent=await sample(()=>{tile.setState({visible:true,opacity:0});});
    const style=await sample(()=>upper.setStyle({color:[1,1,0,1]}));
    const reordered=await sample(()=>{tile.setState({opacity:1});map.moveLayer('surface');});
    const extension=h.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
    upper.setState({opacity:0.5});
    await new Promise(requestAnimationFrame);
    await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
    const restored=await sample(()=>map.setView(map.getView()));
    const state=upper.getState();const error=h.canvas.getContext('webgl2').getError();map.release(); map.data.release();URL.revokeObjectURL(url);
    return {ordered,blended,hidden,transparent,style,reordered,restored,state,error};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const text = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(data.ordered).toEqual([0, 0, 255, 255]);
  expect(data.blended[0]).toBe(0);
  expect(Math.abs(data.blended[1] - 127.5)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(data.blended[2] - 127.5)).toBeLessThanOrEqual(0.5);
  expect(data.blended[3]).toBe(255);
  expect(data.hidden).toEqual([0, 0, 255, 255]);
  expect(data.transparent).toEqual(data.hidden);
  expect(data.style).toEqual([255, 255, 0, 255]);
  expect(data.reordered).toEqual([255, 255, 0, 255]);
  expect(data.restored).toEqual([128, 255, 0, 255]);
  expect(data.state).toMatchObject({
    opacity: 0.5,
    visible: true,
    style: { color: [1, 1, 0, 1] },
  });
  expect(data.error).toBe(0);
});

it('separates shared point sources from layer lifetime and rejects stale inputs', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h = window.harness;
    const map = await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    const source = map.data.addSource({id:'data',type:'points'});
    let commands, cleanups=0;
    source.connect(input => { commands=input; return () => { cleanups++; }; });
    source.add([{id:'one',lng:0,lat:0,z:0}]);
    const lower = map.addLayer({id:'lower',type:'icons',source,style:{image:await window.harness.whiteIcon(),width:16,height:16,color:[1,0,0,1]}});
    const upper = map.addLayer({id:'upper',type:'icons',source,style:{image:await window.harness.whiteIcon(),width:8,height:8,color:[0,0,1,1]}});
    const sample = action => new Promise(resolve => { const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[406,300]]));}); action(); });
    const initial = await sample(()=>map.setView(map.getView()));
    let referenced=false;
    try { map.data.removeSource('data'); } catch(error) { referenced=error instanceof RangeError; }
    const remaining = await sample(()=>upper.release());
    commands.updateMany([{id:'one',lng:1}]);
    const value=source.getPoint('one');
    lower.release();
    const retained=map.data.getSource('data')===source && source.getPointCount()===1;
    map.data.removeSource('data');
    const replacement=map.data.addSource({id:'data',type:'points'});
    replacement.add([{id:'one',lng:50,lat:0,z:0}]);
    const late=commands.updateMany([{id:'one',lng:99}]);
    source.release();
    const intact=map.data.getSource('data')===replacement && replacement.getPoint('one').lng===50;
    map.release(); map.data.release();
    return {initial,remaining,referenced,retained,value,late,intact,cleanups};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.initial).toEqual([
    [0, 0, 255, 255],
    [255, 0, 0, 255],
  ]);
  expect(data.remaining).toEqual([
    [255, 0, 0, 255],
    [255, 0, 0, 255],
  ]);
  expect(data.referenced).toBe(true);
  expect(data.retained).toBe(true);
  expect(data.value.lng).toBe(1);
  expect(data.late).toBe(false);
  expect(data.intact).toBe(true);
  expect(data.cleanups).toBe(1);
});

it('zooms to an anchored altitude atomically, clamps limits and rejects invalid inputs', async () => {
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness;
    const initial={ pitch: 0, lng:899.9,lat:35.7,z:12000000,bearing:37};
    const map=await h.mount({view:initial,limits:{minAltitude:200,maxAltitude:20000000}});
    const point={x:420,y:310}, anchor=map.unproject(point);
    const events=[];
    map.on('viewchange',view=>events.push({view,current:map.getView(),projected:map.project(anchor)}));
    const views=[], projections=[];
    for(const altitude of [1000000,-1,1e10]) {
      map.zoomTo(altitude,point);
      views.push(map.getView());projections.push(map.project(anchor));
    }
    const before=map.getView(), count=events.length;
    map.zoomTo(1e10,point);
    const unchanged=JSON.stringify(before)===JSON.stringify(map.getView())&&events.length===count;
    const invalid=[];
    for(const [altitude,at] of [[NaN,point],[Infinity,point],[100,{x:NaN,y:310}],[20000000,{x:420,y:Infinity}]]) {
      try {map.zoomTo(altitude,at);invalid.push(false);} catch(error) {invalid.push(error instanceof RangeError);}
    }
    const intact=JSON.stringify(before)===JSON.stringify(map.getView())&&events.length===count;
    map.zoomTo(10000000);
    const centered=map.getView();
    map.zoomTo(5000000,{x:-1,y:300});
    const outside=map.getView();
    map.release(); map.data.release();
    let disposed=false;try {map.zoomTo(1000,point);} catch {disposed=true;}
    return {views,projections,events,unchanged,invalid,intact,before,centered,outside,disposed};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (item) => item.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.views.map((view: { z: number }) => view.z)).toEqual([
    1_000_000, 200, 20_000_000,
  ]);
  for (let i = 0; i < 3; i++) {
    expect(data.views[i].bearing).toBe(37);
    expect(data.projections[i].x).toBeCloseTo(420, 5);
    expect(data.projections[i].y).toBeCloseTo(310, 5);
    expect(data.events[i].view).toEqual(data.views[i]);
    expect(data.events[i].current).toEqual(data.views[i]);
    expect(data.events[i].projected).toEqual(data.projections[i]);
  }
  expect(data.events).toHaveLength(5);
  expect(data.unchanged).toBe(true);
  expect(data.invalid).toEqual([true, true, true, true]);
  expect(data.intact).toBe(true);
  expect(data.centered).toEqual({ ...data.before, z: 10_000_000 });
  expect(data.outside).toEqual({ ...data.before, z: 5_000_000 });
  expect(data.disposed).toBe(true);
});

beforeAll(async () => {
  await mkdir('artifacts', { recursive: true });
  vite = await createServer({
    configFile: false,
    root: process.cwd(),
    publicDir: resolve('tests/fixtures/public'),
    ...fixtureDependencies('tests/browser.html'),
    server: { hmr: false, host: '127.0.0.1', port: 0, watch: null },
    plugins: [
      {
        name: 'controlled-tiles',
        configureServer: (dev) => {
          dev.middlewares.use(async (request, response, next) => {
            const tile = /^\/controlled\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(
              request.url ?? ''
            );
            if (!tile) {
              next();
              return;
            }
            const send = async (): Promise<void> => {
              if (response.destroyed) return;
              if (tileMode === 'failure' && tile[1] !== '0') {
                response.writeHead(503);
                response.end();
                return;
              }
              response.setHeader('Content-Type', 'image/png');
              response.end(
                await readFile(
                  `tests/fixtures/public/tiles/${tile[1]}/${tile[2]}/${tile[3]}.png`
                )
              );
            };
            if (tile[1] !== '0' && tileMode === 'hold')
              heldResponses.push(send);
            else await send();
          });
        },
      },
    ],
  });
  await vite.listen();
  origin = vite.resolvedUrls!.local[0].replace(/\/$/, '');
  server = await createConnection({
    // Software-rendered app captures and navigation can exceed MCP's five-second default.
    timeouts: { action: 30_000 },
    capabilities: ['core', 'vision', 'devtools'],
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
      contextOptions: { viewport: { width: 1200, height: 800 } },
    },
    outputDir: resolve('artifacts'),
  });
  client = new Client({ name: 'globe-map-tests', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
});

afterAll(async () => {
  if (client) {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
  }
  await server?.close();
  await vite?.close();
});

it('replays each benchmark camera pose without adding time-based motion', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        const { createBenchmark } = await import('/src/benchmark.ts');
        const completed = Promise.withResolvers();
        const session = await createBenchmark(harness.canvas, {
          wasm: 'scalar', pointCount: 0, updatedPointCount: 0, seed: 1,
          warmupFrames: 1, frames: 4, cameraMotion: true, reference: 'test',
          source: {
            tilingScheme: 'web-mercator', urlTemplate: '/tiles/{z}/{x}/{y}.png',
            tileSize: 256, minZoom: 0, maxZoom: 0,
          },
          onState: state => {
            if (state === 'completed' || state === 'aborted') completed.resolve();
          },
        });
        try {
          session.start();
          await completed.promise;
          const report = session.getResult();
          return {valid: report.valid, evaluations: report.frames.map(f => f.interpolationEvaluations)};
        } finally { session.release(); }
      }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const response = (result.content as { text: string }[])[0].text;
  const report = JSON.parse(
    response.split('### Result\n')[1].split('\n###')[0]
  );
  expect(report).toEqual({
    valid: true,
    evaluations: [0, 0, 0, 0],
  });
});

it('observes real point transfers using a synthetic clock', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const { createTestGlobe } = await import('/tests/globe-fixture.ts');
    const { createMeter } = await import('/src/measurement.ts');
    const meter = createMeter(() => 0);
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:400px;height:300px';
    document.body.append(canvas);
    let last;
    const { map } = await createTestGlobe(canvas, { wasm: 'scalar', view: { pitch: 0,  lng: 0, lat: 0, z: 1000, bearing: 0 } }, {
      meter, beforeFrame: () => {}, afterFrame: sample => { last = sample; }
    });
    const next = () => new Promise(resolve => { const off = map.on('render', () => { off(); resolve(); }); });
    const initial = next();
    await initial;
    const points=map.data.addSource({id:'test',type:'points'});
    const pixels = new ImageData(1, 1); pixels.data.fill(255);
    const image = await map.data.addIcon({id:'white',image:pixels});
    map.addLayer({id:'test',type:'icons',source:points,style:{image,width:8,height:8}});
    points.add([{ id: 1, lng: 0, lat: 0, z: 10 }]);
    meter.enabled = true;
    await next();
    if (last.cpuMs !== 0 || last.pointCount !== 1 || last.fullUploads < 1 || last.cornerBytes < 64)
      throw new Error('Initial transfer was not observed: ' + JSON.stringify(last));
    points.update({ id: 1, lng: 0, lat: 0, z: 11 });
    await next();
    if (last.fullUploads !== 0 || last.partialUploads !== 1 || last.cornerBytes !== 64 || last.paintBytes !== 0 || last.orderBytes !== 0)
      throw new Error('Partial transfer was not observed: ' + JSON.stringify(last));
    meter.enabled = false;
    map.release(); map.data.release(); canvas.remove();
    return true;
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
});

it('keeps ancestor imagery visible while detailed requests are delayed or fail', async () => {
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const loading = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h = window.harness;
    const map = await h.mount({view:{ pitch: 0, lng:45,lat:20,z:12000000,bearing:0}});
    map.addLayer({id:'base',type:'raster',source:map.data.addSource({id:'base',type:'raster-xyz',...{tilingScheme:'web-mercator',urlTemplate:'${origin}/controlled/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2}})});
    const errors = [];
    map.on('error', error => errors.push(error.message));
    const frames = [];
    let ready = false;
    const off = map.on('render', () => { const p = h.sample([[400,300]])[0]; if (p[1] > 100) ready = true; if (ready) frames.push(p); });
    await new Promise(resolve => { const done = map.on('render', () => { if (ready) {done();resolve();} }); });
    for (const [lng,lat,z] of [[179.99,20,12000000],[180.01,20,6000000],[210,30,10000],[45,20,12000000]]) {
      await new Promise(resolve => { const done=map.on('render',()=>{done();resolve();}); map.setView({ pitch: 0, lng,lat,z,bearing:0}); });
    }
    window.delayedResult = new Promise(resolve => { const done=map.on('idle',()=>{done();off();resolve({frames,errors});}); });
    return {frames};
  }`,
    },
  });
  expect(loading.isError, JSON.stringify(loading)).not.toBe(true);
  expect(heldResponses.length, JSON.stringify(loading)).toBeGreaterThan(0);
  tileMode = 'failure';
  for (const send of heldResponses.splice(0)) await send();
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
        try {
          return await window.delayedResult;
        } finally {
          window.harness.map.release();
        }
      }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.errors.length).toBeGreaterThan(0);
  expect(data.frames.length).toBeGreaterThanOrEqual(5);
  for (const frame of data.frames) expect(frame[1]).toBeGreaterThan(100);
});

it('renders a sphere with space at the corners and supports the public camera API', async () => {
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const result = await client.callTool(
    {
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
      const h = window.harness;
      const map = await h.mount({view:{ pitch: 0, lng:139.7,lat:35.7,z:12000000,bearing:0}});
      const first = await new Promise(resolve => {
        const off = map.on('render', () => { off(); resolve(h.sample([[400,300],[0,0],[799,599]])); });
        map.resize();
      });
      const view = { pitch: 0, lng:859.7,lat:35.7,z:100,bearing:90};
      const second = await new Promise(resolve => {
        const off = map.on('render', () => { off(); resolve(h.sample([[400,300]])); });
        map.setView(view);
      });
      const center = map.project(view);
      const position = map.getView();
      position.lng = 0;
      return {first,second,center,view:map.getView(),quality:map.getQuality()};
  }`,
      },
    },
    undefined,
    { timeout: 180_000 }
  );
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.first[0][1]).toBeGreaterThan(20);
  expect(data.first[1]).toEqual([6, 12, 18, 255]);
  expect(data.first[2]).toEqual([6, 12, 18, 255]);
  expect(data.second[0][1]).toBeGreaterThan(20);
  expect(data.center.x).toBeCloseTo(400, 5);
  expect(data.center.y).toBeCloseTo(300, 5);
  expect(data.view.lng).toBe(859.7);
  expect(data.quality).toEqual({
    renderScale: 1,
    maxPixelRatio: null,
    textureFiltering: 'trilinear',
    shadowQuality: 'standard',
    anisotropy: 16,
    geometryErrorPixels: 0.075,
    tileResolutionScale: 1,
  });
  await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const map = window.harness.map;
    await new Promise(resolve => {
      const off = map.on('idle', () => { off(); resolve(); });
      map.setView({ pitch: 0, lng:139.7,lat:35.7,z:12000000,bearing:0});
    });
  }`,
    },
  });
  const screenshot = await client.callTool({
    name: 'browser_take_screenshot',
    arguments: { filename: 'artifacts/stage1-globe.png' },
  });
  expect(screenshot.isError, JSON.stringify(screenshot)).not.toBe(true);
}, 240_000);

it('places local XYZ imagery correctly across hemispheres, seams and the poles', async () => {
  const page = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(page.isError, JSON.stringify(page)).not.toBe(true);
  const result = await client.callTool(
    {
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
    const h = window.harness;
    const errors = [];
    const map = await h.mount({view:{ pitch: 0, lng:45,lat:20,z:12000000,bearing:0}});
    map.addLayer({id:'base',type:'raster',source:map.data.addSource({id:'base',type:'raster-xyz',...{tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:2,maxZoom:2}})});
    map.on('error', error => errors.push(error.message));
    await new Promise(resolve => { const off = map.on('idle', () => { off(); resolve(); }); });
    const samples = [];
    const views = [];
    for (const [lng,lat] of [[45,20],[-45,20],[-45,-20],[45,-20],[179.9,20],[180.1,20],[0,89.9],[0,-89.9]]) {
      samples.push(await new Promise((resolve,reject) => {
        // Each view may request different tiles as geometry accuracy changes.
        const off = map.on('idle', () => {
          off();
          views.push(map.getView());
          // The latitude limit places the polar cap away from the view center.
          const point = map.project({lng,lat});
          if (!point) { reject(new Error('The requested surface location is hidden')); return; }
          resolve(h.sample([[point.x,point.y]])[0]);
        });
        map.setView({ pitch: 0, lng,lat,z:12000000,bearing:0});
      }));
    }
    map.setView({ pitch: 0, lng:139.7,lat:35.7,z:12000000,bearing:0});
    return {samples,views,errors};
  }`,
      },
    },
    undefined,
    { timeout: 180_000 }
  );
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.errors).toEqual([]);
  expect(data.views[6].lat).toBeCloseTo(85.0511287798066, 12);
  expect(data.views[7].lat).toBeCloseTo(-85.0511287798066, 12);
  expect(data.samples.slice(6)).toEqual([
    [209, 224, 219, 255],
    [209, 224, 219, 255],
  ]);
  expect(data.samples.slice(0, 4)).toEqual([
    [112, 184, 120, 255],
    [219, 105, 79, 255],
    [90, 140, 210, 255],
    [229, 193, 92, 255],
  ]);
  for (const pixel of data.samples.slice(4))
    expect(pixel[1]).toBeGreaterThan(70);
  const screenshot = await client.callTool({
    name: 'browser_take_screenshot',
    arguments: { filename: 'artifacts/stage2-tiles.png' },
  });
  expect(screenshot.isError, JSON.stringify(screenshot)).not.toBe(true);
}, 240_000);

it('handles real pointer input and wheel zoom through the public controller', async () => {
  const mounted = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h = window.harness;
    const map = await h.mount({view:{ pitch: 0, lng:179,lat:0,z:12000000,bearing:0}});
    h.connect();
    await new Promise(resolve => { const off=map.on('idle',()=>{off();resolve();}); });
  }`,
    },
  });
  expect(mounted.isError, JSON.stringify(mounted)).not.toBe(true);
  const drag = await client.callTool({
    name: 'browser_mouse_drag_xy',
    arguments: { startX: 400, startY: 300, endX: 100, endY: 300 },
  });
  expect(drag.isError, JSON.stringify(drag)).not.toBe(true);
  const wheel = await client.callTool({
    name: 'browser_mouse_wheel',
    arguments: { deltaX: 0, deltaY: -500 },
  });
  expect(wheel.isError, JSON.stringify(wheel)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: { function: '() => window.harness.map.getView()' },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.lng).toBeGreaterThan(180);
  expect(data.lat).toBeCloseTo(0);
  expect(data.z).toBeLessThan(12_000_000);
  expect(data.bearing).toBe(0);
});

it('pans from the center by default and validates explicit screen origins before changing the view', async () => {
  const page = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(page.isError, JSON.stringify(page)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const map = await window.harness.mount({view:{ pitch: 0, lng:899.9,lat:80,z:12000000,bearing:37}});
    const anchor = map.getView();
    map.panBy(5,-5);
    const point = map.project(anchor);
    if (!point || Math.hypot(point.x-405,point.y-295)>0.00001) throw new Error('Default pan did not move the center surface point');
    const before = JSON.stringify(map.getView());
    for (const origin of [{x:NaN,y:300},{x:400,y:Infinity}]) {
      let rejected = false;
      try {map.panBy(1,1,origin);} catch (error) {rejected = error instanceof RangeError;}
      if (!rejected || JSON.stringify(map.getView())!==before) throw new Error('Invalid pan origin changed the view');
    }
    map.panBy(0,0,{x:435,y:325});
    if (JSON.stringify(map.getView())!==before) throw new Error('A stationary pointer changed the view');
    map.setView({...map.getView(),lat:-90});
    if (Math.abs(map.getView().lat+85.0511287798066)>1e-12) throw new Error('setView exceeded the raster extent');
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
});

it('resizes, restores a lost WebGL context, and disposes and recreates a map', async () => {
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h = window.harness;
    const map = await h.mount({view:{ pitch: 0, lng:859.7,lat:35.7,z:12000000,bearing:90}});
    map.addLayer({id:'base',type:'raster',source:map.data.addSource({id:'base',type:'raster-xyz',...{tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2}})});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    h.canvas.style.width='900px';h.canvas.style.height='500px';
    await new Promise(resolve=>{const off=map.on('render',()=>{if(h.canvas.width===900&&h.canvas.height===500){off();resolve();}});});
    Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:2});
    await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve();});window.dispatchEvent(new Event('resize'));});
    const size=[h.canvas.width,h.canvas.height];
    const center=map.project(map.getView());
    const gl=h.canvas.getContext('webgl2');
    const extension=gl.getExtension('WEBGL_lose_context');
    await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
    const lost=gl.isContextLost();
    map.setView({...map.getView(),lng:860});
    // Let the native loss event finish its default-prevention processing.
    await new Promise(resolve=>requestAnimationFrame(resolve));
    await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
    const restored=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[450,250]])[0]);});});
    const restoredView=map.getView();
    const closeUp=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[450,250],[440,240],[460,260]]));});map.setView({...restoredView,z:100});});
    let events=0;map.on('render',()=>{events++;});
    map.setView({...map.getView(),lng:861});map.release(); map.data.release();map.release(); map.data.release();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    let rejects=false;try{map.setView(restoredView);}catch{rejects=true;}
    Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:1});
    h.canvas.style.width='800px';h.canvas.style.height='600px';
    const again=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    const recreated=await new Promise(resolve=>{const off=again.on('render',()=>{off();resolve(h.sample([[400,300]])[0]);});});
    const error=gl.getError();
    return {size,center,lost,restored,restoredView,closeUp,events,rejects,recreated,error};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.size).toEqual([1800, 1000]);
  expect(data.center.x).toBeCloseTo(450, 5);
  expect(data.center.y).toBeCloseTo(250, 5);
  expect(data.lost).toBe(true);
  expect(data.restored[1]).toBeGreaterThan(100);
  expect(data.restoredView.lng).toBe(860);
  expect(data.restoredView.bearing).toBe(90);
  for (const pixel of data.closeUp) expect(pixel[1]).toBeGreaterThan(100);
  expect(data.events).toBe(0);
  expect(data.rejects).toBe(true);
  expect(data.recreated[1]).toBeGreaterThan(20);
  expect(data.error).toBe(0);
});

it('records and checks video frames while crossing the dateline and switching rendering quality', async () => {
  await client.callTool({
    name: 'browser_resize',
    arguments: { width: 1200, height: 800 },
  });
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const started = await client.callTool({
    name: 'browser_start_video',
    arguments: {
      filename: 'artifacts/interaction.webm',
      size: { width: 1200, height: 800 },
      fps: 25,
    },
  });
  expect(started.isError, JSON.stringify(started)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness;
    const map=await h.mount({view:{ pitch: 0, lng:179.5,lat:20,z:12000000,bearing:0}});
    map.addLayer({id:'base',type:'raster',source:map.data.addSource({id:'base',type:'raster-xyz',...{tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2}})});
    if(typeof map.getQuality().geometryErrorPixels!=='number') throw new Error('Mesh quality is not implemented');
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    // The cyan marker identifies the measured interval in the actual browser
    // recording, independent of wall-clock scheduling or video frame rate.
    const marker=document.createElement('div');
    marker.style.cssText='position:fixed;left:1000px;top:0;width:40px;height:40px;background:rgb(0,255,255);z-index:9999';
    document.body.append(marker);
    let frames=0;
    let gaps=0;let maximumVertices=0;let maximumTiles=0;let limited=false;const widths=new Set();
    const off=map.on('render',()=>{
      frames++;const info=map.getRenderingInfo();maximumVertices=Math.max(maximumVertices,info.vertexCount);maximumTiles=Math.max(maximumTiles,info.tileCount);limited ||= info.geometryLimited;widths.add(info.width);
      const points=[];
      for(let y=160;y<=440;y+=20)for(let x=260;x<=540;x+=20)points.push([x,y]);
      for(const pixel of h.sample(points)) if(pixel[1]<95) gaps++;
    });
    for(let i=0;i<32;i++){
      await new Promise(resolve=>{const done=map.on('render',()=>{done();resolve();});map.setQuality({renderScale:[0.5,0.75,1][i%3],geometryErrorPixels:i===16 ? 1e-30 : [0.075,0.3,1.2][i%3],tileResolutionScale:[0.5,1,2][i%3],textureFiltering:i%2===0?'linear':'trilinear',anisotropy:i%2===0?1:4});map.setView({ pitch: 0, lng:179.5+i*0.05,lat:20,z:12000000*Math.pow(0.82,i),bearing:i%2===0?0:35});});
      await new Promise(resolve=>requestAnimationFrame(resolve));
    }
    off();
    return {frames,gaps,view:map.getView(),maximumVertices,maximumTiles,limited,widths:[...widths],error:h.canvas.getContext('webgl2').getError()};
  }`,
    },
  });
  if (result.isError)
    await client.callTool({ name: 'browser_stop_video', arguments: {} });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.frames).toBeGreaterThanOrEqual(32);
  expect(data.gaps).toBe(0);
  expect(data.maximumVertices).toBeGreaterThan(0);
  expect(data.maximumVertices).toBeLessThanOrEqual(600000);
  expect(data.maximumTiles).toBeLessThanOrEqual(256);
  expect(data.limited).toBe(true);
  expect(data.widths.sort((a: number, b: number) => a - b)).toEqual([
    400, 600, 800,
  ]);
  expect(data.error).toBe(0);
  expect(data.view.lng).toBeGreaterThan(180);
  const stopped = await client.callTool({
    name: 'browser_stop_video',
    arguments: {},
  });
  expect(stopped.isError, JSON.stringify(stopped)).not.toBe(true);
  const { stdout } = await promisify(execFile)(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      'artifacts/interaction.webm',
      '-vf',
      'split=2[a][b];[a]crop=2:2:400:300[c];[b]crop=2:2:1010:10[d];[c][d]hstack',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }
  );
  let checked = 0;
  let missing = 0;
  for (let i = 0; i < stdout.length; i += 24) {
    if (stdout[i + 6] < 30 && stdout[i + 7] > 180 && stdout[i + 8] > 180) {
      checked++;
      if (stdout[i + 1] < 90) missing++;
    }
  }
  await writeFile(
    'artifacts/video-check.json',
    JSON.stringify(
      {
        checked,
        missing,
        renderFrames: data.frames,
        sampledGaps: data.gaps,
        maximumVertices: data.maximumVertices,
        maximumTiles: data.maximumTiles,
        geometryLimited: data.limited,
        bufferWidths: data.widths,
      },
      null,
      2
    )
  );
  expect(checked).toBeGreaterThanOrEqual(8);
  expect(missing).toBe(0);
});

it('updates rendering quality without changing CSS coordinates and restores it after context loss', async () => {
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const {createGlobeData}=await import('/src/index.ts');
    const canvas=document.createElement('canvas');
    canvas.style.cssText='width:320px;height:200px';
    document.body.append(canvas);
    const originalDpr=Object.getOwnPropertyDescriptor(window,'devicePixelRatio');
    Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:2});
    const globeData = await createGlobeData();
    const map=await globeData.createGlobeMap(canvas,{view:{ pitch: 0, lng:859.7,lat:35.7,z:12000000,bearing:30},antialias:false,quality:{renderScale:0.5,maxPixelRatio:1.5}});
    const gl=canvas.getContext('webgl2');
    const snapshot=()=>({info:map.getRenderingInfo(),quality:map.getQuality(),center:map.project(map.getView()),picked:map.unproject({x:160,y:100})});
    try {
      const initialQuality=map.getQuality();
      initialQuality.renderScale=99;
      const initial=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(snapshot());});});
      let viewChanges=0;
      map.on('viewchange',()=>viewChanges++);
      const scaled=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(snapshot());});map.setQuality({renderScale:1});});
      const invalid=[];
      for(const patch of [{renderScale:0},{renderScale:-1},{renderScale:NaN},{renderScale:Infinity},{maxPixelRatio:0},{maxPixelRatio:Infinity},{renderScale:0.75,maxPixelRatio:-2},{geometryErrorPixels:0},{geometryErrorPixels:-1},{geometryErrorPixels:NaN},{geometryErrorPixels:Infinity},{geometryErrorPixels:undefined},{tileResolutionScale:0},{tileResolutionScale:-1},{tileResolutionScale:NaN},{tileResolutionScale:Infinity},{tileResolutionScale:undefined},{renderScale:0.75,geometryErrorPixels:-1},{shadowQuality:undefined},{renderScale:0.75,shadowQuality:"ultra"}]) {
        try {map.setQuality(patch);invalid.push(false);} catch(error) {invalid.push(error instanceof RangeError);}
      }
      const afterInvalid=map.getQuality();
      const dprChanged=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(snapshot());});Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:3});map.setQuality({maxPixelRatio:null});});
      const extension=gl.getExtension('WEBGL_lose_context');
      await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
      map.setQuality({renderScale:0.25,maxPixelRatio:2,geometryErrorPixels:0.075,tileResolutionScale:2});
      const lost=map.getRenderingInfo();
      await new Promise(resolve=>requestAnimationFrame(resolve));
      await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
      const restored=await new Promise(resolve=>{const off=map.on('render',()=>{off();const pixel=new Uint8Array(4);gl.readPixels(120,75,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);resolve({...snapshot(),pixel:[...pixel]});});});
      const view=map.getView();
      map.release(); map.data.release();
      let disposed=false;
      try {map.setQuality({renderScale:1});} catch {disposed=true;}
      return {initial,scaled,invalid,afterInvalid,dprChanged,lost,restored,viewChanges,view,disposed};
    } finally {
      map.release(); map.data.release();canvas.remove();
      if(originalDpr) Object.defineProperty(window,'devicePixelRatio',originalDpr);
      else delete window.devicePixelRatio;
    }
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (entry) => entry.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.initial.quality.renderScale).toBe(0.5);
  expect(data.initial.info).toMatchObject({
    width: 320,
    height: 200,
    antialias: false,
    contextLost: false,
  });
  expect(data.scaled.info).toMatchObject({ width: 480, height: 300 });
  expect(data.scaled.quality.maxPixelRatio).toBe(1.5);
  expect(data.invalid).toEqual(Array(20).fill(true));
  expect(data.afterInvalid).toEqual(data.scaled.quality);
  expect(data.dprChanged.info).toMatchObject({ width: 960, height: 600 });
  expect(data.lost.contextLost).toBe(true);
  expect(data.restored.info).toMatchObject({
    width: 240,
    height: 150,
    antialias: false,
    contextLost: false,
  });
  expect(data.restored.quality).toMatchObject({
    renderScale: 0.25,
    maxPixelRatio: 2,
    geometryErrorPixels: 0.075,
    tileResolutionScale: 2,
  });
  expect(data.restored.pixel[1]).toBeGreaterThan(20);
  for (const state of [
    data.initial,
    data.scaled,
    data.dprChanged,
    data.restored,
  ]) {
    expect(state.center.x).toBeCloseTo(160);
    expect(state.center.y).toBeCloseTo(100);
    expect(state.picked.lng).toBeCloseTo(859.7);
    expect(state.picked.lat).toBeCloseTo(35.7);
  }
  expect(data.viewChanges).toBe(0);
  expect(data.view).toEqual({
    pitch: 0,
    lng: 859.7,
    lat: 35.7,
    z: 12000000,
    bearing: 30,
  });
  expect(data.disposed).toBe(true);
});

it('filters local minified imagery, clamps anisotropy, and falls back when the extension is unavailable', async () => {
  const navigation = await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness;
    const pattern=document.createElement('canvas');pattern.width=1024;pattern.height=1024;
    const context=pattern.getContext('2d');const pixels=context.createImageData(1024,1024);
    for(let y=0;y<1024;y++) for(let x=0;x<1024;x++) {
      const i=(y*1024+x)*4;const value=(x+y)%2 ? 255 : 0;
      pixels.data.set([value,value,value,255],i);
    }
    context.putImageData(pixels,0,0);
    const url=URL.createObjectURL(await new Promise(resolve=>pattern.toBlob(resolve)));
    const options={view:{ pitch: 0, lng:17,lat:10,z:90000000,bearing:13},limits:{minAltitude:100,maxAltitude:100000000},quality:{textureFiltering:'linear',anisotropy:1}};
    const source={tilingScheme:'web-mercator',urlTemplate:url+'#{z}/{x}/{y}',tileSize:1024,minZoom:0,maxZoom:0};
    const points=[];for(let y=276;y<=324;y+=3)for(let x=376;x<=424;x+=3)points.push([x,y]);
    const measure=()=>{
      const values=h.sample(points).map(pixel=>pixel[0]);
      return {error:values.reduce((sum,value)=>sum+Math.abs(value-127.5),0)/values.length,info:h.map.getRenderingInfo(),quality:h.map.getQuality()};
    };
    const map=await h.mount(options);
    map.addLayer({id:"base",type:'raster',source:map.data.addSource({id:"base",type:'raster-xyz',...source})});
    if(map.getQuality().textureFiltering!=='linear') throw new Error('Texture quality is not implemented');
    const linear=await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve(measure());});});
    const trilinear=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(measure());});map.setQuality({textureFiltering:'trilinear'});});
    const gl=h.canvas.getContext('webgl2');
    const extension=gl.getExtension('EXT_texture_filter_anisotropic');
    const maximum=extension ? gl.getParameter(extension.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1;
    const anisotropic=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(measure());});map.setQuality({anisotropy:1000000});});
    const invalid=[];
    for(const patch of [{textureFiltering:'nearest'},{anisotropy:0},{anisotropy:NaN},{anisotropy:Infinity}]) {
      try {map.setQuality(patch);invalid.push(false);}catch(error){invalid.push(error instanceof RangeError);}
    }
    const loss=gl.getExtension('WEBGL_lose_context');
    await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});loss.loseContext();});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});loss.restoreContext();});
    const restored=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(measure());});});
    const linearAgain=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(measure());});map.setQuality({textureFiltering:'linear',anisotropy:1});});
    map.release(); map.data.release();
    const getExtension=gl.getExtension;
    gl.getExtension=name=>name==='EXT_texture_filter_anisotropic' ? null : getExtension.call(gl,name);
    try {
      const unsupported=await h.mount({...options,quality:{textureFiltering:'trilinear',anisotropy:8}});
      unsupported.addLayer({id:'base',type:'raster',source:unsupported.data.addSource({id:'base',type:'raster-xyz',...source})});
      const fallback=await new Promise(resolve=>{const off=unsupported.on('idle',()=>{off();resolve(measure());});});
      return {linear,trilinear,anisotropic,maximum,invalid,restored,linearAgain,fallback,error:gl.getError()};
    } finally {h.map.release();gl.getExtension=getExtension;URL.revokeObjectURL(url);}
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (entry) => entry.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  await writeFile(
    'artifacts/quality-filtering.json',
    JSON.stringify(data, null, 2)
  );
  expect(data.linear.error).toBeGreaterThan(5);
  expect(data.trilinear.error).toBeLessThan(2);
  expect(data.trilinear.error).toBeLessThan(data.linear.error / 2);
  expect(data.trilinear.quality.textureFiltering).toBe('trilinear');
  expect(data.anisotropic.info.anisotropy).toBe(data.maximum);
  expect(data.anisotropic.quality.anisotropy).toBe(1000000);
  expect(data.invalid).toEqual([true, true, true, true]);
  expect(data.restored.info.anisotropy).toBe(data.maximum);
  expect(data.restored.error).toBeLessThan(2);
  expect(data.linearAgain.error).toBeCloseTo(data.linear.error, 1);
  expect(data.fallback.info.anisotropy).toBe(1);
  expect(data.fallback.quality.anisotropy).toBe(8);
  expect(data.fallback.error).toBeLessThan(2);
  expect(data.error).toBe(0);
});

it('initializes either Wasm backend asynchronously and draws at dateline and polar street-level views', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
      const h = window.harness;
      const results = [];
      for (const wasm of ['scalar','simd']) {
        const promise = h.mount({wasm,view:{ pitch: 0, lng:899.9999,lat:0,z:100,bearing:30}});
        const asynchronous = promise instanceof Promise;
        const map = await promise;
        for (const lat of [0,89.9,-89.9]) {
          const pixel = await new Promise(resolve => {
            const off=map.on('render',()=>{off();resolve(h.sample([[400,300]])[0]);});
            map.setView({...map.getView(),lat});
          });
          const center=map.project(map.getView());
          results.push({asynchronous,wasm:map.getRenderingInfo().wasm,center,pixel});
        }
      }
      return results;
    }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.map((entry: { wasm: string }) => entry.wasm)).toEqual([
    'scalar',
    'scalar',
    'scalar',
    'simd',
    'simd',
    'simd',
  ]);
  for (const entry of data) {
    expect(entry.asynchronous).toBe(true);
    expect(entry.center.x).toBeCloseTo(400, 5);
    expect(entry.center.y).toBeCloseTo(300, 5);
    expect(entry.pixel[1]).toBeGreaterThan(20);
  }
});

it('orders and disposes independent raster layers through the public API', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness;
    const map=await h.mount({view:{ pitch: 0, lng:45,lat:20,z:12000000,bearing:0}});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    const ground=map.getRenderingInfo();
    const urls=[];
    const source=async color=>{
      const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;
      const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,16,16);
      const url=URL.createObjectURL(await new Promise(resolve=>canvas.toBlob(resolve)));urls.push(url);
      return {tilingScheme:'web-mercator',urlTemplate:url+'#{z}/{x}/{y}',tileSize:16,minZoom:0,maxZoom:0};
    };
    const redSource=await source('#ff0000'), blueSource=await source('#0000ff');
    const sample=action=>new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve(h.sample([[400,300]])[0]);});action();});
    const red=map.addLayer({id:'red',type:'raster',source:map.data.addSource({id:'red',type:'raster-xyz',...redSource})});
    const first=await sample(()=>map.addLayer({id:'blue',type:'raster',source:map.data.addSource({id:'blue',type:'raster-xyz',...blueSource})}));
    const ids=map.getLayers().map(layer=>layer.id);
    const reordered=await sample(()=>map.moveLayer('red'));
    const removed=await sample(()=>map.removeLayer('red'));
    map.data.removeSource('red');
    const replacement=map.addLayer({id:'red',type:'raster',source:map.data.addSource({id:'red',type:'raster-xyz',...redSource})});
    red.release();
    const stable=map.getLayers().map(layer=>layer.id);
    let duplicate=false;
    try {map.addLayer({id:'red',type:'raster',source:map.data.addSource({id:'red',type:'raster-xyz',...blueSource})});}catch(error){duplicate=error instanceof RangeError;}
    const beforeInvalid=map.getLayers().map(layer=>layer.id);
    try {map.moveLayer('red','missing');}catch{}
    const afterInvalid=map.getLayers().map(layer=>layer.id);
    replacement.release();
    const empty=await sample(()=>map.removeLayer('blue'));
    const info=map.getRenderingInfo();
    const remaining=map.getLayers().length;
    map.release(); map.data.release();
    for(const url of urls)URL.revokeObjectURL(url);
    return {first,ids,reordered,removed,stable,duplicate,beforeInvalid,afterInvalid,empty,ground,info,remaining,error:h.canvas.getContext('webgl2').getError()};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.first).toEqual([0, 0, 255, 255]);
  expect(data.ids).toEqual(['red', 'blue']);
  expect(data.reordered).toEqual([255, 0, 0, 255]);
  expect(data.removed).toEqual([0, 0, 255, 255]);
  expect(data.stable).toEqual(['blue', 'red']);
  expect(data.duplicate).toBe(true);
  expect(data.afterInvalid).toEqual(data.beforeInvalid);
  expect(data.remaining).toBe(0);
  expect(data.info.tileCount).toBe(data.ground.tileCount);
  expect(data.info.vertexCount).toBe(data.ground.vertexCount);
  expect(data.empty[1]).toBeGreaterThan(20);
  expect(data.error).toBe(0);
});

it.each(['scalar', 'simd'] as const)(
  'draws, partially uploads and restores %s icon layers',
  async (wasm) => {
    await client.callTool({
      name: 'browser_navigate',
      arguments: { url: `${origin}/tests/browser.html` },
    });
    const result = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
    const h=window.harness;
    const originalInstantiate=WebAssembly.instantiate;
    let memory;
    WebAssembly.instantiate=async (...args)=>{const result=await originalInstantiate(...args);memory=result.instance.exports.memory;return result;};
    const map=await h.mount({wasm:'${wasm}',view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0}});
    WebAssembly.instantiate=originalInstantiate;
    const gl=h.canvas.getContext('webgl2'),uploads=[];
    const data=gl.bufferData,sub=gl.bufferSubData,bind=gl.bindBuffer;
    const bound=new Map(),bufferIds=new WeakMap();let nextBufferId=0;
    const bufferId=target=>{const buffer=bound.get(target);if(!buffer)return 0;if(!bufferIds.has(buffer))bufferIds.set(buffer,++nextBufferId);return bufferIds.get(buffer);};
    gl.bindBuffer=(target,buffer)=>{bound.set(target,buffer);return bind.call(gl,target,buffer);};
    gl.bufferData=(target,input,...rest)=>{if(ArrayBuffer.isView(input))uploads.push({buffer:bufferId(target),full:true,bytes:input.byteLength,direct:input.buffer===memory.buffer});return data.call(gl,target,input,...rest);};
    gl.bufferSubData=(target,offset,input,start,length)=>{uploads.push({buffer:bufferId(target),full:false,bytes:length*input.BYTES_PER_ELEMENT,direct:input.buffer===memory.buffer});return sub.call(gl,target,offset,input,start,length);};
    const draw=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[2,300]]));});action();});
    try {
      const layer=map.data.addSource({id:'points',type:'points'});
    map.addLayer({id:'points',type:'icons',source:layer,style:{image:await window.harness.whiteIcon(),width:12,height:12,color:[1,0,0,1]}});
      const edge=map.unproject({x:0,y:300});
      const initial=await draw(()=>layer.add([{id:'center',lng:0,lat:0,z:0},{id:'edge',...edge,z:0},...Array.from({length:512},(_,id)=>({id,lng:180,lat:0,z:0}))]));
      const firstUploads=uploads.splice(0);
      const moved=await draw(()=>layer.update({id:'center',lng:0,lat:0,z:5}));
      const clipChangedUploads=uploads.splice(0);
      await draw(()=>layer.update({id:'center',lng:0.000001}));
      const partial=uploads.splice(0);
      await draw(()=>map.setView({...map.getView(),bearing:45}));
      const cameraUploads=uploads.splice(0);
      const previousMemory=memory.buffer;
      await draw(()=>layer.add(Array.from({length:30000},(_,i)=>({id:i+1000,lng:180,lat:0,z:0}))));
      const grew=memory.buffer!==previousMemory;
      const afterGrowth=layer.getPoint('center');
      const extension=gl.getExtension('WEBGL_lose_context');
      await new Promise(resolve=>{const off=map.on('contextlost',()=>{off();resolve();});extension.loseContext();});
      layer.update({id:'center',lng:0,lat:0,z:10});
      await new Promise(resolve=>requestAnimationFrame(resolve));
      await new Promise(resolve=>{const off=map.on('contextrestored',()=>{off();resolve();});extension.restoreContext();});
      uploads.length=0;
      const restored=await draw(()=>map.setView({...map.getView(),bearing:0}));
      const recovery=uploads.splice(0);
      const dateline=await draw(()=>{
        layer.update({id:'center',lng:-180.001,lat:0,z:0});
        map.setView({ pitch: 0, lng:179.999,lat:0,z:100,bearing:0});
      });
      const stable=layer.getPoint('center');
      const count=layer.getPointCount();
      map.removeLayer(layer.id);
      layer.release();
      let rejects=false;try{layer.add([]);}catch{rejects=true;}
      const error=gl.getError();
      return {initial,moved,firstUploads,clipChangedUploads,partial,cameraUploads,grew,afterGrowth,restored,recovery,dateline,stable,count,rejects,error};
    } finally {map.release(); map.data.release();gl.bufferData=data;gl.bufferSubData=sub;gl.bindBuffer=bind;}
  }`,
      },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const content = (result.content as { type: string; text: string }[]).find(
      (c) => c.type === 'text'
    )!.text;
    const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
    expect(data.initial).toEqual([
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ]);
    expect(data.moved[0]).toEqual([255, 0, 0, 255]);
    expect(data.firstUploads.length).toBeGreaterThan(0);
    expect(data.firstUploads.every((u: { direct: boolean }) => u.direct)).toBe(
      true
    );
    // Elevated points change the shared clip range, so both visible quads need
    // new homogeneous corners. A later move at the same height changes one quad.
    expect(
      data.clipChangedUploads.every(
        (u: { full: boolean; direct: boolean }) => !u.full && u.direct
      )
    ).toBe(true);
    expect(
      data.clipChangedUploads.reduce(
        (sum: number, u: { bytes: number }) => sum + u.bytes,
        0
      )
    ).toBe(128);
    expect(data.partial.length).toBeGreaterThan(0);
    expect(
      data.partial.every(
        (u: { full: boolean; direct: boolean }) => !u.full && u.direct
      )
    ).toBe(true);
    expect(
      data.partial.reduce(
        (sum: number, u: { bytes: number }) => sum + u.bytes,
        0
      )
    ).toBeLessThanOrEqual(64);
    // Camera movement may rebuild shared ground buffers independently of icons.
    const cameraCorners = data.cameraUploads.filter(
      (u: { buffer: number }) => u.buffer === data.partial[0].buffer
    );
    expect(cameraCorners.length).toBeGreaterThan(0);
    expect(
      cameraCorners.every(
        (u: { full: boolean; direct: boolean }) => !u.full && u.direct
      )
    ).toBe(true);
    expect(data.grew).toBe(true);
    expect(data.afterGrowth.z).toBe(5);
    expect(data.restored[0]).toEqual([255, 0, 0, 255]);
    expect(data.recovery.some((u: { full: boolean }) => u.full)).toBe(true);
    expect(data.dateline[0]).toEqual([255, 0, 0, 255]);
    expect(data.stable.lng).toBe(-180.001);
    expect(data.count).toBe(30514);
    expect(data.rejects).toBe(true);
    expect(data.error).toBe(0);
  }
);

it('draws elevated visible points over raster imagery and hides points behind the globe', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
    map.addLayer({id:'base',type:'raster',source:map.data.addSource({id:'base',type:'raster-xyz',...{tilingScheme:'web-mercator',urlTemplate:'${origin}/tiles/{z}/{x}/{y}.png',tileSize:256,minZoom:0,maxZoom:2}})});
    await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    const layer=map.data.addSource({id:'features',type:'points'});
    map.addLayer({id:'features',type:'icons',source:layer,style:{image:await window.harness.whiteIcon(),width:16,height:16,color:[1,0,1,1]}});
    const angle=75*Math.PI/180,radius=6378137+2000000;
    const x=400+(300/Math.tan(Math.PI/8))*Math.sin(angle)*radius/(6378137+12000000-Math.cos(angle)*radius);
    const baseline=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[x,300]]));});map.setView(map.getView());});
    const pixels=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[x,300]]));});layer.add([{id:'back',lng:180,lat:0,z:0},{id:'high',lng:75,lat:0,z:2000000}]);});
    const front=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300]])[0]);});layer.add([{id:'front',lng:0,lat:0,z:100}]);});
    return {baseline,pixels,front,error:h.canvas.getContext('webgl2').getError()};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.pixels[0]).toEqual(data.baseline[0]);
  expect(data.pixels[1]).toEqual([255, 0, 255, 255]);
  expect(data.front).toEqual([255, 0, 255, 255]);
  expect(data.error).toBe(0);
  const screenshot = await client.callTool({
    name: 'browser_take_screenshot',
    arguments: { filename: 'artifacts/step3-points.png' },
  });
  expect(screenshot.isError, JSON.stringify(screenshot)).not.toBe(true);
});

it('renders many visible instances and updates or removes their stable IDs in batches', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: `${origin}/tests/browser.html` },
  });
  const result = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async () => {
    const h=window.harness,map=await h.mount({view:{ pitch: 0, lng:0,lat:0,z:100,bearing:0}});
    const layer=map.data.addSource({id:'many',type:'points'});
    map.addLayer({id:'many',type:'icons',source:layer,style:{image:await window.harness.whiteIcon(),width:6,height:6,color:[1,0,0,1]}});
    const screen=Array.from({length:512},(_,id)=>[100+(id%32)*18,100+Math.floor(id/32)*24]);
    const points=screen.map(([x,y],id)=>({id,...map.unproject({x,y}),z:0}));
    const sample=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample(screen));});action();});
    const first=await sample(()=>layer.add(points));
    const shifted=points.map((point,i)=>({...point,...map.unproject({x:screen[i][0]+8,y:screen[i][1]})}));
    const moved=await sample(()=>layer.updateMany(shifted));
    const movedPixels=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample(screen.map(([x,y])=>[x+8,y])));});map.setView(map.getView());});
    const removed=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[screen[33][0]+8,screen[33][1]],[screen[34][0]+8,screen[34][1]]]));});layer.remove([33]);});
    const independent=map.data.addSource({id:'independent',type:'points'});
    map.addLayer({id:'independent',type:'icons',source:independent,style:{image:await window.harness.whiteIcon(),width:6,height:6,color:[0,0,1,1]}});
    const blue=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[screen[34][0]+8,screen[34][1]]])[0]);});independent.add([shifted[34]]);});
    map.removeLayer(independent.id);
    independent.release();
    const restored=await new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[screen[34][0]+8,screen[34][1]]])[0]);});});
    return {first,moved,movedPixels,removed,blue,restored,count:layer.getPointCount(),stable:layer.getPoint(34),expected:shifted[34],error:h.canvas.getContext('webgl2').getError()};
  }`,
    },
  });
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  const content = (result.content as { type: string; text: string }[]).find(
    (c) => c.type === 'text'
  )!.text;
  const data = JSON.parse(content.split('### Result\n')[1].split('\n###')[0]);
  expect(data.first).toEqual(Array(512).fill([255, 0, 0, 255]));
  expect(data.moved.every((pixel: number[]) => pixel[0] !== 255)).toBe(true);
  expect(data.movedPixels).toEqual(Array(512).fill([255, 0, 0, 255]));
  expect(data.removed[0][0]).not.toBe(255);
  expect(data.removed[1]).toEqual([255, 0, 0, 255]);
  expect(data.blue).toEqual([0, 0, 255, 255]);
  expect(data.restored).toEqual([255, 0, 0, 255]);
  expect(data.count).toBe(511);
  expect(data.stable).toEqual(data.expected);
  expect(data.error).toBe(0);
  const screenshot = await client.callTool({
    name: 'browser_take_screenshot',
    arguments: { filename: 'artifacts/step3-points-many.png' },
  });
  expect(screenshot.isError, JSON.stringify(screenshot)).not.toBe(true);
});

it('shows a GeoJSON icon, road, building and open courtyard in the same frame', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async()=>{
      const {convertGeoJson}=await import('/src/index.ts');
      const {data,points}=await convertGeoJson({
        type:'GeometryCollection',geometries:[
          {type:'Point',coordinates:[0,2]},
          {type:'LineString',coordinates:[[-3,-2],[3,-2]]},
          {type:'Polygon',coordinates:[
            [[-3,-3],[3,-3],[3,3],[-3,3],[-3,-3]],
            [[-1,-1],[-1,1],[1,1],[1,-1],[-1,-1]],
          ]},
        ],
      });
      const map=await harness.mount({view:{lng:0,lat:0,z:1300000,bearing:0,pitch:0},lighting:{mode:'none'}});
      map.setGroundColor('#112233');
      const image=await harness.whiteIcon();
      const source=map.data.addSource({id:'district',type:'vector'});
      source.replaceGeometry(data,points);
      map.addLayer({id:'building',source,type:'fill',paint:{color:'#00cc77'}});
      const road=map.addLayer({id:'road',source,type:'line',paint:{lines:'lines',width:10,color:'#ff0000'}});
      map.addLayer({id:'stop',source,type:'icons',style:{image,width:20,height:20,anchor:[.5,.5]}});
      const sample=async()=>await new Promise(resolve=>{
        const off=map.on('idle',()=>{
          off();
          resolve(harness.sample([[0,2],[0,-2],[2,0],[0,0]].map(([lng,lat])=>{
            const {x,y}=map.project({lng,lat});
            return [x,y];
          })));
        });
      });
      const visible=await sample();
      road.setState({visible:false});
      const hidden=await sample();
      map.release();
      map.data.release();
      return {visible,hidden};
    }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text = (output.content as { text: string }[])[0].text;
  const icon = [255, 255, 255, 255],
    road = [255, 0, 0, 255],
    wall = [0, 204, 119, 255],
    ground = [17, 34, 51, 255];
  expect(JSON.parse(text.split('### Result\n')[1].split('\n###')[0])).toEqual({
    visible: [icon, road, wall, ground],
    hidden: [icon, wall, wall, ground],
  });
});

it('measures WebGL draws in one observed view without changing its pixels or the second view', async () => {
  await client.callTool({
    name: 'browser_navigate',
    arguments: { url: origin + '/tests/browser.html' },
  });
  const output = await client.callTool({
    name: 'browser_evaluate',
    arguments: {
      function: `async()=>{
      const {createObservedGlobeData}=await import('/src/benchmark.ts');
      const data=await createObservedGlobeData();
      const a=harness.canvas, b=a.cloneNode(false);
      document.body.append(b);
      const options={view:{lng:0,lat:0,z:11000000,bearing:0,pitch:0},lighting:{mode:'none'}};
      const gl=a.getContext('webgl2',{antialias:true,alpha:false});
      const draw=gl.drawArrays;
      const open=canvas=>data.createObservedView(canvas,{...options,stars:{enabled:canvas===a}},()=>{},()=>{});
      const first=open(a),second=open(b);
      const paint=async view=>await new Promise(resolve=>{
        const off=view.map.on('idle',()=>{
          off();
          resolve(view===first?harness.sample([[400,300],[410,320],[320,300]]):[]);
        });
        view.map.resize();
      });
      try {
        first.map.setGroundColor('#aa6633');
        const before=await paint(first);
        await paint(second);
        const active=first.startGpuMeasurement(), parallel=second.startGpuMeasurement();
        const [during]=await Promise.all([paint(first),paint(second)]);
        const [measured,other]=await Promise.all([active.stop(),parallel.stop()]);
        const after=await paint(first);
        const interrupted=first.startGpuMeasurement();
        await paint(first);
        const ext=gl.getExtension('WEBGL_lose_context');
        await new Promise(resolve=>{
          const off=first.map.on('contextlost',()=>{off();resolve();});
          ext.loseContext();
        });
        const lost=first.resources().gpu;
        await new Promise(requestAnimationFrame);
        await new Promise(resolve=>{
          const off=first.map.on('idle',()=>{off();resolve();});
          ext.restoreContext();
        });
        const restored=first.startGpuMeasurement();
        await paint(first);
        const old=await interrupted.stop(), fresh=await restored.stop();
        const last=first.startGpuMeasurement();
        await paint(first);
        first.map.release();
        return {before,during,after,measured,other,lost,old,fresh,last:await last.stop(),
          clean:first.resources().gpu,unchanged:gl.drawArrays===draw};
      } finally {
        first.map.release(); second.map.release(); data.release(); b.remove();
      }
    }`,
    },
  });
  expect(output.isError, JSON.stringify(output)).not.toBe(true);
  const text = (output.content as { text: string }[])[0].text;
  const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
  expect(result.before[0]).toEqual([170, 102, 51, 255]);
  expect(result.during).toEqual(result.before);
  expect(result.after).toEqual(result.before);
  expect(result.unchanged).toBe(true);
  expect(result.measured.drawArrays).toBeGreaterThan(0);
  expect(result.measured.programs).toBeGreaterThan(0);
  expect(result.measured.textureBytes).toBeGreaterThan(0);
  expect(result.measured.samples.length).toBeGreaterThan(0);
  // Only the first view has a star field. A resize observer may schedule an
  // extra frame on either canvas without changing this distinction.
  expect(result.measured.drawArraysInstanced).toBeGreaterThan(0);
  expect(result.other.drawArraysInstanced).toBe(0);
  expect(result.other.drawArrays).toBeGreaterThan(0);
  expect(result.other.samples.length).toBeGreaterThan(0);
  expect(result.old.status).toBe('context-lost');
  expect(result.fresh.status).toBe('complete');
  expect(result.fresh.samples.length).toBeGreaterThan(0);
  expect(result.last.status).toBe('released');
  for (const state of [result.clean, result.lost])
    expect(state).toMatchObject({ programs: 0, textureBytes: 0 });
});
