// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import { encodePointHeightPolicy } from './point-height-policy.ts';
import type {
  PointHistoryDisplay,
  PointHistorySeekOptions,
} from './point-history-types.ts';
import {
  evaluatePointHistoryFrame,
  pointHistoryHandle,
  readPointHistoryFrame,
} from './point-history.ts';

const statuses = ['ready', 'empty', 'out-of-range'] as const;
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const maximumBytes = 64 * 1024 * 1024;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
/** Owns one selected frame independently of its input history and source drawing points.
 * @param core Native runtime. @param context Borrowed height-token table. @param source Native destination owner.
 * @param active Rejects calls after source disposal. @param released Unregisters this display's cleanup.
 * @returns Source-bound selection with explicit point-detail queries. */
export const createPointHistoryDisplay = (
  core: CoordinateCore,
  context: PointHeightContext,
  source: number,
  active: () => void,
  released: (dispose: () => void) => void
): PointHistoryDisplay => {
  let frame = 0,
    buffer = 0,
    capacity = 0,
    disposed = false;
  const usable = (): void => {
    active();
    if (disposed) throw new Error('History display has been disposed.');
  };
  const reserve = (bytes: number): number => {
    if (bytes > maximumBytes)
      throw new RangeError('History query exceeds the ownership limit.');
    if (bytes > capacity) {
      const nextCapacity = Math.max(8, bytes),
        next = core.allocate(nextCapacity);
      if (buffer) core.api.free(buffer);
      buffer = next;
      capacity = nextCapacity;
    }
    return buffer;
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (frame) core.api.gm_history_frame_destroy(frame);
    if (buffer) core.api.free(buffer);
    frame = buffer = capacity = 0;
    released(dispose);
  };
  return Object.freeze<PointHistoryDisplay>({
    seek: (history, utcTimeMs, options = {}) => {
      usable();
      if (
        !record(options) ||
        Object.keys(options).some(
          (key) =>
            ![
              'maxAgeMs',
              'interpolation',
              'heightPolicy',
              'resetGeneration',
            ].includes(key)
        ) ||
        (Object.hasOwn(options, 'resetGeneration') &&
          typeof options.resetGeneration !== 'boolean') ||
        (Object.hasOwn(options, 'maxAgeMs') &&
          options.maxAgeMs === undefined) ||
        (Object.hasOwn(options, 'interpolation') &&
          options.interpolation === undefined) ||
        (Object.hasOwn(options, 'heightPolicy') &&
          options.heightPolicy === undefined)
      )
        throw new RangeError('Invalid history display options.');
      const configuration = options as PointHistorySeekOptions;
      const policy = encodePointHeightPolicy(
        context,
        configuration.heightPolicy
      );
      const pointer = pointHistoryHandle(core, context, history);
      const next = evaluatePointHistoryFrame(
        core,
        pointer,
        utcTimeMs,
        configuration.maxAgeMs ?? null,
        configuration.interpolation ?? null,
        reserve(4)
      );
      let adopted = false;
      try {
        // Only this fixed-size completion metadata crosses the playback boundary.
        // Read it before the atomic apply, so no allocating operation can fail after acceptance.
        const info = [...core.doubles(core.api.gm_history_frame_info(next), 6)];
        const status = core.api.gm_state_history(
          source,
          next,
          frame,
          policy.flags | (configuration.resetGeneration ? 16 : 0),
          policy.placement,
          policy.unit,
          policy.reference,
          policy.correction
        );
        if (status)
          throw status < 0
            ? new RangeError('Invalid history projection.')
            : status === 2
              ? new RangeError('Point generation capacity exceeded.')
              : new Error('History projection allocation failed.');
        const previous = frame;
        frame = next;
        adopted = true;
        if (previous) core.api.gm_history_frame_destroy(previous);
        return Object.freeze({
          status: statuses[info[1]],
          count: info[2],
          expiredCount: info[3],
          changed: core.api.gm_state_changes(source) !== 0,
        });
      } finally {
        if (!adopted) core.api.gm_history_frame_destroy(next);
      }
    },
    getSelected: (id) => {
      usable();
      if (
        typeof id !== 'string' &&
        (typeof id !== 'number' || !Number.isFinite(id))
      )
        throw new RangeError(
          'Expected a string or finite numeric history identity.'
        );
      const text =
        typeof id === 'string' ? encoder.encode(id) : new Uint8Array();
      if (typeof id === 'string' && decoder.decode(text) !== id)
        throw new RangeError('History strings must contain valid Unicode.');
      if (!frame) return undefined;
      const input = reserve(text.length);
      if (text.length)
        new Uint8Array(core.memory.buffer, input, text.length).set(text);
      const output = core.api.gm_history_frame_query(
        frame,
        typeof id === 'string' ? 2 : 1,
        typeof id === 'number' ? id : 0,
        input,
        text.length
      );
      const selection = readPointHistoryFrame(core, context, output);
      return selection.points.length
        ? Object.freeze({
            point: selection.points[0],
            record: selection.records[0],
          })
        : undefined;
    },
    ...releaseMethods(dispose),
  });
};
