// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade, type CoordinateCore } from './core.ts';
import type { Meter } from './measurement.ts';
import { cleanupRecordTime } from './record-time-borrow.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type {
  TimelineMark,
  TimelineMarkCandidate,
  TimelineMarksCalculation,
  TimelineMarksCalculationResources,
  TimelineMarksPlan,
} from './time-marks-types.ts';

interface Block {
  pointer: number;
  bytes: number;
}
interface Prepared {
  readonly start: number;
  readonly end: number;
  readonly width: number;
  readonly enabled: boolean;
  readonly labels: readonly string[];
  readonly nowLabel: string;
  readonly textUnits: number;
  readonly nowOffset: number;
  readonly outputOffset: number;
}
const units = ['second', 'minute', 'hour', 'day', 'month', 'year'] as const;
const alignments = ['start', 'center', 'end'] as const;
const empty: readonly TimelineMark[] = Object.freeze([]);
const maxBytes = 2147483640;

/** Own mark preparation and layout storage on a legitimate existing heap.
 * @param core Shared runtime; no new instance or shared observation switch.
 * @param meter Independent ABI/transfer observer, or undefined for ordinary use.
 * @param parentActive Creating scope's logical lifetime check.
 * @param onDispose Unregister after logical closure; not called on creation failure.
 * @returns Public calculation, physical ownership readings and lifetime check.
 * @remarks Two reusable banks isolate preparation failures. No callback or
 * fallible release runs after a preparation commits. Active calls defer disposal. */
export const createTimelineMarksCalculationOwner = (
  core: CoordinateCore,
  meter: Meter | undefined,
  parentActive: () => void,
  onDispose: () => void
) => {
  const raw = createCoreFacade(core, undefined);
  const planOutput: Block = { pointer: 0, bytes: 0 };
  let used: Block = { pointer: 0, bytes: 0 },
    staging: Block = { pointer: 0, bytes: 0 },
    prepared: Prepared | undefined,
    currentBytes = 0,
    peakBytes = 0,
    disposed = false,
    busy = false;
  const active = (): void => {
    if (disposed)
      throw new Error('Timeline marks calculation has been disposed.');
    parentActive();
  };
  const release = (block: Block): void => {
    if (!block.pointer) return;
    const { pointer, bytes } = block;
    block.pointer = 0;
    block.bytes = 0;
    // Logical retirement precedes callbacks; ownership falls only after physical free.
    cleanupRecordTime({ ...raw, meter }, 'free', () => {
      raw.api.free(pointer);
      currentBytes -= bytes;
    });
  };
  const releaseAll = (): void => {
    prepared = undefined;
    completeDisposal([
      () => release(planOutput),
      () => release(used),
      () => release(staging),
    ]);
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
  const work = (name: string, bytes: number): void => {
    meter?.work(name, bytes);
    active();
  };
  const allocate = (block: Block, bytes: number): void => {
    invoke('malloc', () => {
      block.pointer = raw.allocate(bytes);
      block.bytes = bytes;
      currentBytes += bytes;
      peakBytes = Math.max(peakBytes, currentBytes);
    });
  };
  const borrow = <T>(operation: () => T): T => {
    active();
    if (busy) throw new Error('Reentrant timeline marks calculation.');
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
      if (disposed) releaseAll();
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
    if (failed) throw failure;
    return result;
  };
  const plan = (
    start: number,
    end: number,
    width: number
  ): TimelineMarksPlan => {
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      typeof width !== 'number'
    )
      throw new RangeError('Timeline axis inputs must be numbers.');
    if (
      invoke('gm_time_marks_plan', () =>
        raw.api.gm_time_marks_plan(start, end, width, planOutput.pointer)
      ) !== 0
    )
      throw new RangeError('Invalid timeline axis.');
    const [enabled, unit, count, approximateMs, shiftStep] = raw.doubles(
      planOutput.pointer,
      5
    );
    const result = Object.freeze({
      interval: enabled
        ? Object.freeze({ unit: units[unit], count, approximateMs })
        : null,
      shiftStep,
    });
    work('timelineMarks.outputBytes', 40);
    return result;
  };
  const nativeLayout = (state: Prepared, block: Block, now: number): number =>
    invoke('gm_time_marks_layout', () =>
      raw.api.gm_time_marks_layout(
        state.start,
        state.end,
        state.width,
        now,
        block.pointer,
        state.labels.length,
        block.pointer + state.labels.length * 24,
        state.textUnits,
        state.nowOffset,
        state.nowLabel.length,
        block.pointer + state.outputOffset,
        state.labels.length + 1
      )
    );
  const calculation: TimelineMarksCalculation = {
    variant: core.variant,
    plan: (start, end, width) => borrow(() => plan(start, end, width)),
    prepare: (start, end, width, candidates, nowLabel) =>
      borrow(() => {
        const result = plan(start, end, width);
        if (!result.interval) {
          // Do not consult any caller-owned candidate/label input for a disabled axis.
          prepared = {
            start,
            end,
            width,
            enabled: false,
            labels: [],
            nowLabel: '',
            textUnits: 0,
            nowOffset: 0,
            outputOffset: 0,
          };
          return result;
        }
        if (!Array.isArray(candidates) || typeof nowLabel !== 'string')
          throw new RangeError(
            'Timeline candidates require an array and a string label.'
          );
        const count = candidates.length;
        active();
        if (!Number.isInteger(count) || count < 0 || count > 1000)
          throw new RangeError('Timeline candidate count exceeds 1000.');
        const snapshot: TimelineMarkCandidate[] = [];
        let textUnits = nowLabel.length;
        for (let index = 0; index < count; index++) {
          const candidate = candidates[index];
          active();
          if (!candidate || typeof candidate !== 'object')
            throw new RangeError('Invalid timeline candidate.');
          const value = candidate.value;
          active();
          const label = candidate.label;
          active();
          if (typeof value !== 'number' || typeof label !== 'string')
            throw new RangeError(
              'Timeline candidate values and labels must be primitives.'
            );
          textUnits += label.length;
          if (textUnits * 2 > maxBytes)
            throw new RangeError('Timeline text exceeds Wasm capacity.');
          snapshot.push({ value, label });
        }
        const outputOffset = Math.ceil((count * 24 + textUnits * 2) / 8) * 8;
        const bytes = outputOffset + (count + 1) * 32;
        if (bytes > maxBytes)
          throw new RangeError('Timeline workspace exceeds Wasm capacity.');
        const state: Prepared = {
          start,
          end,
          width,
          enabled: true,
          // Only labels remain in JS after preparation; native owns the packed UTCs.
          labels: snapshot.map((candidate) => candidate.label),
          nowLabel,
          textUnits,
          nowOffset: textUnits - nowLabel.length,
          outputOffset,
        };
        const growing = staging.bytes < bytes;
        const next: Block = growing ? { pointer: 0, bytes: 0 } : staging;
        try {
          if (growing) allocate(next, bytes);
          {
            const values = raw.doubles(next.pointer, count * 3);
            let offset = 0;
            for (let index = 0; index < count; index++) {
              const candidate = snapshot[index];
              values[index * 3] = candidate.value;
              values[index * 3 + 1] = offset;
              values[index * 3 + 2] = candidate.label.length;
              offset += candidate.label.length;
            }
          }
          work('timelineMarks.candidateInputBytes', count * 24);
          {
            const text = new Uint16Array(
              raw.memory.buffer,
              next.pointer + count * 24,
              textUnits
            );
            let offset = 0;
            for (const label of [...state.labels, nowLabel])
              for (let index = 0; index < label.length; index++)
                text[offset++] = label.charCodeAt(index);
          }
          work('timelineMarks.textInputBytes', textUnits * 2);
          if (nativeLayout(state, next, NaN) < 0)
            throw new RangeError('Invalid timeline candidate time.');
          if (growing) release(staging);
          active();
          // All callbacks and fallible cleanup precede this commit. The previous
          // active bank becomes staging, retaining capacity without post-commit free.
          staging = used;
          used = next;
          prepared = state;
          return result;
        } catch (error) {
          if (growing) {
            try {
              release(next);
            } catch {
              /* Preserve the preparation failure after committed cleanup. */
            }
          }
          throw error;
        }
      }),
    layout: (now) =>
      borrow(() => {
        const state = prepared;
        if (!state) throw new Error('Timeline marks have not been prepared.');
        if (!state.enabled) return empty;
        if (typeof now !== 'number')
          throw new RangeError('Timeline now must be a number.');
        const count = nativeLayout(state, used, now);
        if (count < 0) throw new RangeError('Invalid timeline layout.');
        const values = raw.doubles(
          used.pointer + state.outputOffset,
          count * 4
        );
        const result: TimelineMark[] = [];
        for (let index = 0; index < count; index++) {
          const source = values[index * 4];
          result.push(
            Object.freeze({
              value: values[index * 4 + 1],
              label:
                source === state.labels.length
                  ? state.nowLabel
                  : state.labels[source],
              labelWidth: values[index * 4 + 2],
              align: alignments[values[index * 4 + 3]],
            })
          );
        }
        work('timelineMarks.outputBytes', count * 32);
        return Object.freeze(result);
      }),
    ...releaseMethods(() => {
      if (disposed) return;
      disposed = true;
      completeDisposal([
        onDispose,
        () => {
          if (!busy) releaseAll();
        },
      ]);
    }),
  };
  try {
    borrow(() => allocate(planOutput, 40));
  } catch (error) {
    disposed = true;
    try {
      releaseAll();
    } catch {
      /* Preserve creation failure after releasing unpublished storage. */
    }
    throw error;
  }
  return {
    calculation,
    active,
    resources: (): TimelineMarksCalculationResources => ({
      currentBytes,
      peakBytes,
      wasmCapacityBytes: raw.memory.buffer.byteLength,
    }),
  };
};
