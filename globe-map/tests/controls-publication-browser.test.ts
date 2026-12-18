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
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import type { GlobeView, ScreenPoint } from '../src/types.ts';
import { decodeVideoFrames } from './interpolation-ui-video.ts';

let vite: Awaited<ReturnType<typeof createServer>>;
let server: Awaited<ReturnType<typeof createConnection>>;
let client: Client;
let browser: Browser, context: BrowserContext;
beforeAll(async () => {
  vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/browser.html'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
  });
  await vite.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  context = await browser.newContext({
    viewport: { width: 800, height: 600 },
    hasTouch: true,
  });
  server = await createConnection(
    { capabilities: ['core', 'devtools'], outputDir: resolve('artifacts') },
    async () => context
  );
  client = new Client({ name: 'controls-publication', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
});
afterAll(async () => {
  if (client) {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
  }
  await server?.close();
  await browser?.close();
  await vite?.close();
});

const call = async (name: string, args: Record<string, unknown>) => {
  const output = await client.callTool({ name, arguments: args });
  expect(output.isError, JSON.stringify(output.content)).not.toBe(true);
};

it('keeps the ground marker at the viewport centre during a tilted Shift-drag on video', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  await call('browser_evaluate', {
    function: `async () => {
    const h=window.harness, map=await h.mount({view:{lng:137,lat:35,z:5000,bearing:0,pitch:60},antialias:false});
    h.connect();
    const source=map.data.addSource({type:'points',id:'markers'}), image=await h.whiteIcon();
    const dots=map.addLayer({type:'icons',id:'marks',source,style:{image,width:18,height:18,color:[1,0,1,1]}});
    source.add([{id:0,...map.unproject({x:400,y:300}),z:0},{id:1,...map.unproject({x:510,y:300}),z:0}]);
    dots.setFeatureStyles([{id:1,color:[0,1,1,1]}]);
    await new Promise(done=>{const off=map.on('idle',()=>{off();done()});map.resize();});
  }`,
  });
  const page = context.pages()[0],
    file = resolve('artifacts/tilted-rotation-centre.webm');
  await call('browser_start_video', {
    filename: file,
    size: { width: 800, height: 600 },
    fps: 25,
  });
  try {
    await page.mouse.move(560, 300);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      const angle = (i * Math.PI) / 16;
      await page.mouse.move(
        400 + 160 * Math.cos(angle),
        300 - 160 * Math.sin(angle)
      );
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.screenshot();
    expect(
      await page.evaluate('window.harness.map.getView().bearing')
    ).toBeCloseTo(90, 3);
  } finally {
    await call('browser_stop_video', {});
  }
  let frames = 0,
    largestDrift = 0,
    referenceMoved = false;
  await decodeVideoFrames(
    file,
    'crop=300:300:250:150',
    300 * 300 * 3,
    (frame) => {
      let count = 0,
        sumX = 0,
        sumY = 0;
      for (let i = 0; i < 300 * 300; i++) {
        const at = 3 * i;
        if (frame[at] > 160 && frame[at + 1] < 85 && frame[at + 2] > 160) {
          sumX += (i % 300) + 0.5;
          sumY += Math.floor(i / 300) + 0.5;
          count++;
        }
        // The cyan marker starts level with the centre and must visibly orbit it.
        if (
          i < 125 * 300 &&
          frame[at] < 85 &&
          frame[at + 1] > 160 &&
          frame[at + 2] > 160
        )
          referenceMoved = true;
      }
      expect(count).toBeGreaterThan(50);
      largestDrift = Math.max(
        largestDrift,
        Math.hypot(sumX / count - 150, sumY / count - 150)
      );
      frames++;
    }
  );
  expect(frames).toBeGreaterThan(3);
  expect(referenceMoved).toBe(true);
  expect(largestDrift).toBeLessThan(1);
});

it.each(['scalar', 'simd'])(
  'publishes accepted %s pointer state before reentrant disposal and preserves committed input after observer failure',
  async (wasm) => {
    await client.callTool({
      name: 'browser_navigate',
      arguments: { url: vite.resolvedUrls!.local[0] + 'tests/browser.html' },
    });
    const output = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
    const { createTestGlobe } = await import('/tests/globe-fixture.ts');
    const { openPointerInput } = await import('/src/pointer-bindings.ts');
    const canvas = window.harness.canvas, records = [];
    for (const action of ['input', 'map', 'throw']) {
      const { map, core } = await createTestGlobe(canvas, { wasm: '${wasm}', stars: { enabled: false }, view: { lng: 0, lat: 0, z: 2000, bearing: 0, pitch: 20 } }, undefined);
      const input = openPointerInput(map), raw = core.api, releaseOrder = [];
      core.api = { ...raw, gm_values_destroy: pointer => { releaseOrder.push(core.getControlsMemory().owners); raw.gm_values_destroy(pointer); } };
      let rendered = 0, notified = 0, acceptedView, caught = false;
      const failure = new Error('accepted pointer observer');
      const box = { width: 800, height: 600, outerWidth: 800, outerHeight: 600, left: 0, top: 0 };
      try {
        await new Promise(resolve => { const off = map.on('idle', () => { off(); resolve(); }); });
        await new Promise(requestAnimationFrame);
        map.on('render', () => rendered++);
        const off = map.on('viewchange', () => {
          notified++;
          acceptedView = { view: map.getView(), state: map.getViewInterpolationState(), memory: core.getControlsMemory() };
          if (action === 'input') input.dispose();
          else if (action === 'map') map.release();
          else throw failure;
        });
        input.write(400, 300, box, { left: 0, top: 0, width: 800, height: 600 });
        input.begin(1);
        input.write(500, 300, box, { left: 0, top: 0, width: 800, height: 600 });
        const raf = window.requestAnimationFrame;
        let scheduled = 0, skipped;
        window.requestAnimationFrame = callback => { scheduled++; return raf(callback); };
        try { skipped = input.move(performance.now()); } finally { window.requestAnimationFrame = raf; }
        const skip = { skipped, scheduled, notified, view: map.getView() };
        input.write(500, 280, box, { left: 0, top: 0, width: 800, height: 600 });
        try { input.move(performance.now()); } catch (error) { caught = error === failure; }
        off();
        let retry;
        if (action === 'throw') {
          input.write(500, 260, box, { left: 0, top: 0, width: 800, height: 600 });
          input.move(performance.now());
          retry = map.getView();
        }
        await new Promise(requestAnimationFrame);
        records.push({ action, skip, acceptedView, caught, notified, rendered, retry, after: core.getControlsMemory() });
      } finally { input.dispose(); map.release(); core.api = raw; }
      records.at(-1).releaseOrder = releaseOrder;
      records.at(-1).final = core.getControlsMemory();
      try { openPointerInput(map); records.at(-1).rejected = false; }
      catch { records.at(-1).rejected = true; }
    }
    return records;
  }`,
      },
    });
    expect(output.isError, JSON.stringify(output)).not.toBe(true);
    const text =
      (output.content as { text?: string }[]).find((item) => item.text)?.text ??
      '';
    const records = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    expect(records).toHaveLength(3);
    for (const record of records) {
      expect(record.skip).toMatchObject({
        skipped: false,
        scheduled: 0,
        notified: 0,
        view: { pitch: 20 },
      });
      expect(record.acceptedView).toMatchObject({
        view: { pitch: 25 },
        state: { pitch: { current: 25, target: 25 } },
        memory: { owners: 1 },
      });
      expect(record.notified).toBe(1);
      expect(record.caught).toBe(record.action === 'throw');
      expect(record.releaseOrder).toEqual([0]);
      expect(record.final).toEqual({ owners: 0, exclusiveBytes: 0 });
      expect(record.rejected).toBe(true);
      if (record.action === 'map') expect(record.rendered).toBe(0);
      if (record.action === 'throw') expect(record.retry.pitch).toBe(30);
      else expect(record.after).toEqual({ owners: 0, exclusiveBytes: 0 });
    }
  }
);

it.each(['scalar', 'simd'])(
  'keeps %s controls usable while the dataset waits for its view and releases them even if history cleanup needs a retry',
  async (wasm) => {
    await client.callTool({
      name: 'browser_navigate',
      arguments: { url: vite.resolvedUrls!.local[0] + 'tests/browser.html' },
    });
    const output = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
    const { createGlobeDataRuntime } = await import('/src/globe-data.ts');
    const { attachPointerControls } = await import('/src/controls.ts');
    const canvas = window.harness.canvas;
    const { createMeter } = await import('/src/measurement.ts');
    const meter = createMeter(() => performance.now());
    const { data, open } = await createGlobeDataRuntime({ wasm: '${wasm}' }, meter);
    const { map, core } = open(canvas, { cameraMotion: false, stars: { enabled: false }, view: { lng: 0, lat: 0, z: 2000, bearing: 0, pitch: 20 } }, undefined);
    const controls = attachPointerControls(map, canvas), call = meter.call;
    let fail = true, failure = '', other;
    meter.call = (name, operation) => name === 'gm_live_history_close' && fail ? 1 : call(name, operation);
    try {
      const history = data.createPointLiveHistory({}, data.createPointLiveHistoryBudget(100000));
      history.accept({ receivedUtcTimeMs: 10, eventUtcTimeMs: 10, points: [] });
      data.release();
      const retained = core.getControlsMemory();
      other = attachPointerControls(map, canvas);
      const both = core.getControlsMemory();
      other.release();
      let published;
      map.on('viewchange', view => { published = view; });
      canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: Math.log(2) / 0.0015, cancelable: true }));
      const view = map.getView();
      try { map.release(); } catch (error) { failure = error.message; }
      const closed = core.getControlsMemory();
      const historyRetained = !history.isDisposed();
      fail = false;
      data.release();
      controls.release(); controls.release();
      let rejected = false;
      try { attachPointerControls(map, canvas); } catch { rejected = true; }
      return { failure, retained, both, published, view, closed, historyRetained, historyClosed: history.isDisposed(), rejected, cursor: canvas.style.cursor, touchAction: canvas.style.touchAction, tabIndex: canvas.tabIndex };
    } finally { fail = false; other?.release(); controls.release(); map.release(); data.release(); meter.call = call; }
  }`,
      },
    });
    expect(output.isError, JSON.stringify(output)).not.toBe(true);
    const text =
      (output.content as { text?: string }[]).find((item) => item.text)?.text ??
      '';
    const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    expect(result.failure).toMatch(/allocation/);
    expect(result.retained.owners).toBe(1);
    expect(result.both.owners).toBe(2);
    expect(result.view.z).toBeCloseTo(4000, 8);
    expect(result.published).toEqual(result.view);
    expect(result.closed).toEqual({ owners: 0, exclusiveBytes: 0 });
    expect(result).toMatchObject({
      historyRetained: true,
      historyClosed: true,
      rejected: true,
      cursor: '',
      touchAction: '',
      tabIndex: -1,
    });
  }
);

it('pinches around the same ground position with real touch pointers', async () => {
  const touch = await browser.newContext({
    viewport: { width: 800, height: 600 },
    hasTouch: true,
  });
  try {
    const page = await touch.newPage();
    await page.goto(vite.resolvedUrls!.local[0] + 'tests/browser.html');
    await page.evaluate(`(async()=>{
      const h=window.harness;
      const map=await h.mount({view:{lng:137,lat:35,z:5000,bearing:0,pitch:35}});
      h.connect();
      window.anchor=map.unproject({x:520,y:390});
    })()`);
    const session = await touch.newCDPSession(page);
    for (const [i, span] of [100, 200, 100].entries()) {
      await session.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [
          { id: 1, x: 520 - span / 2, y: 390 },
          { id: 2, x: 520 + span / 2, y: 390 },
        ],
      });
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const result = await page.evaluate<{ point: ScreenPoint; z: number }>(`({
        point:window.harness.map.project(window.anchor), z:window.harness.map.getView().z
      })`);
      expect(result.z).toBeCloseTo((5000 * 100) / span, 4);
      expect(result.point.x).toBeCloseTo(520, 2);
      expect(result.point.y).toBeCloseTo(390, 2);
    }
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await touch.close();
  }
});

it('keeps a moving midpoint on the ground and stops the twist on release throughout the video', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const page = context.pages()[0];
  await page.evaluate(`(async()=>{
    const h=window.harness;
    const map=await h.mount({view:{lng:137,lat:35,z:5000,bearing:0,pitch:0},cameraMotion:{},antialias:false});
    h.connect();
    const source=map.data.addSource({type:'points',id:'markers'}), image=await h.whiteIcon();
    const dots=map.addLayer({type:'icons',id:'marks',source,style:{image,width:18,height:18,color:[1,0,1,1]}});
    source.add([{id:0,...map.unproject({x:400,y:300}),z:0},{id:1,...map.unproject({x:450,y:300}),z:0}]);
    dots.setFeatureStyles([{id:1,color:[0,1,1,1]}]);
    await new Promise(done=>{const off=map.on('idle',()=>{off();done()});map.resize();});
    window.changes=[];
    map.on('viewchange',()=>window.changes.push(map.getView()));
  })()`);
  const session = await context.newCDPSession(page);
  const file = resolve('artifacts/touch-midpoint.webm');
  const frame = async () =>
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await call('browser_start_video', {
    filename: file,
    size: { width: 800, height: 600 },
    fps: 25,
  });
  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 1, x: 340, y: 300 }],
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { id: 1, x: 340, y: 300 },
        { id: 2, x: 460, y: 300 },
      ],
    });
    await frame();
    for (let i = 1; i <= 12; i++) {
      const x = 400 + Math.min(i, 6) * 10;
      const radius = 60 + i * 5;
      const angle = ((i <= 6 ? i * 2 : 15 + (i - 6) * 5) * Math.PI) / 180;
      const dx = radius * Math.cos(angle),
        dy = radius * Math.sin(angle);
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { id: 1, x: x - dx, y: 300 - dy },
          { id: 2, x: x + dx, y: 300 + dy },
        ],
      });
      await frame();
      // Wait for presentation of this pose before submitting the next input.
      // Two animation callbacks alone can leave multiple captures in flight.
      await page.screenshot();
      const changes = await page.evaluate<GlobeView[]>('window.changes');
      expect(changes).toHaveLength(i);
      expect(changes.at(-1)!.z).toBeCloseTo((5000 * 60) / radius, 1);
      expect(changes.at(-1)!.bearing).toBeCloseTo(i <= 6 ? 0 : (6 - i) * 5, 3);
      // Compare the last rendered symbols to the gesture, independently of the video decoder.
      const rotation = (Math.max(i - 6, 0) * 5 * Math.PI) / 180;
      const distance = (50 * radius) / 60;
      const hits = await page.evaluate(
        `[window.harness.map.pickSymbol({x:${x},y:300})?.id,
          window.harness.map.pickSymbol({x:${x + distance * Math.cos(rotation)},y:${300 + distance * Math.sin(rotation)}})?.id]`
      );
      expect(hits).toEqual([0, 1]);
    }
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    // A static canvas stops producing screencast frames. Label the release
    // frames outside the measured region to keep recording the stationary dots.
    await page.evaluate(async () => {
      const label = document.createElement('output');
      label.style.cssText = 'position:fixed;top:8px;left:8px;color:white';
      document.body.append(label);
      for (let i = 1; i <= 12; i++) {
        label.textContent = 'Released · frame ' + i;
        await new Promise(requestAnimationFrame);
      }
    });
    expect(await page.evaluate('window.changes.length')).toBe(12);
  } finally {
    await call('browser_stop_video', {});
  }

  let frames = 0,
    lastX = 400,
    lastAngle = 0,
    intermediate = false;
  await decodeVideoFrames(
    file,
    'crop=280:180:330:210',
    280 * 180 * 3,
    (frame) => {
      const dots = [
        { x: 0, y: 0, count: 0 },
        { x: 0, y: 0, count: 0 },
      ];
      for (let i = 0; i < 280 * 180; i++) {
        const r = frame[3 * i],
          g = frame[3 * i + 1],
          b = frame[3 * i + 2];
        if (b < 160 || !((r > 160 && g < 85) || (r < 85 && g > 160))) continue;
        const dot = dots[r > 160 ? 0 : 1];
        dot.x += 330.5 + (i % 280);
        dot.y += 210.5 + Math.floor(i / 280);
        dot.count++;
      }
      for (const dot of dots) {
        expect(dot.count).toBeGreaterThan(80);
        dot.x /= dot.count;
        dot.y /= dot.count;
      }
      const [anchor, reference] = dots;
      const angle =
        (Math.atan2(reference.y - anchor.y, reference.x - anchor.x) * 180) /
        Math.PI;
      expect(Math.abs(anchor.y - 300)).toBeLessThan(1);
      expect(anchor.x).toBeGreaterThan(lastX - 1);
      expect(anchor.x).toBeLessThan(461);
      if (anchor.x < 459) expect(Math.abs(angle)).toBeLessThan(1);
      expect(angle).toBeGreaterThan(lastAngle - 1);
      expect(angle).toBeLessThan(31);
      if (angle > 2 && angle < 28) intermediate = true;
      lastAngle = angle;
      lastX = anchor.x;
      frames++;
    }
  );
  expect(frames).toBeGreaterThan(5);
  expect(intermediate).toBe(true);
  expect(Math.abs(lastAngle - 30)).toBeLessThan(1);
});
