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
