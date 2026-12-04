// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCamera } from '../src/camera.ts';
import { createCore } from '../src/core.ts';
import { createLighting } from '../src/lighting.ts';
import {
  createMvtBuildingProjection,
  fitMvtBuildingBlocks,
  rankMvtBuildingBlocks,
} from '../src/mvt-building-detail.ts';
import {
  createMvtBuildingReservation,
  indexMvtBuildings,
  type MvtBuildingBlock,
} from '../src/mvt-buildings.ts';
import { decodeMvtLayer, indexMvtTile } from '../src/mvt-decoding.ts';
import { stationTile } from './station-tile.ts';

const block = (
  key: string,
  lng: number,
  lat: number,
  top: number,
  bytes: number | (() => number) = 10
): MvtBuildingBlock => ({
  key,
  bounds: { west: lng, east: lng, north: lat, south: lat },
  top,
  detailTop: top,
  bottom: 0,
  get bytes() {
    return typeof bytes === 'number' ? bytes : bytes();
  },
  sources: new Map(),
  get part(): never {
    throw new Error('Detail selection must precede mesh construction');
  },
});

it('sees the walls of a near building and only the footprint of a distant building at the same camera altitude', async () => {
  const core = await createCore('scalar');
  const camera = createCamera(
    core,
    { lng: 136.941, lat: 35.258, z: 5000, pitch: 60, bearing: 0 },
    2274,
    1593,
    45
  );
  const light = createLighting(core, { mode: 'none' });
  try {
    const frame = light.evaluate(camera).values(0, 41).slice();
    const project = createMvtBuildingProjection()(frame, false, 0, undefined);
    const pixels = (y: number) => {
      const at = camera.pickSurface({ x: 1137, y })!;
      return project(block(String(y), at.lng, at.lat, 10));
    };
    expect(pixels(1592)).toBeGreaterThan(2);
    expect(pixels(796.5)).toBeLessThan(2);
    expect(pixels(1)).toBeLessThan(pixels(796.5));
    // Its roof crosses the near plane, but the entire block lies to the right of the screen.
    expect(project(block('outside', 137.25, 35.258, 11000))).toBe(0);
  } finally {
    light.dispose();
    camera.dispose();
  }
});

it('gives equal-height buildings a radial detail boundary and moves it with a nadir camera', async () => {
  const core = await createCore('scalar');
  const view = { lng: 136.939, lat: 35.15, z: 4200, pitch: 0, bearing: 0 };
  const camera = createCamera(core, view, 2657, 1853, 45);
  const light = createLighting(core, {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  });
  const project = createMvtBuildingProjection();
  const locations = [
    [0, 0],
    [-500, 0],
    [500, 0],
    [0, -500],
    [0, 500],
    [-1150, 0],
    [1150, 0],
  ];
  const blocks = locations.map(([x, y], i) => {
    const p = camera.pickSurface({
      x: 2657 / 2 + x,
      y: 1853 / 2 + y,
    })!;
    return block(String(i), p.lng, p.lat, 5);
  });
  const selected = (budget: number) => {
    const frame = light.evaluate(camera).values(0, 41).slice();
    const ranked = rankMvtBuildingBlocks(
      blocks,
      project(frame, true, 0, undefined)
    );
    return fitMvtBuildingBlocks(ranked, budget)
      .map((b) => b.key)
      .sort();
  };
  try {
    expect(selected(50)).toEqual(['0', '1', '2', '3', '4']);
    camera.update({ ...view, lng: blocks[6].bounds.east }, 2657, 1853);
    expect(selected(10)).toEqual(['6']);
    camera.update(view, 2657, 1853);
    expect(selected(10)).toEqual(['0']);
    camera.update({ ...view, z: 5350, bearing: 90 }, 2657, 1853);
    expect(selected(Infinity)).toEqual(['0', '1', '2', '3', '4']);
  } finally {
    light.dispose();
    camera.dispose();
  }
});

it('keeps the detail threshold continuous across inferred roofs without flattening their individual heights', async () => {
  const core = await createCore('scalar');
  const view = {
    lng: ((14421 + 768 / 4096) / 16384) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 6480 / 8192))) * 180) / Math.PI,
    z: 1700,
    pitch: 0,
    bearing: 0,
  };
  const camera = createCamera(core, view, 800, 600, 45);
  const light = createLighting(core, { mode: 'none' });
  try {
    const neighbors = [3840, 256].map((y, i) => {
      const address = { z: 14, x: 14421, y: 6479 + i };
      const layer = indexMvtTile(stationTile(768, y)).get('buildings')!;
      const tile = decodeMvtLayer(layer, address, 'buildings');
      return indexMvtBuildings(tile, 5, undefined, 'density')(address)[0];
    });
    // The two groups straddle the same tile edge. Their inferred maxima
    // straddle 5 m, but they should cross the two-pixel boundary together.
    expect(neighbors[0].top).toBeGreaterThan(5);
    expect(neighbors[1].top).toBeLessThan(5);
    const tower = block('tower', view.lng, view.lat, 40);
    const project = createMvtBuildingProjection();
    const visible = (z: number) => {
      camera.update({ ...view, z }, 800, 600);
      const frame = light.evaluate(camera).values(0, 41).slice();
      return rankMvtBuildingBlocks(
        [...neighbors, tower],
        project(frame, false, 0, undefined)
      ).map((b) => b.key);
    };
    expect(visible(1700)).toHaveLength(3);
    expect(visible(2000)).toEqual(['tower']);
  } finally {
    light.dispose();
    camera.dispose();
  }
});

it('keeps currently resolvable buildings within a shared byte allowance', () => {
  const low = block('low', 0, 0, 5),
    tall = block('tall', 0, 0, 100),
    medium = block('medium', 0, 0, 10);
  const candidates = [low, tall, medium];
  const score = (b: MvtBuildingBlock) =>
    b === low ? 1.6 : b === medium ? 2 : 8;
  const ranked = rankMvtBuildingBlocks(candidates, score);
  expect(fitMvtBuildingBlocks(ranked, 20)).toEqual([tall, medium]);
  expect(fitMvtBuildingBlocks(ranked, 10)).toEqual([tall]);
  expect(rankMvtBuildingBlocks(candidates, () => 1.99)).toEqual([]);
});

it('does not spend leftover bytes on isolated distant roofs past a gap at the same height', () => {
  const near = block('near', 0, 0, 5, 10);
  const middle = block('middle', 0, 0.01, 5, 8);
  const distant = block('distant', 0, 0.02, 5, 2);
  const small = block('small', 0, 0, 3, 2);
  const ranked = [near, middle, distant, small];
  const selected = (budget: number) =>
    fitMvtBuildingBlocks(ranked, budget).map((b) => b.key);
  expect(selected(14)).toEqual(['near', 'small']);
  expect(selected(20)).toEqual(['near', 'middle', 'distant']);
  // An individually unaffordable group must not suppress all its neighbors.
  expect(selected(9)).toEqual(['middle']);
});

it('learns the size of an underestimated spatial index and keeps affordable neighboring detail', async () => {
  const core = await createCore('scalar');
  const { checkExtrusionBytes, createVectorCollection, shareVectorPart } =
    await import('../src/vector-collection.ts');
  const collection = createVectorCollection(core);
  const part = {
    group: 'building',
    data: {
      features: [{ id: 'a', properties: { top: 10 } }],
      paths: [{ kind: 'outer' as const, feature: 0, start: 0, count: 4 }],
      coordinates: Float64Array.from([
        0, 0, 0, 0.01, 0, 0, 0.01, 0.01, 0, 0, 0, 0,
      ]),
    },
  };
  const used = () => core.doubles(core.api.gm_vector_observe(0), 1)[0];
  const before = used();
  const reservation = createMvtBuildingReservation(64);
  shareVectorPart(core, part, { reservation, inputBytes: 0 });
  const neighbor = block('neighbor', 0, 0, 10, 32);
  const larger = block('large', 0, 0, 10, () => reservation.bytes);
  const ranked = rankMvtBuildingBlocks([larger, neighbor], (b) =>
    b === larger ? 10 : 3
  );
  const selected = (budget: number) => fitMvtBuildingBlocks(ranked, budget);
  try {
    expect(selected(96)).toEqual([larger, neighbor]);
    expect(() => collection.replace([part], () => {})).toThrow(RangeError);
    expect(collection.state().featureCount).toBe(0);
    expect(used()).toBe(before);
    expect(selected(96)).toEqual([neighbor]);
    expect(selected(reservation.bytes + 32)).toEqual([larger, neighbor]);
    collection.replace([part], () => {});
    expect(collection.state().featureCount).toBe(1);
    const meshBytes = reservation.bytes * 2;
    const store = collection.owner('a')!;
    expect(() => checkExtrusionBytes(store, meshBytes)).toThrow(RangeError);
    expect(selected(meshBytes)).toEqual([neighbor]);
    checkExtrusionBytes(store, meshBytes);
    expect(selected(reservation.bytes + 32)).toEqual([larger, neighbor]);
  } finally {
    collection.dispose();
  }
});
