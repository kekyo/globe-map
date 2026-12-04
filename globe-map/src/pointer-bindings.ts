// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap } from './types.ts';
import type { PointerInput } from './pointer-input.ts';

const factories = new WeakMap<GlobeMap, () => PointerInput>();

/** Registers the private input factory shared by the map and controls entries.
 * @param map Public map identity. @param factory Creates a view-owned input.
 * @returns Idempotent removal of this registration; existing inputs keep their own lifetime. */
export const bindPointerInput = (
  map: GlobeMap,
  factory: () => PointerInput
): (() => void) => {
  factories.set(map, factory);
  return () => {
    if (factories.get(map) === factory) factories.delete(map);
  };
};

/** Opens the input belonging to a live map created by this library instance.
 * @param map Public map identity. @returns A newly owned pointer input.
 * @throws Error when the map has no active input factory. */
export const openPointerInput = (map: GlobeMap): PointerInput => {
  const factory = factories.get(map);
  if (!factory)
    throw new Error(
      'Pointer controls require an active globe from this library.'
    );
  return factory();
};
