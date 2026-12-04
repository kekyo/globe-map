// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { resizeTestWindow } from '../window-viewport.ts';
import { createServer } from 'vite';
import { createConnection } from '@playwright/mcp';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { gzip } from 'node:zlib';
import { cpus, loadavg, hostname, release } from 'node:os';
import { resolve } from 'node:path';

// node tests/manual/measure-icons.ts OUTPUT [smoke|compare|textures|textures-compare|sort-compare|ranges-compare]
const destination = process.argv[2];
if (!destination) throw new Error('Specify a new output directory.');
await mkdir(destination, { recursive: false });
const smoke = process.argv[3] === 'smoke';
const mode = process.argv[3] ?? 'final';
const sortCompare = mode === 'sort-compare',
  rangesCompare = mode === 'ranges-compare';
const compare = mode === 'compare' || sortCompare || rangesCompare,
  textureCompare = mode === 'textures-compare',
  textures = mode === 'textures' || textureCompare;
const execute = promisify(execFile);
const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');
const head = (await execute('git', ['rev-parse', 'HEAD'])).stdout.trim();
const files = (
  await execute('git', ['ls-files', '-co', '--exclude-standard'])
).stdout
  .trim()
  .split('\n');
const sources: Record<string, { sha256: string; base64: string }> = {};
for (const file of [
  ...new Set([
    ...files,
    'wasm/assets.mjs',
    'wasm/core-scalar.wasm',
    'wasm/core-simd.wasm',
  ]),
].filter(
  (file) =>
    /^(src|native|deps\/ryu|wasm|benchmarks)\//.test(file) ||
    file === import.meta.filename.replace(process.cwd() + '/', '') ||
    /(^|\/)package(-lock)?\.json$/.test(file)
)) {
  const bytes = await readFile(file);
  sources[file] = { sha256: sha256(bytes), base64: bytes.toString('base64') };
}
const provenance = {
  head,
  sources,
  startedAt: new Date().toISOString(),
  host: {
    hostname: hostname(),
    cpu: cpus()[0].model,
    node: process.version,
    release: release(),
    display: process.env.DISPLAY,
  },
  loadBefore: loadavg(),
  mode,
  implementation:
    process.env.ICON_IMPLEMENTATION ?? 'indexed-atlas-radix-ranges',
};
const vite = await createServer({
  configFile: false,
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { noDiscovery: true },
});
await vite.listen();
// Own the process as well as its context: MCP's browser_close closes pages only.
// Use a native window at the same content size and pixel density as the baseline.
const browser = await chromium.launch({
  headless: false,
  executablePath: process.env.CHROMIUM_PATH,
  args: [
    '--disable-blink-features=AutomationControlled',
    '--force-device-scale-factor=1',
  ],
});
const context = await browser.newContext({ viewport: null });
const server = await createConnection(
  {
    browser: {
      browserName: 'chromium',
      isolated: false,
      initPage: [resolve('tests/window-viewport.ts')],
    },
    outputDir: resolve(destination),
  },
  async () => context
);
const client = new Client({
  name: 'step7-rendering-measurement',
  version: '1.0.0',
});
const [local, remote] = InMemoryTransport.createLinkedPair();
await server.connect(remote);
await client.connect(local);
const call = async (
  name: string,
  args: Record<string, unknown>
): Promise<string> => {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: 300000,
  });
  if (result.isError) throw new Error(JSON.stringify(result));
  return (result.content as { type: string; text: string }[])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
};
const runs: unknown[] = [];
try {
  await resizeTestWindow(call, { width: 800, height: 600 });
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'benchmarks/icons.html',
  });
  await call('browser_evaluate', {
    function:
      'async () => { while (!window.iconMeasurement) await new Promise(requestAnimationFrame); return true; }',
  });
  for (let repetition = 0; repetition < (smoke ? 1 : 3); repetition++)
    for (const count of sortCompare || rangesCompare
      ? [100000]
      : smoke || textureCompare
        ? [10000]
        : [10000, 100000])
      for (const distribution of rangesCompare
        ? ['dispersed']
        : ['dense', 'dispersed'])
        for (const workload of smoke
          ? ['static']
          : rangesCompare
            ? ['moving']
            : sortCompare
              ? ['partial']
              : textures
                ? ['static', 'partial']
                : compare
                  ? ['static', 'camera', 'partial', 'moving']
                  : [
                      'static',
                      'camera',
                      'partial',
                      'moving',
                      'color',
                      'shared',
                    ])
          for (const imageSet of textures
            ? ['single', 'mixed', 'pages', 'overflow']
            : ['single'])
            for (const wasm of repetition % 2
              ? ['simd', 'scalar']
              : ['scalar', 'simd']) {
              const scenario = {
                count,
                distribution,
                workload,
                wasm,
                imageSet,
                warmup: smoke
                  ? 2
                  : textureCompare
                    ? 5
                    : compare || textures
                      ? 30
                      : 60,
                frames: smoke
                  ? 3
                  : textureCompare
                    ? 20
                    : compare || textures
                      ? 60
                      : 120,
              };
              console.log(
                new Date().toISOString(),
                repetition,
                JSON.stringify(scenario)
              );
              const raw = await call('browser_evaluate', {
                function: `async () => await window.iconMeasurement.run(${JSON.stringify(scenario)})`,
              });
              const result = JSON.parse(
                raw.split('### Result\n')[1].split('\n###')[0]
              );
              if (result.error || result.samples.length !== scenario.frames)
                throw new Error('Invalid rendering measurement.');
              runs.push({ repetition, ...result });
              await writeFile(`${destination}/runs.json`, JSON.stringify(runs));
            }
  const bytes = await promisify(gzip)(
    JSON.stringify({
      provenance,
      finishedAt: new Date().toISOString(),
      loadAfter: loadavg(),
      runs,
    })
  );
  await writeFile(`${destination}/measurement.json.gz`, bytes);
  await writeFile(
    `${destination}/sha256.txt`,
    `${sha256(bytes)}  measurement.json.gz\n`
  );
  console.log(`SAVED ${destination}/measurement.json.gz`);
} finally {
  try {
    await call('browser_close', {});
  } finally {
    await client.close();
    await server.close();
    await context.close();
    await browser.close();
    await vite.close();
  }
}
