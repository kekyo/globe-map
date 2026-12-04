// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointStore } from '../src/points.ts';

it('retains accepted points and native bindings when atomic admission cannot allocate', async () => {
  const raw = await createCore('scalar');
  let fail = false;
  const core = {
    ...raw,
    api: {
      ...raw.api,
      gm_state_apply: (owner: number, bytes: number): number =>
        fail ? 1 : raw.api.gm_state_apply(owner, bytes),
    },
  };
  const store = createPointStore(core);
  try {
    store.add([{ id: 'a', lng: 1, lat: 2, z: 3 }]);
    const batch = store.createCoordinateBatch(['a']);
    const before = store.getState('a');
    fail = true;
    expect(() => store.updateMany([{ id: 'a', lng: 10 }], 10)).toThrow(
      /allocation/i
    );
    expect(store.getState('a')).toEqual(before);
    fail = false;
    store.updateMany([{ id: 'a', lng: 10 }], 10);
    expect(batch.update({ z: new Float64Array([20]) }, 20)).toBe(true);
    expect(store.get('a')).toEqual({ id: 'a', lng: 10, lat: 2, z: 20 });
  } finally {
    store.dispose();
  }
});
