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

it('exposes fixed lighting as an atomic map setting with stable observers', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/browser.html'),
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
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'lighting', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    await client.callTool({
      name: 'browser_navigate',
      arguments: { url: vite.resolvedUrls!.local[0] + 'tests/browser.html' },
    });
    const result = await client.callTool({
      name: 'browser_evaluate',
      arguments: {
        function: `async()=>{
      const map=await harness.mount({view:{ pitch: 0, lng:0,lat:0,z:12000000,bearing:0}});
      await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});});
      // Let the initial ResizeObserver delivery finish before measuring a settings-only frame.
      await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      if(map.getLighting().mode!=='none')throw new Error('Lighting must initially be disabled');
      const observer=map.observeLighting();if(observer!==map.observeLighting())throw new Error('Unstable observer');
      let notifications=0;const off=observer.subscribe(()=>notifications++);
      const next={mode:'fixed',directionToLight:[-0.3,0.5,1],ambient:0.12,softness:0.2};
      map.setLighting(next);const before=map.getLighting();
      if(notifications!==1)throw new Error('Missing setting notification');
      map.setLighting(next);if(notifications!==1)throw new Error('Duplicate setting notification');
      try{map.setLighting({...next,ambient:-1});throw new Error('Accepted invalid lighting');}catch(error){if(!(error instanceof RangeError))throw error;}
      if(map.getLighting()!==before)throw new Error('Invalid update changed the snapshot');
      await new Promise(resolve=>{const stop=map.on('idle',()=>{stop();resolve();});});
      let frames=0;map.on('render',()=>frames++);
      for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);
      if(frames!==0 || notifications!==1)throw new Error('Static lighting kept rendering or notifying: '+JSON.stringify({frames,notifications}));
      off();map.release();return true;
    }`,
      },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
