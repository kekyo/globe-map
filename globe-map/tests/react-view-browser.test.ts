// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { fixtureDependencies } from './vite-fixture.ts';
import { resolve } from 'node:path';
import { withPackedReact } from './packed-react.ts';

let vite: ViteDevServer, server: Server, client: Client;
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
};
const evaluate = async (code: string) =>
  await call('browser_evaluate', { function: code });
const waitFor = async (text: string) =>
  await call('browser_wait_for', { text });

beforeAll(async () => {
  vite = await createServer({
    configFile: false,
    ...fixtureDependencies('tests/react-view.html'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  server = await createConnection({
    outputDir: resolve('artifacts'),
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
    },
  });
  client = new Client({ name: 'react-globe-views', version: '1.0.0' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
});
afterAll(async () => {
  await client?.close();
  await server?.close();
  await vite?.close();
});
it('isolates StrictMode views, initial options, controls, failure and page lifetime', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/react-view.html',
  });
  await waitFor('detail ready');
  await waitFor('overview ready');
  await evaluate(`async () => {
    const {detail, overview} = scene.maps;
    if (detail === overview || detail.getView().lng !== 30 || overview.getView().lng !== 90)
      throw Error('Views did not use their own options');
    document.querySelector('canvas[aria-label="overview"]').click();
    if (scene.clicks.join() !== 'overview:CANVAS') throw Error('Canvas event reached the wrong view');
    const source = overview.data.addSource({id:'region',type:'vector'});
    window.retainedLayer = overview.addLayer({id:'fill',type:'fill',source,paint:{color:'#ff9858'}});
    await new Promise(resolve => {
      const off = overview.on('idle', () => { off(); resolve(); });
      overview.setView({lng:110});
    });
    if (!scene.wheel('detail') || scene.wheel('overview')) throw Error('Controls were not optional');
    scene.controls({modifiers:{altitudeWheel:'Alt'}});
  }`);
  await evaluate(`async () => {
    await new Promise(requestAnimationFrame);
    const map=scene.maps.detail;
    const before=map.getView();
    const done=new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
    if (!scene.wheel('detail', true)) throw Error('Changed binding did not handle the wheel');
    await done;
    const after=map.getView();
    if (Math.abs(after.lng-before.lng)>1e-8 || Math.abs(Math.log(after.z/before.z)+0.15)>1e-7)
      throw Error('Changed wheel binding did not apply exactly once: '+JSON.stringify({before,after}));
    scene.controls(false);
  }`);
  await evaluate(`async () => {
    await new Promise(requestAnimationFrame);
    if (scene.wheel('detail')) throw Error('Controls stayed active after disabling');
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    if (scene.changes.length !== 2) throw Error('Rerender or bfcache replaced a map');
    scene.mode('invalid');
  }`);
  await waitFor('detail error');
  await waitFor('detail current error missing');
  await evaluate(`() => {
    if (scene.maps.detail !== null || scene.maps.overview.getLayer('fill') !== retainedLayer)
      throw Error('Failed initialization disturbed its neighbor');
    scene.mode('again');
  }`);
  await waitFor('detail ready');
  await evaluate(`() => { scene.mode('hidden'); }`);
  await call('browser_wait_for', { textGone: 'detail ready' });
  await evaluate(`async () => {
    const overview = scene.maps.overview;
    if (!overview || overview.getView().lng !== 110 || overview.getLayer('fill') !== retainedLayer)
      throw Error('Neighbor lost view or layer');
    await new Promise(resolve => {
      const off = overview.on('idle', () => { off(); resolve(); });
      overview.setView({lng:100});
    });
    if (overview.getView().lng !== 100) throw Error('Neighbor is no longer usable');
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:false}));
  }`);
  await waitFor('overview closed');
  await evaluate(`() => {
    if (scene.changes.filter(value => value === 'detail ready').length !== 2 ||
        scene.changes.filter(value => value === 'detail closed').length !== 2 ||
        scene.maps.overview !== null) throw Error('Unbalanced map notifications');
  }`);
});

it('isolates identical point IDs, observes selected fields and reconnects replacement inputs', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/react-view.html',
  });
  await waitFor('overview ready');
  await waitFor('detail ready');
  await waitFor('detail current unprepared missing');
  await evaluate(`() => {
    for (const map of Object.values(scene.maps)) map.data.addSource({id:'vehicles',type:'points'});
  }`);
  await waitFor('detail current ready missing');
  await waitFor('overview current ready missing');
  await evaluate(`() => {
    scene.commands.detail.add([{id:'car',lng:11,lat:0,z:0,attributes:{label:'A'}}]);
    scene.commands.overview.add([{id:'car',lng:22,lat:0,z:0,attributes:{label:'B'}}]);
  }`);
  await waitFor('detail current ready 11');
  await waitFor('overview attributes ready B');
  await evaluate(`() => {
    window.beforeMove = {...scene.commits};
    scene.commands.detail.updateMany([{id:'car',lng:{value:33,interpolation:{mode:'feedback',durationMs:1200}}}]);
  }`);
  await waitFor('detail current ready 33');
  await evaluate(`() => {
    for (const key of ['detail attributes','overview attributes','overview current'])
      if (scene.commits[key] !== beforeMove[key]) throw Error('Unrelated render: '+key);
    window.oldInput = scene.commands.detail;
    scene.reconnect();
  }`);
  await evaluate(`async () => {
    while (scene.commands.detail === oldInput) await new Promise(requestAnimationFrame);
    if (oldInput.remove(['car'])) throw Error('Changed dependencies retained an old input');
    window.replacedInput = scene.commands.detail;
    const map = scene.maps.detail;
    map.data.removeSource('vehicles');
    map.data.addSource({id:'vehicles',type:'vector'}).add([{id:'car',lng:44,lat:0,z:0}]);
  }`);
  await waitFor('detail current ready 44');
  await waitFor('overview current ready 22');
  await evaluate(`() => {
    if (replacedInput.remove(['car']) || !scene.commands.detail.remove(['car']))
      throw Error('Receiver did not follow the new source');
    window.lastInput = scene.commands.detail;
    scene.mode('hidden');
  }`);
  await call('browser_wait_for', { textGone: 'detail ready' });
  await evaluate(`() => {
    if (lastInput.remove(['car']) || !scene.commands.overview.remove(['car']))
      throw Error('Unmount disconnected the wrong receiver');
  }`);
  await waitFor('overview current ready missing');
});

it('hydrates a server-rendered canvas from the packed React entry', async () => {
  await withPackedReact(async (url) => {
    await call('browser_navigate', { url });
    await waitFor('ready bus');
    await evaluate(`() => {
      if (hydration.original !== document.querySelector('canvas') || hydration.errors.length)
        throw Error('Hydration replaced the server canvas: ' + hydration.errors.join(', '));
      hydration.unmount();
      if (document.querySelector('canvas')) throw Error('The hydrated view did not unmount');
    }`);
  });
});

it('keeps one receiver for sibling views, scopes displayed heights and playback, and releases owned datasets', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/react-view.html?shared',
  });
  for (const name of ['detail', 'overview', 'comparison'])
    await waitFor(name + ' ready');
  await evaluate(`() => {
    const {detail, overview, comparison} = scene.maps;
    window.sharedFleet = detail.data;
    window.borrowedFleet = comparison.data;
    if (sharedFleet !== overview.data || sharedFleet === borrowedFleet) throw Error('Incorrect provider scope');
    for (const data of [sharedFleet,borrowedFleet]) data.addSource({id:'vehicles',type:'points'});
  }`);
  await waitFor('overview current ready missing');
  await waitFor('comparison current ready missing');
  await evaluate(`() => {
    const point = { id:'car',lng:12,lat:0,z:42,placement:{mode:'absolute',reference:'fleet'} };
    scene.commands.outer.add([point]);
    scene.commands.inner.add([{...point,lng:-12}]);
    if (scene.receiverStarts.outer - (scene.receiverStops.outer ?? 0) !== 1) throw Error('Duplicate receiver');
  }`);
  await waitFor('detail height ready reference-mismatch');
  await waitFor('overview height ready resolved');
  await waitFor('detail current ready 12');
  await waitFor('overview current ready 12');
  await waitFor('comparison current ready -12');
  await evaluate(`() => {
    const track = sharedFleet.createPointHistory([{kind:'sample', id:'car', utcTimeMs:0,
      endUtcTimeMs:null,segment:null,point:{id:'car',lng:75,lat:0,z:0,attributes:{}}}]);
    const shown = scene.maps.detail.getPointView(sharedFleet.getSource('vehicles'));
    shown.createHistoryDisplay().seek(track,0); track.release();
  }`);
  await waitFor('detail current ready 75');
  await waitFor('overview current ready 12');
  await evaluate(
    `() => { window.feed = scene.commands.outer; scene.mode('hidden'); }`
  );
  await call('browser_wait_for', { textGone: 'detail current ready 75' });
  await evaluate(`() => {
    if (feed !== scene.commands.outer || !feed.updateMany([{id:'car',lng:24}])) throw Error('Lost shared receiver');
    scene.ownNested(true);
  }`);
  await waitFor('overview current ready 24');
  await waitFor('comparison current unprepared missing');
  await evaluate(`async () => {
    while (!scene.maps.comparison || scene.maps.comparison.data === borrowedFleet) await new Promise(requestAnimationFrame);
    window.nestedOwnedFleet = scene.maps.comparison.data;
    if (borrowedFleet.getSource('vehicles').getPoint('car').lng !== -12) throw Error('Borrowed dataset released');
    scene.ownNested(false);
  }`);
  await waitFor('comparison current ready -12');
  await evaluate(`() => {
    const closed = data => { try { data.getSources(); return false; } catch { return true; } };
    if (scene.mismatchedScopes.length) throw Error('View and provider disagreed during replacement: '+scene.mismatchedScopes);
    if (!closed(nestedOwnedFleet)) throw Error('Previous owned dataset still live');
    scene.unmount();
    if (!closed(sharedFleet) || feed.remove(['car'])) throw Error('Owned dataset or receiver still live');
    if (borrowedFleet.getSource('vehicles').getPoint('car').lng !== -12) throw Error('Borrowed dataset lost');
    borrowedFleet.release();
  }`);
});

it('preserves active touches across equal React settings and applies updated callbacks', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 800, height: 600 },
    });
    const page = await context.newPage();
    await page.goto(vite.resolvedUrls!.local[0] + 'tests/react-view.html');
    await page.waitForFunction(
      'window.scene?.maps.detail && scene.maps.overview'
    );
    await page.evaluate(
      `window.surface=document.querySelector('canvas[aria-label=detail]')`
    );
    expect(await page.evaluate('surface.style.touchAction')).toBe('none');
    expect(
      await page.evaluate(
        "document.querySelector('canvas[aria-label=overview]').style.touchAction"
      )
    ).toBe('');
    const frame = async () =>
      await page.evaluate(() => new Promise(requestAnimationFrame));
    await page.evaluate(`window.taps=[];
      window.configure=value=>scene.controls({touch:{mode:'cooperative',rotate:false,doubleTapZoom:false,onTap:p=>taps.push([value,p])}});
      configure(1)`);
    await frame();
    expect(await page.evaluate('surface.style.touchAction')).toBe('pan-y');
    const [left, top] = await page.evaluate<number[]>(
      '[surface.getBoundingClientRect().left,surface.getBoundingClientRect().top]'
    );
    const session = await context.newCDPSession(page);
    const send = async (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      ...points: [number, number][]
    ) => {
      await session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], i) => ({
          x: x + left,
          y: y + top,
          id: i + 1,
        })),
      });
      await frame();
    };
    await send('touchStart', [60, 75], [140, 75]);
    await page.evaluate('configure(2)');
    await frame();
    await send('touchMove', [36, 27], [164, 123]);
    await send('touchEnd');
    expect(await page.evaluate('scene.maps.detail.getView()')).toMatchObject({
      bearing: 0,
      z: 400000,
    });
    await send('touchStart', [80, 60]);
    await send('touchEnd');
    expect(await page.evaluate('taps')).toEqual([[2, { x: 80, y: 60 }]]);
    await page.evaluate(
      'scene.controls({touch:{rotationThreshold:10,zoom:false,pitch:false}})'
    );
    await frame();
    expect(await page.evaluate('surface.style.touchAction')).toBe('none');
    await send('touchStart', [60, 75], [140, 75]);
    await send('touchMove', [36, 27], [164, 123]);
    await send('touchEnd');
    expect(await page.evaluate('scene.maps.detail.getView().z')).toBe(400000);
    expect(
      await page.evaluate('scene.maps.detail.getView().bearing')
    ).toBeCloseTo(-26.8699, 2);
    await send('touchStart', [80, 60]);
    await page.evaluate('scene.controls(false)');
    await frame();
    await send('touchEnd');
    expect(await page.evaluate('surface.style.touchAction')).toBe('');
    expect(await page.evaluate('taps.length')).toBe(1);
  } finally {
    await browser.close();
  }
});
