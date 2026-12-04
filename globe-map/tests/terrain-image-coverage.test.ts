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

it('covers every terrain sample with opaque imagery across steep mixed-resolution triangles', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/terrain.html'),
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
        viewport: { width: 1000, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({
      name: 'terrain-image-coverage',
      version: '1.0.0',
    }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    // Software MSAA can take over a minute to render and read a full framebuffer.
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 360_000,
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (v) => v.type === 'text'
      )?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/terrain.html`,
    });
    const results = [];
    for (const wasm of ['scalar', 'simd'])
      for (const antialias of [false, true]) {
        const text = await call('browser_evaluate', {
          function: `async()=>{
        const h=terrainHarness;await h.ready;await h.mount('${wasm}',${antialias});
        await h.navigation(0,0,'ready','equirectangular');
        const opaque=await h.view({lng:0,lat:0,z:140000,bearing:0,pitch:0});
        await h.layers(false,false);h.map.getLayer('green').setState({visible:false});const alpha=await h.flush();
        const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2'),bytes=new Uint8Array(canvas.width*canvas.height*4);
        gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        let alphaErrors=0;const colors=new Set();
        for(let i=0;i<bytes.length;i+=4)if(bytes[i]!==128||bytes[i+1]!==16||bytes[i+2]!==32||bytes[i+3]!==255){alphaErrors++;if(colors.size<16)colors.add(Array.from(bytes.slice(i,i+4)).join(','));}
        return {wasm:'${wasm}',antialias:${antialias},opaque,alpha,alphaErrors,colors:Array.from(colors)};
      }`,
        });
        const result = JSON.parse(
          text.split('### Result\n')[1].split('\n###')[0]
        );
        results.push(result);
        await writeFile(
          'artifacts/step18-terrain-image-coverage.json',
          JSON.stringify(results, null, 2)
        );
        expect(result.opaque.skyPixels).toBe(0);
        expect(result.opaque.opaqueImageErrors).toBe(0);
        expect(result.opaque.errors).toEqual([]);
        expect(result.opaque.glError).toBe(0);
        expect(result.alphaErrors, JSON.stringify(result.colors)).toBe(0);
        expect(result.alpha.errors).toEqual([]);
        expect(result.alpha.glError).toBe(0);
      }
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-image-coverage.png',
    });
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
  // The four Wasm and antialias combinations each inspect the complete framebuffer.
}, 360_000);
