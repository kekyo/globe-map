// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import type {
  PointLiveStore,
  PointLiveStoreOptions,
  PointLiveStoreMemory,
  PointLiveStoreClock,
  PointLiveSelection,
} from './point-live-store-types.ts';
import {
  encodePointLiveBatch,
  encodePointLiveSnapshots,
  observePointLiveInput,
} from './point-live-store-input.ts';
import { pointInputTextBytes } from './point-scalar-input.ts';
import { readPointLiveRows } from './point-live-output.ts';
import { registerPointLiveHandle } from './point-live-handle.ts';

const statuses = ['ready', 'empty', 'out-of-range'] as const;
const clockValue = (value: PointLiveStoreClock): number => {
  if (value !== 'arrival' && value !== 'event')
    throw new RangeError('Expected an arrival or event clock.');
  return value === 'event' ? 1 : 0;
};
const duration = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Expected a nonnegative safe-integer duration.');
  return value;
};
const checkResult = (result: number): void => {
  if (!result) return;
  if (result < 0)
    throw new RangeError(`Invalid live input at row ${-result - 1}.`);
  if (result === 2)
    throw new RangeError('Live sequence or reference identity exhausted.');
  throw new Error('Live store allocation or capacity limit exceeded.');
};

/** Own an already prepared native latest selection.
 * @param core Owning runtime. @param context Reference names for explicit readback.
 * @param native Owned selection pointer. @param changes Whether provenance uses canonical change identities.
 * @returns Independent selection facade. */
export const createPointLiveSelection = (
  core: CoordinateCore,
  context: PointHeightContext,
  native: number,
  changes: boolean
): PointLiveSelection => {
  if (!native) throw new Error('Live selection allocation failed.');
  let pointer = native;
  const active = (): void => {
    if (!pointer) throw new Error('Live selection has been disposed.');
  };
  const info = core.doubles(core.api.gm_live_selection_info(pointer), 16);
  const state = Object.freeze({
    utcTimeMs: info[1] ? info[0] : null,
    status: statuses[info[2]],
    count: info[3],
    expiredCount: info[4],
    reset: Boolean(info[5]),
    inspectedCount: info[6],
    scheduledExpirations: info[7],
    receivedUtcTimeMs: info[1] ? info[8] : null,
    eventUtcTimeMs: info[10] ? info[9] : null,
    receiptUncertain: Boolean(info[11]),
    complete: Boolean(info[12]),
    generation: info[13],
    continuitySegment: info[14],
    visibleCount: info[15],
  });
  return registerPointLiveHandle<PointLiveSelection>(
    {
      getState: () => {
        active();
        return state;
      },
      read: (first = 0, count = state.count - first) => {
        active();
        if (
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(count) ||
          first < 0 ||
          count < 0 ||
          first > state.count ||
          count > state.count - first
        )
          throw new RangeError('Invalid live selection slice.');
        return readPointLiveRows(
          core,
          context,
          core.api.gm_live_selection_read(pointer, first, count),
          changes ? 'changes' : 'selection'
        );
      },
      ...releaseMethods(() => {
        if (pointer) {
          core.api.gm_live_selection_destroy(pointer);
          pointer = 0;
        }
      }),
    },
    {
      core,
      context,
      kind: 'selection',
      full: !changes || state.reset,
      pointer: () => {
        active();
        return pointer;
      },
    }
  );
};

/** Create the internal latest-value owner on an existing native runtime.
 * @param core Initialized shared heap. @param context Height names which outlive explicit readback.
 * @param options Complete native admission policy.
 * @returns Store retaining no JS point maps; caller disposes the store and independent selections.
 * @remarks Retained-history issue precedence and late lifetime reconstruction are composed by the later history owner. */
export const createPointLiveStore = (
  core: CoordinateCore,
  context: PointHeightContext,
  options: PointLiveStoreOptions
): PointLiveStore => {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    !['observation', 'valid-time'].includes(options.timeDomain)
  )
    throw new RangeError('Invalid live store admission settings.');
  const retention = duration(options.retentionMs),
    future = duration(options.futureToleranceMs);
  let pointer = core.api.gm_live_store_create(
    retention,
    future,
    options.timeDomain === 'valid-time' ? 1 : 0
  );
  if (!pointer) throw new Error('Live store allocation failed.');
  const active = (): void => {
    if (!pointer) throw new Error('Live store has been disposed.');
  };
  const accept = (bytes: Uint8Array): void => {
    active();
    const input = core.api.gm_live_store_reserve(pointer, bytes.length);
    if (!input) throw new Error('Live input allocation failed.');
    new Uint8Array(core.memory.buffer, input, bytes.length).set(bytes);
    observePointLiveInput(core.meter, bytes);
    checkResult(core.api.gm_live_store_accept(pointer, bytes.length));
  };
  const selected = (native: number, changes: boolean): PointLiveSelection => {
    if (!native) {
      checkResult(core.api.gm_live_store_error(pointer));
      throw new Error('Live selection allocation failed.');
    }
    return createPointLiveSelection(core, context, native, changes);
  };
  return {
    accept: (snapshot) => {
      active();
      accept(encodePointLiveSnapshots([snapshot], context));
    },
    acceptSnapshots: (snapshots) => {
      active();
      accept(encodePointLiveSnapshots(snapshots, context));
    },
    acceptBatch: (batch) => {
      active();
      accept(encodePointLiveBatch(batch, context));
    },
    getState: () => {
      active();
      const info = core.doubles(core.api.gm_live_store_info(pointer), 12);
      return Object.freeze({
        arrivalCount: info[0],
        eventCount: info[1],
        eventDeletedCount: info[2],
        hasArrival: Boolean(info[3]),
        hasEvent: Boolean(info[4]),
        lastReceivedUtcTimeMs: info[6] ? info[5] : null,
        receiptUncertain: Boolean(info[7]),
        futureEvent: Boolean(info[8]),
        latestBytes: info[9],
        generation: info[10],
        continuitySegment: info[11],
      });
    },
    select: (clock, maxAgeMs, changes, reset) => {
      active();
      if (typeof changes !== 'boolean' || typeof reset !== 'boolean')
        throw new RangeError('Expected explicit live projection flags.');
      return selected(
        core.api.gm_live_store_select(
          pointer,
          clockValue(clock),
          maxAgeMs === null ? -1 : duration(maxAgeMs),
          Number(changes),
          Number(reset)
        ),
        changes
      );
    },
    query: (clock, id, maxAgeMs) => {
      active();
      const selectedClock = clockValue(clock),
        age = maxAgeMs === null ? -1 : duration(maxAgeMs);
      if (
        typeof id !== 'string' &&
        (typeof id !== 'number' || !Number.isFinite(id))
      )
        throw new RangeError('Invalid live query identity.');
      const text =
        typeof id === 'string' ? pointInputTextBytes(id) : new Uint8Array();
      const input = text.length
        ? core.api.gm_live_store_reserve(pointer, text.length)
        : 0;
      if (text.length && !input)
        throw new Error('Live query allocation failed.');
      if (text.length)
        new Uint8Array(core.memory.buffer, input, text.length).set(text);
      return selected(
        core.api.gm_live_store_query(
          pointer,
          selectedClock,
          typeof id === 'number' ? 1 : 2,
          typeof id === 'number' ? id : 0,
          input,
          text.length,
          age
        ),
        false
      );
    },
    ...releaseMethods(() => {
      if (pointer) {
        core.api.gm_live_store_destroy(pointer);
        pointer = 0;
      }
    }),
  };
};

/** Read current native ownership totals without enumerating live observations.
 * @param core Owning runtime. @returns Physical exclusive storage and separately reported shared references. */
export const getPointLiveStoreMemory = (
  core: CoordinateCore
): PointLiveStoreMemory => {
  const values = core.doubles(core.api.gm_live_store_memory(), 10);
  return Object.freeze({
    stores: values[0],
    storeExclusiveBytes: values[1],
    observations: values[2],
    observationExclusiveBytes: values[3],
    keys: values[4],
    keyExclusiveBytes: values[5],
    selections: values[6],
    selectionExclusiveBytes: values[7],
    attributeReferenceBytes: values[8],
    temporaryBytes: values[9],
  });
};
