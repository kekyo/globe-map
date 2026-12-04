// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import {
  buildExtrusionMesh,
  createExtrusionMeshCache,
  extrusionLevels,
  retainExtrusionMesh,
} from '../src/extrusion-mesh.ts';
import { createTerrain } from '../src/terrain.ts';
import { createVectorStore } from '../src/vector-store.ts';
import {
  createVectorCollection,
  shareVectorPart,
} from '../src/vector-collection.ts';
import type { RasterPlacement } from '../src/height.ts';
import { readVectorFixture } from './vector-fixture.ts';

it('reuses a hidden Tokyo building part within the source budget and releases it when the tile leaves', async () => {
  const [data] = await readVectorFixture('14-14552-6451-extruded');
  const part = { group: 'building', data };
  const core = await createCore('scalar');
  const collection = createVectorCollection(core);
  const terrain = createTerrain(core, 'sphere');
  shareVectorPart(core, part);
  const register = createExtrusionMeshCache(3 * 1024 * 1024);
  const releaseTile = register(part);
  const style = {
    heightProperty: 'render_height',
    baseProperty: 'render_min_height',
  };
  const ground = { mode: 'terrain' } as const;
  const show = (placement: RasterPlacement) => {
    collection.replace([part], () => {});
    const store = collection.entries().keys().next().value!;
    return retainExtrusionMesh(store, style, terrain, placement, () =>
      buildExtrusionMesh(
        core,
        store,
        extrusionLevels(store, style).levels,
        terrain,
        placement,
        undefined
      )
    );
  };
  const hide = (lease: ReturnType<typeof show>) => {
    collection.replace([], () => {});
    lease.dispose();
    expect(collection.state().featureCount).toBe(0);
  };
  try {
    const first = show(ground);
    hide(first);
    const back = show(ground),
      otherView = show(ground);
    expect(back.mesh).toBe(first.mesh);
    expect(otherView.mesh).toBe(back.mesh);
    expect(back.makeEditable()).toBe(false);
    otherView.dispose();
    hide(back);

    // A different surface needs new vertices. Only one version fits the budget.
    terrain.set({
      sourceId: 'dem',
      id: 'city',
      revision: '2',
      verticalReference: 'sphere',
      unit: 'meters',
      width: 2,
      height: 2,
      tilingScheme: 'equirectangular',
      sampleLocation: 'nodes',
      halo: 0,
      bounds: { west: 138, east: 141, north: 37, south: 34 },
      values: new Float32Array(4).fill(120),
      validity: new Uint8Array(4).fill(1),
    });
    const raised = show(ground);
    expect(raised.mesh).not.toBe(first.mesh);
    hide(raised);
    expect(first.mesh.data.byteLength).toBe(0);
    expect(raised.mesh.data.byteLength).toBeGreaterThan(0);
    const active = show(ground);
    expect(active.mesh).toBe(raised.mesh);
    releaseTile();
    expect(active.mesh.faceIndices.length).toBeGreaterThan(0);
    hide(active);
    expect(active.mesh.data.byteLength).toBe(0);
  } finally {
    releaseTile();
    collection.dispose();
    terrain.dispose();
  }
});

it('keeps the Tokyo building vertices and triangle identities usable on the same heap after memory grows', async () => {
  const [input] = await readVectorFixture('14-14552-6451-extruded');
  const core = await createCore('scalar');
  const store = createVectorStore(core);
  const terrain = createTerrain(core, 'sphere');
  try {
    store.commit(store.prepare(input));
    const { levels } = extrusionLevels(store, {
      heightProperty: 'render_height',
      baseProperty: 'render_min_height',
    });
    const mesh = buildExtrusionMesh(
      core,
      store,
      levels,
      terrain,
      { mode: 'constant', heightMeters: 0 },
      undefined
    );
    try {
      expect(mesh.data.byteLength).toBe(2493216);
      expect(mesh.data.buffer === core.memory.buffer).toBe(true);
      expect(mesh.faceIndices.buffer === core.memory.buffer).toBe(true);
      expect(mesh.faceIndices.length).toBe(25971);
      const first = mesh.data.slice(0, 8);
      const id = mesh.featureId(mesh.faceIndices[0]);
      core.memory.grow(1);
      expect(mesh.data.slice(0, 8)).toEqual(first);
      expect(mesh.featureId(mesh.faceIndices[0])).toBe(id);
      expect(store.feature(id)?.id).toBe(id);
    } finally {
      mesh.dispose();
    }
  } finally {
    terrain.dispose();
    store.dispose();
  }
});

it('reads a dense partial mesh in bounded native calls and reproduces the corresponding full triangles', async () => {
  const [input] = await readVectorFixture('14-14552-6451-extruded');
  const meter = createMeter(() => 0);
  meter.enabled = true;
  const core = await createCore('simd', meter);
  const store = createVectorStore(core);
  const terrain = createTerrain(core, 'sphere');
  try {
    store.commit(store.prepare(input));
    const { levels } = extrusionLevels(store, {
      heightProperty: 'render_height',
      baseProperty: 'render_min_height',
    });
    const ground = { mode: 'terrain' } as const;
    const full = buildExtrusionMesh(
      core,
      store,
      levels,
      terrain,
      ground,
      undefined,
      true
    );
    try {
      const from = full.runs[3];
      const to = full.runs.find((run) => run.first >= from.first + 300)!;
      const { value: part, measurement } = meter.measureInput(() =>
        buildExtrusionMesh(
          core,
          store,
          levels,
          terrain,
          ground,
          { first: from.first, end: to.first },
          true
        )
      );
      try {
        expect(part.data).toEqual(
          full.data.subarray(from.vertex * 8, to.vertex * 8)
        );
        expect(part.faceIndices).toEqual(
          full.faceIndices.subarray(from.vertex / 3, to.vertex / 3)
        );
        expect(part.roofEdges).toHaveLength(0);
        expect(measurement!.wasmCalls).toBeLessThan(32);
      } finally {
        part.dispose();
      }
    } finally {
      full.dispose();
    }
  } finally {
    terrain.dispose();
    store.dispose();
  }
});

it('shares building vertices for equal placements and keeps different base heights independent', async () => {
  const core = await createCore('scalar');
  const store = createVectorStore(core);
  const terrain = createTerrain(core, 'sphere');
  const style = {
    heightProperty: 'render_height',
    baseProperty: 'render_min_height',
  };
  const [input] = await readVectorFixture('14-14552-6451-extruded');
  try {
    store.commit(store.prepare(input));
    const { levels } = extrusionLevels(store, style);
    let builds = 0;
    const open = (heightMeters: number) => {
      const placement = { mode: 'constant' as const, heightMeters };
      return retainExtrusionMesh(store, style, terrain, placement, () => {
        builds++;
        return buildExtrusionMesh(
          core,
          store,
          levels,
          terrain,
          placement,
          undefined
        );
      });
    };
    const first = open(0),
      second = open(0),
      raised = open(200);
    try {
      expect(builds).toBe(2);
      expect(first.mesh.data.byteOffset).toBe(second.mesh.data.byteOffset);
      expect(first.mesh.data.byteOffset).not.toBe(raised.mesh.data.byteOffset);
      expect(first.makeEditable()).toBe(false);
      first.dispose();
      const radius = (row: Float32Array) =>
        Math.hypot(row[0] + row[3], row[1] + row[4], row[2] + row[5]);
      expect(radius(raised.mesh.data) - radius(second.mesh.data)).toBeCloseTo(
        200,
        4
      );
      expect(second.makeEditable()).toBe(true);
    } finally {
      first.dispose();
      second.dispose();
      raised.dispose();
    }
  } finally {
    terrain.dispose();
    store.dispose();
  }
});
