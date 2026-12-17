// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium } from 'playwright';
import type { GlobeView } from '../src/types.ts';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { resolve } from 'node:path';

let vite: ViteDevServer;
let server: Server;
let client: Client;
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
const evaluate = async <T>(code: string): Promise<T> => {
  const text = await call('browser_evaluate', { function: code });
  return JSON.parse(text.split('### Result\n')[1].split('\n###')[0]) as T;
};
beforeAll(async () => {
  vite = await createServer({
    configFile: false,
    server: { host: '127.0.0.1', port: 0 },
    optimizeDeps: { noDiscovery: true },
  });
  await vite.listen();
  server = await createConnection({
    capabilities: ['core', 'vision'],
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
  client = new Client({ name: 'embedded-canvas-tests', version: '1.0.0' });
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

it.each([
  {
    name: 'plain',
    css: '',
    insetX: 0,
    insetY: 0,
    width: 480,
    height: 320,
    scaleX: 1,
    scaleY: 1,
  },
  {
    name: 'bordered and scaled',
    css: 'border: 12px solid #268; transform: scale(1.25, 0.9)',
    insetX: 12,
    insetY: 12,
    width: 480,
    height: 320,
    scaleX: 1.25,
    scaleY: 0.9,
  },
  {
    name: 'padded content-box',
    css: 'border: 6px solid #268; padding: 14px 30px 22px 10px',
    insetX: 16,
    insetY: 20,
    width: 480,
    height: 320,
    scaleX: 1,
    scaleY: 1,
  },
  {
    name: 'padded border-box',
    css: 'box-sizing: border-box; border: 6px solid #268; padding: 14px 30px 22px 10px',
    insetX: 16,
    insetY: 20,
    width: 428,
    height: 272,
    scaleX: 1,
    scaleY: 1,
  },
])(
  'keeps rendering and gestures in the content area of an embedded $name canvas',
  async ({ name, css, insetX, insetY, width, height, scaleX, scaleY }) => {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/embedded-canvas.html',
    });
    await call('browser_evaluate', {
      function: `async () => {
    await import('/tests/embedded-canvas.ts');
    const h = embedded;
    h.canvas.style.cssText = ${JSON.stringify(css)};
    scrollTo(0, 80);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await h.paint();
  }`,
    });
    const origin = await evaluate<{ x: number; y: number }>(`() => {
    const r = embedded.canvas.getBoundingClientRect();
    return { x: r.left + ${insetX * scaleX}, y: r.top + ${insetY * scaleY} };
  }`);
    const start = { x: width / 2 + 24, y: height / 2 - 20 };
    const end = { x: start.x + 35, y: start.y + 18 };
    await call('browser_evaluate', {
      function: `() => {
    const h = embedded;
    h.anchor = h.map.unproject(${JSON.stringify(start)});
    if (!h.anchor) throw new Error('Missing grabbed surface point');
  }`,
    });
    await call('browser_mouse_drag_xy', {
      startX: origin.x + start.x * scaleX,
      startY: origin.y + start.y * scaleY,
      endX: origin.x + end.x * scaleX,
      endY: origin.y + end.y * scaleY,
    });
    const dragged = await evaluate<{ x: number; y: number }>(
      '() => embedded.map.project(embedded.anchor)'
    );
    expect(dragged.x).toBeCloseTo(end.x, 4);
    expect(dragged.y).toBeCloseTo(end.y, 4);
    const beforeZoom = await evaluate<number>('() => embedded.map.getView().z');
    // Chromium reports wheel coordinates as integers even when pointer moves
    // retain subpixel coordinates on a transformed canvas.
    const wheelX = Math.round(origin.x + end.x * scaleX);
    const wheelY = Math.round(origin.y + end.y * scaleY);
    const zoomPoint = {
      x: (wheelX - origin.x) / scaleX,
      y: (wheelY - origin.y) / scaleY,
    };
    await call('browser_mouse_move_xy', { x: wheelX, y: wheelY });
    await call('browser_evaluate', {
      function: `() => { embedded.anchor = embedded.map.unproject(${JSON.stringify(zoomPoint)}); }`,
    });
    await call('browser_mouse_wheel', { deltaX: 0, deltaY: -120 });
    const zoomed = await evaluate<{
      x: number;
      y: number;
      z: number;
      scroll: number;
    }>(`async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const h = embedded;
    return { ...h.map.project(h.anchor), z: h.map.getView().z, scroll: scrollY };
  }`);
    expect(zoomed.z).toBeLessThan(beforeZoom);
    expect(zoomed.x).toBeCloseTo(zoomPoint.x, 4);
    expect(zoomed.y).toBeCloseTo(zoomPoint.y, 4);
    expect(zoomed.scroll).toBe(80);

    // A real captured pointer supplies the ID; MCP cannot hold Shift across pointer tools.
    await call('browser_evaluate', {
      function: `() => {
      embedded.canvas.addEventListener('pointerdown', event => Object.defineProperty(event,'shiftKey',{value:true}), {capture:true,once:true});
      embedded.canvas.addEventListener('pointerdown', event => {
        embedded.rotationStart = { x: event.clientX, y: event.clientY };
      }, { once: true });
    }`,
    });
    await call('browser_mouse_move_xy', {
      x: origin.x + (width / 2) * scaleX,
      y: origin.y + (height / 2 - 60) * scaleY,
    });
    await call('browser_mouse_down', {});
    const rotation = await evaluate<{
      before: number;
      after: number;
      pitch: number;
      x: number;
      y: number;
    }>(`() => {
    const h = embedded, before = h.map.getView().bearing;
    const anchor = h.map.unproject({ x: ${width / 2}, y: ${height / 2 - 60} });
    h.canvas.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: h.pointerId, pointerType: 'mouse', isPrimary: true, buttons: 1, shiftKey: true,
      // Reuse the received Y to keep the synthetic move exactly horizontal.
      clientX: h.rotationStart.x + ${60 * scaleX}, clientY: h.rotationStart.y,
    }));
    return { before, after: h.map.getView().bearing, pitch: h.map.getView().pitch, ...h.map.project(anchor) };
  }`);
    await call('browser_mouse_up', {});
    expect(rotation.after).toBeCloseTo(rotation.before - 45, 5);
    expect(rotation.pitch).toBe(0);
    expect(rotation.x).toBeCloseTo(width / 2 + 60 * Math.sin(Math.PI / 4), 4);
    expect(rotation.y).toBeCloseTo(height / 2 - 60 * Math.cos(Math.PI / 4), 4);

    const rendering = await evaluate<{
      buffer: number[];
      center: { x: number; y: number };
      pixel: number[];
      other: unknown;
      initial: unknown;
    }>(`async () => {
    const h = embedded, gl = h.canvas.getContext('webgl2');
    const pixel = await new Promise(resolve => {
      const off = h.map.on('render', () => {
        off(); const rgba = new Uint8Array(4);
        gl.readPixels(h.canvas.width / 2, h.canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        resolve([...rgba]);
      }); h.map.setView(h.map.getView());
    });
    return { buffer: [h.canvas.width, h.canvas.height], center: h.map.project(h.map.getView()), pixel, other: h.other.getView(), initial: h.initial };
  }`);
    expect(rendering.buffer).toEqual([width * 2, height * 2]);
    expect(rendering.center.x).toBeCloseTo(width / 2, 5);
    expect(rendering.center.y).toBeCloseTo(height / 2, 5);
    expect(rendering.pixel[3]).toBe(255);
    expect(Math.max(...rendering.pixel.slice(0, 3))).toBeGreaterThan(30);
    expect(rendering.other).toEqual(rendering.initial);
    await call('browser_take_screenshot', {
      filename: 'artifacts/embedded-' + name.replaceAll(' ', '-') + '.png',
    });
  }
);

it('leaves page controls and scrolling usable, isolates maps, and releases a drag outside the canvas', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/embedded-canvas.html',
  });
  await call('browser_evaluate', {
    function:
      "async () => { await import('/tests/embedded-canvas.ts'); await embedded.paint(); }",
  });
  await call('browser_click', { target: '#outside' });
  await call('browser_mouse_drag_xy', {
    startX: 40,
    startY: 200,
    endX: 80,
    endY: 240,
  });
  await call('browser_mouse_wheel', { deltaX: 0, deltaY: 160 });
  await call('browser_evaluate', {
    function: `async () => {
    while (scrollY === 0) await new Promise(requestAnimationFrame);
    const h = embedded;
    if (h.clicks !== 1) throw new Error('Page button was intercepted');
    if ([h.map.getView(), h.other.getView()].some(view => Object.entries(h.initial).some(([key, value]) => view[key] !== value)))
      throw new Error('Input outside the canvases changed a map');
    scrollTo(0, 80);
    await new Promise(requestAnimationFrame);
  }`,
  });

  const origin = await evaluate<{ x: number; y: number }>(`() => {
    const r = embedded.canvas.getBoundingClientRect();
    return { x: r.left, y: r.top };
  }`);
  await call('browser_mouse_move_xy', { x: origin.x + 240, y: origin.y + 160 });
  await call('browser_mouse_down', {});
  await call('browser_mouse_move_xy', { x: origin.x + 520, y: origin.y + 160 });
  await call('browser_evaluate', {
    function: `() => {
    const h = embedded;
    if (!h.canvas.hasPointerCapture(h.pointerId)) throw new Error('Drag lost capture outside the canvas');
    if (h.map.getView().lng === h.initial.lng) throw new Error('Drag stopped at the canvas edge');
    if (Object.entries(h.initial).some(([key, value]) => h.other.getView()[key] !== value)) throw new Error('Drag affected the other map');
    h.releasedView = h.map.getView();
  }`,
  });
  await call('browser_mouse_up', {});
  await call('browser_mouse_move_xy', { x: origin.x + 220, y: origin.y + 120 });
  await call('browser_evaluate', {
    function: `() => {
    const h = embedded;
    if (h.canvas.hasPointerCapture(h.pointerId) || h.canvas.style.cursor !== 'default') throw new Error('Capture was not released');
    if (JSON.stringify(h.map.getView()) !== JSON.stringify(h.releasedView)) throw new Error('Drag continued after release outside');
  }`,
  });
  const otherCenter = await evaluate<{ x: number; y: number }>(`() => {
    const r = embedded.otherCanvas.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }`);
  await call('browser_mouse_move_xy', otherCenter);
  await call('browser_mouse_wheel', { deltaX: 0, deltaY: -120 });
  await call('browser_evaluate', {
    function: `async () => {
    const h = embedded;
    while (h.other.getView().z === h.initial.z) await new Promise(requestAnimationFrame);
    if (h.other.getView().z >= h.initial.z) throw new Error('Other canvas did not zoom');
    if (JSON.stringify(h.map.getView()) !== JSON.stringify(h.releasedView)) throw new Error('Zoom affected both maps');
    if (scrollY !== 80) throw new Error('Zoom scrolled the page');
  }`,
  });
});

it('automatically follows parent resizing and accepts gestures after the canvas moves on the page', async () => {
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/embedded-canvas.html',
  });
  await call('browser_evaluate', {
    function:
      "async () => { await import('/tests/embedded-canvas.ts'); await embedded.paint(); }",
  });
  const resized = await evaluate<{
    buffer: number[];
    center: { x: number; y: number };
    viewport: number[];
  }>(`async () => {
    const h = embedded, panel = document.querySelector('#panel');
    // No window resize event or explicit map.resize(): only the parent changes.
    await new Promise(resolve => {
      const off = h.map.on('render', () => {
        if (h.canvas.width !== 800 || h.canvas.height !== 520) return;
        off(); resolve();
      });
      panel.style.width = '400px'; panel.style.height = '260px';
      document.querySelector('main').style.marginLeft = '260px';
    });
    scrollTo(0, 100); await new Promise(requestAnimationFrame);
    h.anchor = h.map.unproject({ x: 210, y: 120 });
    return { buffer: [h.canvas.width, h.canvas.height], center: h.map.project(h.initial), viewport: [innerWidth, innerHeight] };
  }`);
  expect(resized.buffer).toEqual([800, 520]);
  expect(resized.center.x).toBeCloseTo(200, 5);
  expect(resized.center.y).toBeCloseTo(130, 5);
  expect(resized.viewport).toEqual([1200, 800]);
  await call('browser_mouse_drag_xy', {
    startX: 470,
    startY: 180,
    endX: 500,
    endY: 200,
  });
  const projected = await evaluate<{ x: number; y: number }>(
    '() => embedded.map.project(embedded.anchor)'
  );
  expect(projected.x).toBeCloseTo(240, 5);
  expect(projected.y).toBeCloseTo(140, 5);
  await call('browser_take_screenshot', {
    filename: 'artifacts/embedded-resized.png',
  });
});

it('lets the browser scroll with one finger and isolates two-finger gestures on embedded maps', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const context = await browser.newContext({
      hasTouch: true,
      viewport: { width: 1080, height: 700 },
    });
    const page = await context.newPage();
    await page.goto(
      vite.resolvedUrls!.local[0] + 'tests/embedded-canvas.html?cooperative'
    );
    await page.waitForFunction('!!window.embedded');
    const session = await context.newCDPSession(page);
    const send = async (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      ...positions: [number, number][]
    ) => {
      await session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: positions.map(([x, y], i) => ({ x, y, id: i + 1 })),
      });
      await page.evaluate(() => new Promise(requestAnimationFrame));
    };
    const read = () => page.evaluate<GlobeView>('embedded.map.getView()');
    const before = await read();
    await page.evaluate(
      `embedded.canvas.addEventListener('pointercancel',()=>window.cancelled=true);document.addEventListener('scrollend',()=>window.scrolled=true)`
    );
    await send('touchStart', [400, 400]);
    await send('touchMove', [400, 390]);
    await send('touchMove', [400, 350]);
    await page.waitForFunction('scrollY>0 && window.cancelled');
    await send('touchStart', [400, 350], [510, 350]);
    await send('touchMove', [360, 300], [560, 300]);
    await send('touchEnd');
    expect(await read()).toEqual(before);
    // Start a fresh gesture after the browser has finished its scroll.
    await page.waitForFunction('window.scrolled');
    await page.evaluate(() => scrollTo(0, 0));
    await send('touchStart', [350, 340], [470, 340]);
    await send('touchMove', [350, 300], [470, 300]);
    const pan = await read();
    expect(pan.lat).not.toBe(before.lat);
    expect(pan.pitch).toBe(0);
    expect(pan.bearing).toBe(before.bearing);
    await send('touchMove', [290, 300], [530, 300]);
    expect((await read()).z).toBeCloseTo(before.z / 2, 2);
    await send('touchMove', [330, 240], [490, 360]);
    expect((await read()).bearing).toBeCloseTo(before.bearing - 21.8699, 2);
    await send('touchEnd');
    expect(await page.evaluate(() => scrollY)).toBe(0);
    expect(await page.evaluate('embedded.other.getView()')).toEqual(before);
    await send('touchStart', [65, 10]);
    await send('touchEnd');
    await page.waitForFunction('embedded.clicks===1');
    await send('touchStart', [850, 250]);
    await send('touchMove', [890, 250]);
    await send('touchEnd');
    expect(await page.evaluate('embedded.other.getView().lng')).not.toBe(
      before.lng
    );
    await page.evaluate('embedded.controls.release()');
    expect(
      await page.evaluate('getComputedStyle(embedded.canvas).touchAction')
    ).toBe('auto');
  } finally {
    await browser.close();
  }
});
