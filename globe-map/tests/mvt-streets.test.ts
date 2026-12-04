// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { readVectorFixture } from './vector-fixture.ts';

it('draws the motorway lines in the Tokyo Station tile', async () => {
  const [data] = await readVectorFixture('14-14552-6451-transportation');
  expect(
    data.features.filter((f) => f.properties.class === 'motorway')
  ).toHaveLength(74);
  expect(data.paths.every((p) => p.kind === 'line')).toBe(true);
  const store = createVectorStore(await createCore('scalar'));
  try {
    store.commit(store.prepare(data));
    expect(store.state().featureCount).toEqual(data.features.length);
  } finally {
    store.dispose();
  }
});
