// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Run from the workspace root with node --expose-gc tests/manual/measure-vector-index.ts.
import { createCore } from '../../src/core.ts';
import { createVectorCollection } from '../../src/vector-collection.ts';
import type { VectorGeometryPart } from '../../src/vector-types.ts';
import { readVectorFixture } from '../vector-fixture.ts';

const parts: VectorGeometryPart[] = (
  await readVectorFixture('transportation-index')
).map((data) => ({
  group: 'roads',
  data,
}));

const left = parts.slice(0, -1),
  right = parts.slice(1);
const source = createVectorCollection(await createCore('simd'));
const publish = () => {};
const timings: number[] = [],
  reorder: number[] = [];
try {
  source.replace(left, publish);
  for (let n = 0; n < 32; n++) {
    const next = n % 2 ? left : right;
    if (n === 2) global.gc?.();
    const start = performance.now();
    source.replace(next, publish);
    const end = performance.now();
    source.replace([...next].reverse(), publish);
    if (n >= 2) {
      timings.push(end - start);
      reorder.push(performance.now() - end);
    }
  }
} finally {
  source.dispose();
}
const retained = parts
  .slice(1, -1)
  .reduce((n, p) => n + p.data.features.length, 0);
console.log(
  JSON.stringify({
    node: process.version,
    backend: 'simd',
    tiles: left.length,
    retainedFeatureIds: retained,
    alternatingTileFeatures: [
      parts[0].data.features.length,
      parts.at(-1)!.data.features.length,
    ],
    exchangeMs: timings,
    reorderMs: reorder,
  })
);
