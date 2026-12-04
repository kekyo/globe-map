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
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ServerResponse } from 'node:http';

it.each(['scalar', 'simd'] as const)(
  'keeps fully covered %s terrain free of isolated image holes after a neighboring TXT tile arrives',
  async (wasm) => {
    const output = await mkdtemp(join(tmpdir(), 'step19-txt-fragments-'));
    let east: ServerResponse | undefined;
    const tile = (height: number) =>
      Array.from({ length: 64 }, () => Array(64).fill(height).join(',')).join(
        '\n'
      );
    const vite = await createServer({
      configFile: false,
      root: process.cwd(),
      publicDir: resolve('tests/fixtures/public'),
      plugins: [
        {
          name: 'txt-fragment-input',
          configureServer: (server) => {
            server.middlewares.use('/dem', (request, response) => {
              if (request.url === '/release') {
                east!.end(tile(2000));
                response.end();
              } else if (request.url === '/10/1023/511.txt')
                response.end(tile(1000));
              else if (request.url === '/10/1024/511.txt') {
                east = response;
                response.writeHead(200);
                response.flushHeaders();
              } else {
                response.statusCode = 404;
                response.end();
              }
            });
          },
        },
      ],
      ...fixtureDependencies('tests/browser.html'),
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    });
    let server: Awaited<ReturnType<typeof createConnection>> | undefined,
      client: Client | undefined;
    try {
      await vite.listen();
      server = await createConnection({
        browser: {
          browserName: 'chromium',
          isolated: true,
          launchOptions: {
            headless: true,
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
          },
          contextOptions: { viewport: { width: 1000, height: 800 } },
        },
        outputDir: output,
      });
      client = new Client({ name: 'txt-fragments', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client!.callTool(
          { name, arguments: args },
          undefined,
          { timeout: 120000 }
        );
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
        return (result.content as { text?: string }[]).find(
          (item) => item.text
        )!.text!;
      };
      await call('browser_navigate', {
        url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
      });
      const answer = await call('browser_evaluate', {
        function: `async () => {
      const { setFixtureTerrain } = await import('/tests/registered-heights.ts');
      const tilt = 30.25 * Math.PI / 180, azimuth = Math.atan2(-0.3, 0.5);
      const initialLighting = { mode: 'fixed', directionToLight: [
        Math.sin(tilt) * Math.sin(azimuth), Math.sin(tilt) * Math.cos(azimuth), Math.cos(tilt)
      ], ambient: 0.04, softness: 0.24 };
      const canvas = harness.canvas; canvas.style.width='1000px'; canvas.style.height='800px';
      const map = await harness.mount({ wasm:'${wasm}', view:{lng:0,lat:.087890625,z:6000,bearing:0,pitch:0},
        verticalReference:'wgs84-ellipsoid', lighting:initialLighting });
      const imagery = map.data.addSource({ id:'imagery', type:'raster-xyz', tilingScheme:'web-mercator',
        urlTemplate: location.origin + '/tiles/{z}/{x}/{y}.png', tileSize:256, minZoom:0, maxZoom:2 });
      map.addLayer({ id:'imagery', type:'raster', source:imagery });
      const gl=canvas.getContext('webgl2');
      const paint=async()=>{
        let pixels; const off=map.on('render',()=>{pixels=new Uint8Array(canvas.width*canvas.height*4);
          gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);});
        try { await new Promise(resolve=>{const done=map.on('idle',()=>{
          if(map.data.getSources().some(source=>source.getState().loading))return;done();resolve();});map.resize();});
          const red=(x,y)=>pixels[((canvas.height-1-y)*canvas.width+x)*4], holes=[];
          for(let y=110;y<740;y++)for(let x=20;x<400;x++)
            if([[x-1,y],[x+1,y],[x,y-1],[x,y+1]].every(([a,b])=>red(a,b)-red(x,y)>20)) holes.push({x,y,red:red(x,y)});
          const probes=[[145,458],[144,458],[146,458],[145,457],[145,459]].map(([x,y])=>Array.from(pixels.slice(((canvas.height-1-y)*canvas.width+x)*4,((canvas.height-1-y)*canvas.width+x)*4+4)));
          return {holes,probes,terrain:map.getTerrainState(),glError:gl.getError()};
        } finally {off();}
      };
      await paint();
      const inputs = [1023,1024].map((x,i) => ({ z:10, x, y:511, samples:null,
        bounds:{west:(i-1)*.17578125, east:i*.17578125, north:.17578125, south:0} }));
      const geo = {width:64, height:64, tilingScheme:'equirectangular', sampleLocation:'cell-centers'};
      const read = async (row) => {
        const response = await fetch('/dem/10/' + row.x + '/511.txt');
        if (!response.ok) throw Error('Missing TXT tile ' + row.x);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const decoder = map.data.heightGrids.createTxt(64,64,bytes.length);
        try {
          decoder.write(bytes);
          while (!decoder.step(65536,16384)) {}
          row.samples = decoder.take();
        } finally { decoder.release(); }
      };
      let tiles = null;
      const commit = (revision) => {
        const next = map.data.heightGrids.createTiles(geo,inputs,tiles);
        tiles?.release(); tiles = next;
        while (!tiles.step(16384)) {}
        setFixtureTerrain(map, {sourceId:'txt', revision, verticalReference:'wgs84-ellipsoid',
          minimumMeters:0, maximumMeters:3000, retainPrevious:true, tiles,
          bounds:{west:-.17578125,east:.17578125,north:.17578125,south:0}});
      };
      let west, full;
      try {
        const east = read(inputs[1]);
        await read(inputs[0]); commit('west');
        west = await paint();
        await fetch('/dem/release'); await east; commit('full');
        full = await paint();
      } finally {
        tiles?.release();
        inputs.forEach(row=>row.samples?.release());
      }
      window.fragmentProbe={map,paint};
      return {west,full};
    }`,
      });
      const result = JSON.parse(
        answer.split('### Result\n')[1].split('\n###')[0]
      );
      await writeFile(
        join(output, 'result.json'),
        JSON.stringify(result, null, 2)
      );
      await call('browser_take_screenshot', {
        filename: join(output, 'full.png'),
      });
      console.info(`TXT fragment evidence: ${output}`);
      expect(result.full.terrain.minimumMeters).toBe(1000);
      expect(result.full.terrain.maximumMeters).toBe(2000);
      expect(result.full.glError).toBe(0);
      expect(result.full.holes).toEqual([]);
    } finally {
      if (client) {
        await client.callTool({
          name: 'browser_evaluate',
          arguments: {
            function: '()=>{window.fragmentProbe?.map.release();}',
          },
        });
        await client.callTool({ name: 'browser_close', arguments: {} });
        await client.close();
      }
      await server?.close();
      east?.destroy();
      await vite.close();
    }
  },
  180000
);
