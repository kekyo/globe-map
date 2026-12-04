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

it('keeps shared ground imagery continuous at multisampled geometry boundaries during camera movement', async () => {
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
      contextOptions: { viewport: { width: 800, height: 600 } },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'raster-edge', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // The software renderer finishes both initial fades and reads back four MSAA frames.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 120_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (item) => item.type === 'text'
      )?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: vite.resolvedUrls!.local[0] + 'tests/lighting.html',
    });
    const text = await call('browser_evaluate', {
      function: `async()=>{
      const h=lightingHarness,map=await h.mount({wasm:'scalar',view:{lng:0,lat:0,z:12000000,bearing:0,pitch:0},antialias:true,quality:{geometryErrorPixels:0.025}});
      const surface=await h.solid([160,120,80]);map.addLayer({id:'shared',type:'raster',source:surface.source,opacity:0.3});
      await new Promise(resolve=>{const off=map.on('idle',()=>{off();resolve();});});
      const capture=action=>new Promise(resolve=>{const off=map.on('render',()=>{off();resolve(h.sample([[400,300],[250,300],[550,300],[400,200],[400,400]]));});action();});
      const result=[];
      for(const lng of [0,0.14222222222222222,0.48,1.137777777777778])result.push({lng,pixels:await capture(()=>map.setView({lng,lat:lng/6,bearing:lng*0.75}))});
      return result;
    }`,
    });
    const results = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    await writeFile(
      'artifacts/step18-raster-edge.json',
      JSON.stringify(results, null, 2)
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-raster-edge.png',
    });
    for (const result of results)
      for (const pixel of result.pixels)
        expect(pixel, JSON.stringify(result)).toEqual([160, 120, 80, 255]);
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
