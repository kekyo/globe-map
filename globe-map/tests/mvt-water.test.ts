// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorStore } from '../src/vector-store.ts';
import { readVectorFixture } from './vector-fixture.ts';

// Original XYZ responses from baseserver2.kekyo.work:8081/osm.
// Map data © OpenStreetMap contributors, https://www.openstreetmap.org/copyright
it('admits the Tokyo Bay ocean and its three islands in their original tile space', async () => {
  const [data] = await readVectorFixture('11-1819-807-water');
  const store = createVectorStore(await createCore('scalar'));
  try {
    store.commit(store.prepare(data));
    const ocean = store.feature(13810)!;
    expect(ocean.properties).toEqual({ class: 'ocean' });
    expect(ocean.space).toEqual({
      projection: 'web-mercator',
      z: 11,
      x: 1819,
      y: 807,
      extent: 4096,
    });
    expect(ocean.paths.map((part) => part.kind)).toEqual([
      'outer',
      'hole',
      'hole',
      'hole',
    ]);
    const x = ocean.paths[0].coordinates.map((point) => point[0]);
    expect([Math.min(...x), Math.max(...x)]).toEqual([-64, 4160]);
  } finally {
    store.dispose();
  }
});

it('admits Lake Biwa and river polygons separately from the named river centerlines', async () => {
  const store = createVectorStore(await createCore('scalar'));
  try {
    const [water] = await readVectorFixture('12-3594-1621-water');
    expect(
      water.features.filter((f) => f.properties.class === 'lake')
    ).toHaveLength(14);
    expect(
      water.features.filter((f) => f.properties.class === 'river')
    ).toHaveLength(14);
    expect(water.features).toHaveLength(28);
    store.commit(store.prepare(water));
    expect(store.feature(634993)?.paths[0].kind).toBe('outer');
    const [rivers] = await readVectorFixture('12-3594-1621-waterway');
    store.commit(store.prepare(rivers));
    expect(rivers.features).toHaveLength(145);
    expect(rivers.paths.every((path) => path.kind === 'line')).toBe(true);
    expect(store.feature(834440662)?.properties['name:ja']).toBe('雄琴川');
  } finally {
    store.dispose();
  }
});
