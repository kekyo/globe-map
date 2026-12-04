// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import { createTerrain, prepareTerrainInput } from '../src/terrain.ts';
import { createRasterGeometry } from '../src/raster-geometry.ts';
import { createExtrusionDisplay } from '../src/extrusion-display.ts';
import { createVectorCollection } from '../src/vector-collection.ts';
import { createRasterGeometrySharing } from '../src/raster-geometry.ts';
import { vectorPaint } from '../src/vector-paint.ts';
import { defaultQuality } from '../src/quality.ts';
import { createMeter } from '../src/measurement.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
const grid = (id: string, west: number, value: number): HeightGrid => ({
  sourceId: 'local',
  id,
  revision: String(value),
  verticalReference: 'sphere',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 3,
  height: 3,
  halo: 0,
  sampleLocation: 'nodes',
  bounds: { west, east: west + 10, north: 10, south: -10 },
  values: new Float32Array(9).fill(value),
  validity: new Uint8Array(9).fill(1),
});

it.each(['scalar', 'simd'] as const)(
  'invalidates the interpolation and normal support of a single %s DEM edit',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    const bounds = core.allocate(32);
    const values = new Float32Array(25).fill(100);
    const validity = new Uint8Array(25).fill(1);
    const input = {
      ...grid('ridge', 174, 100),
      width: 5,
      height: 5,
      bounds: { west: 174, east: 186, north: 6, south: -6 },
      values,
      validity,
    };
    try {
      terrain.set(input);
      const revision = () =>
        core.doubles(core.api.gm_terrain_info(terrain.native()), 10)[0];
      const changed = (since: number, lng: number, lat: number) => {
        core.doubles(bounds, 4).set([lng, lat, lng, lat]);
        return !!core.api.gm_terrain_region_changed(
          terrain.native(),
          since,
          bounds
        );
      };
      let since = revision();
      const edited = values.slice();
      edited[12] += 200;
      terrain.set({ ...input, values: edited, revision: 'raised' });
      expect(changed(since, 180, 0)).toBe(true);
      expect(changed(since, -175, 0)).toBe(true);
      expect(changed(since, 180, 5)).toBe(true);
      expect(changed(since, -175, 5)).toBe(false);
      since = revision();
      const mask = validity.slice();
      mask[12] = 0;
      terrain.set({ ...input, validity: mask, revision: 'missing' });
      expect(changed(since, 180, 0)).toBe(true);
      expect(changed(since, -175, 5)).toBe(false);
    } finally {
      terrain.dispose();
      core.api.free(bounds);
    }
  }
);
it.each(['scalar', 'simd'] as const)(
  'locates edited cells across lanes and row tails in %s terrain',
  async (variant) => {
    const core = await createCore(variant);
    const terrain = createTerrain(core, 'sphere');
    const query = core.allocate(32);
    try {
      for (const width of [12, 13, 14, 15]) {
        const height = 9;
        const size = width * height;
        const values = new Float32Array(size);
        const mask = new Uint8Array(size).fill(1);
        mask[0] = 0;
        const input = {
          ...grid('lanes', 0, 0),
          width,
          height,
          bounds: { west: 0, east: width - 1, north: height - 1, south: 0 },
          values,
          validity: mask,
        };
        for (let column = 0; column < width; ++column) {
          terrain.set({ ...input, revision: `before-${width}-${column}` });
          const since = core.doubles(
            core.api.gm_terrain_info(terrain.native()),
            10
          )[0];
          const edited = values.slice();
          const validity = mask.slice();
          edited[0] = NaN; // Masked payloads and signed zeros do not affect geometry.
          edited[1] = -0;
          const index = 4 * width + column;
          if (column % 2) validity[index] = 0;
          else edited[index] = 40;
          terrain.set({
            ...input,
            values: edited,
            validity,
            revision: `after-${width}-${column}`,
          });
          for (let y = 0; y < height; ++y) {
            for (let x = 0; x < width; ++x) {
              const dx = Math.abs(x - column),
                dy = Math.abs(y - 4);
              core.doubles(query, 4).set([x, y, x, y]);
              const changed = core.api.gm_terrain_region_changed(
                terrain.native(),
                since,
                query
              );
              expect(!!changed).toBe(
                (dx <= 2 && dy <= 1) || (dx <= 1 && dy <= 2)
              );
            }
          }
        }
      }
    } finally {
      core.api.free(query);
      terrain.dispose();
    }
  }
);

const collection = (left: number, right = 10): TerrainGridSet => ({
  sourceId: 'local',
  revision: String(left),
  verticalReference: 'sphere',
  minimumMeters: 0,
  maximumMeters: 100,
  retainPrevious: false,
  grids: [grid('left', -30, left), grid('right', 20, right)].map((grid) => ({
    id: grid.id,
    parentId: null,
    level: 0,
    bounds: grid.bounds,
    grid,
  })),
});
const context = () =>
  ({
    createBuffer: () => ({}),
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    deleteVertexArray: () => {},
    deleteBuffer: () => {},
  }) as unknown as WebGL2RenderingContext;
it.each(['scalar', 'simd'] as const)(
  'reuses all %s terrain meshes and uploaded buffers for unchanged data, then only replaces patches intersecting the edited grid',
  async (variant) => {
    const meter = createMeter(() => performance.now());
    meter.enabled = true;
    const core = await createCore(variant, meter),
      terrain = createTerrain(core, 'sphere'),
      camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 12000000, pitch: 0, bearing: 0 },
        800,
        600,
        45
      ),
      geometry = createRasterGeometry(context(), 0, terrain, true, undefined);
    core.setGeometryObservation(true);
    // Bounds are explicit test observations of the native geometry descriptors.
    const readBounds = () => {
      const owner = geometry.native();
      const count = core.doubles(core.api.gm_geometry_info(owner), 8)[0];
      const rows = core.api.gm_geometry_patches(owner);
      const bounds = new Map<number, HeightGrid['bounds']>();
      for (let i = 0; i < count; i++) {
        const id = core.integers(rows + i * 96, 1)[0];
        const values = core.doubles(rows + i * 96 + 64, 4);
        bounds.set(id, {
          west: values[0],
          north: values[1],
          east: values[2],
          south: values[3],
        });
      }
      return bounds;
    };
    const sample = () => ({
      geometry: core.getGeometryStatistics(),
      pointCount: 0,
      transformedPoints: 0,
      interpolationEvaluations: 0,
      memoryGrowths: core.getMemoryGrowths(),
      memoryBytes: core.memory.buffer.byteLength,
    });
    const prepare = () => {
      geometry.select(camera, 1, defaultQuality);
      geometry.prepare(camera);
      for (const patch of geometry.patches()) patch.buffers();
    };
    try {
      terrain.set(collection(10));
      prepare();
      const before = [...geometry.patches()];
      const beforeBounds = readBounds();
      expect(before.length).toBeGreaterThan(4);
      meter.begin(1, sample());
      prepare();
      const idle = meter.end(sample())!;
      expect(idle.geometry.createdMeshes).toBe(0);
      expect(idle.bufferBytes).toBe(0);
      terrain.set({ ...collection(10), revision: 'same samples' });
      meter.begin(2, sample());
      prepare();
      const same = meter.end(sample())!;
      expect(
        geometry
          .patches()
          .every((patch, index) => patch.mesh === before[index]?.mesh)
      ).toBe(true);
      expect(same.geometry.createdMeshes).toBe(0);
      expect(same.bufferBytes).toBe(0);
      terrain.set(collection(20));
      meter.begin(3, sample());
      prepare();
      const changed = meter.end(sample())!;
      const nextBounds = readBounds();
      const unrelated = before.filter((patch) => {
        const bounds = beforeBounds.get(patch.key)!;
        return (
          bounds.west > -20 ||
          bounds.east < -30 ||
          bounds.north < -10 ||
          bounds.south > 10
        );
      });
      let retained = 0;
      for (const patch of unrelated) {
        const next = geometry
          .patches()
          .find(
            (candidate) =>
              JSON.stringify(nextBounds.get(candidate.key)) ===
              JSON.stringify(beforeBounds.get(patch.key))
          );
        if (next) {
          expect(next.mesh === patch.mesh).toBe(true);
          expect(next.buffers()).toBe(patch.buffers());
          retained++;
        }
      }
      expect(retained).toBeGreaterThan(0);
      expect(changed.geometry.createdMeshes).toBeGreaterThan(0);
      expect(changed.geometry.createdMeshes).toBeLessThan(
        geometry.patches().length
      );
    } finally {
      geometry.dispose();
      terrain.dispose();
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'tracks %s closed periodic change regions, retained samples, atomic replacement and bounded history',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    let native = 0;
    const revision = () =>
      core.doubles(core.api.gm_terrain_info(native), 10)[0];
    // Exercise the native closed-region journal directly; geometry owns its revision now.
    const changedSince = (since: number, bounds: HeightGrid['bounds']) => {
      const input = core.allocate(32);
      try {
        core
          .doubles(input, 4)
          .set([bounds.west, bounds.north, bounds.east, bounds.south]);
        return !!core.api.gm_terrain_region_changed(native, since, input);
      } finally {
        core.api.free(input);
      }
    };
    const left = grid('left', -30, 10),
      right = grid('right', 20, 10);
    const region = { west: 20, north: 5, east: 25, south: -5 };
    try {
      terrain.set(collection(10));
      native = terrain.native();
      const initial = revision();
      terrain.set({
        ...collection(10),
        grids: [...collection(10).grids].reverse(),
      });
      expect(changedSince(initial, region)).toBe(false);
      terrain.set(collection(20));
      const edited = revision();
      expect(changedSince(initial, region)).toBe(false);
      expect(
        changedSince(initial, {
          west: -20,
          north: 5,
          east: -15,
          south: -5,
        })
      ).toBe(true);
      terrain.set({
        ...collection(20),
        retainPrevious: true,
        grids: collection(20).grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect(changedSince(edited, left.bounds)).toBe(false);
      const retained = revision();
      terrain.set({
        ...collection(20),
        retainPrevious: false,
        grids: collection(20).grids.map((entry) => ({ ...entry, grid: null })),
      });
      expect(changedSince(retained, left.bounds)).toBe(true);
      const seam = {
        ...grid('seam', 170, 5),
        bounds: { west: 170, east: 190, north: 10, south: -10 },
      };
      terrain.set(seam);
      const seamRevision = revision();
      terrain.set({ ...seam, values: new Float32Array(9).fill(6) });
      expect(
        changedSince(seamRevision, {
          west: -180,
          east: -170,
          north: 1,
          south: -1,
        })
      ).toBe(true);
      expect(changedSince(seamRevision, region)).toBe(false);
      const valid = revision();
      expect(() =>
        terrain.set({ ...seam, validity: new Uint8Array(1) })
      ).toThrow();
      expect(revision()).toBe(valid);
      expect(changedSince(valid, region)).toBe(false);
      // A long-hidden geometry cannot rely on rectangles evicted from bounded storage.
      for (let i = 0; i < 260; i++)
        terrain.set({ ...seam, values: new Float32Array(9).fill(i % 2) });
      expect(changedSince(valid, region)).toBe(true);
      terrain.set(collection(10));
      const beforeScene = terrain.state.getSnapshot().revision;
      const { terrain: input } = prepareTerrainInput(
        core,
        {
          ...right,
          verticalReference: 'wgs84-ellipsoid',
        },
        'wgs84-ellipsoid',
        () => undefined
      );
      const replacement = terrain.prepareScene('wgs84-ellipsoid', input);
      input.dispose();
      const release = replacement.commit();
      release();
      native = terrain.native();
      expect(terrain.state.getSnapshot().revision).toBeGreaterThan(beforeScene);
      const afterScene = revision();
      terrain.set({ ...right, verticalReference: 'wgs84-ellipsoid' });
      expect(changedSince(afterScene, region)).toBe(false);
      terrain.set(null);
      expect(changedSince(afterScene, region)).toBe(true);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'invalidates %s normals when halo/mask values change but ignores absent sample payloads',
  async (variant) => {
    const core = await createCore(variant),
      terrain = createTerrain(core, 'sphere');
    let native = 0;
    const revision = () =>
      core.doubles(core.api.gm_terrain_info(native), 10)[0];
    // Exercise the native closed-region journal directly; geometry owns its revision now.
    const changedSince = (since: number, bounds: HeightGrid['bounds']) => {
      const input = core.allocate(32);
      try {
        core
          .doubles(input, 4)
          .set([bounds.west, bounds.north, bounds.east, bounds.south]);
        return !!core.api.gm_terrain_region_changed(native, since, input);
      } finally {
        core.api.free(input);
      }
    };

    const raw = grid('masked', -30, 10);
    raw.validity[0] = 0;
    raw.values[0] = NaN;
    try {
      terrain.set(raw);
      native = terrain.native();
      const before = revision();
      terrain.set({
        ...raw,
        values: Float32Array.from(raw.values, (value, index) =>
          index === 0 ? 123 : value
        ),
      });
      expect(changedSince(before, raw.bounds)).toBe(false);
      const normal = revision();
      terrain.set({
        ...raw,
        validity: new Uint8Array(9).fill(1),
        values: new Float32Array(9).fill(10),
      });
      expect(changedSince(normal, raw.bounds)).toBe(true);
      const halo = {
        ...raw,
        width: 1,
        height: 1,
        sampleLocation: 'cell-centers' as const,
        halo: 1 as const,
        validity: new Uint8Array(9).fill(1),
        values: new Float32Array(9).fill(10),
      };
      terrain.set(halo);
      const beforeHalo = revision();
      const values = halo.values.slice();
      values[0] = 20;
      terrain.set({ ...halo, values });
      expect(changedSince(beforeHalo, raw.bounds)).toBe(true);
    } finally {
      terrain.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'resamples and uploads only buildings intersecting an edited or removed DEM region (%s)',
  async (variant) => {
    const meter = createMeter(() => performance.now());
    meter.enabled = true;
    const core = await createCore(variant, meter);
    const terrain = createTerrain(core, 'sphere');
    const gl = context(),
      sharing = createRasterGeometrySharing(gl, core);
    const ground = createRasterGeometry(gl, 0, terrain, true, undefined);
    const camera = createCamera(
      core,
      { lng: 0, lat: 0, z: 12000000, pitch: 0, bearing: 0 },
      800,
      600,
      45
    );
    const buildings = createVectorCollection(core);
    const display = createExtrusionDisplay(
      core,
      gl,
      buildings,
      { heightProperty: 'height' },
      () => 1,
      () => vectorPaint('fill', {}),
      () => ({ mode: 'terrain' }),
      terrain,
      sharing,
      () => new Map()
    );
    const prepare = () => {
      const { measurement } = meter.measureInput(() =>
        display.prepare(camera, ground)
      );
      return ['extrusion.build', 'extrusion.sample', 'extrusion.upload'].map(
        (name) => measurement?.stages[name]?.calls ?? 0
      );
    };
    try {
      buildings.replace(
        [-25, 25].map((west) => ({
          group: 'buildings',
          data: {
            features: [{ id: west, properties: { height: 50 } }],
            paths: [{ feature: 0, kind: 'outer', start: 0, count: 4 }],
            coordinates: Float64Array.of(
              west,
              0,
              NaN,
              west + 1,
              0,
              NaN,
              west,
              1,
              NaN,
              west,
              0,
              NaN
            ),
          },
        })),
        () => {}
      );
      terrain.set(collection(10));
      expect(prepare()).toEqual([2, 2, 2]);
      terrain.set(collection(20));
      expect(prepare()).toEqual([1, 1, 1]);
      terrain.set(collection(20));
      expect(prepare()).toEqual([0, 0, 0]);
      const remaining = collection(20);
      terrain.set({ ...remaining, grids: remaining.grids.slice(0, 1) });
      expect(prepare()).toEqual([1, 1, 1]);
      const input = prepareTerrainInput(
        core,
        collection(40, 30),
        'sphere',
        () => {}
      ).terrain;
      try {
        const replacement = terrain.prepareScene('sphere', input);
        replacement.commit()();
        expect(prepare()).toEqual([2, 2, 2]);
      } finally {
        input.dispose();
      }

      // Two buildings can share one GPU buffer even when different DEMs cover them.
      const block = {
        group: 'block',
        data: {
          features: [
            { id: 'west', properties: { height: 25 } },
            { id: 'east', properties: { height: 30 } },
          ],
          paths: [
            { feature: 0, kind: 'outer', start: 0, count: 4 },
            { feature: 1, kind: 'outer', start: 4, count: 4 },
          ],
          coordinates: Float64Array.of(
            -25,
            0,
            NaN,
            -24,
            0,
            NaN,
            -25,
            1,
            NaN,
            -25,
            0,
            NaN,
            25,
            0,
            NaN,
            26,
            0,
            NaN,
            25,
            1,
            NaN,
            25,
            0,
            NaN
          ),
        },
      } as const;
      buildings.replace([block], () => {});
      const bytes = () =>
        meter.measureInput(() => display.prepare(camera, ground)).measurement!
          .work['extrusion.uploadBytes'] ?? 0;
      let gpu = new Float32Array(),
        partialBytes = 0;
      gl.bufferData = (_target, data) => {
        if (!(data instanceof Float32Array))
          throw new Error('Expected extrusion vertices.');
        gpu = data.slice();
      };
      const whole = bytes();
      const initial = gpu.slice();
      gl.bufferSubData = ((
        _target: number,
        offset: number,
        data: Float32Array
      ) => {
        gpu.set(data, offset / 4);
        partialBytes += data.byteLength;
      }) as typeof gl.bufferSubData;
      terrain.set(collection(40, 60));
      expect(bytes()).toBe(whole / 2);
      expect(partialBytes).toBe(whole / 2);
      expect(bytes()).toBe(0);
      const patched = gpu.slice();
      expect(patched).not.toEqual(initial);
      buildings.replace([{ ...block }], () => {});
      expect(bytes()).toBe(whole);
      expect(gpu).toEqual(patched);

      buildings.replace(
        [
          {
            group: 'edge',
            data: {
              features: [{ id: 'boundary', properties: { height: 25 } }],
              paths: [{ feature: 0, kind: 'outer', start: 0, count: 4 }],
              coordinates: Float64Array.of(
                0.2,
                0,
                NaN,
                -1,
                1,
                NaN,
                -1,
                -1,
                NaN,
                0.2,
                0,
                NaN
              ),
            },
          },
        ],
        () => {}
      );
      terrain.set(grid('edge', 0.2, 10));
      expect(bytes()).toBeGreaterThan(0);
      // The eastmost vertex lies exactly on the changed grid's west edge.
      terrain.set(grid('edge', 0.2, 20));
      expect(bytes()).toBeGreaterThan(0);
    } finally {
      display.dispose();
      buildings.dispose();
      ground.dispose();
      sharing.dispose();
      camera.dispose();
      terrain.dispose();
    }
  }
);
