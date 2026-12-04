// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from 'vite';
import { createConnection } from '../playwright-mcp.ts';
import type { GlobeMap } from '../../src/index.ts';

const [mode, checkout, label] = process.argv.slice(2);
if (!['capture', 'replay'].includes(mode) || !checkout || !label)
  throw new Error(
    'Usage: node tests/manual/measure-mountain.ts capture|replay checkout run-name'
  );
const output = resolve('artifacts/terrain-fps'),
  wire = resolve(output, 'fuji-wire');
await mkdir(wire, { recursive: true });
const root = resolve(checkout, 'examples/osm');
const vite = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  plugins: [
    {
      name: 'mountain-camera-measurement',
      transform(code, id) {
        if (id !== resolve(root, 'main.ts')) return;
        return (
          code.replace(
            'createGlobeMap(canvas, {',
            'createGlobeMap(canvas, { cameraMotion: false,'
          ) +
          '\nObject.assign(window, { mountainCamera: map, fujiView: mountains[0].view });'
        );
      },
    },
  ],
});
const imagery = await readFile('tests/fixtures/public/tiles/0/0/0.png');
const bodies = new Map<string, Buffer>();
for (const name of await readdir(wire))
  bodies.set(name, await readFile(resolve(wire, name)));
const browser = await chromium.launch({
  headless: false,
  args: [
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--use-angle=gl',
    '--force-device-scale-factor=1',
  ],
});
const context = await browser.newContext({
  viewport: { width: 800, height: 600 },
  deviceScaleFactor: 1,
});
await context.route('https://tile.openstreetmap.org/**', async (route) => {
  await route.fulfill({ contentType: 'image/png', body: imagery });
});
const missing = new Set<string>();
await context.route(
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**',
  async (route) => {
    const url = route.request().url();
    const name = new URL(url).pathname.split('/').slice(-3).join('-');
    if (!bodies.has(name) && mode === 'capture') {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok && response.status !== 404)
        throw new Error(url + ' HTTP ' + response.status);
      const bytes = response.ok
        ? Buffer.from(await response.arrayBuffer())
        : Buffer.alloc(0);
      await writeFile(resolve(wire, name), bytes);
      bodies.set(name, bytes);
    }
    const bytes = bodies.get(name);
    if (!bytes) missing.add(name);
    await route.fulfill(
      bytes?.length
        ? { contentType: 'image/png', body: bytes }
        : { status: 204 }
    );
  }
);
// The measured mode is the demo's default raster layer.
await context.route(
  (url) => url.pathname.endsWith('tilejson.json') || url.pathname === '/osm',
  async (route) => {
    await route.fulfill({
      json: {
        tilejson: '3.0.0',
        tiles: ['https://unused.test/{z}/{x}/{y}'],
        maxzoom: 0,
      },
    });
  }
);
const server = await createConnection(
  { capabilities: ['core'], outputDir: output, timeouts: { action: 180_000 } },
  async () => context
);
const client = new Client({ name: 'mountain-terrain-frames', version: '1' });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: 240_000,
  });
  const answer = (result.content as { text: string }[])[0].text;
  if (result.isError) throw new Error(answer);
  return answer;
};
const measure = async (terrain: boolean) => {
  const { mountainCamera: map, fujiView: pose } = window as unknown as {
    mountainCamera: GlobeMap;
    fujiView: ReturnType<GlobeMap['getView']>;
  };
  const canvas = document.querySelector('canvas')!;
  const gl = canvas.getContext('webgl2')!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(
    gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  );
  const wait = (event: 'idle' | 'render', change: () => void) =>
    new Promise<void>((done) => {
      const off = map.on(event, () => {
        off();
        done();
      });
      change();
    });
  await wait('idle', () => map.setView(pose));
  const picked = () =>
    map.pickSurface({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 })
      ?.z;
  let firstReliefMs: number | undefined;
  let readyMs: number | undefined;
  if (terrain) {
    const start = performance.now();
    const off = map.on('render', () => {
      if (firstReliefMs === undefined && (picked() ?? 0) > 900)
        firstReliefMs = performance.now() - start;
    });
    try {
      const preset =
        document.querySelector<HTMLSelectElement>('#mountain-view')!;
      preset.value = 'fuji';
      preset.dispatchEvent(new Event('change'));
      for (;;) {
        await new Promise(requestAnimationFrame);
        const status = document.querySelector('#terrain-status')!.textContent;
        if (status.includes('could not') || performance.now() - start > 90000)
          throw Error('Fuji terrain: ' + status);
        if (firstReliefMs !== undefined && !status) break;
      }
      await wait('idle', () => map.resize());
      readyMs = performance.now() - start;
    } finally {
      off();
    }
  }
  const height = picked();
  const frames: number[] = [];
  for (let i = 0; i < 64; ++i) {
    await wait('render', () => map.setView({ bearing: 0.1 * ((i % 16) + 1) }));
    if (i >= 4) frames.push(performance.now());
  }
  const intervals = frames
    .slice(1)
    .map((n, i) => n - frames[i])
    .sort((a, b) => a - b);
  // Read only after the timed rotation, at the same settled preset in both builds.
  await wait('idle', () => map.setView(pose));
  const pixels = new Uint8Array(
    gl.drawingBufferWidth * gl.drawingBufferHeight * 4
  );
  const off = map.on('render', () =>
    gl.readPixels(
      0,
      0,
      gl.drawingBufferWidth,
      gl.drawingBufferHeight,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels
    )
  );
  try {
    await wait('render', () => map.resize());
  } finally {
    off();
  }
  const digest = await crypto.subtle.digest('SHA-256', pixels);
  return {
    terrain,
    renderer,
    height,
    frameSha256: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join(''),
    firstReliefMs,
    readyMs,
    fps: ((frames.length - 1) * 1000) / (frames.at(-1)! - frames[0]),
    intervalP95Ms: intervals[Math.ceil(intervals.length * 0.95) - 1],
  };
};
try {
  await vite.listen();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const trials = [];
  for (let round = 0; round < (mode === 'capture' ? 1 : 3); ++round) {
    for (const terrain of [false, true]) {
      await call('browser_navigate', {
        url: vite.resolvedUrls!.local[0] + '?trial=' + round + '-' + terrain,
      });
      await call('browser_evaluate', {
        function:
          'async()=>{while(!window.mountainCamera)await new Promise(requestAnimationFrame);return true;}',
      });
      const answer = await call('browser_evaluate', {
        function:
          'async()=>await (' + measure.toString() + ')(' + terrain + ')',
      });
      const values = JSON.parse(
        answer.split('### Result\n')[1].split('\n###')[0]
      );
      if (round === 0 && terrain)
        await call('browser_take_screenshot', {
          filename: resolve(output, 'fuji-' + label + '.png'),
        });
      if (missing.size)
        throw Error('Unrecorded relief tiles: ' + [...missing].join(', '));
      console.log(JSON.stringify(values));
      trials.push(values);
      await writeFile(
        resolve(output, 'fuji-' + label + '.json'),
        JSON.stringify(trials, null, 2) + '\n'
      );
    }
  }
} finally {
  await client.close();
  await server.close();
  await browser.close();
  await vite.close();
}
