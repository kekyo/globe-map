// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { afterEach, expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';
import { createCamera } from '../src/camera.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createRasterDisplay } from '../src/raster-display.ts';
import { createRasterSourceState } from '../src/raster-source.ts';
import { defaultQuality } from '../src/quality.ts';

const runtime = vi.hoisted(() => ({
  core: undefined as CoordinateCore | undefined,
}));

// Keep packet preparation, image ownership and the benchmark recorder real.
// Browser drivers exercise the ordinary scheduling and WebGL draw path.
vi.mock('../src/globe.ts', () => ({
  createGlobeView: (
    _canvas: unknown,
    _options: unknown,
    _hooks: unknown,
    core: CoordinateCore,
    _state: unknown,
    data: GlobeData,
    release: () => void
  ) => {
    runtime.core = core;
    return { core, map: { data, ...releaseMethods(release) } };
  },
}));

afterEach(() => vi.unstubAllGlobals());

it.each(['scalar', 'simd'] as const)(
  'observes %s packet work only while recording and separates metadata, UV and shared mesh references',
  async (variant) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm: variant, view: { lng: 0, lat: 0, z: 12000000, bearing: 0 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    const gl = {
      getParameter: () => 4096,
      getExtension: () => null,
      deleteBuffer: () => {},
      deleteVertexArray: () => {},
      deleteTexture: () => {},
    } as unknown as WebGL2RenderingContext;
    vi.stubGlobal('fetch', async () => new Response('image'));
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 256,
      height: 256,
      close: () => {},
    }));
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = createRasterSourceState(
      {
        id: 'raster',
        type: 'raster-xyz',
        tilingScheme: 'equirectangular',
        urlTemplate: '/{z}/{x}/{y}',
        tileSize: 256,
        minZoom: 0,
        maxZoom: 0,
      },
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    const registration = source.registerDisplay(
      'ground',
      () => true,
      () => ({ mode: 'terrain' })
    );
    const geometry = createRasterGeometry(gl, 0, undefined, false, undefined);
    const display = createRasterDisplay(
      gl,
      registration,
      () => ({ mode: 'terrain' }),
      undefined,
      undefined
    );
    try {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      source.select(camera, 1, defaultQuality);
      await new Promise((resolve) => setImmediate(resolve));
      source.prepare(camera);
      const initial = observed.packetStatistics();
      expect(
        observed.measureInput(() => display.prepare(camera, geometry))
          .measurement
      ).toBeUndefined();
      expect(observed.packetStatistics()).toEqual(initial);
      const memory = observed.resources().packets;
      expect(memory.exclusiveMetadataBytes).toBeGreaterThan(0);
      expect(memory.uvBytes).toBeGreaterThan(0);
      expect(memory.meshReferenceBytes).toBeGreaterThan(0);
      expect(memory.activeRows).toBeGreaterThan(0);
      expect(memory.candidateRows).toBe(0);
      const physicalMeshes = observed.resources().meshes;
      const state = source.source.getState();

      observed.setRecording(true);
      display.lose();
      const measured = observed.measureInput(() =>
        display.prepare(camera, geometry)
      );
      const active = observed.packetStatistics();
      expect(active.prepareCalls - initial.prepareCalls).toBe(1);
      expect(active.commits - initial.commits).toBe(1);
      expect(active.uvBuilds - initial.uvBuilds).toBe(memory.uvResources);
      expect(measured.measurement?.operations.gm_packets_prepare.calls).toBe(1);
      expect(measured.measurement?.operations.gm_mesh_uv).toBeUndefined();
      expect(observed.resources().packets).toEqual(memory);
      expect(observed.resources().meshes).toEqual(physicalMeshes);
      expect(source.source.getState()).toEqual(state);
      expect(
        observed.measureInput(() => {
          observed.packetStatistics();
          observed.resources();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });

      display.prepare(camera, geometry);
      const reused = observed.packetStatistics();
      expect(reused.unchangedPrepares - active.unchangedPrepares).toBe(1);
      expect(reused.intersectionTests).toBe(active.intersectionTests);
      expect(reused.uvBuilds).toBe(active.uvBuilds);
      observed.setRecording(false);
      display.lose();
      display.prepare(camera, geometry);
      expect(observed.packetStatistics()).toEqual(reused);
      expect(observed.resources().packets).toEqual(memory);
    } finally {
      display.dispose();
      geometry.dispose();
      source.dispose();
      camera.dispose();
      observed.map.release();
    }
    expect(Object.values(observed.resources().packets)).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(observed.resources().meshes).toEqual({
      meshes: 0,
      exclusiveBytes: 0,
    });
  }
);
