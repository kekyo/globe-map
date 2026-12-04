// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';

/** Native layer identity registry; JavaScript retains only the resource handles.
 * @param core Owned coordinate heap. @returns Registration, lookup and generation-safe removal. */
export const createLayerIds = (core: CoordinateCore) => {
  const registry = core.api.gm_layers_create();
  if (!registry) throw new Error('Layer registry allocation failed.');
  let disposed = false;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const access = (id: string, operation: number): number => {
    if (disposed) throw new Error('Layer registry has been disposed.');
    if (typeof id !== 'string')
      throw new RangeError('Layer ID must be a string.');
    const bytes = encoder.encode(id);
    if (decoder.decode(bytes) !== id)
      throw new RangeError('Layer ID must contain valid Unicode.');
    const pointer = core.api.gm_layers_reserve(registry, bytes.length);
    if (!pointer) throw new Error('Layer ID allocation failed.');
    new Uint8Array(core.memory.buffer, pointer, bytes.length).set(bytes);
    const result = core.api.gm_layers_access(registry, bytes.length, operation);
    if (result === -1)
      throw new RangeError('Layer IDs must be nonempty and unique.');
    if (result === -2) throw new Error('Layer ID allocation failed.');
    return result;
  };
  return {
    add: (id: string): number => access(id, 1),
    anonymous: (): number => access('', 3),
    get: (id: string): number => access(id, 0),
    remove: (id: string): number => access(id, 2),
    dispose: (): void => {
      if (!disposed) {
        disposed = true;
        core.api.gm_layers_destroy(registry);
      }
    },
  };
};
