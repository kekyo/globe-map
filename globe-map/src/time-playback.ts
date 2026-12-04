// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade, type CoordinateCore } from './core.ts';
import type { Meter } from './measurement.ts';
import { cleanupRecordTime } from './record-time-borrow.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type {
  TimelineCalculation,
  TimelineCalculationResources,
  TimelineCalculationResult,
} from './time-playback-types.ts';

/** Own fixed playback scratch on an existing heap, with independent optional observation.
 * @param core Legitimate shared runtime; its observation configuration is unchanged.
 * @param meter Local ABI/work observer, or undefined for ordinary calls.
 * @param parentActive Creating scope's logical lifetime check.
 * @param onDispose Unregister the published calculation after logical closure.
 * @returns Calculation, physical scratch observation and logical lifetime check.
 * @remarks No new instance is created. Reentrant calls are rejected and closure
 * defers physical release until a running call exits. Failed creation frees its
 * unpublished buffer without invoking onDispose. */
export const createTimelineCalculationOwner = (
  core: CoordinateCore,
  meter: Meter | undefined,
  parentActive: () => void,
  onDispose: () => void
) => {
  // A meter-bearing core facade enables unrelated heap-wide interpolation counters.
  // Playback uses raw calls with its own meter so shared maps remain unaffected.
  const raw = createCoreFacade(core, undefined);
  let pointer = 0,
    currentBytes = 0,
    peakBytes = 0,
    disposed = false,
    busy = false;
  const active = (): void => {
    if (disposed) throw new Error('Timeline calculation has been disposed.');
    parentActive();
  };
  const release = (): void => {
    if (!pointer) return;
    const previous = pointer;
    pointer = 0;
    // Use the independent meter while retaining the established committed-free rule.
    cleanupRecordTime({ ...raw, meter }, 'free', () => {
      raw.api.free(previous);
      currentBytes = 0;
    });
  };
  const invoke = <T>(name: string, operation: () => T): T => {
    active();
    const entered = (): T => {
      active();
      return operation();
    };
    const result = meter ? meter.call(name, entered) : entered();
    active();
    return result;
  };
  const borrow = <T>(operation: () => T): T => {
    active();
    if (busy) throw new Error('Reentrant timeline calculation.');
    busy = true;
    let result!: T,
      failed = false,
      failure: unknown;
    try {
      result = operation();
      active();
    } catch (error) {
      failed = true;
      failure = error;
    }
    busy = false;
    try {
      if (disposed) release();
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
    if (failed) throw failure;
    return result;
  };
  const calculate = (
    name: string,
    operation: () => number
  ): TimelineCalculationResult =>
    borrow(() => {
      const status = invoke(name, operation);
      if (status !== 0)
        throw new RangeError('Invalid timeline calculation input.');
      const values = raw.doubles(pointer, 2);
      const result = Object.freeze({
        utcTimeMs: values[0],
        playing: values[1] === 1,
      });
      meter?.work('timelinePlayback.outputBytes', 16);
      return result;
    });
  const calculation: TimelineCalculation = {
    variant: core.variant,
    start: (start, end, current) => {
      active();
      if (
        typeof start !== 'number' ||
        typeof end !== 'number' ||
        (current !== null && typeof current !== 'number')
      )
        throw new RangeError(
          'Timeline inputs must be numbers or a null selection.'
        );
      return calculate('gm_time_playback_start', () =>
        raw.api.gm_time_playback_start(
          start,
          end,
          current === null ? 0 : 1,
          current ?? 0,
          pointer
        )
      );
    },
    advance: (anchor, clock, now, speed, end) => {
      active();
      if (
        typeof anchor !== 'number' ||
        typeof clock !== 'number' ||
        typeof now !== 'number' ||
        typeof speed !== 'number' ||
        typeof end !== 'number'
      )
        throw new RangeError('Timeline inputs must be numbers.');
      return calculate('gm_time_playback_advance', () =>
        raw.api.gm_time_playback_advance(
          anchor,
          clock,
          now,
          speed,
          end,
          pointer
        )
      );
    },
    ...releaseMethods(() => {
      if (disposed) return;
      disposed = true;
      completeDisposal([
        onDispose,
        () => {
          if (!busy) release();
        },
      ]);
    }),
  };
  try {
    borrow(() => {
      invoke('malloc', () => {
        pointer = raw.allocate(16);
        currentBytes = 16;
        peakBytes = 16;
      });
      if (!pointer) throw new Error('Timeline calculation allocation failed.');
    });
  } catch (error) {
    disposed = true;
    try {
      release();
    } catch {
      /* Preserve the creation failure after committed cleanup. */
    }
    throw error;
  }
  return {
    calculation,
    active,
    resources: (): TimelineCalculationResources => ({
      currentBytes,
      peakBytes,
      wasmCapacityBytes: raw.memory.buffer.byteLength,
    }),
  };
};
