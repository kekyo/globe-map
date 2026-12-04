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
import { writeFile } from 'node:fs/promises';
import type { TerrainLocalSample } from './terrain-local-harness.ts';
type Observations = Record<
  'initial' | 'same' | 'edited' | 'idle' | 'restored',
  TerrainLocalSample
>;
type Result = Observations & { variant: string; aa: boolean };
it('keeps unchanged terrain, image UVs, textures and points while replacing a local mountain in actual WebGL', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/terrain-local.html'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  const server = await createConnection({
    capabilities: ['core', 'devtools'],
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
      contextOptions: {
        viewport: { width: 900, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'local-terrain', version: '1.0.0' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // A single evaluation can include a software-rendered frame and synchronous pixel readback.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 180_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (part) => part.type === 'text'
      )?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/terrain-local.html`,
    });
    const results: Result[] = [];
    for (const variant of ['scalar', 'simd'])
      for (const aa of [false, true]) {
        const result = { variant, aa } as Result;
        for (const [name, expression] of [
          ['initial', `mount('${variant}',${aa})`],
          ['same', 'same()'],
          ['edited', 'edit()'],
          ['idle', 'idle()'],
          ['restored', 'restore()'],
        ] as const) {
          const text = await call('browser_evaluate', {
            function: `async()=>await terrainLocal.${expression}`,
          });
          result[name] = JSON.parse(
            text.split('### Result\n')[1].split('\n###')[0]
          );
        }
        results.push(result);
      }
    await writeFile(
      'artifacts/step18-terrain-local.json',
      JSON.stringify(results, null, 2)
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-local.png',
    });
    for (const result of results) {
      const { initial, same, edited, idle, restored } = result;
      expect(initial.requests.selectCalls).toBeGreaterThan(0);
      expect(initial.images.updates).toBeGreaterThan(0);
      expect(initial.imageTotals.acceptedImages).toBe(2);
      expect(same.wholeHash).toBe(initial.wholeHash);
      for (const state of [same, idle]) {
        expect(state.geometry.createdMeshes).toBe(0);
        expect(state.packets.uvBuilds).toBe(0);
        expect(state.packets.intersectionTests).toBe(0);
        expect(state.draw.framePrepares).toBeGreaterThan(0);
        expect(state.composition.clipCalls).toBeGreaterThan(0);
        expect(state.composition.allocations).toBe(0);
        expect(state.frame).toBeDefined();
        expect(state.frame!.operations.gm_points_height_bounds).toBeUndefined();
        expect(state.frame!.operations.gm_camera_set_clip).toBeUndefined();
        expect(state.calls.gm_camera_local ?? 0).toBe(0);
        expect(state.geometry.surfaceReplaceCalls).toBe(0);
        expect(state.frame?.computedQuads).toBe(0);
        expect(state.bufferBytes).toBe(0);
        expect(state.textureBytes).toBe(0);
        expect(state.rightNotifications).toBe(0);
      }
      expect(edited.geometry.createdMeshes).toBeGreaterThan(0);
      expect(edited.geometry.createdMeshes).toBeLessThan(
        edited.rendering.tileCount
      );
      expect(edited.packets.uvBuilds).toBeGreaterThan(0);
      expect(edited.packets.uvBuilds).toBeLessThan(
        initial.packetTotals.uvBuilds
      );
      expect(edited.textureBytes).toBe(0);
      expect(edited.frame?.computedQuads).toBe(1);
      expect(edited.rightHash).toBe(initial.rightHash);
      expect(edited.wholeHash).not.toBe(initial.wholeHash);
      expect(edited.rightNotifications).toBe(0);
      expect(edited.height[1]).toEqual(initial.height[1]);
      expect(edited.height[0]!.position!.z).toBeGreaterThan(
        initial.height[0]!.position!.z + 100000
      );
      expect(edited.raw).toEqual(initial.raw);
      expect(restored.wholeHash).toBe(edited.wholeHash);
      expect(restored.bufferBytes).toBeGreaterThan(0);
      expect(restored.textureBytes).toBeGreaterThan(0);
      for (const state of [initial, same, edited, idle, restored]) {
        expect(state.errors).toEqual([]);
        expect(state.glError).toBe(0);
      }
    }
    const releasedText = await call('browser_evaluate', {
      function: '()=>terrainLocal.dispose()',
    });
    const released = JSON.parse(
      releasedText.split('### Result\n')[1].split('\n###')[0]
    );
    expect(Object.values(released.images)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(released.packets)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(Object.values(released.draw)).toEqual([0, 0]);
    expect(Object.values(released.composition)).toEqual([0, 0, 0, 0]);
  } finally {
    await call('browser_evaluate', { function: '()=>terrainLocal.dispose()' });
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
  // Each of the four rendering configurations reads back the terrain and restores its WebGL context.
}, 600_000);
