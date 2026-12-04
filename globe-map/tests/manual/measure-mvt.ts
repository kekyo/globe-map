// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createConnection } from '../playwright-mcp.ts';
import { measureMvtScene } from './mvt-scene.ts';
import { mvtTileProfile, sampleMvtTiles } from './mvt-tile-sample.ts';
import { firstMvtDetail } from './mvt-detail.ts';
import {
  measureMvtTransition,
  summarizeMvtTransition,
  summarizeMvtInputs,
  summarizeTileWork,
} from './mvt-transition.ts';
import { observeMvtLoad } from './mvt-load-probe.ts';
import { mvtProbeTransform } from './mvt-probe-transform.ts';
import { summarizeMvtPhases } from './mvt-phases.ts';
import { inspectMvtVideo, mvtFrameDifference } from './mvt-transition-video.ts';
import { analyzeMvtImageReuse } from './mvt-image-reuse.ts';
import { createTerrainSummaryGpuTimer } from '../terrain-summary-gpu-timer.ts';
import {
  mvtFrameTimeline,
  mvtInputPresentation,
  mvtPresentations,
} from './mvt-timeline.ts';

// Run from the workspace root. Capture the tiles once, then replay the same
// bytes against any built checkout, including one predating this driver.
const [mode, scene, checkout = '.', fadeArg = '300', cameraArg = '180'] =
  process.argv.slice(2);
// "transition" starts each command with a settled viewport on a new map.
const transition = mode === 'transition';
const tileSample = mode === 'tile';
const follow = transition && process.env.MVT_FOLLOWUP === '1';
const gestures = transition && process.env.MVT_GESTURES === '1';
// An explicit server URL opts into live HTTP requests, bypassing replay files.
const live = transition
  ? process.env.MVT_SERVER_URL?.trim().replace(/\/$/, '') || undefined
  : undefined;
const motions = ['zoomOut', 'pan', 'rotate'] as const;
const cameraMs = Number(cameraArg);
if (gestures && (follow || cameraMs !== 0))
  throw new Error(
    'Use zero camera duration without follow-up for browser gestures.'
  );
// Repeat one recorded tile at every XYZ for the offline workloads.
const fixture = mode === 'fixture' || (transition && !live);
if ((fixture || transition) && scene !== 'city')
  throw new Error('Use the city scene for fixture and transition trials.');
const probe = [
  'load',
  'edges',
  'pan',
  'continuous',
  'pan-detail',
  'long-pan',
].includes(mode);
const detailed = process.env.MVT_DISPLAY_TRACE === '1';
const terrain = process.env.MVT_TERRAIN;
const video = process.env.MVT_VIDEO === '1';
const capture = mode === 'capture' || process.env.MVT_RECORD === '1';
if (video && !transition && (mode !== 'diagnose' || scene === 'city'))
  throw new Error(
    'MVT_VIDEO requires a station diagnostic or city transition trial.'
  );
if (
  terrain &&
  (scene === 'city' ||
    (scene === 'tokyo' && terrain.startsWith('geoid')) ||
    !['sphere', 'geoid-ready', 'geoid-arrival', 'terrarium-ready'].includes(
      terrain
    ))
)
  throw new Error(
    'Choose a recorded station terrain condition for this scene.'
  );
const fade = Number(fadeArg);
if (
  (!probe &&
    !fixture &&
    !transition &&
    !tileSample &&
    !['capture', 'replay', 'diagnose', 'timeline'].includes(mode)) ||
  !Number.isFinite(fade) ||
  fade < 0 ||
  (transition && (!Number.isFinite(cameraMs) || cameraMs < 0)) ||
  (scene !== 'station' && scene !== 'city' && scene !== 'tokyo')
)
  throw new Error(
    'Usage: node globe-map/tests/manual/measure-mvt.ts capture|replay|diagnose|timeline|load|edges|pan|continuous|pan-detail|long-pan|fixture|transition|tile station|tokyo|city [checkout] [fade-ms] [camera-ms]'
  );
const root = resolve(checkout);
const revision = execFileSync(
  'git',
  ['-C', root, 'rev-parse', '--short', 'HEAD'],
  { encoding: 'utf8' }
).trim();
const directory = resolve('artifacts/mvt-perf');
const wire = resolve(
  directory,
  (tileSample ? 'tile-' : mode === 'long-pan' ? 'long-' : '') +
    (scene === 'tokyo' ? 'tokyo-wire' : 'wire')
);
const recordedFiles = async () =>
  (await readdir(wire))
    .filter((name) => /^(catalog|\d+-\d+-\d+)$/.test(name))
    .sort();
const endpoint = (
  process.env.MVT_SERVER_URL ?? 'http://baseserver2.kekyo.work:8081/osm'
).replace(/\/$/, '');
const output = resolve(
  directory,
  [
    revision,
    scene,
    mode,
    ...(probe ? [String(fade)] : []),
    ...(transition
      ? [live ? 'live' : 'fixture', String(fade), String(cameraMs)]
      : []),
    ...(follow ? ['follow'] : []),
    ...(gestures ? ['gestures'] : []),
    terrain,
    process.env.MVT_RUN,
  ]
    .filter(Boolean)
    .join('-')
);
await mkdir(wire, { recursive: true });
await mkdir(output, { recursive: true });
let round = 0;
let heightBytes: Buffer | undefined;
if (terrain && terrain !== 'sphere') {
  const dem = terrain === 'terrarium-ready';
  heightBytes = await readFile(
    dem
      ? scene === 'tokyo'
        ? resolve(directory, 'tokyo-wire/terrain.png')
        : resolve(directory, 'step14-input/nagoya-terrarium.png')
      : new URL('../fixtures/elevation/egm96-1deg.json', import.meta.url)
  );
  if (
    createHash('sha256').update(heightBytes).digest('hex') !==
    (dem
      ? scene === 'tokyo'
        ? 'cc818ca13444f5b9dde61de09d3475f6c11be9bc98aa0357317043c9d523525f'
        : '374e7f1a0ae145e1646d918b6b0d1e04e010b834608053824985f9fd435fadd0'
      : '914f861724949acbf358f192a462dc9b8f643255c62f3ef7e099c600bae7a2a4')
  )
    throw new Error('Unexpected height recording.');
}
// Feed trusted input into the MCP page at a fixed cadence from outside its main
// thread. No dispatch waits for the previous input or for a rendering callback.
const drive = async (motion: string) => {
  const session = await context.newCDPSession(context.pages()[0]);
  const rotate = motion === 'rotate',
    wheel = motion === 'zoomOut';
  const point = (i: number) => {
    const angle = (Math.PI * i) / 36;
    return rotate
      ? { x: 400 + 190 * Math.cos(angle), y: 300 + 190 * Math.sin(angle) }
      : { x: wheel ? 400 : 750 - 25 * i, y: 300 };
  };
  const modifiers = rotate ? 8 : 0;
  const issued: number[] = [];
  try {
    if (!wheel)
      await session.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...point(0),
        button: 'left',
        buttons: 1,
        clickCount: 1,
        modifiers,
      });
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        await delay(Math.max(0, start + (i + 1) * 12 - performance.now()));
        const time = Date.now();
        issued.push(time);
        await session.send('Input.dispatchMouseEvent', {
          timestamp: time / 1000,
          modifiers,
          ...point(i < 28 ? i + 1 : 55 - i),
          ...(wheel
            ? {
                type: 'mouseWheel' as const,
                deltaX: 0,
                deltaY: i < 28 ? 36 : -36,
              }
            : {
                type: 'mouseMoved' as const,
                button: 'left' as const,
                buttons: 1,
              }),
        });
      })
    );
    if (!wheel) {
      await delay(110);
      await session.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...point(16),
        button: 'left',
        buttons: 0,
        clickCount: 1,
        modifiers,
      });
    }
    return issued;
  } finally {
    await session.detach();
  }
};
const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  cacheDir: resolve(directory, 'vite-' + revision),
  optimizeDeps: {
    entries: [
      'tests/browser.html',
      'src/benchmark.ts',
      'src/mvt-cartography.ts',
      'src/mvt-decoding.ts',
    ],
  },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  plugins: [
    ...(tileSample && detailed ? [mvtTileProfile()] : []),
    ...(transition ||
    (tileSample && process.env.MVT_WORKERS) ||
    probe ||
    (mode === 'timeline' && detailed)
      ? [
          mvtProbeTransform(
            detailed,
            transition || tileSample
              ? 'transition'
              : probe
                ? 'load'
                : 'rotation',
            mode === 'long-pan'
          ),
        ]
      : []),
    {
      name: 'recorded-mvt',
      async load(id) {
        if (id === resolve(root, 'tests/manual/mvt-terrain.ts'))
          return await readFile(
            new URL('./mvt-terrain.ts', import.meta.url),
            'utf8'
          );
      },
      configureServer(server) {
        server.middlewares.use(
          '/mvt-replay',
          async (request, response, next) => {
            const path = request.url?.slice(1);
            try {
              if (gestures && path?.startsWith('gesture/')) {
                response.end(JSON.stringify(await drive(path.slice(8))));
              } else if (path === 'height' && heightBytes) {
                response.end(heightBytes);
              } else if (path === 'files') {
                response.end(JSON.stringify(await recordedFiles()));
              } else if (
                (path === 'frame' || path === 'observations') &&
                request.method === 'POST'
              ) {
                const chunks: Buffer[] = [];
                for await (const chunk of request) chunks.push(chunk);
                await writeFile(
                  resolve(
                    output,
                    path === 'frame'
                      ? 'frame-' + round + '.png'
                      : 'observations-' + round + '.json'
                  ),
                  Buffer.concat(chunks)
                );
                response.end();
              } else if (path && /^(catalog|\d+\/\d+\/\d+)$/.test(path)) {
                const file = resolve(wire, path.replaceAll('/', '-'));
                let bytes: Uint8Array;
                try {
                  bytes = await readFile(file);
                } catch (error) {
                  if (
                    !capture ||
                    (error as NodeJS.ErrnoException).code !== 'ENOENT'
                  )
                    throw error;
                  const url = endpoint + (path === 'catalog' ? '' : '/' + path);
                  const upstream = await fetch(url, {
                    signal: AbortSignal.timeout(30000),
                  });
                  if (!upstream.ok)
                    throw new Error(url + ' HTTP ' + upstream.status);
                  bytes = new Uint8Array(await upstream.arrayBuffer());
                  await writeFile(file, bytes);
                }
                if (path === 'catalog') {
                  const metadata = JSON.parse(new TextDecoder().decode(bytes));
                  metadata.tiles = ['/mvt-replay/{z}/{x}/{y}'];
                  response.end(JSON.stringify(metadata));
                } else response.end(bytes);
              } else next();
            } catch (error) {
              next(error);
            }
          }
        );
      },
    },
  ],
});
// Own the native process so the next measured checkout gets a fresh browser.
const browser = await chromium.launch({
  headless: false,
  args: [
    ...(transition ||
    tileSample ||
    mode === 'pan' ||
    mode === 'continuous' ||
    mode === 'pan-detail' ||
    mode === 'long-pan'
      ? ['--js-flags=--expose-gc', '--enable-precise-memory-info']
      : []),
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
const server = await createConnection(
  {
    capabilities: ['core', 'devtools'],
    outputDir: output,
    timeouts: { action: 180000 },
  },
  async () => context
);
const client = new Client({ name: 'mvt-rendering', version: '1' });
const call = async (name: string, args: Record<string, unknown>) => {
  const reply = await client.callTool({ name, arguments: args }, undefined, {
    timeout: 240000,
  });
  const content = reply.content as { text: string }[];
  if (reply.isError) throw new Error(content[0].text);
  return content[0].text;
};
try {
  await vite.listen();
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + 'tests/browser.html',
  });
  const trials: Awaited<ReturnType<typeof measureMvtScene>>[] = [];
  const trace =
    transition || mode === 'timeline' || (probe && mode !== 'long-pan')
      ? await browser.newBrowserCDPSession()
      : undefined;
  if (trace)
    await trace.send('Tracing.start', {
      transferMode: 'ReturnAsStream',
      streamCompression: 'gzip',
      traceConfig: {
        includedCategories:
          (transition || probe) && !detailed
            ? [
                'blink.user_timing',
                'devtools.timeline',
                'disabled-by-default-devtools.timeline.frame',
              ]
            : [
                'blink.user_timing',
                'devtools.timeline',
                'v8',
                'cc',
                'viz',
                'gpu',
                'benchmark',
                'graphics.pipeline',
                'toplevel',
                'disabled-by-default-devtools.timeline.frame',
              ],
      },
    });
  const rounds = Number(
    process.env.MVT_TRIALS ??
      (mode === 'capture' || mode === 'timeline' ? 1 : 3)
  );
  if (
    !Number.isSafeInteger(rounds) ||
    rounds < 1 ||
    (mode === 'timeline' && rounds !== 1)
  )
    throw new Error('Invalid trial count');
  // Give each motion a fresh view, source and heap. Rotate the first motion
  // across rounds so startup work is not always charged to the same axis.
  const perRound = transition ? motions.length : 1;
  if (tileSample) {
    const result = await call('browser_evaluate', {
      function:
        'async () => await (' +
        sampleMvtTiles.toString() +
        ')(' +
        rounds +
        ',' +
        JSON.stringify(process.env.MVT_WORKERS) +
        ')',
    });
    const rows = JSON.parse(result.split('### Result\n')[1].split('\n###')[0]);
    trials.push(...rows);
    for (const row of rows) console.log(JSON.stringify(row));
  }
  for (round = 1; !tileSample && round <= rounds * perRound; round++) {
    const motion =
      motions[(round - 1 + Math.floor((round - 1) / perRound)) % perRound];
    const script =
      'async () => await (' +
      measureMvtScene.toString() +
      ')(' +
      String(capture) +
      ',' +
      JSON.stringify(scene) +
      ',' +
      String(
        mode === 'fixture' ||
          mode === 'diagnose' ||
          (mode === 'timeline' && detailed)
      ) +
      ',(' +
      firstMvtDetail.toString() +
      '),' +
      String(mode === 'timeline') +
      (probe
        ? ',{observe:(' +
          observeMvtLoad.toString() +
          '),mode:' +
          JSON.stringify(mode) +
          ',round:' +
          round +
          ',fade:' +
          fade +
          ',createTimer:' +
          (detailed
            ? '(' + createTerrainSummaryGpuTimer.toString() + ')'
            : 'undefined') +
          '}'
        : ',undefined') +
      ',' +
      JSON.stringify(terrain ?? 'sphere') +
      ',' +
      String(video) +
      ',' +
      String(fixture) +
      (transition
        ? ',{run:(' +
          measureMvtTransition.toString() +
          '),...' +
          JSON.stringify({
            motion,
            gestures,
            prefix: 'mvt.move.' + round,
            cameraMs,
            fade,
            live,
            follow,
          }) +
          '}'
        : '') +
      ')';
    if (video)
      await call('browser_start_video', {
        filename: resolve(output, scene + '-' + round + '.webm'),
        size: { width: 800, height: 600 },
        fps: 12,
      });
    let result: string;
    try {
      result = await call('browser_evaluate', { function: script });
    } finally {
      if (video) await call('browser_stop_video', {});
    }
    const trial = JSON.parse(
      result.split('### Result\n')[1].split('\n###')[0]
    ) as Awaited<ReturnType<typeof measureMvtScene>>;
    trials.push(trial);
    console.log(JSON.stringify(trial));
  }
  if (trace) {
    const finished = new Promise<string>((done, fail) =>
      trace.once('Tracing.tracingComplete', ({ stream, dataLossOccurred }) => {
        if (dataLossOccurred || !stream)
          fail(new Error('Incomplete Chromium trace.'));
        else done(stream);
      })
    );
    await trace.send('Tracing.end');
    const handle = await finished;
    const file = await open(resolve(output, 'trace.json.gz'), 'w');
    try {
      for (;;) {
        const chunk = await trace.send('IO.read', { handle });
        await file.writeFile(
          Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8')
        );
        if (chunk.eof) break;
      }
    } finally {
      await file.close();
      await trace.send('IO.close', { handle });
      await trace.detach();
    }
    const raw = await readFile(resolve(output, 'trace.json.gz'));
    const { traceEvents } = JSON.parse(gunzipSync(raw).toString());
    const frames = [];
    if (transition) {
      for (const [index, trial] of trials.entries()) {
        const prefix = 'mvt.move.' + (index + 1);
        const feedback = mvtPresentations(traceEvents, prefix);
        const path = resolve(output, 'observations-' + (index + 1) + '.json');
        const observed: Awaited<ReturnType<typeof measureMvtTransition>> =
          JSON.parse(await readFile(path, 'utf8'));
        const result = observed.gesture
          ? summarizeMvtInputs(observed.gesture, observed.frames, feedback)
          : summarizeMvtTransition(observed, feedback);
        const { workers, startup } = observed;
        if (
          process.env.MVT_WORKERS &&
          process.env.MVT_WORKERS !== '0' &&
          (!workers.length ||
            workers.some(
              (w) =>
                w.image !== (process.env.MVT_WORKERS !== 'decode') ||
                !Number.isFinite(w.transferMs)
            ))
        )
          throw new Error(
            'Missing worker measurements or unexpected fallback.'
          );
        Object.assign(
          trial,
          result,
          {
            ...(detailed && { phases: summarizeMvtPhases(observed.phases) }),
            jobs: workers.length,
            workerStartupMs: Math.max(0, ...startup.map((w) => w.startMs)),
            workerDecodeMs: workers.reduce((n, w) => n + w.decodeMs, 0),
            workerPaintMs: workers.reduce((n, w) => n + w.paintMs, 0),
            transferMs: workers.reduce((n, w) => n + w.transferMs, 0),
            peakHeap: Math.max(0, ...workers.map((w) => w.heap)),
          },
          summarizeTileWork(observed, observed.events)
        );
        frames.push(feedback);
        console.log(observed.motion, JSON.stringify(result));
      }
    } else if (probe) {
      for (let i = 0; i < trials.length; i++) {
        const feedback = mvtPresentations(
          traceEvents,
          'mvt.load.' + (i + 1),
          detailed
        );
        frames.push(feedback);
        const path = resolve(output, 'observations-' + (i + 1) + '.json');
        const observed: Awaited<ReturnType<ReturnType<typeof observeMvtLoad>>> =
          JSON.parse(await readFile(path, 'utf8'));
        const presentations = mvtInputPresentation(
          observed.inputs,
          observed.frames,
          feedback
        );
        await writeFile(
          path,
          JSON.stringify({
            ...observed,
            presentations,
            ...(observed.imageEvents && {
              reuse: analyzeMvtImageReuse(observed.imageEvents),
            }),
          }) + '\n'
        );
      }
    } else {
      if (!('gpuMs' in trials[0]) || !trials[0].gpuMs)
        throw new Error('Missing rotation timings');
      frames.push(...mvtFrameTimeline(traceEvents, trials[0].gpuMs));
    }
    await writeFile(
      resolve(output, 'timeline.json'),
      JSON.stringify(frames, null, 2) + '\n'
    );
  }
  const digest = createHash('sha256');
  if (fixture)
    digest.update(
      await readFile(resolve(root, 'tests/fixtures/mvt/tokyo-bay.mvt'))
    );
  else if (!live)
    for (const name of await recordedFiles()) {
      const bytes = await readFile(resolve(wire, name));
      digest.update(name + ':' + bytes.length + '\n').update(bytes);
    }
  const recordingSha256 = live ? null : digest.digest('hex');
  await writeFile(
    resolve(output, 'trials.json'),
    JSON.stringify(
      {
        revision,
        mode,
        ...(terrain && { terrain }),
        ...(probe && { fade }),
        ...(transition && { fade, cameraMs, live: !!live, follow, gestures }),
        recordingSha256,
        trials,
      },
      null,
      2
    ) + '\n'
  );
  if (video && transition && live && cameraMs === 180 && !follow) {
    let origin: Buffer | undefined;
    for (let i = 1; i <= trials.length; i++) {
      const { initial, final, ...counts } = await inspectMvtVideo(
        resolve(output, scene + '-' + i + '.webm')
      );
      origin ??= initial;
      if (mvtFrameDifference(origin, initial) >= 4)
        throw new Error('Inconsistent initial maps on video.');
      console.log(
        'video',
        i,
        counts,
        'change',
        mvtFrameDifference(initial, final)
      );
    }
  }
} finally {
  await client.close();
  await server.close();
  await browser.close();
  await vite.close();
}
