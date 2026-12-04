// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type {
  PointCoordinateBatch,
  PointCoordinateBatchOptions,
  PointCoordinateColumns,
  PointCoordinateInterpolation,
} from './point-coordinate-types.ts';
import { writeValue } from './interpolation.ts';
import { ITEM_SIZE } from './layout.ts';

const axes = ['lng', 'lat', 'z'] as const;
const object = (value: unknown): void => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('Expected coordinate batch options.');
};

/** Wrap a newly allocated native coordinate binding.
 * @param core Shared heap. @param owner Owned native binding. @param count Bound identities.
 * @param options Copied behavior and common configuration. @param active Checks the source lifetime.
 * @param released Removes this binding's cleanup registration.
 * @returns Public coordinate operations. Construction failure releases the native binding. */
export const createPointCoordinateBatch = (
  core: CoordinateCore,
  owner: number,
  count: number,
  options: PointCoordinateBatchOptions | undefined,
  active: () => void,
  released: (dispose: () => void) => void
): PointCoordinateBatch => {
  let disposed = false;
  const live = (): void => {
    active();
    if (disposed) throw new Error('Coordinate batch has been disposed.');
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    core.api.gm_state_batch_destroy(owner);
    released(dispose);
  };
  const reserve = (bytes: number): number => {
    const pointer = core.api.gm_state_batch_reserve(owner, bytes);
    if (!pointer) throw new Error('Coordinate batch allocation failed.');
    return pointer;
  };
  const configure = (interpolation: PointCoordinateInterpolation): void => {
    live();
    object(interpolation);
    if (
      Object.keys(interpolation).some(
        (key) => !axes.includes(key as (typeof axes)[number])
      )
    )
      throw new RangeError('Unknown coordinate interpolation axis.');
    // Only three common configuration records are encoded, independently of point count.
    const settings = new Uint8Array(3 * ITEM_SIZE),
      view = new DataView(settings.buffer);
    for (let index = 0; index < 3; index++) {
      const axis = axes[index];
      if (axis in interpolation)
        writeValue(view, index * ITEM_SIZE, {
          interpolation: interpolation[axis],
        });
    }
    const pointer = reserve(settings.length);
    new Uint8Array(core.memory.buffer, pointer, settings.length).set(settings);
    if (core.api.gm_state_batch_configure(owner) !== 0)
      throw new RangeError('Invalid coordinate interpolation settings.');
    core.meter?.work('pointCoordinateConfigurationBytes', settings.length);
  };
  let flags = 0;
  try {
    if (options !== undefined) {
      object(options);
      if (
        Object.keys(options).some(
          (key) =>
            !['interpolation', 'skipEqual', 'requireEmptyAttributes'].includes(
              key
            )
        )
      )
        throw new RangeError('Unknown coordinate batch option.');
      for (const key of ['skipEqual', 'requireEmptyAttributes'] as const)
        if (key in options && typeof options[key] !== 'boolean')
          throw new RangeError('Coordinate batch conditions must be boolean.');
      flags =
        (options.skipEqual ? 1 : 0) | (options.requireEmptyAttributes ? 2 : 0);
      if ('interpolation' in options) configure(options.interpolation!);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  const update = (
    columns: PointCoordinateColumns,
    timestampMs?: number
  ): boolean => {
    live();
    object(columns);
    if (Object.keys(columns).some((key) => !['indices', ...axes].includes(key)))
      throw new RangeError('Unknown coordinate column.');
    const sparse = 'indices' in columns;
    if (sparse && !(columns.indices instanceof Uint32Array))
      throw new RangeError('Coordinate indices must be a Uint32Array.');
    const size = sparse ? columns.indices!.length : count;
    let mask = 0,
      bytes = sparse ? Math.ceil(size / 2) * 8 : 0;
    const data: (Float64Array | undefined)[] = [];
    for (let index = 0; index < 3; index++) {
      const axis = axes[index];
      if (axis in columns) {
        const column = columns[axis];
        if (!(column instanceof Float64Array) || column.length !== size)
          throw new RangeError(
            'Coordinate columns must be equal-length Float64Array values.'
          );
        mask |= 1 << index;
        bytes += size * 8;
        data[index] = column;
      }
    }
    if (!mask || !Number.isSafeInteger(bytes) || bytes > 0x7fffffff)
      throw new RangeError('Invalid coordinate batch size.');
    const time = timestampMs ?? performance.now();
    // Snapshot borrowed inputs before reserve can grow or overwrite the shared heap.
    // External arrays need only the following bulk transfer, never an element loop.
    let indices = columns.indices;
    const memory = core.memory.buffer;
    if (indices?.buffer === memory) {
      core.meter?.work('pointCoordinateBorrowedBytes', indices.byteLength);
      indices = indices.slice();
    }
    for (let index = 0; index < 3; index++)
      if (data[index]?.buffer === memory) {
        core.meter?.work(
          'pointCoordinateBorrowedBytes',
          data[index]!.byteLength
        );
        data[index] = data[index]!.slice();
      }
    const pointer = reserve(Math.max(bytes, 8));
    let offset = pointer;
    if (indices) {
      new Uint32Array(core.memory.buffer, offset, size).set(indices);
      offset += Math.ceil(size / 2) * 8;
    }
    for (const column of data) {
      if (!column) continue;
      new Float64Array(core.memory.buffer, offset, size).set(column);
      offset += size * 8;
    }
    core.meter?.work('pointCoordinateInputBytes', bytes);
    core.meter?.work('pointCoordinateInputPoints', size);
    const status = core.api.gm_state_batch_apply(
      owner,
      size,
      mask,
      sparse ? 1 : 0,
      time,
      flags
    );
    if (status < 0)
      throw new RangeError(
        'Invalid coordinate update at index ' + (-status - 1)
      );
    if (status === 1) throw new Error('Coordinate batch allocation failed.');
    return status === 0;
  };
  return Object.freeze({
    count,
    configure,
    update,
    ...releaseMethods(dispose),
  });
};
