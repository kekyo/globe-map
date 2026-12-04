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
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

it('covers every terrain sample with an opaque image when depth and color use the same surface', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/height.html'),
    server: { host: '127.0.0.1', port: 0, hmr: false },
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
      contextOptions: {
        viewport: { width: 820, height: 1050 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'terrain-depth-coverage', version: '1' }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  const evaluate = async (body: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: body }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/height.html`,
    });
    const cases = [];
    for (const variant of ['scalar', 'simd']) {
      const result = await evaluate(`async()=>{
        await heightHarness.ready;await heightHarness.mount('${variant}');
        await heightHarness.measureTerrain({count:10000,terrain:'rough',motion:'camera',cloud:5000});
        const gl=document.querySelector('canvas').getContext('webgl2'),pixels=new Uint8Array(800*600*4);
        gl.readPixels(0,0,800,600,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const uncovered=[];
        for(let i=0;i<pixels.length;i+=4){
          const ground=pixels[i]===40&&pixels[i+1]===75&&pixels[i+2]===90;
          const icon=pixels[i]===212&&pixels[i+1]===15&&pixels[i+2]===18;
          if(!ground&&!icon)uncovered.push({x:(i/4)%800,y:599-Math.floor(i/4/800),rgba:[...pixels.slice(i,i+4)]});
        }
        await new Promise(resolve=>{const map=heightHarness.map,off=map.on('render',()=>{off();resolve();});map.getLayer('height').setState({visible:false});map.getLayer('benchmark-cloud').setState({visible:false});map.getLayer('ground').setState({opacity:0.5});});
        gl.readPixels(0,0,800,600,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const transparentColor=[...pixels.slice((300*800+400)*4,(300*800+400)*4+4)];let transparentErrors=0;
        for(let i=0;i<pixels.length;i+=4)if(transparentColor.some((value,channel)=>value!==pixels[i+channel]))transparentErrors++;
        return {variant:'${variant}',count:uncovered.length,examples:uncovered.slice(0,40),transparentColor,transparentErrors,rendering:heightHarness.map.getRenderingInfo()};
      }`);
      cases.push(result);
    }
    await writeFile(
      'artifacts/step18-terrain-depth-coverage.json',
      JSON.stringify(cases, null, 2)
    );
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-terrain-depth-coverage.png',
    });
    for (const result of cases) {
      expect(result.count, JSON.stringify(result)).toBe(0);
      expect(result.transparentErrors).toBe(0);
      expect(result.transparentColor[0]).toBe(27);
      expect(result.transparentColor[1]).toBeGreaterThanOrEqual(60);
      expect(result.transparentColor[1]).toBeLessThanOrEqual(61);
      expect(result.transparentColor[2]).toBeGreaterThanOrEqual(75);
      expect(result.transparentColor[2]).toBeLessThanOrEqual(76);
      expect(result.transparentColor[3]).toBe(255);
    }
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
}, 180000);
