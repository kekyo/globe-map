// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { HeightGridFactory, SharedHeightGrid } from '../../src/index.ts';

/** Decodes the fixed EGM96 offsets used in the Nagoya performance trials.
 * @param factory Height heap belonging to the dataset that will register the grid.
 * @param bytes UTF-8 chronical-elevation-grid v1 data.
 * @returns Grid whose descriptor the caller releases after registration. */
export const decodeGeoid = async (
  factory: HeightGridFactory,
  bytes: Uint8Array
): Promise<SharedHeightGrid> => {
  using job = factory.createJson(bytes.byteLength);
  job.write(bytes);
  let began = performance.now();
  while (!job.step(64 * 1024, 8192)) {
    if (performance.now() - began >= 5) {
      await new Promise<void>((done) => setTimeout(done, 0));
      began = performance.now();
    }
  }
  const {
    width,
    height,
    tilingScheme,
    sampleLocation,
    halo,
    west,
    north,
    east,
    south,
    referenceUnits,
  } = job.info();
  const verticalReference = String.fromCharCode(...job.readReference(0, 6));
  if (referenceUnits !== 6 || verticalReference !== 'sphere')
    throw new Error('Expected offsets for the reference sphere.');
  using samples = job.take();
  return {
    sourceId: 'nga-egm96',
    id: 'world',
    revision: '15min-to-1deg',
    unit: 'meters',
    verticalReference,
    data: factory.createGrid(samples, {
      width,
      height,
      tilingScheme,
      sampleLocation,
      halo,
      bounds: { west, north, east, south },
    }),
  };
};
