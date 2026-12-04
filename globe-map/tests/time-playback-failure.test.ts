// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createTimelineCalculationOwner } from '../src/time-playback.ts';
import {
  createHeightGridFactory,
  createTimelineCalculation,
} from '../src/height-grid-factory.ts';

// Wrap real exported allocators at instantiation, before the legitimate core is
// registered. This counts wrapper scratch, including fallback frees that bypass
// the meter; C-internal allocations and allocator overhead are outside this ledger.
const traceWasm = () => {
  const instantiate = WebAssembly.instantiate;
  const live = new Map<number, number>();
  const calls: string[] = [];
  const freed: number[] = [];
  let refuseAllocation = false;
  const wrap = (instance: WebAssembly.Instance): WebAssembly.Instance => {
    const exports = { ...instance.exports };
    for (const name of [
      'malloc',
      'free',
      'gm_time_playback_start',
      'gm_time_playback_advance',
      ...Object.keys(exports).filter((name) => name.endsWith('_observe')),
    ]) {
      const original = exports[name] as (...args: number[]) => number;
      exports[name] = (...args: number[]) => {
        calls.push(name);
        if (name === 'malloc' && refuseAllocation) return 0;
        if (name === 'free') {
          expect(
            live.has(args[0]),
            'no duplicate or unowned physical free'
          ).toBe(true);
          const result = original(...args);
          live.delete(args[0]);
          freed.push(args[0]);
          return result;
        }
        const result = original(...args);
        if (name === 'malloc' && result) live.set(result, args[0]);
        return result;
      };
    }
    return { exports } as WebAssembly.Instance;
  };
  vi.spyOn(WebAssembly, 'instantiate').mockImplementation((async (
    input: BufferSource | WebAssembly.Module,
    imports?: WebAssembly.Imports
  ) => {
    if (input instanceof WebAssembly.Module)
      return wrap(await instantiate(input, imports));
    const result = await instantiate(input, imports);
    return { module: result.module, instance: wrap(result.instance) };
  }) as typeof WebAssembly.instantiate);
  return {
    live,
    calls,
    freed,
    bytes: () => [...live.values()].reduce((total, value) => total + value, 0),
    refuse: (value: boolean) => {
      refuseAllocation = value;
    },
  };
};

type Owner = ReturnType<typeof createTimelineCalculationOwner>;
const disposers: (() => void)[] = [];
const traces: ReturnType<typeof traceWasm>[] = [];
const fixture = async (variant: 'scalar' | 'simd') => {
  const trace = traceWasm();
  traces.push(trace);
  const core = await createCore(variant);
  const meter = createMeter(() => 0);
  const create = (
    active: (() => void) | undefined,
    disposed: (() => void) | undefined
  ): Owner => {
    const owner = createTimelineCalculationOwner(
      core,
      meter,
      active ?? (() => {}),
      disposed ?? (() => {})
    );
    disposers.push(owner.calculation.release);
    return owner;
  };
  return { core, meter, trace, create };
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dispose of disposers.splice(0).reverse()) dispose();
  for (const trace of traces.splice(0)) expect(trace.bytes()).toBe(0);
});

describe.each(['scalar', 'simd'] as const)(
  '%s playback failures',
  (variant) => {
    it('releases scratch once and retains detached immutable results', async () => {
      const { create, trace } = await fixture(variant);
      let released = 0;
      const owner = create(
        () => {},
        () => {
          released++;
        }
      );
      const saved = owner.calculation.start(-10, 10, null);
      expect(saved).toEqual({ utcTimeMs: -10, playing: true });
      expect(Object.isFrozen(saved)).toBe(true);
      expect(owner.resources().currentBytes).toBe(16);
      expect(trace.bytes()).toBe(16);
      owner.calculation.release();
      owner.calculation.release();
      expect(owner.resources().currentBytes).toBe(0);
      expect(owner.resources().peakBytes).toBe(16);
      expect(trace.freed).toHaveLength(1);
      expect(released).toBe(1);
      for (const operation of [
        owner.active,
        () => owner.calculation.start(0, 10, null),
        () => owner.calculation.advance(0, 0, 1, 1, 10),
      ])
        expect(operation).toThrow(/disposed|closed/i);
      expect(saved).toEqual({ utcTimeMs: -10, playing: true });
    });

    it('counts scratch until physical free completes', async () => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      const observed: number[][] = [];
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'free')
          observed.push([owner.resources().currentBytes, trace.bytes()]);
        const result = operation();
        if (name === 'free')
          observed.push([owner.resources().currentBytes, trace.bytes()]);
        return result;
      });
      owner.calculation.release();
      owner.calculation.release();
      expect(observed).toEqual([
        [16, 16],
        [0, 0],
      ]);
      expect(trace.freed).toHaveLength(1);
    });

    it.each(['before', 'after'] as const)(
      'finishes one physical free after a %s-hook failure',
      async (phase) => {
        const { create, meter, trace } = await fixture(variant);
        const owner = create(undefined, undefined);
        const failure = new Error('free hook');
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name !== 'free') return operation();
          expect(owner.resources().currentBytes).toBe(16);
          if (phase === 'before') throw failure;
          const result = operation();
          expect(result).toBeUndefined();
          expect(owner.resources().currentBytes).toBe(0);
          throw failure;
        });
        expect(() => owner.calculation.release()).toThrow(failure);
        expect(owner.resources().currentBytes).toBe(0);
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(1);
        owner.calculation.release();
        expect(trace.freed).toHaveLength(1);
      }
    );

    it('finishes free when owner unregistration throws and preserves that first error', async () => {
      const { create, meter, trace } = await fixture(variant);
      const first = new Error('unregister');
      const owner = create(
        () => {},
        () => {
          throw first;
        }
      );
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'free') throw new Error('secondary free');
        return operation();
      });
      expect(() => owner.calculation.release()).toThrow(first);
      expect(trace.freed).toHaveLength(1);
      expect(owner.resources().currentBytes).toBe(0);
      owner.calculation.release();
    });

    it.each(['before', 'after', 'refused'] as const)(
      'rolls back %s allocation failure and permits a fresh construction',
      async (phase) => {
        const { create, meter, trace } = await fixture(variant);
        const failure = new Error('allocation hook');
        let releases = 0;
        const spy = vi
          .spyOn(meter, 'call')
          .mockImplementation((name, operation) => {
            if (name !== 'malloc') return operation();
            if (phase === 'before') throw failure;
            const result = operation();
            if (phase === 'after') throw failure;
            return result;
          });
        trace.refuse(phase === 'refused');
        expect(() =>
          create(
            () => {},
            () => {
              releases++;
            }
          )
        ).toThrow(phase === 'refused' ? /allocation/ : failure);
        expect(releases).toBe(0);
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(phase === 'after' ? 1 : 0);
        spy.mockRestore();
        trace.refuse(false);
        const retry = create(undefined, undefined);
        expect(retry.calculation.start(0, 10, 3).utcTimeMs).toBe(3);
        retry.calculation.release();
        expect(trace.bytes()).toBe(0);
      }
    );

    it.each(['before', 'after'] as const)(
      'rejects parent closure %s allocation without publishing a lease',
      async (phase) => {
        const { create, meter, trace } = await fixture(variant);
        let closed = false,
          releases = 0;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'malloc' && phase === 'before') closed = true;
          const result = operation();
          if (name === 'malloc' && phase === 'after') closed = true;
          return result;
        });
        expect(() =>
          create(
            () => {
              if (closed) throw new Error('parent closed');
            },
            () => {
              releases++;
            }
          )
        ).toThrow(/parent closed/);
        expect(releases).toBe(0);
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(phase === 'after' ? 1 : 0);
      }
    );

    for (const method of ['start', 'advance'] as const) {
      const abi = `gm_time_playback_${method}`;
      const invoke = (owner: Owner) =>
        method === 'start'
          ? owner.calculation.start(0, 10, 3)
          : owner.calculation.advance(0, 0, 3, 1, 10);
      it.each(['before', 'after'] as const)(
        `${method} remains usable after a %s ABI hook throws`,
        async (phase) => {
          const { create, meter, trace } = await fixture(variant);
          const owner = create(undefined, undefined);
          const saved = owner.calculation.start(-10, 10, -3);
          const failure = new Error('ABI failure');
          const spy = vi
            .spyOn(meter, 'call')
            .mockImplementation((name, operation) => {
              if (name === abi && phase === 'before') throw failure;
              const result = operation();
              if (name === abi && phase === 'after') throw failure;
              return result;
            });
          expect(() => invoke(owner)).toThrow(failure);
          expect(trace.bytes()).toBe(16);
          expect(saved).toEqual({ utcTimeMs: -3, playing: true });
          spy.mockRestore();
          expect(invoke(owner)).toEqual({ utcTimeMs: 3, playing: true });
        }
      );

      it.each(['before', 'after'] as const)(
        `${method} defers disposal from the %s ABI hook and refuses its closed result`,
        async (phase) => {
          const { create, meter, trace } = await fixture(variant);
          const owner = create(undefined, undefined);
          let closed = false;
          const close = () => {
            owner.calculation.release();
            owner.calculation.release();
            closed = true;
            expect(owner.resources().currentBytes).toBe(16);
            expect(trace.bytes()).toBe(16);
            expect(trace.freed).toHaveLength(0);
          };
          vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
            if (name === abi && phase === 'before') close();
            const result = operation();
            if (name === abi && phase === 'after') close();
            return result;
          });
          const callsBefore = trace.calls.filter((name) => name === abi).length;
          expect(() => invoke(owner)).toThrow(/disposed/);
          expect(closed).toBe(true);
          expect(
            trace.calls.filter((name) => name === abi).length - callsBefore
          ).toBe(phase === 'after' ? 1 : 0);
          expect(trace.freed).toHaveLength(1);
          expect(owner.resources().currentBytes).toBe(0);
        }
      );
    }

    it.each(['before', 'after', 'work'] as const)(
      'rejects same-owner reentry during %s but permits a distinct owner',
      async (phase) => {
        const { create, meter } = await fixture(variant);
        const owner = create(undefined, undefined),
          other = create(undefined, undefined);
        let entries = 0;
        const nested = () => {
          entries++;
          expect(() => owner.calculation.start(0, 10, null)).toThrow(
            /Reentrant/
          );
          expect(() => owner.calculation.advance(0, 0, 1, 1, 10)).toThrow(
            /Reentrant/
          );
          expect(other.calculation.advance(0, 0, 7, 1, 10).utcTimeMs).toBe(7);
        };
        let inHook = false;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name !== 'gm_time_playback_start' || inHook) return operation();
          inHook = true;
          try {
            if (phase === 'before') nested();
            const result = operation();
            if (phase === 'after') nested();
            return result;
          } finally {
            inHook = false;
          }
        });
        vi.spyOn(meter, 'work').mockImplementation(() => {
          if (phase !== 'work' || inHook) return;
          inHook = true;
          try {
            nested();
          } finally {
            inHook = false;
          }
        });
        expect(owner.calculation.start(0, 10, 3).utcTimeMs).toBe(3);
        expect(entries).toBe(1);
      }
    );

    it.each(['throw', 'dispose'] as const)(
      'handles work callback %s after detached output',
      async (mode) => {
        const { create, meter, trace } = await fixture(variant);
        const owner = create(undefined, undefined);
        const failure = new Error('work failed');
        const spy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, bytes) => {
            expect(name).toBe('timelinePlayback.outputBytes');
            expect(bytes).toBe(16);
            if (mode === 'throw') throw failure;
            owner.calculation.release();
            expect(trace.bytes()).toBe(16);
          });
        expect(() => owner.calculation.advance(0, 0, 3, 1, 10)).toThrow(
          mode === 'throw' ? failure : /disposed/
        );
        spy.mockRestore();
        if (mode === 'throw')
          expect(owner.calculation.start(0, 10, 3).utcTimeMs).toBe(3);
        else expect(trace.freed).toHaveLength(1);
      }
    );

    it.each(['before', 'after', 'work'] as const)(
      'refreshes views and preserves output when memory grows during %s',
      async (phase) => {
        const { create, meter, core } = await fixture(variant);
        const owner = create(undefined, undefined);
        const saved = owner.calculation.start(-10, 10, -3);
        const capacity = core.memory.buffer.byteLength;
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'gm_time_playback_advance' && phase === 'before')
            core.memory.grow(1);
          const result = operation();
          if (name === 'gm_time_playback_advance' && phase === 'after')
            core.memory.grow(1);
          return result;
        });
        vi.spyOn(meter, 'work').mockImplementation(() => {
          if (phase === 'work') core.memory.grow(1);
        });
        expect(owner.calculation.advance(0, 0, 3, 1, 10)).toEqual({
          utcTimeMs: 3,
          playing: true,
        });
        expect(saved).toEqual({ utcTimeMs: -3, playing: true });
        expect(owner.resources().wasmCapacityBytes).toBe(capacity + 65536);
        expect(owner.resources().currentBytes).toBe(16);
      }
    );

    it.each([new Error('primary ABI'), undefined])(
      'preserves the original thrown value through disposal and fallback-free failures: %s',
      async (primary) => {
        const { create, meter, trace } = await fixture(variant);
        const owner = create(undefined, undefined);
        vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
          if (name === 'gm_time_playback_advance') {
            owner.calculation.release();
            throw primary;
          }
          if (name === 'free') throw new Error('secondary cleanup');
          return operation();
        });
        let caught = false;
        try {
          owner.calculation.advance(0, 0, 3, 1, 10);
        } catch (error) {
          caught = true;
          expect(error).toBe(primary);
        }
        expect(caught).toBe(true);
        expect(trace.freed).toHaveLength(1);
        expect(owner.resources().currentBytes).toBe(0);
      }
    );

    it('keeps every shared native observation switch unchanged', async () => {
      const { create, trace, core } = await fixture(variant);
      const before = trace.calls.filter((name) => name.endsWith('_observe'));
      const capacity = core.memory.buffer.byteLength;
      const owner = create(undefined, undefined);
      owner.calculation.start(0, 10, 3);
      owner.calculation.release();
      expect(trace.calls.filter((name) => name.endsWith('_observe'))).toEqual(
        before
      );
      expect(core.memory.buffer.byteLength).toBe(capacity);
      expect(trace.bytes()).toBe(0);
    });

    it.each(['before', 'after'] as const)(
      'recovers public registration failure %s insertion without closing the factory',
      async (phase) => {
        const trace = traceWasm();
        traces.push(trace);
        const root = await createHeightGridFactory({ wasm: variant });
        disposers.push(root.release);
        const original = Map.prototype.set;
        const failure = new Error('registration failed');
        const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
          this: Map<unknown, unknown>,
          key: unknown,
          value: unknown
        ) {
          const calculation =
            typeof key === 'object' &&
            key !== null &&
            'advance' in key &&
            'start' in key;
          if (calculation && phase === 'before') throw failure;
          const result = original.call(this, key, value);
          if (calculation && phase === 'after') throw failure;
          return result;
        });
        expect(() => createTimelineCalculation(root)).toThrow(failure);
        spy.mockRestore();
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(1);
        const retry = createTimelineCalculation(root);
        expect(retry.start(0, 10, 3).utcTimeMs).toBe(3);
        root.release();
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(2);
      }
    );

    it.each(['before', 'after'] as const)(
      'reclaims public registration when its root closes %s insertion',
      async (phase) => {
        const trace = traceWasm();
        traces.push(trace);
        const root = await createHeightGridFactory({ wasm: variant });
        disposers.push(root.release);
        const original = Map.prototype.set;
        const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
          this: Map<unknown, unknown>,
          key: unknown,
          value: unknown
        ) {
          const calculation =
            typeof key === 'object' &&
            key !== null &&
            'advance' in key &&
            'start' in key;
          if (calculation && phase === 'before') root.release();
          const result = original.call(this, key, value);
          if (calculation && phase === 'after') root.release();
          return result;
        });
        expect(() => createTimelineCalculation(root)).toThrow(
          /disposed|closed/
        );
        spy.mockRestore();
        expect(trace.bytes()).toBe(0);
        expect(trace.freed).toHaveLength(1);
        root.release();
        expect(trace.freed).toHaveLength(1);
      }
    );
  }
);
