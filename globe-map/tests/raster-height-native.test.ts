// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RASTER_PLANES } from '../src/layout.ts';
import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera, RADIUS } from './camera-fixture.ts';
import * as meshes from './mesh-fixture.ts';
import { selectTiles } from './selection-fixture.ts';
import { defaultQuality } from '../src/quality.ts';
import { createPointStore } from '../src/points.ts';
import { createValueStore } from '../src/value-store.ts';
import { createIconGeometry } from '../src/icon-geometry.ts';

it.each(['scalar', 'simd'] as const)(
  'places %s raster vertices at the requested radius and preserves zero geometry',
  async (variant) => {
    const core = await createCore(variant),
      tile = { z: 19, x: 465595, y: 206425 };
    const original = meshes.createTileMesh(
      tile,
      20,
      undefined,
      'web-mercator',
      core
    );
    const zero = meshes.createTileMesh(
      tile,
      20,
      undefined,
      'web-mercator',
      core,
      0
    );
    const elevated = meshes.createTileMesh(
      tile,
      20,
      undefined,
      'web-mercator',
      core,
      5000
    );
    try {
      expect(zero.origin).toEqual(original.origin);
      expect(zero.vertices).toEqual(original.vertices);
      expect(zero.indices).toEqual(original.indices);
      expect(elevated.indices).toEqual(zero.indices);
      const count = elevated.vertices.length / RASTER_PLANES;
      for (let i = 0; i < count; i++) {
        const world = [0, 1, 2].map(
          (axis) => elevated.origin[axis] + elevated.vertices[axis * count + i]
        );
        expect(Math.abs(Math.hypot(...world) - RADIUS - 5000)).toBeLessThan(
          0.00001
        );
      }
    } finally {
      original.dispose();
      zero.dispose();
      elevated.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s elevated patches above the ground horizon and bounds shell-crossing LOD',
  async (variant) => {
    const core = await createCore(variant);
    const source = {
      tilingScheme: 'equirectangular' as const,
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 19,
    };
    const view = { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 89 };
    const camera = createCamera(core, view, 800, 600, 45);
    try {
      const ground = selectTiles(camera, source, 1, new Set(), defaultQuality);
      expect(
        selectTiles(camera, source, 1, new Set(), defaultQuality, 0)
      ).toEqual(ground);
      const elevated = selectTiles(
        camera,
        source,
        1,
        new Set(),
        defaultQuality,
        5000
      );
      // At 100 m the ground horizon is 0.32 degrees away. A 5 km cloud at
      // latitude 1 degree lies above it, inside this tilted viewport.
      const coversCloud = elevated.tiles.some((tile) => {
        const size = 2 ** tile.z;
        return (
          tile.x / (2 * size) <= 0.5 &&
          (tile.x + 1) / (2 * size) >= 0.5 &&
          90 - (tile.y / size) * 180 >= 1 &&
          90 - ((tile.y + 1) / size) * 180 <= 1
        );
      });
      expect(coversCloud).toBe(true);
      for (const z of [100, 4999.9, 5000, 5000.1, 10000]) {
        camera.update({ ...view, z }, 800, 600);
        camera.setClip(0.1, z + 2 * RADIUS + 5000);
        const selected = selectTiles(
          camera,
          source,
          1,
          new Set(),
          defaultQuality,
          5000
        );
        expect(selected.tiles.length).toBeGreaterThan(0);
        expect(selected.tiles.length).toBeLessThanOrEqual(256);
        expect(Number.isInteger(selected.gridZoom)).toBe(true);
        expect(selected.gridZoom).toBeLessThanOrEqual(27);
        expect(
          selected.tiles.every((tile) => selected.gridZoom - tile.z <= 5)
        ).toBe(true);
      }
    } finally {
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects invalid %s shell radii before allocation',
  async (variant) => {
    const core = await createCore(variant),
      tile = { z: 0, x: 0, y: 0 };
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 100, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    const source = {
      tilingScheme: 'web-mercator' as const,
      urlTemplate: '/{z}/{x}/{y}',
      tileSize: 256,
      minZoom: 0,
      maxZoom: 19,
    };
    try {
      for (const height of [NaN, Infinity, -Infinity, -RADIUS, -RADIUS - 1]) {
        expect(() =>
          meshes.createTileMesh(
            tile,
            5,
            undefined,
            'web-mercator',
            core,
            height
          )
        ).toThrow();
        expect(() =>
          selectTiles(camera, source, 1, new Set(), defaultQuality, height)
        ).toThrow();
      }
    } finally {
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s cross-projection UVs local and precise at zoom 22',
  async (variant) => {
    const core = await createCore(variant),
      tile = { z: 22, x: 4999998, y: 1300000 };
    const mesh = meshes.createTileMesh(
      tile,
      24,
      undefined,
      'equirectangular',
      core
    );
    const image = { z: 22, x: 2499999, y: 1650000 };
    const uv = meshes.createTileUV(mesh, image, 'web-mercator');
    try {
      const count = mesh.vertices.length / RASTER_PLANES,
        values = [...uv.vertices];
      expect(values).toHaveLength(count * 2);
      const north =
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * image.y) / 2 ** image.z))) *
          180) /
        Math.PI;
      const south =
        (Math.atan(
          Math.sinh(Math.PI * (1 - (2 * (image.y + 1)) / 2 ** image.z))
        ) *
          180) /
        Math.PI;
      for (let row = 0; row <= 4; row++)
        for (let column = 0; column <= 4; column++) {
          const index = row * 5 + column;
          const latitude = 90 - ((tile.y + row / 4) / 2 ** tile.z) * 180;
          const expectedY = (north - latitude) / (north - south);
          expect(values[index]).toBe(column / 8);
          expect(values[count + index]).toBe(Math.fround(expectedY));
        }
      const allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      expect(uv.vertices.buffer).toBe(core.memory.buffer);
      expect([...uv.vertices]).toEqual(values);
      core.api.free(allocation);
      mesh.dispose();
      expect([...uv.vertices]).toEqual(values);
    } finally {
      uv.dispose();
      mesh.dispose();
    }
    expect(() => uv.vertices).toThrow();
    expect(() => meshes.createTileUV(mesh, image, 'web-mercator')).toThrow();
  }
);

it.each(['scalar', 'simd'] as const)(
  'clips %s Mercator coverage at its geographic latitude limit across polar triangles',
  async (variant) => {
    const core = await createCore(variant);
    const mesh = meshes.createTileMesh(
      { z: 0, x: 0, y: 0 },
      5,
      undefined,
      'equirectangular',
      core
    );
    const uv = meshes.createTileUV(mesh, { z: 0, x: 0, y: 0 }, 'web-mercator');
    try {
      const count = mesh.vertices.length / RASTER_PLANES;
      const north = uv.vertices[count],
        south = uv.vertices[count + 33];
      const latitude = 84.375 + (5.625 * south) / (south - north);
      expect(latitude).toBeCloseTo(
        (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI,
        5
      );
      expect(north).toBeLessThan(0);
    } finally {
      uv.dispose();
      mesh.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s polar UVs outside Mercator coverage and unwraps the dateline continuously',
  async (variant) => {
    const core = await createCore(variant);
    const polar = meshes.createTileMesh(
      { z: 0, x: 0, y: 0 },
      2,
      undefined,
      'equirectangular',
      core
    );
    const edge = meshes.createTileMesh(
      { z: 4, x: 31, y: 8 },
      6,
      undefined,
      'equirectangular',
      core
    );
    const polarUV = meshes.createTileUV(
      polar,
      { z: 0, x: 0, y: 0 },
      'web-mercator'
    );
    const edgeUV = meshes.createTileUV(
      edge,
      { z: 4, x: 0, y: 8 },
      'web-mercator'
    );
    try {
      const count = polar.vertices.length / RASTER_PLANES;
      expect([...polarUV.vertices].every(Number.isFinite)).toBe(true);
      expect(polarUV.vertices[count]).toBeLessThan(0);
      expect(polarUV.vertices[count + 20]).toBeGreaterThan(1);
      const edgeCount = edge.vertices.length / RASTER_PLANES;
      expect(
        [...edgeUV.vertices.subarray(0, edgeCount)].every(
          (value) => value >= -0.5 && value <= 0
        )
      ).toBe(true);
      expect(edgeUV.vertices[4]).toBe(0);
    } finally {
      polarUV.dispose();
      edgeUV.dispose();
      polar.dispose();
      edge.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'updates %s icon clip coordinates when only the frame clip changes',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e9],
        [0, 1e9],
        [-1e9, 1e9],
        [0, 1e9],
        [0, 1e9],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      0
    );
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 5000, bearing: 0, pitch: 0 },
      800,
      600,
      45
    );
    try {
      points.add([{ id: 'ground', lng: 0, lat: 0, z: 0 }]);
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      const before = [...geometry.frame().corners.slice(0, 16)];
      camera.setClip(0.1, 20_000_000);
      expect(camera.near).toBe(0.1);
      expect(camera.far).toBe(20_000_000);
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      const frame = geometry.frame(),
        after = [...frame.corners.slice(0, 16)];
      expect(frame.computedQuads).toBe(1);
      expect(after.filter((_, index) => index % 4 !== 2)).toEqual(
        before.filter((_, index) => index % 4 !== 2)
      );
      const expected =
        (-(camera.far + camera.near) / (camera.far - camera.near)) * -5000 -
        (2 * camera.far * camera.near) / (camera.far - camera.near);
      expect(after[2]).toBe(Math.fround(expected));
      expect(after[2]).not.toBe(before[2]);
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      expect(geometry.frame().computedQuads).toBe(0);
      for (const [near, far] of [
        [0, 1],
        [1, 1],
        [2, 1],
        [NaN, 100],
        [0.1, Infinity],
      ])
        expect(() => camera.setClip(near, far)).toThrow();
      expect(camera.near).toBe(0.1);
      expect(camera.far).toBe(20_000_000);
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
