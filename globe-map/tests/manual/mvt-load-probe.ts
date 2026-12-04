// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap } from '../../src/types.ts';
import type { Camera } from '../../src/camera.ts';
import type { CoordinateCore } from '../../src/core.ts';
import type { FrameMeasurement } from '../../src/measurement.ts';
import type { MvtAddress } from '../../src/mvt-decoding.ts';
import type { createObservedGlobeData } from '../../src/benchmark.ts';
import type { firstMvtDetail } from './mvt-detail.ts';
import type { MvtImageEvent } from './mvt-image-reuse.ts';
import type { createTerrainSummaryGpuTimer } from '../terrain-summary-gpu-timer.ts';

interface Frame {
  readonly index: number;
  readonly phase: string;
  readonly request: number;
  begin: number | null;
  end: number | null;
  center: string | null;
  glyphs: number;
  glyphPaint: number;
  glyphUpload: number;
  fade?: {
    wanted: string;
    from: string | null;
    to: string;
    start: number | null;
    time: number;
  };
  buildings?: number;
  labels?: number;
  patch?: { lng: number; lat: number; image: string | null }[];
}

/** Measures one load of the recorded tiles and optionally the outward and return pans.
 * @param globe Observed view. @param gl Drawing surface. @param scene Camera under test. @param longitude Starting camera longitude.
 * @param mode Pixel sampling and pan workload. @param round Unique trace mark within this browser.
 * @param detail Compares edge pixels with the settled center. @param wait Registers before moving.
 * @param resources Reads the dataset's native allocation counters. @param release Removes the measured view and source.
 * @param createTimer Enables the separate diagnostic trial with GPU, image lifetime and camera observations.
 * @param altitudes Camera datum heights for equal clearance at each pan position.
 * @param lastMeasurement Reads the submitted frame in the instrumented pan trial.
 * @returns Observation hooks, pan runner and report for this trial. */
export const observeMvtLoad = (
  globe: GlobeMap,
  gl: WebGL2RenderingContext,
  scene: 'city' | 'station' | 'tokyo',
  longitude: number,
  mode: 'load' | 'edges' | 'pan' | 'continuous' | 'pan-detail' | 'long-pan',
  round: number,
  detail: typeof firstMvtDetail,
  wait: (event: 'idle' | 'render', action: () => void) => Promise<void>,
  resources: ReturnType<
    Awaited<ReturnType<typeof createObservedGlobeData>>['createObservedView']
  >['resources'],
  release: () => void,
  createTimer: typeof createTerrainSummaryGpuTimer | undefined,
  altitudes: number[] | undefined,
  lastMeasurement: () => FrameMeasurement | undefined
) => {
  const prefix = 'mvt.load.' + round;
  const origin = performance.mark(prefix).startTime;
  const now = () => performance.now() - origin;
  const key = ({ z, x, y }: MvtAddress) => [z, x, y].join('/');
  const frames: Frame[] = [];
  const imageEvents: MvtImageEvent[] = [];
  const drawn = new Set<number>();
  const gpu = createTimer?.(
    gl,
    {
      now: () => performance.now(),
      nextFrame: () =>
        new Promise<void>((done) => requestAnimationFrame(() => done())),
      scheduleTimeout: (callback, ms) => {
        const id = setTimeout(callback, ms);
        return () => clearTimeout(id);
      },
    },
    3000
  );
  const pointReads = new Map<
    string,
    { phase: string; tile: string; layer: string; count: number; ms: number }
  >();
  const tiles: { phase: string; kind: string; tile: string; t: number }[] = [];
  const recoveries: {
    phase: string;
    tile: string;
    layer: string;
    field: string;
    wire: boolean;
    start: number;
    ms: number;
  }[] = [];
  const inputs: {
    phase: string;
    lng: number;
    start: number;
    returned?: number;
    settled?: number;
    detailMs?: number;
    centerSha256?: string;
    measurement?: FrameMeasurement;
  }[] = [];
  const memory: {
    phase: string;
    js: number;
    wasm: number;
    resident: number;
    wire: number;
    elevation: number;
    terrainSummary: number;
    idleMeshBytes?: number;
    peakIdleMeshBytes?: number;
  }[] = [];
  let idleMeshBytes = 0,
    peakIdleMeshBytes = 0;
  let resident = 0,
    wire = 0;
  const screenCenter = {
    x: gl.drawingBufferWidth / 2,
    y: gl.drawingBufferHeight / 2,
  };
  const initialCenter = globe.unproject(screenCenter)!;
  const patches: { ms: number; pixels: Uint8Array }[] = [];
  let phase = 'load',
    current: Frame | undefined;
  let readingCenter = false;
  const selections: {
    t: number;
    phase: string;
    center: { lng: number; lat: number } | null;
    tiles: string[];
  }[] = [];
  const builds: {
    t: number;
    phase: string;
    key: string;
    part: number;
    features: number;
    generation: number;
    revision: number;
    partial: boolean;
    bytes: number;
    ms: number;
  }[] = [];
  const partIds = new WeakMap<object, number>();
  const blockStores = new WeakMap<
    object,
    { key: string; part: number; features: number }
  >();
  let nextPartId = 0;
  const probe = {
    images: new WeakMap<ImageBitmap, MvtAddress>(),
    blockKeys: new WeakMap<object, string>(),
    attachBlock(store: object, part: object, features: number) {
      const key = probe.blockKeys.get(part);
      if (!key) return;
      let id = partIds.get(part);
      if (!id) partIds.set(part, (id = ++nextPartId));
      blockStores.set(store, { key, part: id, features });
    },
    build(
      store: object,
      generation: number,
      revision: number,
      partial: boolean,
      bytes: number,
      ms: number
    ) {
      const block = blockStores.get(store);
      if (block)
        builds.push({
          ...block,
          phase,
          t: now(),
          generation,
          revision,
          partial,
          bytes,
          ms,
        });
    },
    cacheBytes(bytes: number, admitted: boolean) {
      idleMeshBytes = bytes;
      if (admitted) peakIdleMeshBytes = Math.max(peakIdleMeshBytes, bytes);
    },
    demand(camera: Camera, core: CoordinateCore, pointer: number) {
      const center = camera.unproject(screenCenter);
      const count = core.doubles(core.api.gm_requests_info(pointer), 8)[1];
      const rows = core.integers(
        core.api.gm_requests_union(pointer),
        count * 3
      );
      const tiles = [];
      for (let i = 0; i < rows.length; i += 3)
        tiles.push(rows[i] + '/' + rows[i + 1] + '/' + rows[i + 2]);
      selections.push({ phase, t: now(), center, tiles });
    },
    admit(id: number, image: ImageBitmap) {
      const tile = probe.images.get(image);
      if (tile)
        imageEvents.push({
          kind: 'admit',
          id,
          tile: key(tile),
          bytes: image.width * image.height * 4,
          t: now(),
        });
    },
    release(id: number, reason: 'planner' | 'dispose') {
      imageEvents.push({ kind: 'release', id, reason, t: now() });
    },
    drawImage(id: number) {
      drawn.add(id);
    },
    elapsed(kind: 'buildings' | 'labels', start: number) {
      if (current)
        current[kind] = (current[kind] ?? 0) + performance.now() - start;
    },
    gpuStart() {
      if (current) gpu?.begin(current.index);
    },
    gpuEnd() {
      gpu?.end();
    },
    fade(
      wanted: MvtAddress,
      from: MvtAddress | undefined,
      to: MvtAddress,
      start: number,
      time: number
    ) {
      if (readingCenter && current)
        current.fade = {
          wanted: key(wanted),
          from: from ? key(from) : null,
          to: key(to),
          start: Number.isFinite(start) ? start - origin : null,
          time: time - origin,
        };
    },
    geometry(bytes: number, physical: number) {
      resident += bytes;
      wire += physical;
    },
    center: undefined as
      ((u: number, v: number) => MvtAddress | undefined) | undefined,
    request() {
      const index = frames.length;
      frames.push({
        index,
        phase,
        request: now(),
        begin: null,
        end: null,
        center: null,
        glyphs: 0,
        glyphPaint: 0,
        glyphUpload: 0,
      });
      return index;
    },
    begin(index: number | undefined) {
      current = index === undefined ? undefined : frames[index];
      if (current) {
        drawn.clear();
        current.begin = now();
        performance.mark(prefix + '.' + index);
      }
    },
    end(index: number | undefined) {
      if (index === undefined || !current) return;
      current.end = now();
      const center =
        phase === 'load' ? initialCenter : globe.unproject(screenCenter);
      if (!center)
        throw new Error('Missing ground at the center of the measured view.');
      const u = (center.lng + 180) / 360,
        v =
          (1 - Math.asinh(Math.tan((center.lat * Math.PI) / 180)) / Math.PI) /
          2;
      readingCenter = true;
      const tile = probe.center?.(u, v);
      readingCenter = false;
      current.center = tile ? key(tile) : null;
      if (gpu) {
        current.patch = [];
        for (const dy of [-32, 0, 31])
          for (const dx of [-32, 0, 31]) {
            const at = globe.unproject({
              x: screenCenter.x + dx,
              y: screenCenter.y + dy,
            });
            if (!at) continue;
            const image = probe.center?.(
              (at.lng + 180) / 360,
              (1 - Math.asinh(Math.tan((at.lat * Math.PI) / 180)) / Math.PI) / 2
            );
            current.patch.push({ ...at, image: image ? key(image) : null });
          }
      }
      if (gpu)
        imageEvents.push({ kind: 'frame', ids: [...drawn], t: current.end });
      current = undefined;
    },
    tile(kind: string, tile: MvtAddress | undefined) {
      if (!tile) return;
      const address = key(tile),
        t = now();
      tiles.push({ phase, kind, tile: address, t });
      if (gpu && kind === 'paintStart')
        imageEvents.push({ kind: 'paint', tile: address, t });
    },
    glyph(kind: 'paint' | 'upload', start: number) {
      if (!current) return;
      if (kind === 'paint') {
        current.glyphs++;
        current.glyphPaint += performance.now() - start;
      } else current.glyphUpload += performance.now() - start;
    },
    point(tile: MvtAddress, layer: string, start: number) {
      const ms = performance.now() - start,
        address = key(tile),
        id = [phase, address, layer].join(':');
      let total = pointReads.get(id);
      if (!total)
        pointReads.set(
          id,
          (total = { phase, tile: address, layer, count: 0, ms: 0 })
        );
      total.count++;
      total.ms += ms;
    },
    recovery(
      tile: MvtAddress | undefined,
      layer: string,
      field: string,
      wire: boolean,
      start: number
    ) {
      if (tile)
        recoveries.push({
          phase,
          tile: key(tile),
          layer,
          field,
          wire,
          start: start - origin,
          ms: performance.now() - start,
        });
    },
  };
  const browser = window as typeof window & {
    __mvtProbe?: typeof probe;
    gc: () => void;
  };
  browser.__mvtProbe = probe;
  // Read back only in a dedicated trial. The map has already drawn its empty surface.
  const samplePatch = () => {
    const size = 64,
      pixels = new Uint8Array(size * size * 4);
    gl.readPixels(
      (gl.drawingBufferWidth - size) >> 1,
      (gl.drawingBufferHeight - size) >> 1,
      size,
      size,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels
    );
    patches.push({ ms: now(), pixels });
  };
  const stop = mode === 'edges' ? globe.on('render', samplePatch) : undefined;
  const collect = async () => {
    browser.gc();
    await new Promise<void>((done) => setTimeout(done, 0));
    browser.gc();
  };
  const snapshot = () => {
    const native = resources();
    const heap = (
      performance as Performance & { memory: { usedJSHeapSize: number } }
    ).memory;
    memory.push({
      phase,
      js: heap.usedJSHeapSize,
      wasm: native.wasmCapacityBytes,
      resident,
      wire,
      elevation: native.elevation.currentBytes,
      terrainSummary: native.terrainSummary.currentBytes,
      ...(mode === 'long-pan' && { idleMeshBytes, peakIdleMeshBytes }),
    });
  };
  const moving =
    mode === 'pan' ||
    mode === 'continuous' ||
    mode === 'pan-detail' ||
    mode === 'long-pan';
  if (moving) snapshot();
  return async () => {
    const idleMs = now();
    let gpuSamples:
      Awaited<ReturnType<NonNullable<typeof gpu>['drain']>> | undefined;
    stop?.();
    try {
      if (moving) {
        const distance = scene === 'city' ? -0.001 : 0.021;
        for (const pass of mode === 'pan' ? ['natural', 'forced'] : [mode]) {
          const steps =
            mode === 'long-pan'
              ? Array.from(
                  { length: 48 },
                  (_, i) => (12 - Math.abs(12 - ((i + 1) % 24))) / 2
                )
              : [0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25, 0];
          for (const [i, step] of steps.entries()) {
            phase =
              mode === 'long-pan'
                ? 'long-' + (i + 1)
                : pass + (i < 4 ? 'Out' : 'Back');
            if (pass === 'forced' && i === 4) await collect();
            const lng = longitude + step * distance;
            const input: (typeof inputs)[number] = {
              phase,
              lng,
              start: now(),
              settled: undefined as number | undefined,
            };
            inputs.push(input);
            const endpoint = i === 3 || i === 7;
            const sample = mode === 'pan-detail' && endpoint;
            const settle = mode === 'long-pan' || mode === 'pan' || sample;
            const stopEndpoint = sample
              ? globe.on('render', samplePatch)
              : undefined;
            try {
              await wait(settle ? 'idle' : 'render', () => {
                globe.setView({
                  lng,
                  ...(altitudes && {
                    z: altitudes[
                      mode === 'long-pan' ? 0 : Math.round(step * 4)
                    ],
                  }),
                });
                if (gpu) input.returned = now();
              });
            } finally {
              stopEndpoint?.();
            }
            if (settle) input.settled = now();
            if (mode === 'continuous' && createTimer)
              input.measurement = lastMeasurement();
            if (sample) {
              const found = detail(patches, 64);
              if (found === undefined)
                throw new Error('No settled pan endpoint edges');
              input.detailMs = found - input.start;
              const bytes = Uint8Array.from(patches.at(-1)!.pixels);
              const digest = await crypto.subtle.digest('SHA-256', bytes);
              input.centerSha256 = Array.from(new Uint8Array(digest), (byte) =>
                byte.toString(16).padStart(2, '0')
              ).join('');
              patches.length = 0;
            }
            if (endpoint || mode === 'long-pan') snapshot();
          }
        }
        await wait('idle', () => globe.resize());
        gpuSamples = await gpu?.drain();
        phase = 'released';
        release();
        await collect();
        snapshot();
        if (resident || wire || idleMeshBytes)
          throw new Error('MVT heap ownership remained after release');
      }
      const detailMs = mode === 'edges' ? detail(patches, 64) : undefined;
      if (mode === 'edges' && detailMs === undefined)
        throw new Error('No settled center edges');
      if (!frames.some((f) => f.center))
        throw new Error('Missing contributing center image');
      return {
        scene,
        idleMs,
        detailMs,
        frames,
        tiles,
        recoveries,
        pointReads: [...pointReads.values()],
        inputs,
        memory,
        ...(gpu && {
          imageEvents,
          selections,
          builds,
          gpuSamples: gpuSamples ?? (await gpu.drain()),
        }),
      };
    } finally {
      gpu?.dispose();
      delete browser.__mvtProbe;
    }
  };
};
