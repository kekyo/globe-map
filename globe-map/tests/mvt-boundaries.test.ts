// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { readVectorFixture } from './vector-fixture.ts';

it('admits boundary lines clipped at fractional tile-edge intersections to the globe renderer', async () => {
  const parts = await readVectorFixture('tokyo-clipped-boundaries');
  expect(parts.length).toBeGreaterThan(0);
  const core = await createCore('scalar'),
    store = createVectorStore(core);
  try {
    for (const data of parts) {
      store.commit(store.prepare(data));
      expect(store.state().pathCount).toBe(data.paths.length);
    }
  } finally {
    store.dispose();
  }
});

import { connectMvtLines } from '../src/mvt-lines.ts';
import type { VectorData } from '../src/vector-types.ts';

const section = (x: number, from: number, to: number, y = 100): VectorData => ({
  space: { projection: 'web-mercator', z: 2, x, y: 1, extent: 4096 },
  features: [{ id: x, properties: { name: '琵琶湖', type: 'water' } }],
  paths: [{ kind: 'line', feature: 0, start: 0, count: 2, component: [0] }],
  clipToTile: true,
  coordinates: new Float64Array([from, y, NaN, to, y, NaN]),
});

it('joins three buffered sections just once, independently of reversal, arrival order and world wrap', () => {
  const entries = [
    ['a', section(3, 3072, 4160)],
    ['b', section(0, 4160, -64)],
    ['c', section(1, 1024, -64)],
  ] as const;
  const a = connectMvtLines(new Map(entries), ['name']);
  const b = connectMvtLines(new Map([...entries].reverse()), ['name']);
  expect(a).toEqual(b);
  expect(a.lines).toHaveLength(1);
  expect(a.lines[0].featureIds).toEqual([3, 0, 1]);
  expect(a.lines[0].vertices).toHaveLength(4);
  expect(a.parts.get('a')!.edgeFlags![0]).toBe(5);
  expect(a.parts.get('b')!.edgeFlags![0]).toBe(7);
  expect(a.parts.get('c')!.edgeFlags![0]).toBe(3);
  const distance = a.parts.get('b')!.paths[0].distanceOffsetMeters!;
  expect(distance).toBeGreaterThan(0);
  expect(a.parts.get('c')!.paths[0].distanceOffsetMeters).toBeCloseTo(
    5 * distance,
    5
  );
});

it('preserves a fractional cut and keeps branches and unlike classes apart', async () => {
  const a = section(0, 4000, 4192),
    b = section(1, -96, 96);
  a.coordinates[4] = 101;
  b.coordinates[4] = 101;
  const entries = [
    ['a', a],
    ['b', b],
  ] as const;
  const { parts, lines } = connectMvtLines(new Map(entries), ['type']);
  expect(lines.length).toBe(1);
  expect(parts.get('a')!.coordinates[4]).toBe(100.5);
  const core = await createCore('scalar'),
    store = createVectorStore(core);
  try {
    for (const data of parts.values()) store.commit(store.prepare(data));
  } finally {
    store.dispose();
  }
  const fork = new Map<string, VectorData>(entries);
  fork.set('c', section(1, 0, 100, 101));
  expect(connectMvtLines(fork, ['name']).lines).toHaveLength(3);
  fork.delete('c');
  fork.set('b', {
    ...b,
    features: [{ id: 2, properties: { type: 'street' } }],
  });
  expect(connectMvtLines(fork, ['type']).lines).toHaveLength(2);
});
