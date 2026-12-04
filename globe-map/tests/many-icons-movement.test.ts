// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createFleet, station } from '../../examples/many-icons/movement.ts';

it('travels straight until hitting a shared boundary and reflects only the affected axis', () => {
  const fleet = createFleet(20);
  fleet.sample(0, 'random');
  const halves = [0.014, 0.00952];
  const center = [station.lng, station.lat];
  const previous = [fleet.lng.slice(), fleet.lat.slice()];
  const velocities = previous.map((a) => new Float64Array(a.length));
  let turns = 0;
  for (let t = 1; t <= 300; t++) {
    fleet.sample(t, 'random');
    [fleet.lng, fleet.lat].forEach((axis, j) => {
      for (const id of fleet.ids) {
        const pos = axis[id] - center[j];
        const delta = axis[id] - previous[j][id];
        if (Math.abs(delta) > 1e-10 && velocities[j][id] * delta < 0) {
          expect(
            halves[j] - Math.abs(previous[j][id] - center[j])
          ).toBeLessThan(0.001);
          turns++;
        }
        expect(Math.abs(pos)).toBeLessThanOrEqual(halves[j] + 1e-12);
        previous[j][id] = axis[id];
        velocities[j][id] = delta;
      }
    });
  }
  expect(turns).toBeGreaterThan(20);
  const skipped = createFleet(20);
  skipped.sample(300, 'random');
  expect(skipped.lng).toEqual(fleet.lng);
  expect(skipped.lat).toEqual(fleet.lat);
  for (const id of fleet.ids)
    expect(
      fleet.nearby(fleet.lng[id], fleet.lat[id], fleet.lng[id], fleet.lat[id])
    ).toContain(id);
});
