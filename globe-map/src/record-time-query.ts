// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCoreFacade, type CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import { pointHistoryTimeOwner } from './point-history.ts';
import { pointLiveHistoryTimeOwner } from './point-live-history.ts';
import {
  cleanupRecordTime,
  createRecordTimeBorrow,
  type RecordTimeOwner,
} from './record-time-borrow.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';
import type {
  RecordTimeFactory,
  RecordTimeQuery,
  RecordTimeSchedule,
  RecordTimeScheduleInput,
  RecordTimeSource,
  RecordTimeLatestSource,
  RecordTimeRange,
  ResolvedRecordTimeRange,
  RecordTimeCoverageRun,
} from './record-time-types.ts';

const schedules = new WeakMap<RecordTimeSchedule, RecordTimeOwner>();
const dateLimit = 8_640_000_000_000_000;
const integerTime = (value: number): boolean =>
  Number.isInteger(value) && Math.abs(value) <= dateLimit;

interface CapturedSource {
  readonly kind: 0 | 1 | 2;
  readonly owner: RecordTimeOwner;
  generation: number | undefined;
}

interface TimeQueryOperation<T> {
  readonly kind: 'adjacent' | 'latest' | 'coverage';
  readonly name: string;
  readonly validate: () => void;
  readonly execute: (pointer: number, count: number) => number;
  readonly read: (address: number) => {
    readonly value: T;
    readonly work: readonly (readonly [string, number])[];
  };
}

const finiteTime = (value: number): boolean =>
  Number.isFinite(value) && Math.abs(value) <= dateLimit;

const captureRange = (value: RecordTimeRange): RecordTimeRange => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RangeError('Invalid time range.');
  const startUtcTimeMs = value.startUtcTimeMs,
    endUtcTimeMs = value.endUtcTimeMs;
  if (
    !finiteTime(startUtcTimeMs) ||
    !finiteTime(endUtcTimeMs) ||
    endUtcTimeMs < startUtcTimeMs
  )
    throw new RangeError('Invalid time range.');
  return { startUtcTimeMs, endUtcTimeMs };
};

const decodedRange = (
  values: readonly number[],
  offset: number
): RecordTimeRange | null =>
  values[offset]
    ? Object.freeze({
        startUtcTimeMs: values[offset + 1],
        endUtcTimeMs: values[offset + 2],
      })
    : null;

/** Bind mixed time queries and immutable provider declarations to one map lifetime.
 * @param core Native runtime, including a legitimate instrumentation facade.
 * @param context Map's stable height-token context; used only for owner identity.
 * @returns Creation boundary and committed, idempotent disposal of all its owners. */
export const createRecordTimeFactory = (
  core: CoordinateCore,
  context: PointHeightContext
): RecordTimeFactory & { readonly dispose: () => void } => {
  const raw = createCoreFacade(core, undefined);
  const owned = new Set<RecordTimeSchedule | RecordTimeQuery>();
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Record time factory has been disposed.');
  };
  const invoke = <T>(
    name: string,
    operation: () => T,
    check: () => void
  ): T => {
    check();
    const entered = (): T => {
      // A meter can close the owner before invoking its operation.
      check();
      return operation();
    };
    const result = core.meter ? core.meter.call(name, entered) : entered();
    check();
    return result;
  };
  const release = (pointer: number): void => {
    if (pointer) cleanupRecordTime(core, 'free', () => raw.api.free(pointer));
  };
  const resolveSchedule = (schedule: RecordTimeSchedule): RecordTimeOwner => {
    const owner = schedules.get(schedule);
    if (
      !owner ||
      owner.core.memory !== core.memory ||
      owner.context.registry !== context.registry
    )
      throw new RangeError('Schedule belongs to a different native runtime.');
    owner.borrow.active();
    return owner;
  };
  const createSchedule = (
    input: RecordTimeScheduleInput
  ): RecordTimeSchedule => {
    active();
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new RangeError('Invalid record time schedule.');
    const kind = input.kind;
    let values: number[] = [],
      start = 0,
      end = 0,
      step = 0;
    if (kind === 'list') {
      const source = input.utcTimesMs;
      if (!Array.isArray(source) && !(source instanceof Float64Array))
        throw new RangeError('Expected a record time list.');
      const count = source.length;
      if (!count || count > Math.floor((0xffffffff - 32) / 8))
        throw new RangeError('Invalid record time list capacity.');
      // Snapshot before any native allocation/meter hook can detach a Wasm input view.
      values = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        const value = source[i];
        if (!integerTime(value) || (i > 0 && !(value > values[i - 1])))
          throw new RangeError(
            'Record times must be strictly ascending integer UTC values.'
          );
        values[i] = value;
      }
    } else if (kind === 'range') {
      start = input.startUtcTimeMs;
      end = input.endUtcTimeMs;
      step = input.stepMs;
      if (
        !integerTime(start) ||
        !integerTime(end) ||
        end < start ||
        !Number.isSafeInteger(end - start) ||
        !Number.isSafeInteger(step) ||
        step <= 0
      )
        throw new RangeError('Invalid regular record time schedule.');
    } else throw new RangeError('Invalid record time schedule kind.');
    active();
    let output = 0,
      buffer = 0,
      candidate = 0;
    let result: RecordTimeSchedule | undefined;
    let failure: unknown,
      failed = false;
    let discard = (): void => {
      if (candidate) {
        const pointer = candidate;
        candidate = 0;
        cleanupRecordTime(core, 'gm_time_schedule_destroy', () =>
          raw.api.gm_time_schedule_destroy(pointer)
        );
      }
    };
    try {
      invoke(
        'malloc',
        () => {
          output = raw.allocate(4);
        },
        active
      );
      if (kind === 'list') {
        invoke(
          'malloc',
          () => {
            buffer = raw.allocate(values.length * 8);
          },
          active
        );
        raw.doubles(buffer, values.length).set(values);
      }
      const status = invoke(
        kind === 'list'
          ? 'gm_time_schedule_create_list'
          : 'gm_time_schedule_create_regular',
        () => {
          const code =
            kind === 'list'
              ? raw.api.gm_time_schedule_create_list(
                  buffer,
                  values.length,
                  output
                )
              : raw.api.gm_time_schedule_create_regular(
                  start,
                  end,
                  step,
                  output
                );
          // Capture ownership inside the operation, before a post-call meter can throw.
          if (!code) candidate = raw.integers(output, 1)[0];
          return code;
        },
        active
      );
      if (status || !candidate)
        throw status < 0
          ? new RangeError('Invalid record time schedule.')
          : new Error('Record time schedule allocation failed.');
      let pointer = candidate;
      const native = pointer;
      const check = (): void => {
        active();
        if (!pointer)
          throw new Error('Record time schedule has been disposed.');
      };
      const borrow = createRecordTimeBorrow(check, () =>
        cleanupRecordTime(core, 'gm_time_schedule_destroy', () =>
          raw.api.gm_time_schedule_destroy(native)
        )
      );
      const dispose = (): void => {
        if (!pointer) return;
        pointer = 0;
        if (result) owned.delete(result);
        borrow.retire();
      };
      discard = dispose;
      result = Object.freeze({ ...releaseMethods(dispose) });
      const owner: RecordTimeOwner = {
        core,
        context,
        get pointer() {
          return pointer;
        },
        borrow,
        queryActive: check,
      };
      schedules.set(result, owner);
      check();
      owned.add(result);
      check();
    } catch (error) {
      failed = true;
      failure = error;
    }
    // A temporary-buffer release can itself close the factory or throw; it must
    // finish before the new schedule is published to its caller.
    try {
      completeDisposal([
        ...(failed
          ? [
              () => {
                throw failure;
              },
            ]
          : []),
        () => release(buffer),
        () => release(output),
        () => {
          if (!failed) {
            active();
            schedules.get(result!)!.borrow.active();
          }
        },
      ]);
    } catch (error) {
      completeDisposal([
        () => {
          throw error;
        },
        discard,
      ]);
    }
    return result!;
  };
  const createQuery = (): RecordTimeQuery => {
    active();
    let pointer = 0;
    try {
      invoke(
        'gm_time_query_create',
        () => {
          pointer = raw.api.gm_time_query_create();
        },
        active
      );
      if (!pointer) throw new Error('Record time query allocation failed.');
    } catch (error) {
      completeDisposal([
        () => {
          throw error;
        },
        () => {
          if (pointer)
            cleanupRecordTime(core, 'gm_time_query_destroy', () =>
              raw.api.gm_time_query_destroy(pointer)
            );
        },
      ]);
    }
    const native = pointer;
    let coverage = 0,
      busy = false,
      retired = false;
    let query: RecordTimeQuery;
    const checkQuery = (): void => {
      active();
      if (!pointer) throw new Error('Record time query has been disposed.');
    };
    const destroy = (): void =>
      completeDisposal([
        () => {
          if (!coverage) return;
          const previous = coverage;
          coverage = 0;
          cleanupRecordTime(core, 'gm_time_coverage_destroy', () =>
            raw.api.gm_time_coverage_destroy(previous)
          );
        },
        () =>
          cleanupRecordTime(core, 'gm_time_query_destroy', () =>
            raw.api.gm_time_query_destroy(native)
          ),
      ]);
    const dispose = (): void => {
      if (!pointer) return;
      pointer = 0;
      if (query) owned.delete(query);
      if (busy) retired = true;
      else destroy();
    };
    // All public methods share one exclusion, input-capture and release path.
    // Coverage storage is lazy; a successful creation remains owned even if a
    // later hook rejects publication, and never changes the shared adjacent/latest storage.
    const run = <T>(
      sources: readonly RecordTimeSource[],
      operation: TimeQueryOperation<T>
    ): T => {
      checkQuery();
      if (busy) throw new Error('Reentrant record time query.');
      busy = true;
      const borrowed: RecordTimeOwner[] = [];
      let prepared = 0,
        workspace = operation.kind === 'coverage' ? coverage : native,
        result: T | undefined,
        failed = false,
        failure: unknown;
      const check = (): void => {
        checkQuery();
        for (const owner of borrowed)
          if (operation.kind !== 'adjacent') owner.queryActive();
          else owner.borrow.active();
      };
      try {
        operation.validate();
        if (!Array.isArray(sources))
          throw new RangeError('Invalid record time sources.');
        const count = sources.length;
        if (count > Math.floor(0xffffffff / 16))
          throw new RangeError('Record time input capacity exceeded.');
        const captured: CapturedSource[] = [];
        // Read each public property once. No native call or pin occurs until
        // every input getter has finished, so closures are rechecked on acquisition.
        for (let i = 0; i < count; i++) {
          const source = sources[i];
          if (!source || typeof source !== 'object')
            throw new RangeError('Invalid record time source.');
          const kind = source.kind;
          if (kind === 'schedule') {
            const schedule = source.schedule;
            captured.push({
              kind: 0,
              owner: resolveSchedule(schedule),
              generation: 0,
            });
          } else if (kind === 'history') {
            const history = source.history;
            captured.push({
              kind: 1,
              owner: pointHistoryTimeOwner(core, context, history),
              generation: 0,
            });
          } else if (kind === 'live-history') {
            const history = source.history,
              generation = operation.kind === 'latest' ? 0 : source.generation;
            captured.push({
              kind: 2,
              owner: pointLiveHistoryTimeOwner(core, context, history),
              generation,
            });
          } else throw new RangeError('Invalid record time source kind.');
          checkQuery();
        }
        const unique = new Set<RecordTimeOwner>();
        for (const source of captured) {
          if (unique.has(source.owner)) continue;
          if (operation.kind !== 'adjacent') source.owner.queryActive();
          source.owner.borrow.acquire();
          borrowed.push(source.owner);
          unique.add(source.owner);
        }
        if (operation.kind !== 'latest') {
          for (const source of captured) {
            if (source.kind !== 2) continue;
            if (source.generation === undefined)
              source.generation = invoke(
                'gm_live_history_generation',
                () => raw.api.gm_live_history_generation(source.owner.pointer),
                check
              );
            if (
              !Number.isSafeInteger(source.generation) ||
              source.generation! < 1
            )
              throw new RangeError('Expected a positive safe generation.');
          }
        }
        if (operation.kind === 'coverage') {
          if (!coverage) {
            invoke(
              'gm_time_coverage_create',
              () => {
                // Capture ownership before the meter's post-call code can throw or close us.
                coverage = raw.api.gm_time_coverage_create();
              },
              check
            );
            if (!coverage) throw new Error('Time coverage allocation failed.');
          }
          workspace = coverage;
        }
        prepared = count;
        const input = invoke(
          operation.kind === 'coverage'
            ? 'gm_time_coverage_reserve'
            : 'gm_time_query_reserve',
          () =>
            operation.kind === 'coverage'
              ? raw.api.gm_time_coverage_reserve(workspace, count)
              : raw.api.gm_time_query_reserve(workspace, count),
          check
        );
        if (count && !input)
          throw new Error('Record time input allocation failed.');
        const view = new DataView(core.memory.buffer, input, count * 16);
        captured.forEach((source, i) => {
          view.setInt32(i * 16, source.kind, true);
          view.setUint32(i * 16 + 4, source.owner.pointer, true);
          view.setFloat64(i * 16 + 8, source.generation!, true);
        });
        const address = invoke(
          operation.name,
          () => operation.execute(workspace, count),
          check
        );
        if (!address) throw new Error('Record time query failed.');
        const decoded = operation.read(address);
        result = decoded.value;
        for (const [name, value] of decoded.work) {
          core.meter?.work(name, value);
          check();
        }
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
        // Clear before releasing the first owner, including a pre-ABI hook failure.
        () =>
          operation.kind === 'coverage'
            ? raw.api.gm_time_coverage_clear(workspace, prepared)
            : raw.api.gm_time_query_clear(workspace, prepared),
        ...borrowed.reverse().map((owner) => owner.borrow.release),
        () => {
          busy = false;
          if (retired) {
            retired = false;
            destroy();
          }
        },
      ]);
      checkQuery();
      return result!;
    };
    try {
      query = Object.freeze({
        adjacentRecordTime: (
          sources: readonly RecordTimeSource[],
          time: number,
          direction: 'previous' | 'next'
        ): number | null =>
          run(sources, {
            kind: 'adjacent',
            name: 'gm_time_query_adjacent',
            validate: () => {
              if (
                !Array.isArray(sources) ||
                !finiteTime(time) ||
                (direction !== 'previous' && direction !== 'next')
              )
                throw new RangeError('Invalid adjacent record time query.');
            },
            execute: (workspace, count) =>
              raw.api.gm_time_query_adjacent(
                workspace,
                count,
                time,
                direction === 'previous' ? -1 : 1
              ),
            read: (address) => {
              const output = raw.doubles(address, 2),
                present = output[0];
              return {
                value: present ? output[1] : null,
                work: [
                  ['recordTimeAdjacentCandidates', present],
                  ['recordTimeAdjacentOutputBytes', 16],
                ],
              };
            },
          }),
        latestTime: (
          sources: readonly RecordTimeLatestSource[]
        ): number | null =>
          run(sources, {
            kind: 'latest',
            name: 'gm_time_query_latest',
            validate: () => {},
            execute: (workspace, count) =>
              raw.api.gm_time_query_latest(workspace, count),
            read: (address) => {
              const output = raw.doubles(address, 2),
                present = output[0];
              return {
                value: present ? output[1] : null,
                work: [
                  ['recordTimeLatestCandidates', present],
                  ['recordTimeLatestOutputBytes', 16],
                ],
              };
            },
          }),
        range: (
          sources: readonly RecordTimeSource[],
          mode: 'union' | 'intersection'
        ): RecordTimeRange | null =>
          run(sources, {
            kind: 'coverage',
            name: 'gm_time_coverage_extent',
            validate: () => {
              if (mode !== 'union' && mode !== 'intersection')
                throw new RangeError('Invalid time range mode.');
            },
            execute: (workspace, count) =>
              raw.api.gm_time_coverage_extent(
                workspace,
                count,
                mode === 'union' ? 0 : 1
              ),
            read: (address) => ({
              value: decodedRange(Array.from(raw.doubles(address, 3)), 0),
              work: [['timeCoverageExtentOutputBytes', 24]],
            }),
          }),
        resolveRange: (
          sources: readonly RecordTimeSource[],
          fixed: RecordTimeRange | null,
          now: number,
          selected: number | null
        ): ResolvedRecordTimeRange => {
          let captured: RecordTimeRange | null = null;
          return run(sources, {
            kind: 'coverage',
            name: 'gm_time_coverage_resolve',
            validate: () => {
              if (fixed !== null) captured = captureRange(fixed);
              if (
                !finiteTime(now) ||
                (selected !== null && !finiteTime(selected))
              )
                throw new RangeError('Invalid time range selection.');
            },
            execute: (workspace, count) =>
              raw.api.gm_time_coverage_resolve(
                workspace,
                count,
                Number(captured !== null),
                captured?.startUtcTimeMs ?? 0,
                captured?.endUtcTimeMs ?? 0,
                now,
                Number(selected !== null),
                selected ?? 0
              ),
            read: (address) => {
              // Detach all numeric fields before freezing objects or notifying work hooks.
              const output = Array.from(raw.doubles(address, 7));
              const available = decodedRange(output, 0),
                outOfRange = output[6] !== 0;
              return {
                value: Object.freeze({
                  available,
                  display: outOfRange ? decodedRange(output, 3) : available,
                  outOfRange,
                }),
                work: [['timeCoverageResolvedOutputBytes', 56]],
              };
            },
          });
        },
        coverageBins: (
          sources: readonly RecordTimeSource[],
          range: RecordTimeRange,
          width: number
        ): readonly RecordTimeCoverageRun[] => {
          let captured: RecordTimeRange | undefined;
          return run(sources, {
            kind: 'coverage',
            name: 'gm_time_coverage_bins',
            validate: () => {
              captured = captureRange(range);
              if (!Number.isInteger(width) || width < 1 || width > 4096)
                throw new RangeError('Invalid coverage grid.');
            },
            execute: (workspace, count) =>
              raw.api.gm_time_coverage_bins(
                workspace,
                count,
                captured!.startUtcTimeMs,
                captured!.endUtcTimeMs,
                width
              ),
            read: (address) => {
              const count = raw.doubles(address, 1)[0];
              if (
                !Number.isInteger(count) ||
                count < 0 ||
                count > Math.ceil(width / 2)
              )
                throw new Error('Invalid native coverage output.');
              const output = Array.from(raw.doubles(address, 1 + count * 4));
              const runs: RecordTimeCoverageRun[] = [];
              for (let i = 0; i < count; i++)
                runs.push(
                  Object.freeze({
                    start: output[1 + i * 4],
                    end: output[2 + i * 4],
                    leftPercent: output[3 + i * 4],
                    widthPercent: output[4 + i * 4],
                  })
                );
              return {
                value: Object.freeze(runs),
                work: [
                  ['timeCoverageRuns', count],
                  ['timeCoverageRunsOutputBytes', output.length * 8],
                ],
              };
            },
          });
        },
        ...releaseMethods(dispose),
      });
      owned.add(query);
      checkQuery();
      return query;
    } catch (error) {
      completeDisposal([
        () => {
          throw error;
        },
        dispose,
      ]);
      throw error;
    }
  };
  return Object.freeze({
    createRecordTimeSchedule: createSchedule,
    createRecordTimeQuery: createQuery,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      completeDisposal([...owned].map((owner) => owner.release));
    },
  });
};
