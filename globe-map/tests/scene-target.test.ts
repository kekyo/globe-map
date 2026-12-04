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

it('distinguishes nearby surfaces across planetary distances and preserves resize and repeated frames through Playwright MCP', async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/scene-target.html'),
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
  const client = new Client({ name: 'scene-depth', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (value) => value.type === 'text'
      )?.text ?? ''
    );
  };
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/scene-target.html`,
    });
    const text = await call('browser_evaluate', {
      function: String.raw`async () => {
      let module;
      try { module = await import('/src/scene-target.ts'); }
      catch (error) { return { available: false, message: String(error) }; }
      const { createProgram } = await import('/src/renderer.ts');
      const canvas = document.querySelector('#scene');
      const gl = canvas.getContext('webgl2', { alpha: false, antialias: true });
      const target = module.createSceneTarget(gl);
      const program = createProgram(gl, '#version 300 es\nprecision highp float;\nuniform float distance; void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2))*2.0-1.0; gl_Position=vec4(p*distance,0.0,distance); }', '#version 300 es\nprecision highp float;\nuniform vec3 shade; out vec4 color; void main(){ gl_FragDepth=0.1*gl_FragCoord.w; color=vec4(shade,1.0); }');
      const distance = gl.getUniformLocation(program, 'distance');
      const shade = gl.getUniformLocation(program, 'shade');
      const records = [];
      for (const size of [32, 48, 32]) for (const d of [5000, 100000, 250000]) for (const delta of [-1, -0.1, 0, 0.1, 1]) {
        canvas.width = canvas.height = size;
        target.begin();
        const depthBits = gl.getParameter(gl.DEPTH_BITS);
        gl.clearColor(0,0,0,1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.GEQUAL); gl.disable(gl.BLEND);
        gl.useProgram(program); gl.bindVertexArray(null);
        gl.uniform1f(distance,d); gl.uniform3f(shade,1,0,0); gl.drawArrays(gl.TRIANGLES,0,3);
        gl.uniform1f(distance,d+delta); gl.uniform3f(shade,0,1,0); gl.drawArrays(gl.TRIANGLES,0,3);
        target.present();
        const pixel=new Uint8Array(4); gl.readPixels(size/2,size/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        records.push({size,d,delta,depthBits,pixel:Array.from(pixel),error:gl.getError()});
      }
      target.begin(); gl.clearColor(0,32/255,64/255,1); gl.clear(gl.COLOR_BUFFER_BIT);
      const overlay = module.createSceneTarget(gl);
      overlay.begin(); gl.clearColor(128/255,128/255,128/255,128/255); gl.clear(gl.COLOR_BUFFER_BIT);
      overlay.composite(() => target.bind()); target.present();
      const combined = new Uint8Array(4); gl.readPixels(16,16,1,1,gl.RGBA,gl.UNSIGNED_BYTE,combined);
      const composition = Array.from(combined), error = gl.getError();
      overlay.dispose(); target.dispose(); target.dispose(); gl.deleteProgram(program);
      return { available:true,records,composition,error };
    }`,
    });
    const result = JSON.parse(text.split('### Result\n')[1].split('\n###')[0]);
    expect(result.available, result.message).toBe(true);
    expect(result.records).toHaveLength(45);
    expect(result.composition).toEqual([128, 144, 160, 255]);
    expect(result.error).toBe(0);
    for (const record of result.records) {
      expect(record.depthBits).toBe(32);
      expect(record.error).toBe(0);
      expect(record.pixel, JSON.stringify(record)).toEqual(
        record.delta <= 0 ? [0, 255, 0, 255] : [255, 0, 0, 255]
      );
    }
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
