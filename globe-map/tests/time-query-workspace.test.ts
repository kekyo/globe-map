// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  createPointHistoryFactory,
  pointHistoryHandle,
} from '../src/point-history.ts';
import { createPointLiveHistoryFactory } from '../src/point-live-history.ts';
import {
  legacyScheduleAdjacent,
  type LegacyRecordSchedule,
} from './time-schedule-legacy-fixture.ts';

it.each(['scalar', 'simd'] as const)(
  '%s selects a strict neighbor through the actual 16-byte workspace ABI',
  async (variant) => {
    const core = await createCore(variant);
    let query = 0,
      schedule = 0,
      output = 0;
    try {
      query = core.api.gm_time_query_create();
      expect(query).not.toBe(0);
      output = core.allocate(4);
      expect(core.api.gm_time_schedule_create_regular(0, 20, 10, output)).toBe(
        0
      );
      schedule = core.integers(output, 1)[0];
      const input = core.api.gm_time_query_reserve(query, 1);
      expect(input).not.toBe(0);
      const view = new DataView(core.memory.buffer, input, 16);
      view.setUint32(0, 0, true);
      view.setUint32(4, schedule, true);
      view.setFloat64(8, 0, true);
      const result = core.api.gm_time_query_adjacent(query, 1, 0, 1);
      expect(result).not.toBe(0);
      expect(Array.from(core.doubles(result, 2))).toEqual([1, 10]);
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 16))).toEqual(
        Array(16).fill(0)
      );
    } finally {
      if (query) core.api.gm_time_query_destroy(query);
      if (schedule) core.api.gm_time_schedule_destroy(schedule);
      if (output) core.api.free(output);
    }
  }
);

// These drivers deliberately exercise the internal raw ABI. Public registry and
// map lifetime guards belong to the following increment, not this workspace.
describe.each(['scalar', 'simd'] as const)(
  '%s native time workspace',
  (variant) => {
    let core: Awaited<ReturnType<typeof createCore>>;
    let meter: ReturnType<typeof createMeter>;
    let context: ReturnType<typeof createPointHeightContext>;
    let finite: ReturnType<typeof createPointHistoryFactory>;
    let live: ReturnType<typeof createPointLiveHistoryFactory>;
    const schedules = new Set<number>(),
      queries = new Set<number>();
    interface Source {
      readonly kind: 0 | 1 | 2;
      readonly pointer: number;
      readonly generation: number;
      readonly expected: LegacyRecordSchedule;
    }
    beforeEach(async () => {
      meter = createMeter(() => 0);
      core = await createCore(variant, meter);
      context = createPointHeightContext(core, 'sphere');
      finite = createPointHistoryFactory(core, context);
      live = createPointLiveHistoryFactory(core, context);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      for (const pointer of queries) core.api.gm_time_query_destroy(pointer);
      queries.clear();
      for (const pointer of schedules)
        core.api.gm_time_schedule_destroy(pointer);
      schedules.clear();
      live.dispose();
      finite.dispose();
      context.dispose();
      expect(core.getTimeScheduleMemory()).toMatchObject({
        owners: 0,
        listValues: 0,
        currentBytes: 0,
      });
      expect(core.getTimeQueryMemory()).toMatchObject({
        owners: 0,
        sourceCapacity: 0,
        descriptorBytes: 0,
        outputBytes: 0,
        currentBytes: 0,
        totalCurrentBytes: 0,
      });
      expect(Object.values(core.getHistoryMemory())).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_history_memory(), 6))
      ).toEqual(Array(6).fill(0));
      expect(
        Array.from(core.doubles(core.api.gm_live_store_memory(), 10))
      ).toEqual(Array(10).fill(0));
    });
    const query = (): number => {
      const pointer = core.api.gm_time_query_create();
      expect(pointer).not.toBe(0);
      queries.add(pointer);
      return pointer;
    };
    const schedule = (expected: LegacyRecordSchedule): Source => {
      const output = core.allocate(4);
      let input = 0;
      try {
        let status: number;
        if (expected.regular) {
          const { startUtcTimeMs, endUtcTimeMs, stepMs } = expected.regular;
          status = core.api.gm_time_schedule_create_regular(
            startUtcTimeMs,
            endUtcTimeMs,
            stepMs,
            output
          );
        } else {
          input = core.allocate(expected.records.length * 8);
          core.doubles(input, expected.records.length).set(expected.records);
          status = core.api.gm_time_schedule_create_list(
            input,
            expected.records.length,
            output
          );
        }
        expect(status).toBe(0);
        const pointer = core.integers(output, 1)[0];
        expect(pointer).not.toBe(0);
        schedules.add(pointer);
        return { kind: 0, pointer, generation: 0, expected };
      } finally {
        if (input) core.api.free(input);
        core.api.free(output);
      }
    };
    const history = (values: number[]): Source => {
      const owner = finite.createPointHistory(
        values.map((utcTimeMs, id) => ({
          kind: 'delete' as const,
          id,
          utcTimeMs,
        }))
      );
      return {
        kind: 1,
        pointer: pointHistoryHandle(core, context, owner),
        generation: 0,
        expected: { records: values, regular: null },
      };
    };
    const liveHistory = (values: number[], clock: 'arrival' | 'event') => {
      const native = core.api.gm_live_history_create;
      let pointer = 0;
      const spy = vi
        .spyOn(core.api, 'gm_live_history_create')
        .mockImplementation((...args) => {
          pointer = native(...args);
          return pointer;
        });
      const owner = live.createPointLiveHistory(
        {
          clock,
          retentionMs: Number.MAX_SAFE_INTEGER,
          futureToleranceMs: Number.MAX_SAFE_INTEGER,
        },
        live.createPointLiveHistoryBudget(64000000)
      );
      spy.mockRestore();
      values.forEach((value, index) =>
        owner.accept({
          receivedUtcTimeMs: clock === 'arrival' ? value : index + 1,
          eventUtcTimeMs: value,
          points: [
            {
              id: 'point',
              lng: 0,
              lat: 0,
              z: 0,
              observedUtcTimeMs: null,
              attributes: {},
            },
          ],
        })
      );
      const source: Source = {
        kind: 2,
        pointer,
        generation: 1,
        expected: { records: Array.from(new Set(values)), regular: null },
      };
      return { owner, source };
    };
    const write = (pointer: number, sources: Source[]): number => {
      const input = core.api.gm_time_query_reserve(pointer, sources.length);
      if (sources.length) expect(input).not.toBe(0);
      // The layout is independently specified by the C/Wasm32 ABI, not sizeof(host).
      const view = new DataView(core.memory.buffer, input, sources.length * 16);
      sources.forEach((source, index) => {
        view.setInt32(index * 16, source.kind, true);
        view.setUint32(index * 16 + 4, source.pointer, true);
        view.setFloat64(index * 16 + 8, source.generation, true);
      });
      return input;
    };
    const select = (
      pointer: number,
      sources: Source[],
      time: number,
      direction: 'previous' | 'next'
    ): number | null => {
      const input = write(pointer, sources);
      const output = core.api.gm_time_query_adjacent(
        pointer,
        sources.length,
        time,
        direction === 'previous' ? -1 : 1
      );
      expect(output).not.toBe(0);
      const result = core.doubles(output, 2);
      const value = result[0] ? result[1] : null;
      expect(
        Array.from(
          new Uint8Array(core.memory.buffer, input, sources.length * 16)
        )
      ).toEqual(Array(sources.length * 16).fill(0));
      return value;
    };

    it('matches the frozen mixed oracle with real provider, finite, arrival and event owners', () => {
      const pointer = query();
      const sources = [
        schedule({ records: [-40, 0, 60], regular: null }),
        schedule({
          records: [],
          regular: { startUtcTimeMs: -100, endUtcTimeMs: 100, stepMs: 13 },
        }),
        history([-30, -0, 40]),
        liveHistory([-20, 0, 30], 'arrival').source,
        liveHistory([-10, 10, 50], 'event').source,
      ];
      for (const name of [
        'gm_history_times_pointer',
        'gm_history_times_count',
        'gm_live_history_times',
      ] as const)
        vi.spyOn(core.api, name).mockImplementation(() => {
          throw new Error(
            'Explicit time enumeration is not a workspace input.'
          );
        });
      let comparisons = 0;
      for (const ordered of [sources, [...sources].reverse()])
        for (const time of [
          -8.64e15, -100, -40.5, -1, -0, 0.5, 9.5, 10, 30.5, 99, 8.64e15,
        ])
          for (const direction of ['previous', 'next'] as const) {
            expect(select(pointer, ordered, time, direction)).toBe(
              legacyScheduleAdjacent(
                ordered.map((source) => source.expected),
                time,
                direction
              )
            );
            comparisons++;
          }
      expect(select(pointer, [], 0, 'next')).toBeNull();
      console.info(
        JSON.stringify({
          variant,
          scenario: 'workspace-mixed',
          comparisons,
          sourceKinds: 5,
        })
      );
    });

    it('preserves zero tie order, regular rounding and multiple generations of one live owner', () => {
      const pointer = query();
      const negative = schedule({ records: [-0], regular: null }),
        positive = schedule({ records: [0], regular: null });
      expect(select(pointer, [negative, positive], -1, 'next')).toBe(-0);
      expect(select(pointer, [positive, negative], -1, 'next')).toBe(0);
      const regular = schedule({
        records: [],
        regular: { startUtcTimeMs: -8.64e15, endUtcTimeMs: 100, stepMs: 1 },
      });
      expect(select(pointer, [regular], 0.5, 'previous')).toBe(-1);
      expect(select(pointer, [regular], 0.5, 'next')).toBe(1);
      const negativeRange = schedule({
        records: [],
        regular: {
          startUtcTimeMs: -0,
          endUtcTimeMs: -0,
          stepMs: Number.MAX_SAFE_INTEGER,
        },
      });
      expect(select(pointer, [negativeRange], -1, 'next')).toBe(0);
      const current = liveHistory([10], 'arrival');
      current.owner.resume();
      current.owner.accept({
        receivedUtcTimeMs: 20,
        eventUtcTimeMs: 20,
        points: [],
      });
      const second = {
        ...current.source,
        generation: 2,
        expected: { records: [20], regular: null },
      };
      expect(select(pointer, [current.source, second], 0, 'next')).toBe(10);
      expect(select(pointer, [second, current.source], 15, 'next')).toBe(20);
      expect(select(pointer, [current.source], 15, 'next')).toBeNull();
      expect(select(pointer, [second], 15, 'previous')).toBeNull();
    });

    it('clears successful and rejected inputs while preserving the previous fixed result', () => {
      const pointer = query(),
        source = schedule({ records: [-0, 10], regular: null });
      let input = write(pointer, [source]);
      const output = core.api.gm_time_query_adjacent(pointer, 1, 1, -1);
      expect(Array.from(core.doubles(output, 2))).toEqual([1, -0]);
      const previous = Array.from(
        new Uint8Array(core.memory.buffer, output, 16)
      );
      for (const invalid of [
        { time: NaN, direction: 1, source },
        { time: Infinity, direction: 1, source },
        { time: 8.64e15 + 1, direction: 1, source },
        { time: 1, direction: 0, source },
        { time: 1, direction: 1, source: { ...source, pointer: 0 } },
        { time: 1, direction: 1, source: { ...source, kind: 99 as 0 } },
      ]) {
        input = write(pointer, [invalid.source]);
        expect(
          core.api.gm_time_query_adjacent(
            pointer,
            1,
            invalid.time,
            invalid.direction
          )
        ).toBe(0);
        expect(
          Array.from(new Uint8Array(core.memory.buffer, input, 16))
        ).toEqual(Array(16).fill(0));
        expect(
          Array.from(new Uint8Array(core.memory.buffer, output, 16))
        ).toEqual(previous);
      }
      input = write(pointer, [source, source, source]);
      const work = core.getTimeQueryWork();
      expect(core.api.gm_time_query_adjacent(pointer, 0xffffffff, 0, 1)).toBe(
        0
      );
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 48))).toEqual(
        Array(48).fill(0)
      );
      expect(core.getTimeQueryWork()).toEqual(work);
      input = write(pointer, [source, source, source]);
      core.api.gm_time_query_clear(pointer, 1);
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 16))).toEqual(
        Array(16).fill(0)
      );
      expect(core.integers(input + 20, 1)[0]).toBe(source.pointer);
      core.api.gm_time_query_clear(pointer, 0xffffffff);
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 48))).toEqual(
        Array(48).fill(0)
      );
      expect(
        Array.from(new Uint8Array(core.memory.buffer, output, 16))
      ).toEqual(previous);
      expect(select(pointer, [source], 1, 'next')).toBe(10);
    });

    it('retains a reusable workspace after overflow rejection and treats zero reserve as a peek', () => {
      const pointer = query();
      expect(core.api.gm_time_query_reserve(0, 1)).toBe(0);
      expect(core.api.gm_time_query_reserve(pointer, 0)).toBe(0);
      expect(core.api.gm_time_query_adjacent(0, 0, 0, 1)).toBe(0);
      core.api.gm_time_query_clear(0, 0xffffffff);
      core.api.gm_time_query_destroy(0);
      const source = schedule({ records: [10, 20], regular: null });
      const input = write(pointer, [source]);
      const bytes = Array.from(new Uint8Array(core.memory.buffer, input, 16));
      const memory = core.getTimeQueryMemory();
      expect(core.api.gm_time_query_reserve(pointer, 0xffffffff)).toBe(0);
      expect(core.api.gm_time_query_reserve(pointer, 0)).toBe(input);
      expect(core.api.gm_time_query_reserve(pointer, 1)).toBe(input);
      expect(core.getTimeQueryMemory()).toEqual(memory);
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 16))).toEqual(
        bytes
      );
      const output = core.api.gm_time_query_adjacent(pointer, 1, 10, 1);
      expect(Array.from(core.doubles(output, 2))).toEqual([1, 20]);
    });

    it('uses fresh views across memory growth and keeps independent results and input owners', () => {
      const first = query(),
        second = query(),
        source = schedule({ records: [-0, 10], regular: null });
      const input = write(first, [source]),
        old = core.memory.buffer;
      const memoryBefore = core.getTimeQueryMemory();
      core.memory.grow(1);
      expect(core.getTimeQueryMemory()).toEqual(memoryBefore);
      const output = core.api.gm_time_query_adjacent(first, 1, 1, -1);
      core.memory.grow(1);
      expect(core.getTimeQueryMemory()).toEqual(memoryBefore);
      expect(core.memory.buffer).not.toBe(old);
      const detached = Array.from(core.doubles(output, 2));
      expect(detached).toEqual([1, -0]);
      expect(Array.from(new Uint8Array(core.memory.buffer, input, 16))).toEqual(
        Array(16).fill(0)
      );
      expect(select(second, [source], 1, 'next')).toBe(10);
      expect(Array.from(core.doubles(output, 2))).toEqual(detached);
      core.api.gm_time_query_destroy(first);
      queries.delete(first);
      expect(select(second, [source], 1, 'previous')).toBe(-0);
      core.api.gm_time_schedule_destroy(source.pointer);
      schedules.delete(source.pointer);
      expect(select(second, [], 0, 'next')).toBeNull();
      expect(detached).toEqual([1, -0]);
    });

    it('measures separate provider/query capacities and combined overlapping peaks', () => {
      core.setTimeQueryObservation(false);
      const pointer = query();
      const before = core.getTimeQueryMemory();
      expect(before).toMatchObject({
        owners: 1,
        sourceCapacity: 0,
        descriptorBytes: 0,
        outputBytes: 16,
      });
      const input = core.api.gm_time_query_reserve(pointer, 4);
      expect(input).not.toBe(0);
      const allocated = core.getTimeQueryMemory();
      expect(allocated.sourceCapacity).toBe(4);
      expect(allocated.descriptorBytes).toBe(64);
      expect(allocated.currentBytes).toBe(before.currentBytes + 64);
      expect(allocated.totalCurrentBytes).toBe(allocated.currentBytes);
      const frozenPeak = allocated.peakBytes;
      core.setTimeQueryObservation(true);
      expect(core.getTimeQueryMemory().peakBytes).toBe(allocated.currentBytes);
      const source = schedule({
        records: Array.from({ length: 1000 }, (_, i) => i),
        regular: null,
      });
      const provider = core.getTimeScheduleMemory(),
        simultaneous = core.getTimeQueryMemory();
      expect(simultaneous.totalCurrentBytes).toBe(
        simultaneous.currentBytes + provider.currentBytes
      );
      expect(simultaneous.totalPeakBytes).toBe(simultaneous.totalCurrentBytes);
      core.api.gm_time_schedule_destroy(source.pointer);
      schedules.delete(source.pointer);
      core.api.gm_time_query_reserve(pointer, 1000);
      const expanded = core.getTimeQueryMemory();
      expect(expanded.currentBytes).toBe(before.currentBytes + 16000);
      expect(expanded.peakBytes).toBe(expanded.currentBytes + 64);
      expect(expanded.totalPeakBytes).toBe(expanded.peakBytes);
      expect(expanded.totalPeakBytes).toBeLessThan(
        expanded.peakBytes + provider.peakBytes
      );
      core.setTimeQueryObservation(false);
      core.api.gm_time_query_reserve(pointer, 2000);
      expect(core.getTimeQueryMemory().peakBytes).toBe(expanded.peakBytes);
      core.setTimeQueryObservation(true);
      const reset = core.getTimeQueryMemory();
      expect(reset.peakBytes).toBe(reset.currentBytes);
      expect(reset.totalPeakBytes).toBe(reset.totalCurrentBytes);
      core.setTimeQueryObservation(true);
      expect(core.getTimeQueryMemory()).toEqual(reset);
      expect(frozenPeak).toBeLessThanOrEqual(allocated.currentBytes);
      console.info(
        JSON.stringify({
          variant,
          scenario: 'workspace-capacity',
          allocated,
          provider,
          expanded,
          reset,
        })
      );
    });

    it('shares raw observation through legitimate core facades without resetting it or calling meter hooks', () => {
      core.setTimeQueryObservation(true);
      const pointer = query(),
        source = schedule({ records: [10, 20], regular: null });
      expect(select(pointer, [source], 10, 'next')).toBe(20);
      const work = core.getTimeQueryWork(),
        provider = core.getTimeScheduleMemory(),
        memory = core.getTimeQueryMemory();
      const secondMeter = createMeter(() => 0);
      const facade = createCoreFacade(core, secondMeter);
      const hooks = vi.spyOn(meter, 'call'),
        secondHooks = vi.spyOn(secondMeter, 'call');
      expect(facade.getTimeQueryWork()).toEqual(work);
      expect(facade.getTimeScheduleMemory()).toEqual(provider);
      expect(facade.getTimeQueryMemory()).toEqual(memory);
      facade.setTimeQueryObservation(true);
      expect(core.getTimeQueryMemory()).toEqual(memory);
      expect(hooks).not.toHaveBeenCalled();
      expect(secondHooks).not.toHaveBeenCalled();
      const detached = facade.getTimeQueryMemory();
      core.api.gm_time_query_reserve(pointer, 100);
      expect(facade.getTimeQueryMemory().sourceCapacity).toBe(100);
      expect(detached.sourceCapacity).toBe(1);
    });

    it('keeps on/off answers identical and separates one result from fixed sixteen-byte work', () => {
      const pointer = query(),
        source = schedule({ records: [-10, 0, 10], regular: null });
      core.setTimeQueryObservation(false);
      const before = core.getTimeQueryWork();
      const off = select(pointer, [source], 0, 'previous');
      expect(core.getTimeQueryWork()).toEqual(before);
      core.setTimeQueryObservation(true);
      const on = select(pointer, [source], 0, 'previous');
      expect(on).toBe(off);
      const middle = core.getTimeQueryWork();
      expect(middle.queries - before.queries).toBe(1);
      expect(middle.sourceVisits - before.sourceVisits).toBe(2);
      expect(middle.candidates - before.candidates).toBe(1);
      expect(middle.outputBytes - before.outputBytes).toBe(16);
      expect(select(pointer, [], 0, 'next')).toBeNull();
      const after = core.getTimeQueryWork();
      expect(after.queries - middle.queries).toBe(1);
      expect(after.candidates).toBe(middle.candidates);
      expect(after.outputBytes - middle.outputBytes).toBe(16);
      write(pointer, [source]);
      expect(core.api.gm_time_query_adjacent(pointer, 1, NaN, 1)).toBe(0);
      const rejected = core.getTimeQueryWork();
      expect(rejected.queries - after.queries).toBe(1);
      expect(rejected.outputBytes).toBe(after.outputBytes);
    });
  }
);
