// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { resizeTestWindow } from './window-viewport.ts';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type {
  PointState,
  PointSnapshot,
  SurfaceLocation,
} from '../src/types.ts';
import type { PointHeightState } from '../src/point-placement-types.ts';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { decodeElevationVideo } from './elevation-app-video.ts';
import {
  decodeSummaryVideo,
  inspectSummaryVideoFrame,
} from './terrain-summary-video.ts';
import type { SummaryDisplaySnapshot } from './terrain-summary-display-harness.ts';

interface QueryAppConfiguration {
  readonly side: 'before' | 'after';
  readonly matrix: 'smoke' | 'full';
  readonly pointMotion?: boolean;
  readonly output: string;
  readonly reference: string | null;
  readonly pair: {
    readonly file: string;
    readonly bytes: number;
    readonly sha256: string;
  };
}
interface QueryObservation {
  readonly ids: readonly (number | string)[];
  readonly single: readonly (PointHeightState | null)[];
  readonly batch: readonly (PointHeightState | null)[];
  readonly absentSingle: boolean;
  readonly absentBatch: boolean;
  readonly raw: readonly (PointState | null)[];
  readonly observers: readonly {
    readonly id: number;
    readonly snapshot: PointSnapshot | null;
  }[];
  readonly notices: readonly {
    readonly id: number;
    readonly snapshot: PointSnapshot | null;
    readonly frozen: boolean;
    readonly getterMatch: boolean;
    readonly unchanged: boolean;
  }[];
  readonly picks: readonly {
    readonly name: string;
    readonly point: { readonly x: number; readonly y: number };
    readonly hit: SurfaceLocation | null;
  }[];
  readonly effectiveView: SummaryDisplaySnapshot['view'];
  readonly surfaceWork: Readonly<Record<string, number>>;
  readonly surfaceAfterPicks: Readonly<Record<string, number>>;
  readonly getterSurfaceDelta: Readonly<Record<string, number>>;
  readonly pickSurfaceDelta: Readonly<Record<string, number>>;
}
const queryFile = process.env.STEP19_QUERY_APP_CONFIG;
const queryConfig = queryFile
  ? (JSON.parse(await readFile(queryFile, 'utf8')) as QueryAppConfiguration)
  : undefined;
let queryRoot: string | undefined;
let queryPair:
  | {
      roots: Record<'before' | 'after', string>;
      copies: {
        side: string;
        copied: { file: string; bytes: number; sha256: string };
      }[];
    }
  | undefined;
if (queryConfig) {
  expect(['before', 'after']).toContain(queryConfig.side);
  expect(['smoke', 'full']).toContain(queryConfig.matrix);
  expect(
    queryConfig.pointMotion === undefined ||
      typeof queryConfig.pointMotion === 'boolean'
  ).toBe(true);
  expect(queryConfig.output.startsWith('/')).toBe(true);
  expect(
    queryConfig.side === 'after'
      ? queryConfig.reference?.startsWith('/')
      : queryConfig.reference === null
  ).toBe(true);
  const bytes = await readFile(queryConfig.pair.file);
  expect(bytes.length).toBe(queryConfig.pair.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    queryConfig.pair.sha256
  );
  queryPair = JSON.parse(bytes.toString());
  queryRoot = queryPair!.roots[queryConfig.side];
  expect(queryRoot.startsWith('/')).toBe(true);
}
const queryOf = (snapshot: SummaryDisplaySnapshot): QueryObservation => {
  const query = (snapshot as unknown as { query?: QueryObservation }).query;
  // Meaningful base RED: the old mount renders successfully but lacks observations.
  expect(
    query,
    'normal rendering must expose point height, notification and picking observations'
  ).toBeDefined();
  return query!;
};
const rawInputs = (query: QueryObservation) =>
  query.raw.map((state) => {
    expect(state).not.toBeNull();
    const { timestampMs, ...input } = state!;
    // Evaluation time is recorded; original coordinate/target/configuration is stable.
    expect(Number.isFinite(timestampMs)).toBe(true);
    return input;
  });
const checkQuery = (
  snapshot: SummaryDisplaySnapshot,
  first: SummaryDisplaySnapshot,
  observed: boolean
) => {
  const q = queryOf(snapshot),
    initial = queryOf(first);
  expect(q.ids).toEqual([2, 'absent', 0, 1, 2]);
  expect(q.batch).toEqual(q.single);
  expect(q.absentSingle && q.absentBatch).toBe(true);
  expect(q.single[1]).toBeNull();
  expect(q.single[0]).toEqual(q.single[4]);
  for (const height of q.single.filter((item) => item !== null)) {
    expect(height!.status).toBe('resolved');
    expect(height!.inputMeters).toBe(100);
    expect(height!.placement.mode).toBe('relative-to-terrain');
    expect(height!.surfaceStatus).not.toBeNull();
    expect(height!.position).not.toBeNull();
    expect(Object.values(height!.position!).every(Number.isFinite)).toBe(true);
  }
  expect(rawInputs(q)).toEqual(rawInputs(initial));
  for (const state of q.raw) {
    expect(state!.current.z).toBe(100);
    expect(state!.target.z).toBe(100);
  }
  expect(q.observers).toHaveLength(3);
  expect(q.notices.length).toBeGreaterThanOrEqual(3);
  for (const notice of q.notices)
    expect(notice.frozen && notice.getterMatch && notice.unchanged).toBe(true);
  for (const { id, snapshot: state } of q.observers) {
    const height = q.single[q.ids.indexOf(id)];
    expect(state?.height).toEqual(height);
    expect(
      q.notices.filter((notice) => notice.id === id).at(-1)?.snapshot?.height
    ).toEqual(height);
  }
  expect(q.effectiveView).toEqual(snapshot.view);
  expect(q.picks.map((item) => item.name)).toEqual([
    'center',
    'off-center',
    'outside',
  ]);
  expect(q.picks.map((item) => item.point)).toEqual([
    { x: 500, y: 400 },
    { x: 625, y: 320 },
    { x: -1, y: 400 },
  ]);
  for (const item of q.picks.slice(0, 2)) {
    expect(item.hit).not.toBeNull();
    expect(Object.values(item.hit!).every(Number.isFinite)).toBe(true);
  }
  expect(q.picks[2].hit).toBeNull();
  expect(
    Object.values(q.getterSurfaceDelta).every((value) => value === 0)
  ).toBe(true);
  expect(Object.keys(q.surfaceWork)).toHaveLength(
    queryConfig!.side === 'before' ? 25 : 26
  );
  if (!observed)
    for (const work of [q.surfaceWork, q.surfaceAfterPicks, q.pickSurfaceDelta])
      expect(Object.values(work).every((value) => value === 0)).toBe(true);
  else if (queryConfig!.side === 'before') {
    expect(q.surfaceWork.triangleInvariantBuildEvaluations).toBeUndefined();
    expect(q.pickSurfaceDelta.triangleInvariantEvaluations).toBeGreaterThan(0);
  } else {
    expect(q.surfaceWork.triangleInvariantBuildEvaluations).toBeGreaterThan(0);
    expect(q.surfaceWork.triangleInvariantEvaluations).toBe(0);
    expect(q.pickSurfaceDelta.triangleInvariantEvaluations).toBe(0);
  }
};
const compareQuerySnapshots = (
  before: SummaryDisplaySnapshot,
  after: SummaryDisplaySnapshot
) => {
  for (const field of [
    'hash',
    'probes',
    'landmarks',
    'inputs',
    'terrain',
    'quality',
    'view',
    'rendering',
    'errors',
    'glError',
  ] as const)
    expect(after[field], field).toEqual(before[field]);
  const a = queryOf(before),
    b = queryOf(after);
  for (const field of [
    'ids',
    'single',
    'batch',
    'absentSingle',
    'absentBatch',
    'raw',
    'observers',
    'notices',
    'picks',
    'effectiveView',
  ] as const)
    expect(b[field], field).toEqual(a[field]);
  for (const name of Object.keys(a.pickSurfaceDelta))
    if (name !== 'triangleInvariantEvaluations')
      expect(b.pickSurfaceDelta[name], name).toBe(a.pickSurfaceDelta[name]);
};

interface PointMotionObservation {
  readonly stage: 'initial' | 'horizontal' | 'vertical' | 'idle';
  readonly idleFrames: number | null;
  readonly groundProjections: readonly {
    readonly id: number;
    readonly point: { readonly x: number; readonly y: number } | null;
  }[];
  readonly projectionSurfaceDelta: Readonly<Record<string, number>>;
  readonly surfaceAfterProjection: Readonly<Record<string, number>>;
}
const motionOf = (capture: SummaryDisplaySnapshot) =>
  (capture as unknown as { pointMotion?: PointMotionObservation }).pointMotion;
const checkPointMotion = (
  capture: SummaryDisplaySnapshot,
  first: SummaryDisplaySnapshot,
  previous: SummaryDisplaySnapshot,
  phase: number,
  observed: boolean
) => {
  const q = queryOf(capture),
    initial = queryOf(first),
    prior = queryOf(previous);
  expect(capture.errors).toEqual([]);
  expect(capture.glError).toBe(0);
  expect(capture.quality).toEqual(first.quality);
  expect(capture.quality.geometryErrorPixels).toBe(0.075);
  expect(capture.view).toEqual(first.view);
  expect(capture.view).toMatchObject({
    lng: 0.125,
    lat: 0.875,
    z: 20000,
    bearing: 0,
    pitch: 0,
  });
  expect(capture.inputs).toEqual(first.inputs);
  expect(capture.terrain).toEqual(first.terrain);
  expect(capture.rendering).toEqual(first.rendering);
  expect([capture.rendering.width, capture.rendering.height]).toEqual([
    1000, 800,
  ]);
  expect(capture.landmarks).toHaveLength(3);
  for (const item of capture.landmarks)
    expect([item.width, item.height, item.area]).toEqual([14, 14, 196]);
  expect(q.raw).toHaveLength(3);
  for (let id = 0; id < 3; id++) {
    const state = q.raw[id],
      original = initial.raw[id];
    expect(state).not.toBeNull();
    expect(original).not.toBeNull();
    const expected = {
      lng: 0.125 + [-0.02, 0, 0.02][id] + (phase >= 1 ? 0.0001 : 0),
      lat: 0.875 + [0.01, 0, -0.01][id],
      z: phase >= 2 ? 110 : 100,
    };
    // Safe-availability base fallback reaches this assertion with unchanged lng.
    expect(
      state!.current,
      'public point coordinates must apply the requested update'
    ).toEqual(expected);
    expect(state!.target).toEqual(expected);
    expect(state!.id).toBe(id);
    expect(state!.generation).toBe(original!.generation);
    expect(state!.attributes).toEqual(original!.attributes);
    expect(state!.timestampMs).toBe(capture.clock);
    if (phase === 1 || phase === 2)
      expect(state!.timestampMs).toBeGreaterThan(prior.raw[id]!.timestampMs);
    for (const axis of ['lng', 'lat', 'z'] as const) {
      expect(state!.interpolation[axis].configuration).toEqual(
        original!.interpolation[axis].configuration
      );
      expect(state!.interpolation[axis].interpolation).toBeUndefined();
    }
  }
  expect(capture.clock).toBe([0, 100, 200, 200][phase]);
  expect(q.ids).toEqual([2, 'absent', 0, 1, 2]);
  expect(q.single).toEqual(q.batch);
  expect(q.single[1]).toBeNull();
  expect(q.single[0]).toEqual(q.single[4]);
  expect(q.absentSingle && q.absentBatch).toBe(true);
  for (const id of [0, 1, 2]) {
    const slot = q.ids.indexOf(id),
      height = q.single[slot];
    expect(height).not.toBeNull();
    expect(height!.status).toBe('resolved');
    expect(height!.inputMeters).toBe(phase >= 2 ? 110 : 100);
    expect(height!.placement).toEqual(initial.single[slot]!.placement);
    expect(height!.placement.mode).toBe('relative-to-terrain');
    expect(height!.surfaceStatus).not.toBeNull();
    expect(height!.position).not.toBeNull();
    expect(Object.values(height!.position!).every(Number.isFinite)).toBe(true);
    if (phase === 2)
      expect(height!.position!.z).toBeGreaterThan(
        prior.single[slot]!.position!.z
      );
    expect(
      q.observers.find((item) => item.id === id)?.snapshot?.height
    ).toEqual(height);
    expect(
      q.notices.filter((item) => item.id === id).at(-1)?.snapshot?.height
    ).toEqual(height);
    if (phase === 1 || phase === 2)
      expect(q.notices.filter((item) => item.id === id).length).toBeGreaterThan(
        prior.notices.filter((item) => item.id === id).length
      );
  }
  expect(q.observers).toHaveLength(3);
  expect(q.notices.slice(0, prior.notices.length)).toEqual(prior.notices);
  for (const notice of q.notices)
    expect(notice.frozen && notice.getterMatch && notice.unchanged).toBe(true);
  expect(q.effectiveView).toEqual(capture.view);
  expect(q.picks).toEqual(queryOf(first).picks);
  expect(
    Object.values(q.getterSurfaceDelta).every((value) => value === 0)
  ).toBe(true);
  expect(Object.keys(q.surfaceWork)).toHaveLength(
    queryConfig!.side === 'before' ? 25 : 26
  );
  if (!observed)
    for (const work of [q.surfaceWork, q.surfaceAfterPicks, q.pickSurfaceDelta])
      expect(Object.values(work).every((value) => value === 0)).toBe(true);
  else if (queryConfig!.side === 'before') {
    expect(q.surfaceWork.triangleInvariantBuildEvaluations).toBeUndefined();
    expect(q.pickSurfaceDelta.triangleInvariantEvaluations).toBeGreaterThan(0);
  } else {
    expect(q.surfaceWork.triangleInvariantBuildEvaluations).toBeGreaterThan(0);
    expect(q.surfaceWork.triangleInvariantEvaluations).toBe(0);
    expect(q.pickSurfaceDelta.triangleInvariantEvaluations).toBe(0);
  }
  if (phase === 3) {
    for (const field of [
      'raw',
      'single',
      'batch',
      'observers',
      'notices',
    ] as const)
      expect(q[field]).toEqual(prior[field]);
    expect(capture.hash).toBe(previous.hash);
    expect(capture.probes).toEqual(previous.probes);
    expect(capture.landmarks).toEqual(previous.landmarks);
  }
};

const hardware = process.env.STEP19_TERRAIN_DISPLAY_HARDWARE === '1';
const baselineRoot = process.env.STEP19_TERRAIN_DISPLAY_BASELINE;
if (queryConfig)
  expect(
    baselineRoot,
    'W3 safety-baseline expectations do not apply to25/26'
  ).toBeUndefined();
const productRoot = queryRoot ?? baselineRoot;
const label =
  process.env.STEP19_TERRAIN_DISPLAY_LABEL ??
  (hardware ? 'hardware' : 'default');

it('detects empty terrain frames and detached landmark fragments in the video oracle', () => {
  const pixels = new Uint8Array(1000 * 800 * 3);
  expect(inspectSummaryVideoFrame(pixels)).toEqual({
    terrainPixels: 0,
    landmarks: [],
  });
  for (let p = 0; p < 1000 * 800; p++) pixels.set([110, 150, 110], p * 3);
  for (const x of [100, 200, 300])
    for (let y = 190; y < 197; y++)
      for (let dx = 0; dx < 7; dx++)
        pixels.set([255, 64, 0], (y * 1000 + x + dx) * 3);
  expect(
    inspectSummaryVideoFrame(pixels).landmarks.map((item) => item.area)
  ).toEqual([49, 49, 49]);
  // Recorded orange edges can be darker after chroma subsampling while their
  // hue remains distinct from the green terrain. They still belong to the icon.
  for (const x of [103, 203, 303])
    for (let y = 190; y < 197; y++)
      pixels.set([210, 82, 20], (y * 1000 + x) * 3);
  expect(
    inspectSummaryVideoFrame(pixels).landmarks.map((item) => item.area)
  ).toEqual([49, 49, 49]);
  pixels.set([255, 64, 0], (189 * 1000 + 99) * 3);
  expect(
    inspectSummaryVideoFrame(pixels).landmarks.map((item) => item.area)
  ).toEqual([50, 49, 49]);
  pixels.set([255, 64, 0], (10 * 1000 + 10) * 3);
  expect(
    inspectSummaryVideoFrame(pixels).landmarks.map((item) => item.area)
  ).toEqual([1, 50, 49, 49]);
});
const host = 'browser';
for (const variant of ['scalar', 'simd'] as const)
  for (const observation of [false, true])
    it.runIf(
      !queryConfig ||
        queryConfig.matrix === 'full' ||
        (variant === 'scalar' && observation)
    )(
      `renders local terrain summaries in ${host} ${variant} with observation ${observation}`,
      async () => {
        const context =
          host + '-' + variant + '-' + (observation ? 'on' : 'off');
        const directory = queryConfig
          ? resolve(queryConfig.output, context)
          : resolve(
              `artifacts/step19-terrain-local-bounds/display-work/${label}/${context}`
            );
        if (queryConfig) {
          await mkdir(queryConfig.output, { recursive: true });
          await mkdir(directory); // Preserve any previous failed or accepted run.
          for (const relative of [
            'src/core.ts',
            'wasm/assets.mjs',
            'wasm/core-' + variant + '.wasm',
          ]) {
            const file = resolve(queryRoot!, relative);
            const pin = queryPair!.copies.find(
              (entry) =>
                entry.side === queryConfig.side && entry.copied.file === file
            )?.copied;
            expect(pin, file).toBeDefined();
            const bytes = await readFile(file);
            expect(bytes.length).toBe(pin!.bytes);
            expect(createHash('sha256').update(bytes).digest('hex')).toBe(
              pin!.sha256
            );
          }
        } else await mkdir(directory, { recursive: true });
        const vite = await createServer({
          configFile: false,
          root: process.cwd(),
          resolve: {
            alias: productRoot
              ? [
                  {
                    find: /^\.\.\/src\//,
                    replacement: `${productRoot}/src/`,
                  },
                ]
              : [],
          },
          plugins: [
            {
              name: 'summary-display-favicon',
              configureServer(server) {
                server.middlewares.use('/favicon.ico', (_request, response) => {
                  response.statusCode = 204;
                  response.end();
                });
              },
            },
          ],
          ...fixtureDependencies('tests/terrain-summary-display.html'),
          server: {
            host: '127.0.0.1',
            port: 0,
            hmr: false,
            watch: null,
            fs: {
              allow: [process.cwd(), ...(productRoot ? [productRoot] : [])],
            },
          },
        });
        let server: Awaited<ReturnType<typeof createConnection>> | undefined;
        let client: Client | undefined;
        let failure: unknown;
        const cleanupErrors: string[] = [];
        const snapshots: Record<string, SummaryDisplaySnapshot> = {};
        let disposal: unknown;
        let queryCaptures: SummaryDisplaySnapshot[] = [];
        let referenceIdentity:
          { file: string; bytes: number; sha256: string } | undefined;
        let recording = false;
        let video: unknown;
        try {
          await vite.listen();

          server = await createConnection({
            capabilities: ['core', 'devtools'],
            browser: {
              browserName: 'chromium',
              isolated: true,
              initPage: hardware ? [resolve('tests/window-viewport.ts')] : [],
              launchOptions: {
                headless: !hardware,
                args: ['--force-device-scale-factor=1'],
              },
              contextOptions: {
                viewport: hardware ? null : { width: 1000, height: 800 },
              },
            },
            outputDir: directory,
          });
          client = new Client({
            name: 'terrain-summary-display',
            version: '1.0.0',
          });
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
            return (
              (result.content as { type: string; text?: string }[]).find(
                (part) => part.type === 'text'
              )?.text ?? ''
            );
          };
          const evaluate = async (
            expression: string
          ): Promise<SummaryDisplaySnapshot> => {
            const response = await call('browser_evaluate', {
              function: `async()=>await terrainSummaryDisplay.${expression}`,
            });
            return JSON.parse(
              response.split('### Result\n')[1].split('\n###')[0]
            );
          };
          if (hardware) {
            await resizeTestWindow(call, { width: 1000, height: 800 });
          }
          // Await navigation before calling the fixture module.
          await call('browser_navigate', {
            url: `${vite.resolvedUrls!.local[0]}tests/terrain-summary-display.html`,
          });
          snapshots.flat = await evaluate(
            `mount('${variant}',${observation},'flat'${queryConfig ? ',true' : ''})`
          );
          const binaries = snapshots.flat.loadedResources.filter((name) =>
            name.endsWith('.wasm')
          );
          expect(binaries).toHaveLength(1);
          expect(binaries[0]).toContain(`/core-${variant}.wasm`);
          if (queryConfig) {
            // Frozen query roots are inside Vite's project root and use project
            // URLs; external W3 baselines retain the existing /@fs/ expectation.
            expect(queryRoot!.startsWith(process.cwd() + '/')).toBe(true);
            const file =
              queryRoot!.slice(process.cwd().length + 1) +
              `/wasm/core-${variant}.wasm`;
            expect(binaries[0]).toBe(
              new URL(file, vite.resolvedUrls!.local[0]).href
            );
          } else if (productRoot) expect(binaries[0]).toContain(productRoot);
          else expect(binaries[0]).not.toContain('/@fs/');
          if (queryConfig) {
            checkQuery(snapshots.flat, snapshots.flat, observation);
            snapshots.same = await evaluate("replace('flat')");
            checkQuery(snapshots.same, snapshots.flat, observation);
            expect(queryOf(snapshots.same).notices).toEqual(
              queryOf(snapshots.flat).notices
            );
          }
          snapshots.spike = await evaluate("replace('remote-spike')");
          snapshots.missing = await evaluate("replace('remote-missing')");
          for (const snapshot of Object.values(snapshots))
            expect(snapshot.hash).toBe(snapshots.flat.hash);
          if (!baselineRoot) {
            expect(snapshots.spike.resources.summary!.currentBytes).toBe(16200);
            expect(snapshots.missing.resources.summary!.currentBytes).toBe(
              16200
            );
            if (observation)
              expect(snapshots.spike.summaryWork!.queryBlocks).toBeGreaterThan(
                0
              );
          }
          await call('browser_take_screenshot', {
            filename: `${directory}/flat.png`,
          });
          snapshots.tent = await evaluate("replace('local-tent')");
          if (queryConfig)
            expect(
              queryOf(snapshots.tent).single[3]!.position!.z
            ).toBeGreaterThan(queryOf(snapshots.flat).single[3]!.position!.z);
          snapshots.parent = await evaluate("replace('parent')");
          snapshots.previous = await evaluate("replace('previous')");
          expect(snapshots.parent.hash).toBe(snapshots.previous.hash);
          expect(snapshots.parent.terrain).toMatchObject({
            gridCount: 2,
            previousGridCount: 0,
            minimumMeters: 37,
            maximumMeters: 37,
          });
          expect(snapshots.previous.terrain).toMatchObject({
            gridCount: 1,
            previousGridCount: 1,
            minimumMeters: 37,
            maximumMeters: 37,
          });
          snapshots.localMissing = await evaluate("replace('local-missing')");
          snapshots.ridge = await evaluate("replace('local-ridge')");
          expect(snapshots.ridge.hash).not.toBe(snapshots.flat.hash);
          snapshots.moved = await evaluate('move(1)');
          expect(snapshots.moved.hash).not.toBe(snapshots.ridge.hash);
          await call('browser_take_screenshot', {
            filename: `${directory}/ridge.png`,
          });
          const checkSnapshot = (
            name: string,
            snapshot: SummaryDisplaySnapshot,
            limited: boolean
          ) => {
            expect(snapshot.errors).toEqual([]);
            expect(snapshot.glError).toBe(0);
            expect(snapshot.variant).toBe(variant);
            if (hardware) {
              expect(snapshot.gpu.renderer).toMatch(/NVIDIA/);
              expect(snapshot.gpu.renderer).not.toMatch(/SwiftShader|llvmpipe/);
              expect(snapshot.gpu.timerQuery).toBe(true);
            }
            expect(snapshot.quality.geometryErrorPixels).toBe(0.075);
            expect(snapshot.rendering.width).toBe(1000);
            expect(snapshot.rendering.height).toBe(800);
            expect(snapshot.rendering.geometryLimited, name).toBe(limited);
            expect(snapshot.rendering.vertexCount).toBeGreaterThan(0);
            expect(snapshot.rendering.vertexCount).toBeLessThanOrEqual(262144);
            expect(snapshot.rendering.tileCount).toBeGreaterThan(0);
            expect(snapshot.landmarks, name).toHaveLength(3);
            for (const landmark of snapshot.landmarks) {
              expect(landmark.width, name).toBe(14);
              expect(landmark.height, name).toBe(14);
              expect(landmark.area, name).toBe(196);
            }
            if (!observation) {
              expect(
                Object.values(snapshot.geometryWork).every(
                  (value) => value === 0
                )
              ).toBe(true);
              if (snapshot.summaryWork)
                expect(
                  Object.values(snapshot.summaryWork).every(
                    (value) => value === 0
                  )
                ).toBe(true);
              expect(snapshot.frame).toBeNull();
              expect(snapshot.action.frames).toEqual([]);
              expect(snapshot.action.measurement).toBeNull();
            } else {
              expect(snapshot.action.frames.length).toBeGreaterThan(0);
              expect(snapshot.action.measurement).not.toBeNull();
            }
            if (queryConfig) checkQuery(snapshot, snapshots.flat, observation);
            if (baselineRoot) {
              expect(snapshot.summaryWork).toBeNull();
              expect(snapshot.resources.summary).toBeNull();
            }
          };
          for (const [name, snapshot] of Object.entries(snapshots))
            checkSnapshot(
              name,
              snapshot,
              ['ridge', 'moved', 'localMissing', 'parent', 'previous'].includes(
                name
              ) || Boolean(baselineRoot && ['spike', 'missing'].includes(name))
            );
          const idleText = await call('browser_evaluate', {
            function: 'async()=>await terrainSummaryDisplay.idle()',
          });
          const idle = JSON.parse(
            idleText.split('### Result\n')[1].split('\n###')[0]
          );
          if (queryConfig) {
            snapshots.idle = idle.snapshot;
            checkQuery(idle.snapshot, snapshots.flat, observation);
            expect(queryOf(idle.snapshot).notices).toEqual(
              queryOf(snapshots.moved).notices
            );
            expect(queryOf(idle.snapshot).surfaceWork).toEqual(
              queryOf(snapshots.moved).surfaceAfterPicks
            );
          }
          expect(idle.frames).toBe(0);
          expect(idle.snapshot.hash).toBe(snapshots.moved.hash);
          if (queryConfig?.pointMotion) {
            // Start a new deterministic point timeline. Earlier legacy camera
            // actions use wall-clock timestamps; they must not advance this clock.
            await evaluate(
              `mount('${variant}',${observation},'local-tent',true)`
            );
          }
          await call('browser_start_video', {
            filename: `${directory}/movement.webm`,
            size: { width: 1000, height: 800 },
            fps: 25,
          });
          recording = true;
          const captures: SummaryDisplaySnapshot[] = [];
          const pointStages = [
            'initial',
            'horizontal',
            'vertical',
            'idle',
          ] as const;
          const actions = queryConfig?.pointMotion
            ? pointStages.map(
                (stage) =>
                  // Only an absent method falls back. A provided method's error propagates.
                  `pointMotion === undefined ? terrainSummaryDisplay.snapshot() : await terrainSummaryDisplay.pointMotion('${stage}')`
              )
            : [
                "replace('local-tent')",
                'move(-8)',
                "replace('local-ridge')",
                'move(8)',
                "replace('local-tent')",
                'move(0)',
              ];
          for (const [index, action] of actions.entries()) {
            await call('browser_evaluate', {
              function: 'async()=>await terrainSummaryDisplay.mark(0)',
            });
            const capture = await evaluate(action);
            if (queryConfig?.pointMotion)
              queryCaptures = [...captures, capture];
            if (queryConfig?.pointMotion)
              checkPointMotion(
                capture,
                captures[0] ?? capture,
                captures.at(-1) ?? capture,
                index,
                observation
              );
            else
              checkSnapshot(
                `video ${index + 1}`,
                capture,
                index === 2 || index === 3
              );
            captures.push(capture);
            await call('browser_evaluate', {
              function: `async()=>await terrainSummaryDisplay.mark(${index + 1})`,
            });
            if (queryConfig?.pointMotion)
              await call('browser_take_screenshot', {
                filename: `${directory}/point-motion-${pointStages[index]}.png`,
              });
          }
          const stopped = await call('browser_stop_video', {});
          recording = false;
          await call('browser_evaluate', {
            function: 'async()=>await terrainSummaryDisplay.mark(0)',
          });
          const files = [
            ...stopped.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
          ].map((match) => match[1]);
          expect(files.length, stopped).toBeGreaterThan(0);
          const moving = new Set(queryConfig?.pointMotion ? [] : [1, 3, 5]);
          if (queryConfig?.pointMotion) {
            for (const [index, capture] of captures.entries()) {
              const motion = motionOf(capture);
              expect(
                motion,
                'point motion projection observations'
              ).toBeDefined();
              expect(motion!.stage).toBe(pointStages[index]);
              expect(motion!.groundProjections.map((item) => item.id)).toEqual([
                0, 1, 2,
              ]);
              for (const item of motion!.groundProjections) {
                expect(item.point).not.toBeNull();
                expect(Object.values(item.point!).every(Number.isFinite)).toBe(
                  true
                );
              }
              if (index === 1)
                for (let id = 0; id < 3; id++)
                  expect(
                    motion!.groundProjections[id].point!.x
                  ).toBeGreaterThan(
                    motionOf(captures[0])!.groundProjections[id].point!.x
                  );
              if (index >= 2)
                expect(motion!.groundProjections).toEqual(
                  motionOf(captures[index - 1])!.groundProjections
                );
              if (index === 3) {
                expect(motion!.idleFrames).toBe(0);
                expect(queryOf(capture).surfaceWork).toEqual(
                  motionOf(captures[2])!.surfaceAfterProjection
                );
              } else expect(motion!.idleFrames).toBeNull();
              if (!observation)
                expect(
                  Object.values(motion!.projectionSurfaceDelta).every(
                    (value) => value === 0
                  )
                ).toBe(true);
            }
          }
          const samples = captures.map((capture, index) => ({
            probes: [
              ...capture.landmarks,
              // These WebGL colors come from one framebuffer pixel per probe.
              ...capture.probes.map(({ x, y }) => ({
                x,
                y,
                sampling: 'center' as const,
              })),
              ...(moving.has(index) ? captures[index - 1].landmarks : []),
            ],
          }));
          const candidates = [];
          for (const file of files) {
            const frames = await decodeElevationVideo(file, samples);
            if (
              new Set(frames.map((frame) => frame.phase)).size ===
              captures.length
            )
              candidates.push({ file, frames });
          }
          queryCaptures = captures;
          video = { captures, candidates, files };
          await writeFile(
            `${directory}/video.json`,
            JSON.stringify(video, null, 2) + '\n'
          );
          expect(candidates).toHaveLength(1);
          const selected = candidates[0];
          const everyFrame = await decodeSummaryVideo(selected.file);
          await writeFile(
            `${directory}/video-all-frames.json`,
            JSON.stringify(everyFrame, null, 2) + '\n'
          );
          expect(everyFrame.length).toBeGreaterThan(selected.frames.length);
          for (const [index, frame] of everyFrame.entries()) {
            expect(frame.terrainPixels, `frame ${index}`).toBeGreaterThan(
              784000
            );
            expect(frame.landmarks, `frame ${index}`).toHaveLength(3);
            for (const landmark of frame.landmarks) {
              expect(landmark.area, `frame ${index}`).toBeGreaterThanOrEqual(
                100
              );
              expect(landmark.area, `frame ${index}`).toBeLessThanOrEqual(400);
              expect(landmark.width, `frame ${index}`).toBeLessThanOrEqual(20);
              expect(landmark.height, `frame ${index}`).toBeLessThanOrEqual(20);
            }
          }
          let last = -1;
          for (const [index, capture] of captures.entries()) {
            const frames = selected.frames.filter(
              (frame) => frame.phase === index + 1
            );
            expect(frames.length).toBeGreaterThanOrEqual(2);
            expect(frames[0].index).toBeGreaterThan(last);
            last = frames.at(-1)!.index;
            for (const frame of frames) {
              for (const [r, g, b] of frame.colors.slice(0, 3)) {
                expect(r).toBeGreaterThan(220);
                expect(g).toBeLessThan(125);
                expect(b).toBeLessThan(45);
              }
              for (let p = 0; p < capture.probes.length; p++)
                for (let channel = 0; channel < 3; channel++)
                  expect(
                    Math.abs(
                      frame.colors[p + 3][channel] -
                        capture.probes[p].rgba[channel]
                    )
                  ).toBeLessThanOrEqual(12);
              if (moving.has(index)) {
                expect(
                  Math.abs(
                    capture.landmarks[1].x - captures[index - 1].landmarks[1].x
                  )
                ).toBeGreaterThan(30);
                for (const [r] of frame.colors.slice(6))
                  expect(r).toBeLessThan(200);
              }
            }
            await promisify(execFile)('ffmpeg', [
              '-v',
              'error',
              '-i',
              selected.file,
              '-vf',
              `fps=12,scale=500:400,select=eq(n\\,${frames[Math.floor(frames.length / 2)].index})`,
              '-frames:v',
              '1',
              '-y',
              `${directory}/video-phase-${index + 1}.png`,
            ]);
          }
          disposal = await evaluate('dispose()');
          const memory = disposal as SummaryDisplaySnapshot['resources'];
          for (const name of [
            'geometry',
            'meshes',
            'grids',
            'elevation',
            'requests',
            'images',
            'packets',
            'draw',
            'composition',
          ] as const)
            expect(
              Object.values(memory[name]).every((value) => value === 0),
              name
            ).toBe(true);
          if (memory.summary) {
            expect(memory.summary.currentBytes).toBe(0);
            expect(memory.summary.summaryReferences).toBe(0);
          }
          const messages = await call('browser_console_messages', {
            level: 'error',
          });
          await writeFile(`${directory}/console.txt`, messages);
          expect(messages).toContain('Errors: 0');
          if (queryConfig?.side === 'after') {
            const file = resolve(
              queryConfig.reference!,
              context,
              'result.json'
            );
            const bytes = await readFile(file);
            referenceIdentity = {
              file,
              bytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            };
            const prior = JSON.parse(bytes.toString()) as {
              host: string;
              variant: string;
              observation: boolean;
              failure: string | null;
              cleanupErrors: string[];
              snapshots: Record<string, SummaryDisplaySnapshot>;
              queryApp: {
                side: string;
                pairSha256: string;
                captures: SummaryDisplaySnapshot[];
                pointMotion?: boolean;
              };
            };
            expect(prior.failure).toBeNull();
            expect(prior.cleanupErrors).toEqual([]);
            expect([prior.host, prior.variant, prior.observation]).toEqual([
              host,
              variant,
              observation,
            ]);
            expect(prior.queryApp.side).toBe('before');
            expect(prior.queryApp.pairSha256).toBe(queryConfig.pair.sha256);
            expect(prior.queryApp.pointMotion ?? false).toBe(
              queryConfig.pointMotion ?? false
            );
            expect(Object.keys(prior.snapshots)).toEqual(
              Object.keys(snapshots)
            );
            for (const name of Object.keys(snapshots))
              compareQuerySnapshots(prior.snapshots[name], snapshots[name]);
            expect(prior.queryApp.captures).toHaveLength(queryCaptures.length);
            for (let i = 0; i < queryCaptures.length; i++) {
              compareQuerySnapshots(
                prior.queryApp.captures[i],
                queryCaptures[i]
              );
              if (queryConfig.pointMotion) {
                const before = motionOf(prior.queryApp.captures[i])!,
                  after = motionOf(queryCaptures[i])!;
                expect(after.stage).toBe(before.stage);
                expect(after.idleFrames).toBe(before.idleFrames);
                expect(after.groundProjections).toEqual(
                  before.groundProjections
                );
                for (const name of Object.keys(before.projectionSurfaceDelta))
                  if (name !== 'triangleInvariantEvaluations')
                    expect(after.projectionSurfaceDelta[name], name).toBe(
                      before.projectionSurfaceDelta[name]
                    );
              }
            }
          }
        } catch (error) {
          failure = error;
        } finally {
          // Attempt every cleanup even when startup or an earlier release fails.
          for (const cleanup of [
            async () => {
              if (recording && client) {
                const result = await client.callTool({
                  name: 'browser_stop_video',
                  arguments: {},
                });
                if (result.isError) throw new Error(JSON.stringify(result));
              }
            },
            async () => {
              if (client) {
                const result = await client.callTool({
                  name: 'browser_close',
                  arguments: {},
                });
                if (result.isError) throw new Error(JSON.stringify(result));
              }
            },
            async () => {
              await client?.close();
            },
            async () => {
              await server?.close();
            },
            async () => {
              await vite.close();
            },
          ]) {
            try {
              await cleanup();
            } catch (error) {
              cleanupErrors.push(String(error));
            }
          }
          await writeFile(
            `${directory}/result.json`,
            JSON.stringify(
              {
                host,
                hardware,
                baselineRoot: baselineRoot ?? null,
                queryApp: queryConfig
                  ? {
                      side: queryConfig.side,
                      pairSha256: queryConfig.pair.sha256,
                      productRoot,
                      matrix: queryConfig.matrix,
                      pointMotion: queryConfig.pointMotion ?? false,
                      captures: queryCaptures,
                      referenceIdentity: referenceIdentity ?? null,
                    }
                  : null,
                variant,
                observation,
                snapshots,
                disposal,
                failure: failure ? String(failure) : null,
                cleanupErrors,
                timingUse:
                  'Diagnostic only: every submitted frame reads pixels after CPU measurement, which can stall the GPU. These recordings are not performance samples.',
              },
              null,
              2
            ) + '\n'
          );
        }
        if (failure) throw failure;
        expect(cleanupErrors).toEqual([]);
      },
      120_000
    );
