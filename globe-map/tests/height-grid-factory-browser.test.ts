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
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let vite: Awaited<ReturnType<typeof createServer>>;
let server: Awaited<ReturnType<typeof createConnection>>;
let client: Client;
let outputDirectory: string;

beforeAll(async () => {
  // This lifetime check produces no historical screenshots or video assets.
  outputDirectory = await mkdtemp(
    join(tmpdir(), 'step19-height-grid-factory-browser-')
  );
  vite = await createServer({
    configFile: false,
    root: process.cwd(),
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
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
    },
    outputDir: outputDirectory,
  });
  client = new Client({ name: 'height-grid-factory', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  console.info(`Height factory runtime records: ${outputDirectory}`);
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

it.each(['scalar', 'simd'] as const)(
  'renders with a shared %s height factory and releases only the closing scope',
  async (wasm) => {
    const navigation = await client.callTool({
      name: 'browser_navigate',
      arguments: {
        url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
      },
    });
    expect(navigation.isError, JSON.stringify(navigation)).not.toBe(true);
    const output = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async () => {
      const { createTestGlobe } = await import('/tests/globe-fixture.ts');
      const { createHeightGridFactory } = await import('/src/height-grid-factory.ts');
      const canvas = window.harness.canvas;
      const factory = await createHeightGridFactory({ wasm: '${wasm}' });
      const maps = [], errors = [];
      const onError = event => errors.push(event.message || String(event.reason));
      window.addEventListener('error', onError);
      window.addEventListener('unhandledrejection', onError);
      const decode = (owner, value) => {
        const bytes = new TextEncoder().encode(String(value));
        const job = owner.createTxt(1, 1, bytes.length);
        try {
          job.write(bytes);
          while (!job.step(1, 1)) {}
          return job.take();
        } finally { job.release(); }
      };
      const rejected = operation => {
        try { operation(); return false; } catch { return true; }
      };
      const paint = async globe => {
        let rendered = 0;
        const offRender = globe.map.on('render', () => rendered++);
        const offError = globe.map.on('error', error => errors.push(error.message));
        try {
          await new Promise(resolve => {
            const offIdle = globe.map.on('idle', () => { offIdle(); resolve(); });
            globe.schedule();
          });
          return { rendered, info: globe.map.getRenderingInfo(), glError: canvas.getContext('webgl2').getError() };
        } finally { offRender(); offError(); }
      };
      const mount = async () => {
        // Omit wasm: the actual factory variant must be inherited by the map.
        const globe = await createTestGlobe(canvas, {
          heightGridFactory: factory, stars: { enabled: false },
          view: { lng: 0, lat: 0, z: 2000, bearing: 0 },
        }, undefined);
        maps.push(globe);
        return globe;
      };
      let result;
      try {
        const external = decode(factory, 42);
        const beforeMap = external.read();
        const first = await mount();
        const firstPaint = await paint(first);
        const local = decode(first.map.data.heightGrids, 7);
        const firstValues = local.read();
        first.map.release();
        const afterFirst = {
          closed: rejected(() => local.read()), external: external.read().values[0],
          memory: first.core.getElevationMemory(),
        };
        const second = await mount();
        const secondPaint = await paint(second);
        const retained = decode(second.map.data.heightGrids, 9);
        factory.release();
        const afterRoot = {
          externalClosed: rejected(() => external.read()), value: retained.read().values[0],
          newJobRejected: rejected(() => second.map.data.heightGrids.createTxt(1, 1, 1)),
          memory: second.core.getElevationMemory(),
        };
        const closedRootPaint = await paint(second);
        const gl = canvas.getContext('webgl2');
        const rendering = { version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(gl.RENDERER) };
        second.map.release();
        result = {
          factoryVariant: factory.variant, variants: [first.core.variant, second.core.variant],
          sameMemory: first.core.memory === second.core.memory,
          initial: { values: [...beforeMap.values], validity: [...beforeMap.validity] },
          firstValues: { values: [...firstValues.values], validity: [...firstValues.validity] },
          firstPaint, secondPaint, closedRootPaint, afterFirst, afterRoot, rendering,
          finalClosed: rejected(() => retained.read()), errors,
          final: {
            elevation: second.core.getElevationMemory(), atlas: second.core.getAtlasMemory(),
            requests: second.core.getRequestMemory(), composition: second.core.getCompositionMemory(),
            draw: second.core.getDrawMemory(),
          },
        };
      } finally {
        try { for (const globe of maps) globe.map.release(); }
        finally {
          factory.release();
          window.removeEventListener('error', onError);
          window.removeEventListener('unhandledrejection', onError);
        }
      }
      return result;
    }`,
      },
    });
    expect(output.isError, JSON.stringify(output)).not.toBe(true);
    const text =
      (output.content as { text?: string }[]).find((item) => item.text)?.text ??
      '';
    const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    await writeFile(
      join(outputDirectory, `${wasm}.json`),
      JSON.stringify(result, null, 2)
    );
    expect(result).toMatchObject({
      factoryVariant: wasm,
      variants: [wasm, wasm],
      sameMemory: true,
      initial: { values: [42], validity: [1] },
      firstValues: { values: [7], validity: [1] },
      afterFirst: {
        closed: true,
        external: 42,
        memory: { decoders: 0, sampleBlocks: 1, sampleReferences: 1 },
      },
      afterRoot: {
        externalClosed: true,
        value: 9,
        newJobRejected: true,
        memory: { decoders: 0, sampleBlocks: 1, sampleReferences: 1 },
      },
      finalClosed: true,
      errors: [],
    });
    expect(result.rendering.version).toContain('WebGL 2');
    for (const frame of [
      result.firstPaint,
      result.secondPaint,
      result.closedRootPaint,
    ]) {
      expect(frame.rendered).toBeGreaterThan(0);
      expect(frame.info.width).toBeGreaterThan(0);
      expect(frame.info.height).toBeGreaterThan(0);
      expect(frame.glError).toBe(0);
    }
    expect(result.final.elevation).toMatchObject({
      decoders: 0,
      sampleBlocks: 0,
      sampleReferences: 0,
      inputBytes: 0,
      sampleBytes: 0,
      metadataBytes: 0,
      currentBytes: 0,
    });
    expect(result.final.atlas.currentBytes).toBe(0);
    for (const group of [
      result.final.requests,
      result.final.composition,
      result.final.draw,
    ])
      expect(Object.values(group).every((value) => value === 0)).toBe(true);
  }
);
