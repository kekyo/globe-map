// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { describe, expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createCamera } from './camera-fixture.ts';

describe.each(['scalar', 'simd'] as const)('%s coordinate core', (variant) => {
  it('loads the requested Wasm and preserves double precision across the dateline and poles', async () => {
    const core = await createCore(variant);
    expect(core.variant).toBe(variant);
    expect(core.memory).toBeInstanceOf(WebAssembly.Memory);
    for (const [lng, lat, z] of [
      [899.9999, 0, 100],
      [180.0001, 89.9, 100],
      [-540.01, -89.9, 100],
      [139.7, 35.7, 12000000],
    ]) {
      const camera = createCamera(
        core,
        { pitch: 0, lng, lat, z, bearing: 37 },
        1200,
        800,
        45
      );
      const location = { lng: lng + 0.00001, lat: lat + 0.00001 };
      const screen = camera.project(location)!;
      expect(screen).not.toBeNull();
      const result = camera.unproject(screen)!;
      expect(result.lng).toBeCloseTo(location.lng, 8);
      expect(result.lat).toBeCloseTo(location.lat, 8);
      expect(camera.project({ lng: lng + 180, lat: -lat })).toBeNull();
      camera.dispose();
    }
  });
});

it('refreshes camera memory views after the heap expands', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { pitch: 0, lng: 859.7, lat: 35.7, z: 100, bearing: 0 },
    800,
    600,
    45
  );
  const before = core.memory.buffer;
  const allocation = core.allocate(8 * 1024 * 1024);
  expect(core.memory.buffer).not.toBe(before);
  expect(core.getMemoryGrowths()).toBeGreaterThan(0);
  expect(camera.project(camera.view)!.x).toBeCloseTo(400, 6);
  expect(camera.unproject({ x: 400, y: 300 })!.lng).toBeCloseTo(859.7, 8);
  core.api.free(allocation);
  camera.dispose();
});

it('uses the scalar Wasm when SIMD validation is unavailable', async () => {
  const validate = WebAssembly.validate;
  try {
    WebAssembly.validate = () => false;
    const core = await createCore('auto');
    expect(core.variant).toBe('scalar');
    const camera = createCamera(
      core,
      { pitch: 0, lng: 0, lat: 0, z: 100, bearing: 0 },
      800,
      600,
      45
    );
    expect(camera.project({ lng: 0, lat: 0 })).toEqual({ x: 400, y: 300 });
    camera.dispose();
  } finally {
    WebAssembly.validate = validate;
  }
});
