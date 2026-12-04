// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';

interface PointLiveHandle {
  readonly core: CoordinateCore;
  readonly context: PointHeightContext;
  readonly kind: 'selection' | 'evaluation';
  readonly pointer: () => number;
  readonly full: boolean;
}

const handles = new WeakMap<object, PointLiveHandle>();

/** Register an internal result without exposing its native address on the facade.
 * @param value Result facade. @param handle Borrowed runtime and guarded owner access.
 * @returns The same result. */
export const registerPointLiveHandle = <T extends object>(
  value: T,
  handle: PointLiveHandle
): T => {
  handles.set(value, handle);
  return value;
};

/** Preserve native identity through a library-owned metadata or lifetime wrapper.
 * @param value New facade. @param original Registered result sharing its disposal guard.
 * @returns The registered wrapper; arbitrary object copies remain unregistered. */
export const aliasPointLiveHandle = <T extends object>(
  value: T,
  original: object
): T => {
  const handle = handles.get(original);
  if (!handle) throw new Error('Missing native live result handle.');
  return registerPointLiveHandle(value, handle);
};

/** Validate a native input without materializing its selected values.
 * @param value Exact facade returned by this library. @param core Destination runtime.
 * @param context Destination height references. @param kind Required native owner kind.
 * @returns Borrowed address and complete-membership flag, valid until disposal.
 * @throws RangeError for foreign facades; Error when their owner was disposed. */
export const pointLiveHandle = (
  value: object,
  core: CoordinateCore,
  context: PointHeightContext,
  kind: PointLiveHandle['kind']
): { readonly pointer: number; readonly full: boolean } => {
  const handle = handles.get(value);
  if (!handle || handle.kind !== kind)
    throw new RangeError(`Expected a native live ${kind}.`);
  if (handle.core !== core)
    throw new RangeError('Live result belongs to a different core.');
  if (handle.context.registry !== context.registry)
    throw new RangeError('Live result belongs to a different height context.');
  return { pointer: handle.pointer(), full: handle.full };
};
