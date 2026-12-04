// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createVectorCollection } from '../src/vector-collection.ts';

const part = (group: string, ...ids: (string | number)[]) => ({
  group,
  data: {
    features: ids.map((id) => ({ id, properties: { group } })),
    paths: [],
    coordinates: new Float64Array(),
  },
});

it('keeps retained parts searchable without enumerating their IDs on a tile change', async () => {
  const collection = createVectorCollection(await createCore('scalar'));
  const retained = part('retained', 3, '3'),
    departing = part('west', 2),
    incoming = part('east', 2, 1);
  const publish = () => {};
  try {
    collection.replace([departing, retained], publish);
    const store = [...collection.entries().keys()][1];
    const pages = vi.spyOn(store, 'ids'),
      keys = vi.spyOn(store, 'featureIds');
    expect(() =>
      collection.replace([incoming, retained], () => {
        throw new Error('cancel');
      })
    ).toThrow('cancel');
    expect(collection.properties(2)).toEqual({ group: 'west' });
    expect(() =>
      collection.replace([part('bad', '3'), retained], publish)
    ).toThrow('Duplicate vector feature');
    collection.replace([retained, incoming], publish);
    collection.replace([incoming, retained], publish);
    expect(pages).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
    expect(collection.ids(0, 10)).toEqual([2, 1, 3, '3']);
    expect(collection.properties(2)).toEqual({ group: 'east' });
    collection.replace([retained], publish);
    expect(collection.properties(1)).toBeUndefined();
    collection.replace([departing, retained], publish);
    expect(collection.properties('3')).toEqual({ group: 'retained' });
    expect(collection.properties(2)).toEqual({ group: 'west' });
  } finally {
    collection.dispose();
  }
});
