// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createConnection } from '@playwright/mcp';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { build, preview } from 'vite';
import { expect, it, onTestFinished } from 'vitest';
import { stationTile } from './station-tile.ts';

it('zooms and switches between credited raster and Shortbread tiles in the OSM demo', async () => {
  const config = {
    root: resolve('../examples/osm'),
    build: { outDir: resolve('artifacts/osm-demo/site'), emptyOutDir: true },
  };
  await build(config);
  const vite = await preview({
    ...config,
    base: '/globe-map/osm/',
    preview: { host: '127.0.0.1', port: 0 },
  });
  onTestFinished(() => vite.close());

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  onTestFinished(() => browser.close());
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 720, height: 460 },
  });
  const tile = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#ff00ff' },
  })
    .png()
    .toBuffer();
  await context.route('https://tile.openstreetmap.org/**', async (route) => {
    await route.fulfill({
      contentType: 'image/png',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: tile,
    });
  });

  // Recorded OSMF Shortbread world tile. Map data © OpenStreetMap contributors.
  const ocean = await readFile(
    new URL('./fixtures/mvt/shortbread-world.mvt', import.meta.url)
  );
  const vectorRequests: string[] = [];
  let station = false;
  // The north-facing reset view looks at this point in front of the camera.
  const longitude = 136.88515,
    latitude = 35.16999,
    tiles = 2 ** 14;
  const u = ((longitude + 180) / 360) * tiles;
  const v =
    ((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) *
    tiles;
  const detail = stationTile((u % 1) * 4096, (v % 1) * 4096);
  await context.route('https://vector.openstreetmap.org/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    vectorRequests.push(path);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (path === '/shortbread_v1/tilejson.json') {
      await route.fulfill({
        headers,
        json: {
          tilejson: '3.0.0',
          attribution:
            '<a href="/survey-credit">Shortbread survey</a> and local contributors',
          minzoom: 0,
          maxzoom: station ? 14 : 0,
          tiles: ['./{z}/{x}/{y}.mvt'],
        },
      });
    } else if (path === '/shortbread_v1/0/0/0.mvt') {
      await route.fulfill({
        headers,
        contentType: 'application/vnd.mapbox-vector-tile',
        body: ocean,
      });
    } else if (station) {
      await route.fulfill({
        headers,
        contentType: 'application/vnd.mapbox-vector-tile',
        body:
          path === `/shortbread_v1/14/${Math.floor(u)}/${Math.floor(v)}.mvt`
            ? Buffer.from(detail)
            : Buffer.alloc(0),
      });
    } else await route.fulfill({ status: 404, headers });
  });

  const server = await createConnection(
    {
      capabilities: ['core', 'vision'],
      outputDir: resolve('artifacts/osm-demo'),
    },
    async () => context
  );
  onTestFinished(() => server.close());
  const client = new Client({ name: 'osm-demo', version: '1' });
  onTestFinished(() => client.close());
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as CallToolResult;
    if (result.isError) throw new Error(JSON.stringify(result.content));
    return result.content;
  };
  await call('browser_navigate', { url: vite.resolvedUrls!.local[0] });
  await call('browser_wait_for', { text: '© OpenStreetMap contributors' });
  const snapshot = (await call('browser_snapshot', {})).find(
    (item) => item.type === 'text'
  );
  const { stdout: version } = await promisify(execFile)('screw-up', [
    'format',
    '--no-wds',
    '-e',
    '{version}',
  ]);
  expect(snapshot?.text).toContain(
    `link "globe-map ${version.trim()} - OpenStreetMap"`
  );
  expect(snapshot?.text).toContain('link "© OpenStreetMap contributors"');
  expect(snapshot?.text).toContain('https://www.openstreetmap.org/copyright');

  expect(snapshot?.text).toContain('combobox "Map type"');
  for (const label of [
    'Raster tiles',
    'Vector tiles (light)',
    'Vector tiles (dark)',
  ])
    expect(snapshot?.text).toContain(label);
  expect(snapshot?.text).not.toContain('Missing heights use building density.');
  const layout = (
    await call('browser_evaluate', {
      function: `() => {
        const mountain = document.querySelector('#mountain-view');
        const label = document.createRange();
        label.selectNodeContents(mountain.labels[0]);
        const text = label.getBoundingClientRect();
        const left = mountain.getBoundingClientRect().left;
        const width = document.querySelector('#selection').offsetWidth;
        const rules = [...document.querySelectorAll('.tile-control hr')];
        return {
          separators: rules.filter(r => r.offsetHeight && r.offsetWidth >= width).length,
          aligned: document.querySelector('#tile-type').getBoundingClientRect().left === left,
          compact: left > text.right && left - text.right < text.height
        };
      }`,
    })
  ).find((part) => part.type === 'text')!;
  expect(
    JSON.parse(layout.text.split('### Result\n')[1].split('\n###')[0])
  ).toEqual({ separators: 3, aligned: true, compact: true });
  const language = await call('browser_evaluate', {
    function:
      "() => [document.documentElement.lang, document.querySelector('canvas').getAttribute('aria-label')].join('|')",
  });
  expect(language[0]).toMatchObject({
    text: expect.stringContaining('en|OpenStreetMap globe'),
  });
  const hasTileAt = async (x: number, y: number) => {
    const contents = await call('browser_take_screenshot', { type: 'png' });
    const image = contents.find((item) => item.type === 'image')!;
    const [red, green, blue] = await sharp(Buffer.from(image.data, 'base64'))
      .extract({ left: x, top: y, width: 1, height: 1 })
      .raw()
      .toBuffer();
    return red > 100 && green < 10 && blue > 100;
  };
  await expect.poll(() => hasTileAt(360, 230)).toBe(true);
  expect(await hasTileAt(590, 230)).toBe(false);
  const page = context.pages()[0],
    touch = await context.newCDPSession(page);
  const location = () =>
    page.evaluate(
      () => document.querySelector<HTMLOutputElement>('#selection')!.value
    );
  const prompt = await location();
  // Keep the primary contact fixed and return to the same view before lifting.
  for (const [i, x] of [460, 510, 460].entries()) {
    await touch.send('Input.dispatchTouchEvent', {
      type: i ? 'touchMove' : 'touchStart',
      touchPoints: [
        { id: 1, x: 360, y: 230 },
        { id: 2, x, y: 230 },
      ],
    });
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  expect(await location()).toBe(prompt);
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ id: 1, x: 395, y: 230 }],
  });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await expect.poll(location).toContain('Surface height');
  const tapped = await location();
  await call('browser_mouse_click_xy', { x: 360, y: 230 });
  expect(await location()).not.toBe(tapped);
  const selection = () =>
    call('browser_evaluate', {
      function: "() => document.querySelector('#selection')?.textContent",
    });
  const selected = await selection();
  expect(selected[0]).toMatchObject({
    text: expect.stringContaining('Surface height 0.0 m'),
  });
  await call('browser_mouse_move_xy', { x: 370, y: 232 });
  await call('browser_mouse_down', {});
  await call('browser_mouse_move_xy', { x: 388, y: 232 });
  await call('browser_mouse_move_xy', { x: 370, y: 232 });
  await call('browser_mouse_up', {});
  expect(await selection()).toEqual(selected);
  await call('browser_mouse_move_xy', { x: 360, y: 230 });
  await call('browser_mouse_wheel', { deltaX: 0, deltaY: -420 });
  await expect.poll(() => hasTileAt(590, 230)).toBe(true);
  expect(vectorRequests).toEqual([]);
  const choose = async (value: string) =>
    await call('browser_select_option', {
      target: '#tile-type',
      values: [value],
    });
  await choose('vector');
  await expect
    .poll(
      async () => {
        const contents = await call('browser_take_screenshot', { type: 'png' });
        const image = contents.find((item) => item.type === 'image')!;
        // The view covers East Asia. Distinguish ocean and mainland from the magenta raster and the space background.
        const pixels = await sharp(Buffer.from(image.data, 'base64'))
          .extract({ left: 160, top: 130, width: 400, height: 200 })
          .resize(100, 50)
          .removeAlpha()
          .raw()
          .toBuffer();
        let water = 0,
          land = 0;
        for (let i = 0; i < pixels.length; i += 3) {
          const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
          if (b > r + 30 && g > r + 15) water++;
          if (r > b + 4 && g > b + 2 && r > 50) land++;
        }
        return water > 100 && land > 100;
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  expect(vectorRequests).toEqual([
    '/shortbread_v1/tilejson.json',
    '/shortbread_v1/0/0/0.mvt',
  ]);
  const vectorSnapshot = (await call('browser_snapshot', {})).find(
    (item) => item.type === 'text'
  );
  expect(vectorSnapshot?.text).toContain('link "Shortbread survey"');
  expect(vectorSnapshot?.text).toContain(
    'https://vector.openstreetmap.org/survey-credit'
  );
  expect(vectorSnapshot?.text).toContain('and local contributors');
  expect(vectorSnapshot?.text).not.toContain('© OpenStreetMap contributors');
  expect(vectorSnapshot?.text).toContain(
    'Missing heights use building density.'
  );
  await call('browser_take_screenshot', {
    type: 'png',
    filename: resolve('artifacts/osm-demo/osm-vector.png'),
  });
  const centerBrightness = async () => {
    const contents = await call('browser_take_screenshot', { type: 'png' });
    const image = contents.find((item) => item.type === 'image')!;
    const { channels } = await sharp(Buffer.from(image.data, 'base64'))
      .extract({ left: 310, top: 180, width: 100, height: 100 })
      .removeAlpha()
      .stats();
    return channels.slice(0, 3).reduce((sum, c) => sum + c.mean, 0) / 3;
  };
  const light = await centerBrightness();
  await choose('vector-dark');
  await expect
    .poll(centerBrightness, { timeout: 60_000 })
    .toBeLessThan(light * 0.6);
  expect(vectorRequests).toEqual([
    '/shortbread_v1/tilejson.json',
    '/shortbread_v1/0/0/0.mvt',
  ]);
  await choose('raster');
  await expect.poll(() => hasTileAt(590, 230)).toBe(true);
  const rasterSnapshot = (await call('browser_snapshot', {})).find(
    (item) => item.type === 'text'
  );
  expect(rasterSnapshot?.text).toContain('link "© OpenStreetMap contributors"');
  expect(rasterSnapshot?.text).not.toContain('Shortbread survey');
  station = true;
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + '?station',
  });
  await choose('vector');
  await call('browser_click', { target: '#station-view' });
  const inspectStation = async () => {
    await call('browser_mouse_click_xy', { x: 360, y: 230 });
    return (await selection())[0];
  };
  await expect.poll(inspectStation, { timeout: 60000 }).toMatchObject({
    text: expect.stringMatching(/Configured height: [0-9.]+ m \(estimated\)/),
  });
  expect((await selection())[0]).toMatchObject({
    text: expect.stringContaining('9007199254740993'),
  });
  const readIds = async () => {
    const item = (await selection()).find((part) => part.type === 'text')!;
    const content: string = JSON.parse(
      item.text.split('### Result\n')[1].split('\n###')[0]
    );
    return content
      .split('\n')
      .filter(
        (line) =>
          line.startsWith('Footprint ID:') ||
          line.startsWith('Tile feature ID:')
      );
  };
  await expect.poll(location).toContain('Symbol · pois');
  const first = await readIds();
  expect(first).toEqual([
    expect.stringMatching(/^Footprint ID: .+/),
    expect.stringMatching(/^Tile feature ID: .+/),
  ]);
  const secondBuilding = { x: 479, y: 303 };
  await call('browser_mouse_click_xy', secondBuilding);
  const second = await readIds();
  expect(second[1]).toBe(first[1]);
  expect(second[0]).toMatch(/^Footprint ID: .+/);
  expect(second[0]).not.toBe(first[0]);
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ id: 1, x: 360, y: 230 }],
  });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await expect.poll(location).toContain('Symbol · pois');
  expect(await readIds()).toEqual(first);
  await call('browser_evaluate', {
    function: `() => {
    const gl=document.querySelector('canvas').getContext('webgl2');
    const viewport=gl.viewport.bind(gl);
    gl.viewport=(x,y,w,h)=>{
      if(gl.getParameter(gl.DRAW_BUFFER0)===gl.NONE) window.shadowSize=w;
      viewport(x,y,w,h);
    };
  }`,
  });
  for (const size of [2048, 1024]) {
    await call('browser_click', { target: '#high-quality-shadows' });
    await expect
      .poll(
        async () =>
          (
            await call('browser_evaluate', {
              function: '() => window.shadowSize',
            })
          )[0]
      )
      .toMatchObject({
        text: expect.stringContaining('### Result\n' + size + '\n'),
      });
  }
  await call('browser_click', { target: '#cast-shadows' });
  expect(
    (
      await call('browser_evaluate', {
        function:
          "() => document.querySelector('#high-quality-shadows').disabled",
      })
    )[0]
  ).toMatchObject({ text: expect.stringContaining('true') });
  await call('browser_click', { target: '#cast-shadows' });
  await call('browser_click', { target: '#building-heights' });
  await expect
    .poll(inspectStation, { timeout: 60000 })
    .toMatchObject({ text: expect.stringContaining('Flat footprint') });
  expect(await readIds()).toEqual(first);
  await call('browser_mouse_click_xy', secondBuilding);
  expect(await readIds()).toEqual(second);
  await choose('raster');
  await expect.poll(inspectStation).toMatchObject({
    text: expect.stringContaining('Surface height 0.0 m'),
  });
  await choose('vector');
  await expect.poll(inspectStation).toMatchObject({
    text: expect.stringContaining('Flat footprint'),
  });
  expect(await readIds()).toEqual(first);
  expect(
    (
      await call('browser_evaluate', {
        function:
          "() => ['building-shading','cast-shadows','high-quality-shadows'].every(id => document.getElementById(id).disabled)",
      })
    )[0]
  ).toMatchObject({ text: expect.stringContaining('true') });
  await call('browser_click', { target: '#label-overlay' });
  await call('browser_take_screenshot', {
    type: 'png',
    filename: resolve('artifacts/osm-demo/station-inspector.png'),
  });
  const messages = (
    await call('browser_console_messages', { level: 'error' })
  ).find((item) => item.type === 'text');
  expect(messages?.text).toContain('Errors: 0');
});
