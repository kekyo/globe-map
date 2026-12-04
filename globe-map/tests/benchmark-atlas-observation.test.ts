// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from '../src/disposal.ts';
import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import type { GlobeData } from '../src/types.ts';
import { createObservedTestView } from './globe-fixture.ts';

const runtime = vi.hoisted(() => ({
  core: undefined as CoordinateCore | undefined,
}));

// Native lifetime and metering remain real; only browser setup is omitted.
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

it.each(['scalar', 'simd'] as const)(
  'observes %s atlas input separately from drawing and counts exact ownership',
  async (wasm) => {
    const observed = await createObservedTestView(
      {} as HTMLCanvasElement,
      { wasm, view: { lng: 0, lat: 0, z: 10_000, bearing: 0 } },
      () => {},
      () => {}
    );
    const core = runtime.core!;
    expect(observed.atlasStatistics).toBeTypeOf('function');
    const register = (owner: number) => {
      const pointer = core.api.gm_icon_images_reserve(owner, 2, 3, 64);
      expect(pointer).toBeGreaterThan(0);
      new Uint8Array(core.memory.buffer, pointer, 24).set([
        255, 128, 64, 128, 10, 20, 30, 255, 2, 4, 6, 255, 4, 8, 12, 255, 20, 30,
        40, 0, 90, 60, 30, 85,
      ]);
      return core.api.gm_icon_images_commit(owner);
    };
    const first = core.api.gm_icon_images_create();
    const initial = observed.atlasStatistics();
    const off = observed.measureInput(() => register(first));
    expect(off.measurement).toBeUndefined();
    expect(observed.atlasStatistics()).toEqual(initial);
    const offPixels = [
      ...new Uint8Array(
        core.memory.buffer,
        core.api.gm_icon_images_pixels(first, off.value),
        24
      ),
    ];
    core.api.gm_icon_images_destroy(first);
    observed.setRecording(true);
    const owner = core.api.gm_icon_images_create();
    try {
      const current = observed.resources().atlas;
      expect(current).toMatchObject({
        owners: 1,
        images: 0,
        pages: 0,
        rgbaBytes: 0,
        pendingBytes: 0,
      });
      observed.resetAtlasPeaks();
      expect(observed.resources().atlas.peakBytes).toBe(current.currentBytes);
      const on = observed.measureInput(() => register(owner));
      expect(on.measurement!.operations).toMatchObject({
        gm_icon_images_reserve: { calls: 1 },
        gm_icon_images_commit: { calls: 1 },
      });
      expect([
        ...new Uint8Array(
          core.memory.buffer,
          core.api.gm_icon_images_pixels(owner, on.value),
          24
        ),
      ]).toEqual(offPixels);
      const work = observed.atlasStatistics();
      expect(work.reserveCalls - initial.reserveCalls).toBe(1);
      expect(work.commits - initial.commits).toBe(1);
      expect(work.premultipliedPixels - initial.premultipliedPixels).toBe(6);
      const memory = observed.resources().atlas;
      expect(memory).toMatchObject({
        owners: 1,
        images: 1,
        pages: 1,
        rgbaBytes: 24,
        pendingBytes: 0,
      });
      expect(memory.currentBytes).toBe(memory.metadataBytes + memory.rgbaBytes);
      expect(memory.peakBytes).toBeGreaterThan(memory.currentBytes);
      expect(
        observed.measureInput(() => {
          observed.atlasStatistics();
          observed.resources();
          observed.resetAtlasPeaks();
        }).measurement
      ).toMatchObject({ wasmCalls: 0, operations: {}, work: {} });
      expect(observed.resources().atlas.peakBytes).toBe(memory.currentBytes);
      const beforeGrowth = core.memory.buffer;
      const allocation = core.allocate(beforeGrowth.byteLength + 1024);
      try {
        expect(core.memory.buffer).not.toBe(beforeGrowth);
        expect(observed.atlasStatistics()).toEqual(work);
        expect(observed.resources().atlas).toEqual({
          ...memory,
          peakBytes: memory.currentBytes,
        });
      } finally {
        core.api.free(allocation);
      }
      observed.setRecording(false);
      expect(core.api.gm_icon_images_remove(owner, on.value)).toBe(1);
      expect(observed.atlasStatistics()).toEqual(work);
      expect(observed.resources().atlas).toMatchObject({
        owners: 1,
        images: 0,
        pages: 0,
        rgbaBytes: 0,
        pendingBytes: 0,
      });
    } finally {
      core.api.gm_icon_images_destroy(owner);
      observed.map[Symbol.dispose]();
    }
    expect(observed.resources().atlas).toMatchObject({
      owners: 0,
      images: 0,
      pages: 0,
      metadataBytes: 0,
      rgbaBytes: 0,
      pendingBytes: 0,
      currentBytes: 0,
    });
    observed.resetAtlasPeaks();
    expect(observed.resources().atlas.peakBytes).toBe(0);
  }
);
