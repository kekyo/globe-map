// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade, type CoordinateCore } from './core.ts';
import {
  cleanupRecordTime,
  createRecordTimeBorrow,
  type RecordTimeOwner,
} from './record-time-borrow.ts';
import type { PointHeightContext } from './height-context.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type { PointHistoryInterpolation } from './point-history-types.ts';
import type { PointLiveEvaluation } from './point-live-evaluation-types.ts';
import type {
  PointLiveHistory,
  PointLiveHistoryBudget,
  PointLiveHistoryFactory,
  PointLiveHistoryGap,
  PointLiveHistoryOptions,
  PointLiveHistoryRange,
  PointLiveHistorySelection,
  PointLiveHistoryState,
  PointLiveHistorySummary,
} from './point-live-history-types.ts';
import {
  encodePointLiveBatch,
  encodePointLiveSnapshots,
  observePointLiveInput,
} from './point-live-store-input.ts';
import { createPointLiveSelection } from './point-live-store.ts';
import { createPointLiveEvaluation } from './point-live-evaluation.ts';
import { aliasPointLiveHandle } from './point-live-handle.ts';
import { pointInputTextBytes } from './point-scalar-input.ts';

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const clocks = ['arrival', 'event'] as const;
const statuses = [
  'recording',
  'disabled',
  'clock-rollback',
  'budget-exceeded',
] as const;
interface NotificationOwner extends RecordTimeOwner {
  disposed: boolean;
  readonly listeners: Set<() => void>;
}
interface BudgetOwner {
  readonly core: CoordinateCore;
  readonly pointer: number;
  readonly histories: Map<number, NotificationOwner>;
  released: boolean;
}
const budgets = new WeakMap<PointLiveHistoryBudget, BudgetOwner>();
const historyOwners = new WeakMap<PointLiveHistory, NotificationOwner>();

/** Resolve a live time source through the native owner's authoritative registration.
 * @param core Destination heap. @param context Destination map context.
 * @param history Registered native object or public factory alias.
 * @returns Shared borrow identity; rejects fake, foreign and logically closed histories. */
export const pointLiveHistoryTimeOwner = (
  core: CoordinateCore,
  context: PointHeightContext,
  history: PointLiveHistory
): RecordTimeOwner => {
  const owner = historyOwners.get(history);
  if (
    !owner ||
    owner.core.memory !== core.memory ||
    owner.context.registry !== context.registry
  )
    throw new RangeError('Live history belongs to a different native runtime.');
  owner.borrow.active();
  return owner;
};
const nonnegative = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('Expected a nonnegative safe integer.');
  return value;
};
const generationValue = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError('Expected a positive safe generation.');
  return value;
};
const evaluationTime = (value: number): number => {
  if (!Number.isSafeInteger(value) || Math.abs(value) > 8.64e15)
    throw new RangeError('Expected an integer UTC instant.');
  return value;
};
const interpolationValue = (
  value: PointHistoryInterpolation | null
): number => {
  if (value === null) return -1;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== 'maxGapMs') ||
    !Number.isSafeInteger(value.maxGapMs) ||
    value.maxGapMs < 0
  )
    throw new RangeError(
      'Interpolation requires a nonnegative safe-integer maximum gap.'
    );
  return value.maxGapMs;
};
const clockValue = (value: string): number => {
  if (value !== 'arrival' && value !== 'event')
    throw new RangeError('Expected an arrival or event clock.');
  return value === 'event' ? 1 : 0;
};
const domainValue = (value: string): number => {
  if (value !== 'observation' && value !== 'valid-time')
    throw new RangeError('Expected an observation or valid-time domain.');
  return value === 'valid-time' ? 1 : 0;
};
const checkResult = (result: number): void => {
  if (!result) return;
  if (result < 0)
    throw new RangeError(`Invalid live history input at row ${-result - 1}.`);
  if (result === 2)
    throw new RangeError(
      'Live history sequence, reference or logical charge exhausted.'
    );
  if (result === 3)
    throw new RangeError('The pinned result cannot fit the history budget.');
  throw new Error('Live history allocation or capacity limit exceeded.');
};

const drain = (budget: BudgetOwner): void => {
  const pointer = budget.core.api.gm_live_budget_drain(budget.pointer);
  const count = budget.core.doubles(pointer, 1)[0];
  // Resolve every owner before invoking callbacks: a callback can dispose an
  // owner and create another at the same native address, or replace this buffer.
  const owners = Array.from(budget.core.doubles(pointer + 8, count), (value) =>
    budget.histories.get(value)
  );
  for (const owner of owners) {
    if (!owner || owner.disposed) continue;
    for (const listener of [...owner.listeners]) listener();
  }
};

/** Create an internal logical budget bound to one native runtime.
 * @param core Owning runtime. @param maxBytes Aggregate history limit.
 * @returns Explicitly owned budget; attached histories retain independent references. */
export const createPointLiveHistoryBudget = (
  core: CoordinateCore,
  maxBytes: number
): PointLiveHistoryBudget => {
  const pointer = core.api.gm_live_budget_create(nonnegative(maxBytes));
  if (!pointer) throw new Error('Live history budget allocation failed.');
  const owner: BudgetOwner = {
    core,
    pointer,
    histories: new Map(),
    released: false,
  };
  const budget: PointLiveHistoryBudget = {
    getState: () => {
      if (owner.released)
        throw new Error('Live history budget has been disposed.');
      const info = core.doubles(core.api.gm_live_budget_info(pointer), 3);
      return Object.freeze({
        maxBytes: info[0],
        managedBytes: info[1],
        sourceCount: info[2],
      });
    },
    ...releaseMethods(() => {
      if (owner.released) return;
      owner.released = true;
      core.api.gm_live_budget_release(pointer);
    }),
  };
  budgets.set(budget, owner);
  return budget;
};

/** Compose native retention and policy with explicit input/readback boundaries.
 * @param core Owning runtime. @param context Height reference names for input/readback.
 * @param options Initial source policies. @param budget Shared budget from the same runtime.
 * @returns Independently disposable native history owner.
 * @remarks JavaScript retains notification destinations, not a second observation map. */
export const createPointLiveHistory = (
  core: CoordinateCore,
  context: PointHeightContext,
  options: PointLiveHistoryOptions,
  budget: PointLiveHistoryBudget
): PointLiveHistory => {
  const pool = budgets.get(budget);
  if (!pool || pool.core !== core)
    throw new RangeError(
      'Live history budget belongs to a different core runtime.'
    );
  if (pool.released) throw new Error('Live history budget has been disposed.');
  const raw = createCoreFacade(core, undefined);
  const clock = clockValue(options.clock ?? 'arrival');
  const retention = nonnegative(options.retentionMs ?? 600_000);
  const bytes = nonnegative(options.maxBytes ?? 64 * 1024 * 1024);
  const tolerance = nonnegative(options.futureToleranceMs ?? 300_000);
  const domain = domainValue(options.timeDomain ?? 'observation');
  const interval = generationValue(options.checkpointInterval ?? 32);
  const pointer = core.api.gm_live_history_create(
    pool.pointer,
    clock,
    retention,
    bytes,
    tolerance,
    domain,
    interval
  );
  if (!pointer) {
    checkResult(core.api.gm_live_budget_error(pool.pointer));
    throw new Error('Live history allocation failed.');
  }
  const owner: NotificationOwner = {
    core,
    context,
    pointer,
    disposed: false,
    listeners: new Set(),
    queryActive: () => queryActive(),
    borrow: createRecordTimeBorrow(
      () => active(),
      () =>
        cleanupRecordTime(core, 'gm_live_history_destroy', () =>
          raw.api.gm_live_history_destroy(pointer)
        )
    ),
  };
  pool.histories.set(pointer, owner);
  let closedState: PointLiveHistoryState | undefined;
  let closedSummary: PointLiveHistorySummary | undefined;
  let closing = false;
  let pinIdentity: object | undefined;
  const active = (): void => {
    if (owner.disposed) throw new Error('Live history has been disposed.');
  };
  const queryActive = (): void => {
    active();
    if (closing) throw new Error('Live history is closing.');
  };
  const write = (input: Uint8Array): number => {
    const address = core.api.gm_live_history_reserve(pointer, input.length);
    if (!address) throw new Error('Live history input allocation failed.');
    new Uint8Array(core.memory.buffer, address, input.length).set(input);
    return address;
  };
  const changed = (result: number): void => {
    checkResult(result);
    drain(pool);
  };
  const accept = (input: Uint8Array, flags: number): void => {
    write(input);
    observePointLiveInput(core.meter, input);
    const result = core.api.gm_live_history_accept(
      pointer,
      input.length,
      flags
    );
    if (result < 0) {
      const reason = core.api.gm_live_history_input_error(pointer);
      if (reason === 1)
        throw new RangeError(
          'Cannot mix timeless and timed observations or deletions for one identity.'
        );
      if (reason === 2)
        throw new RangeError(
          'Live snapshot point count exceeds the input limit.'
        );
    }
    changed(result);
  };
  const readMetadata = (
    address: number
  ): Omit<PointLiveHistoryState, 'ranges' | 'gaps'> => {
    const info = core.doubles(address, 24);
    return {
      complete: Boolean(info[0]),
      clock: clocks[info[1]],
      generation: info[2],
      revision: info[3],
      recording: Boolean(info[4]),
      recordingStatus: statuses[info[5]],
      receiptUncertain: Boolean(info[6]),
      futureEvent: Boolean(info[7]),
      futureToleranceMs: info[8],
      retentionMs: info[9],
      maxBytes: info[10],
      range: info[11]
        ? Object.freeze({ startUtcTimeMs: info[12], endUtcTimeMs: info[13] })
        : null,
      latestUtcTimeMs: info[14] ? info[15] : null,
      recordCount: info[16],
      conflictCount: info[17],
      managedBytes: info[18],
      pinnedBytes: info[19],
      latestBytes: info[20],
      pending: Boolean(info[21]),
      onlyPinned: Boolean(info[22]),
    };
  };
  const metadata = (): Omit<PointLiveHistoryState, 'ranges' | 'gaps'> =>
    readMetadata(core.api.gm_live_history_info(pointer));
  const output = (address: number): number => {
    if (!address) {
      checkResult(core.api.gm_live_history_error(pointer));
      throw new Error('Live history query allocation failed.');
    }
    return address;
  };
  const currentGeneration = (): number =>
    core.api.gm_live_history_generation(pointer);
  const pinnedResult = (): PointLiveEvaluation | null => {
    const address = core.api.gm_live_history_pinned(pointer);
    if (!address) {
      checkResult(core.api.gm_live_history_error(pointer));
      return null;
    }
    const result = createPointLiveEvaluation(
      core,
      context,
      address,
      pinIdentity
    );
    const onlyPinned = Boolean(
      core.doubles(core.api.gm_live_history_pin_info(pointer), 4)[1]
    );
    if (!onlyPinned) return result;
    // Pin status belongs to this explicit read. The retained evaluation and its
    // original logical charge stay immutable when history receipts are evicted.
    const state = Object.freeze({ ...result.getState(), onlyPinned });
    return aliasPointLiveHandle(
      {
        ...result,
        getState: () => {
          result.getState();
          return state;
        },
      },
      result
    );
  };
  const history: PointLiveHistory = {
    isDisposed: () => owner.disposed,
    accept: (snapshot) => {
      active();
      accept(encodePointLiveSnapshots([snapshot], context), 0);
    },
    acceptSnapshots: (snapshots) => {
      active();
      accept(encodePointLiveSnapshots(snapshots, context), 1);
    },
    acceptBatch: (batch) => {
      active();
      accept(encodePointLiveBatch(batch, context), 0);
    },
    configureClock: (selectedClock) => {
      active();
      changed(
        core.api.gm_live_history_clock(pointer, clockValue(selectedClock))
      );
    },
    configureLimits: (limits) => {
      active();
      changed(
        core.api.gm_live_history_limits(
          pointer,
          nonnegative(limits.retentionMs),
          nonnegative(limits.maxBytes),
          limits.timeDomain === undefined ? -1 : domainValue(limits.timeDomain)
        )
      );
    },
    selectLatest: (maxAgeMs, changes, reset) => {
      active();
      if (typeof changes !== 'boolean' || typeof reset !== 'boolean')
        throw new RangeError('Expected explicit live projection flags.');
      const result = createPointLiveSelection(
        core,
        context,
        output(
          core.api.gm_live_history_select(
            pointer,
            maxAgeMs === null ? -1 : nonnegative(maxAgeMs),
            Number(changes),
            Number(reset)
          )
        ),
        changes
      );
      const info = core.doubles(
        core.api.gm_live_history_projection_info(pointer),
        4
      );
      const selected = result.getState();
      const state = Object.freeze({
        ...selected,
        clock: clocks[info[0]],
        generation: selected.utcTimeMs === null ? info[1] : selected.generation,
        revision: info[2],
        reconstructedIds: info[3],
      });
      return aliasPointLiveHandle(
        {
          ...result,
          getState: () => {
            result.getState();
            return state;
          },
        },
        result
      );
    },
    selectAt: (utcTimeMs, maxAgeMs, generation, interpolation = null) => {
      active();
      return createPointLiveEvaluation(
        core,
        context,
        output(
          core.api.gm_live_history_evaluate(
            pointer,
            evaluationTime(utcTimeMs),
            maxAgeMs === null ? -1 : nonnegative(maxAgeMs),
            generationValue(generation ?? currentGeneration()),
            interpolationValue(interpolation)
          )
        )
      );
    },
    selectCurrent: (utcTimeMs, maxAgeMs, interpolation) => {
      active();
      return createPointLiveEvaluation(
        core,
        context,
        output(
          core.api.gm_live_history_current(
            pointer,
            evaluationTime(utcTimeMs),
            maxAgeMs === null ? -1 : nonnegative(maxAgeMs),
            interpolationValue(interpolation)
          )
        )
      );
    },
    pin: (utcTimeMs, maxAgeMs, generation, interpolation = null) => {
      active();
      checkResult(
        core.api.gm_live_history_pin(
          pointer,
          evaluationTime(utcTimeMs),
          maxAgeMs === null ? -1 : nonnegative(maxAgeMs),
          generationValue(generation ?? currentGeneration()),
          interpolationValue(interpolation)
        )
      );
      pinIdentity = Object.freeze({});
      drain(pool);
      // Notifications may repin, unpin or close this owner. Retain only the pin
      // that survives them, and do not touch a pointer freed by a callback.
      return owner.disposed ? null : pinnedResult();
    },
    pinned: () => {
      active();
      return pinnedResult();
    },
    unpin: () => {
      active();
      checkResult(core.api.gm_live_history_unpin(pointer));
      pinIdentity = undefined;
      drain(pool);
    },
    getState: () => {
      if (closedState) return closedState;
      queryActive();
      owner.borrow.acquire();
      let result: PointLiveHistoryState | undefined,
        failed = false,
        failure: unknown;
      try {
        queryActive();
        const state = metadata();
        queryActive();
        const rangePointer = output(core.api.gm_live_history_ranges(pointer));
        queryActive();
        const rangeCount = core.doubles(rangePointer, 1)[0],
          values = core.doubles(rangePointer + 8, rangeCount * 4);
        const ranges: PointLiveHistoryRange[] = [];
        for (let index = 0; index < rangeCount; index++) {
          const at = index * 4;
          ranges.push(
            Object.freeze({
              clock: clocks[values[at]],
              generation: values[at + 1],
              startUtcTimeMs: values[at + 2],
              endUtcTimeMs: values[at + 3],
            })
          );
        }
        const gapPointer = output(core.api.gm_live_history_gaps(pointer));
        queryActive();
        const header = core.integers(gapPointer, 2),
          gapCount = header[0],
          size = header[1];
        const input = new Uint8Array(core.memory.buffer, gapPointer, size);
        const view = new DataView(input.buffer, input.byteOffset, size);
        const gaps: PointLiveHistoryGap[] = [];
        let at = 8;
        for (let index = 0; index < gapCount; index++) {
          gaps.push(
            Object.freeze({
              clock: clocks[view.getUint32(at + 8, true)],
              generation: view.getFloat64(at + 16, true),
              startUtcTimeMs: view.getFloat64(at + 24, true),
              endUtcTimeMs: view.getUint32(at + 12, true)
                ? view.getFloat64(at + 32, true)
                : null,
              reason: decoder.decode(
                input.subarray(at + 48, at + 48 + view.getUint32(at + 4, true))
              ),
            })
          );
          at += view.getUint32(at, true);
        }
        result = Object.freeze({
          ...state,
          ranges: Object.freeze(ranges),
          gaps: Object.freeze(gaps),
        });
        // Every range, gap and reason is detached before instrumentation can
        // grow memory or close this history. The shared borrow protects all ABIs.
        core.meter?.work('liveHistoryRangeOutputRows', rangeCount);
        queryActive();
        core.meter?.work('liveHistoryRangeOutputBytes', 8 + rangeCount * 32);
        queryActive();
        core.meter?.work('liveHistoryGapOutputRows', gapCount);
        queryActive();
        core.meter?.work('liveHistoryGapOutputBytes', size);
        queryActive();
      } catch (error) {
        failed = true;
        failure = error;
      }
      completeDisposal([
        ...(failed
          ? [
              () => {
                throw failure;
              },
            ]
          : []),
        owner.borrow.release,
      ]);
      return result!;
    },
    getSummary: () => {
      if (closedSummary) return closedSummary;
      queryActive();
      owner.borrow.acquire();
      try {
        queryActive();
        const address = core.api.gm_live_history_summary(pointer);
        queryActive();
        if (!address) throw new Error('Live history summary query failed.');
        // Refresh views after native/instrumentation memory growth and detach
        // every returned field before calling a user-supplied work hook.
        const state = readMetadata(address);
        const counts = core.doubles(address + 24 * 8, 3);
        const result = Object.freeze({
          ...state,
          rangeCount: counts[0],
          gapCount: counts[1],
          clockGenerationCount: counts[2],
        });
        core.meter?.work('liveHistorySummaryOutputBytes', 216);
        queryActive();
        return result;
      } finally {
        owner.borrow.release();
      }
    },
    generationRange: (generation) => {
      queryActive();
      owner.borrow.acquire();
      try {
        const selectedGeneration =
          generation === undefined ? currentGeneration() : generation;
        queryActive();
        const address = core.api.gm_live_history_generation_range(
          pointer,
          generationValue(selectedGeneration)
        );
        queryActive();
        if (!address)
          throw new Error('Live history generation range query failed.');
        const values = core.doubles(address, 3);
        const result = values[0]
          ? Object.freeze({
              startUtcTimeMs: values[1],
              endUtcTimeMs: values[2],
            })
          : null;
        core.meter?.work('liveHistoryGenerationRangeOutputBytes', 24);
        queryActive();
        return result;
      } finally {
        owner.borrow.release();
      }
    },
    markGap: (reason, boundaryUtcTimeMs) => {
      active();
      if (typeof reason !== 'string' || !reason.trim())
        throw new RangeError('A gap requires a reason.');
      if (
        !Number.isSafeInteger(boundaryUtcTimeMs) ||
        Math.abs(boundaryUtcTimeMs) > 8_640_000_000_000_000
      )
        throw new RangeError('Expected an integer UTC boundary.');
      const input = pointInputTextBytes(reason),
        address = write(input);
      changed(
        core.api.gm_live_history_gap(
          pointer,
          address,
          input.length,
          boundaryUtcTimeMs
        )
      );
    },
    setRecording: (enabled) => {
      active();
      if (typeof enabled !== 'boolean')
        throw new RangeError('Recording must be boolean.');
      changed(core.api.gm_live_history_recording(pointer, Number(enabled)));
    },
    resume: () => {
      active();
      changed(core.api.gm_live_history_resume(pointer));
    },
    reset: () => {
      active();
      checkResult(core.api.gm_live_history_reset(pointer));
      pinIdentity = undefined;
      drain(pool);
    },
    recordTimes: (generation) => {
      active();
      const address = output(
        core.api.gm_live_history_times(
          pointer,
          generationValue(generation ?? currentGeneration())
        )
      );
      const count = core.doubles(address, 1)[0];
      return Object.freeze(Array.from(core.doubles(address + 8, count)));
    },
    adjacentRecordTime: (time, direction, generation) => {
      active();
      if (
        !Number.isFinite(time) ||
        Math.abs(time) > 8_640_000_000_000_000 ||
        (direction !== 'previous' && direction !== 'next')
      )
        throw new RangeError('Invalid adjacent live history time query.');
      owner.borrow.acquire();
      try {
        const selectedGeneration = generationValue(
          generation === undefined ? currentGeneration() : generation
        );
        active();
        const address = core.api.gm_live_history_adjacent(
          pointer,
          time,
          direction === 'previous' ? -1 : 1,
          selectedGeneration
        );
        active();
        if (!address) throw new Error('Live history time query failed.');
        // The ABI returns borrowed storage; detach from the current heap before work hooks.
        const values = core.doubles(address, 2);
        const present = values[0],
          result = present ? values[1] : null;
        core.meter?.work('liveHistoryAdjacentCandidates', present);
        core.meter?.work('liveHistoryAdjacentOutputBytes', 16);
        active();
        return result;
      } finally {
        owner.borrow.release();
      }
    },
    hasRetainedId: (id, generation) => {
      active();
      if (
        typeof id !== 'string' &&
        (typeof id !== 'number' || !Number.isFinite(id))
      )
        throw new RangeError('Invalid live query identity.');
      const selectedGeneration = generationValue(
        generation ?? currentGeneration()
      );
      const input =
        typeof id === 'string' ? pointInputTextBytes(id) : new Uint8Array();
      const address = input.length ? write(input) : 0;
      const result = core.api.gm_live_history_contains(
        pointer,
        typeof id === 'number' ? 1 : 2,
        typeof id === 'number' ? id : 0,
        address,
        input.length,
        selectedGeneration
      );
      if (result < 0)
        throw new RangeError('Invalid live history identity query.');
      return Boolean(result);
    },
    subscribe: (listener) => {
      active();
      owner.listeners.add(listener);
      return () => {
        owner.listeners.delete(listener);
      };
    },
    ...releaseMethods(() => {
      if (owner.disposed) return;
      if (closing) throw new Error('Reentrant live history disposal.');
      closing = true;
      try {
        let status: number | undefined,
          failed = false,
          failure: unknown;
        try {
          const close = (): number => {
            status = raw.api.gm_live_history_close(pointer);
            return status;
          };
          const reported = core.meter
            ? core.meter.call('gm_live_history_close', close)
            : close();
          checkResult(reported);
          if (status !== 0)
            throw new Error('Live history close did not complete.');
        } catch (error) {
          // A native close may have committed before the meter's post-call code threw.
          // Only an uncommitted close remains logically open and retryable.
          if (status !== 0) throw error;
          failed = true;
          failure = error;
        }
        pinIdentity = undefined;
        const state = readMetadata(raw.api.gm_live_history_info(pointer));
        closedState = Object.freeze({
          ...state,
          ranges: Object.freeze([]),
          gaps: Object.freeze([]),
        });
        closedSummary = Object.freeze({
          ...state,
          rangeCount: 0,
          gapCount: 0,
          clockGenerationCount: 0,
        });
        owner.disposed = true;
        owner.listeners.clear();
        pool.histories.delete(pointer);
        completeDisposal([
          ...(failed
            ? [
                () => {
                  throw failure;
                },
              ]
            : []),
          () => drain(pool),
          // A query entered through instrumentation may still hold this closed pointer.
          owner.borrow.retire,
        ]);
      } finally {
        closing = false;
      }
    }),
  };
  historyOwners.set(history, owner);
  return history;
};

/** Bind live histories, shared budgets and independent results to a map's lifetime.
 * @param core Owning native runtime. @param context Height names retained until factory disposal succeeds.
 * @returns Creation boundary and idempotent disposal; failed native closes can be retried. */
export const createPointLiveHistoryFactory = (
  core: CoordinateCore,
  context: PointHeightContext
): PointLiveHistoryFactory & { readonly dispose: () => void } => {
  const histories = new Set<PointLiveHistory>();
  // Failed publication can also fail its native close. Keep those unpublished
  // owners available for disposal retry without repeating the failed Set admission.
  const unpublished: PointLiveHistory[] = [];
  const references = new Set<PointLiveHistoryBudget>();
  const results = new Set<PointLiveHistorySelection | PointLiveEvaluation>();
  let disposed = false,
    disposing = false;
  const active = (): void => {
    if (disposed || disposing)
      throw new Error(
        'Live history factory has been disposed or is disposing.'
      );
  };
  const keep = <T extends PointLiveHistorySelection | PointLiveEvaluation>(
    result: T
  ): T => {
    const owned = {
      ...result,
      ...releaseMethods(() => {
        result.release();
        results.delete(owned);
      }),
    };
    results.add(owned);
    return aliasPointLiveHandle(owned, result);
  };
  return {
    createPointLiveHistoryBudget: (maxBytes) => {
      active();
      const native = createPointLiveHistoryBudget(core, maxBytes);
      const budget: PointLiveHistoryBudget = {
        ...native,
        ...releaseMethods(() => {
          native.release();
          references.delete(budget);
        }),
      };
      budgets.set(budget, budgets.get(native)!);
      references.add(budget);
      return budget;
    },
    createPointLiveHistory: (options, budget) => {
      active();
      const native = createPointLiveHistory(core, context, options, budget);
      const history: PointLiveHistory = {
        ...native,
        selectLatest: (...args) => keep(native.selectLatest(...args)),
        selectAt: (...args) => keep(native.selectAt(...args)),
        selectCurrent: (...args) => keep(native.selectCurrent(...args)),
        pin: (...args) => {
          const result = native.pin(...args);
          return result ? keep(result) : null;
        },
        pinned: () => {
          const result = native.pinned();
          return result ? keep(result) : null;
        },
        ...releaseMethods(() => {
          try {
            native.release();
          } finally {
            // A committed close can throw from another owner's notification.
            // Only an uncommitted native close must remain available for retry.
            if (historyOwners.get(native)!.disposed) histories.delete(history);
          }
        }),
      };
      try {
        historyOwners.set(history, historyOwners.get(native)!);
        histories.add(history);
        active();
        historyOwners.get(native)!.borrow.active();
        return history;
      } catch (error) {
        histories.delete(history);
        try {
          native.release();
        } catch {
          if (!historyOwners.get(native)!.disposed) unpublished.push(native);
        }
        throw error;
      }
    },
    dispose: () => {
      if ((disposed && !unpublished.length) || disposing) return;
      disposing = true;
      let failed = false,
        failure: unknown;
      try {
        for (const history of [...histories]) {
          try {
            history.release();
          } catch (error) {
            if (!failed) {
              failed = true;
              failure = error;
            }
          }
        }
        for (const history of [...unpublished]) {
          try {
            history.release();
          } catch (error) {
            if (!failed) {
              failed = true;
              failure = error;
            }
          } finally {
            if (historyOwners.get(history)!.disposed)
              unpublished.splice(unpublished.indexOf(history), 1);
          }
        }
        if (!histories.size && !unpublished.length) {
          for (const result of results) result.release();
          for (const budget of references) budget.release();
          disposed = true;
        }
        if (failed) throw failure;
      } finally {
        disposing = false;
      }
    },
  };
};
