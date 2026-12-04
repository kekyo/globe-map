// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createTimelineMarksCalculationOwner } from '../src/time-marks.ts';
import {
  createHeightGridFactory,
  createTimelineMarksCalculation,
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
      'gm_time_marks_plan',
      'gm_time_marks_label_width',
      'gm_time_marks_layout',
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

type Owner = ReturnType<typeof createTimelineMarksCalculationOwner>;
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
    const owner = createTimelineMarksCalculationOwner(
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

describe.each(['scalar', 'simd'] as const)('%s marks failures', (variant) => {
  const rows = [
    { value: 0, label: 'a' },
    { value: 100, label: 'b' },
  ];

  it('owns both reusable banks, accounts growth overlap, and releases each once', async () => {
    const { create, trace } = await fixture(variant);
    let closed = 0;
    const owner = create(undefined, () => {
      closed++;
    });
    expect(owner.resources().currentBytes).toBe(40);
    owner.calculation.prepare(0, 100, 100, rows, 'now');
    const first = owner.calculation.layout(NaN);
    // 48 candidate + 10 UTF16 -> aligned 64, then 96 output bytes.
    expect(owner.resources().currentBytes).toBe(200);
    owner.calculation.prepare(0, 100, 100, rows, 'now');
    expect(owner.resources().currentBytes).toBe(360);
    const large = [{ value: 50, label: 'x'.repeat(1000) }];
    owner.calculation.prepare(0, 100, 100, large, 'now');
    // New bank: align(24 + 2006)=2032, plus64. Old staging160 overlaps until commit.
    expect(owner.resources()).toMatchObject({
      currentBytes: 2296,
      peakBytes: 2456,
    });
    expect(trace.bytes()).toBe(2296);
    const frees = trace.freed.length;
    const calls = trace.calls.length;
    for (let i = 0; i < 100; i++) owner.calculation.layout(i);
    expect(
      trace.calls
        .slice(calls)
        .filter((name) => name === 'malloc' || name === 'free')
    ).toEqual([]);
    expect(first).toEqual([
      { value: 0, label: 'a', labelWidth: 6.2, align: 'start' },
      { value: 100, label: 'b', labelWidth: 6.2, align: 'end' },
    ]);
    owner.calculation.release();
    owner.calculation.release();
    expect(closed).toBe(1);
    expect(trace.freed.length - frees).toBe(3);
    expect(trace.bytes()).toBe(0);
    expect(owner.resources().currentBytes).toBe(0);
  });

  it.each(['before', 'after', 'refused'] as const)(
    'rolls back %s creation allocation failures',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const failure = new Error('allocation hook');
      let closed = 0;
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
        create(undefined, () => {
          closed++;
        })
      ).toThrow(phase === 'refused' ? /allocation/ : failure);
      expect(trace.bytes()).toBe(0);
      expect(closed).toBe(0);
      spy.mockRestore();
      trace.refuse(false);
      const retry = create(undefined, undefined);
      expect(retry.calculation.plan(0, 100, 105).shiftStep).toBe(1);
    }
  );

  it.each(['before', 'after', 'refused'] as const)(
    'preserves both banks after %s growth allocation failure',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      const saved = owner.calculation.layout(50);
      const before = [...trace.live];
      const failure = new Error('growth hook');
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
        owner.calculation.prepare(
          0,
          100,
          100,
          [{ value: 50, label: 'x'.repeat(1000) }],
          'new'
        )
      ).toThrow(phase === 'refused' ? /allocation/ : failure);
      spy.mockRestore();
      trace.refuse(false);
      expect([...trace.live]).toEqual(before);
      expect(owner.calculation.layout(50)).toEqual(saved);
      owner.calculation.prepare(
        0,
        100,
        100,
        [{ value: 50, label: 'x'.repeat(1000) }],
        'new'
      );
      expect(
        owner.calculation.layout(50).some((mark) => mark.label === 'new')
      ).toBe(true);
    }
  );

  it.each(['before', 'after'] as const)(
    'preserves active input if old staging cleanup fails %s free',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      const saved = owner.calculation.layout(50);
      const original = new Error('old staging free');
      const spy = vi
        .spyOn(meter, 'call')
        .mockImplementation((name, operation) => {
          if (name !== 'free') return operation();
          if (phase === 'before') throw original;
          operation();
          throw original;
        });
      expect(() =>
        owner.calculation.prepare(
          0,
          100,
          100,
          [{ value: 50, label: 'x'.repeat(1000) }],
          'new'
        )
      ).toThrow(original);
      spy.mockRestore();
      expect(owner.calculation.layout(50)).toEqual(saved);
      expect(trace.bytes()).toBe(200);
      expect(owner.resources().currentBytes).toBe(200);
      owner.calculation.prepare(0, 100, 100, rows, 'next');
      expect(
        owner.calculation.layout(50).some((mark) => mark.label === 'next')
      ).toBe(true);
    }
  );

  it.each(['before', 'after'] as const)(
    'releases all banks when disposal hooks fail %s free',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      owner.calculation.prepare(0, 100, 100, rows, 'now');
      const observations: number[][] = [];
      const failure = new Error('free hook');
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name !== 'free') return operation();
        observations.push([owner.resources().currentBytes, trace.bytes()]);
        if (phase === 'before') throw failure;
        operation();
        observations.push([owner.resources().currentBytes, trace.bytes()]);
        throw failure;
      });
      expect(() => owner.calculation.release()).toThrow(failure);
      expect(
        observations.every(([logical, physical]) => logical === physical)
      ).toBe(true);
      expect(trace.bytes()).toBe(0);
      expect(owner.resources().currentBytes).toBe(0);
      expect(trace.freed).toHaveLength(3);
      owner.calculation.release();
      expect(trace.freed).toHaveLength(3);
    }
  );

  it('rejects reentry from getters without partially replacing the active snapshot', async () => {
    const { create } = await fixture(variant);
    const owner = create(undefined, undefined);
    owner.calculation.prepare(0, 100, 100, rows, 'old');
    const saved = owner.calculation.layout(50);
    let reads = 0;
    const input = [
      {
        get value() {
          reads++;
          expect(() => owner.calculation.plan(0, 1, 1)).toThrow(/Reentrant/);
          expect(() => owner.calculation.prepare(0, 1, 1, [], '')).toThrow(
            /Reentrant/
          );
          expect(() => owner.calculation.layout(0)).toThrow(/Reentrant/);
          return 50;
        },
        get label(): string {
          reads++;
          throw new Error('label failure');
        },
      },
    ];
    expect(() => owner.calculation.prepare(0, 100, 100, input, 'new')).toThrow(
      'label failure'
    );
    expect(reads).toBe(2);
    expect(owner.calculation.layout(50)).toEqual(saved);
  });

  it.each(['length', 'candidate', 'value', 'label'] as const)(
    'defers physical closure from the %s getter',
    async (field) => {
      const { create, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      const before = trace.bytes();
      const close = () => {
        owner.calculation.release();
        expect(owner.resources().currentBytes).toBe(before);
        expect(trace.bytes()).toBe(before);
      };
      const candidate = {
        get value() {
          if (field === 'value') close();
          return 50;
        },
        get label() {
          if (field === 'label') close();
          return 'x';
        },
      };
      const input = new Proxy([candidate], {
        get: (target, key, receiver) => {
          if (
            (field === 'length' && key === 'length') ||
            (field === 'candidate' && key === '0')
          )
            close();
          return Reflect.get(target, key, receiver);
        },
      });
      expect(() =>
        owner.calculation.prepare(0, 100, 100, input, 'new')
      ).toThrow(/disposed/);
      expect(trace.bytes()).toBe(0);
    }
  );

  it.each(['before', 'after', 'candidate', 'text', 'output'] as const)(
    'preserves preparation on a %s callback failure and permits retry',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      const saved = owner.calculation.layout(50);
      const failure = new Error('callback failure');
      const call = vi
        .spyOn(meter, 'call')
        .mockImplementation((name, operation) => {
          if (name === 'gm_time_marks_layout' && phase === 'before')
            throw failure;
          const result = operation();
          if (name === 'gm_time_marks_layout' && phase === 'after')
            throw failure;
          return result;
        });
      const work = vi.spyOn(meter, 'work').mockImplementation((name) => {
        if (
          (phase === 'candidate' && name.endsWith('candidateInputBytes')) ||
          (phase === 'text' && name.endsWith('textInputBytes')) ||
          (phase === 'output' && name.endsWith('outputBytes'))
        )
          throw failure;
      });
      expect(() =>
        owner.calculation.prepare(
          0,
          100,
          100,
          [{ value: 25, label: 'x'.repeat(1000) }],
          'new'
        )
      ).toThrow(failure);
      call.mockRestore();
      work.mockRestore();
      expect(owner.calculation.layout(50)).toEqual(saved);
      expect(trace.bytes()).toBe(200);
      owner.calculation.prepare(0, 100, 100, rows, 'next');
      expect(
        owner.calculation.layout(50).some((mark) => mark.label === 'next')
      ).toBe(true);
    }
  );

  it.each(['before', 'after', 'work'] as const)(
    'rejects nested operations and defers closure from %s layout observation',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      const close = () => {
        expect(() => owner.calculation.plan(0, 100, 100)).toThrow(/Reentrant/);
        expect(() => owner.calculation.prepare(0, 100, 100, [], '')).toThrow(
          /Reentrant/
        );
        expect(() => owner.calculation.layout(0)).toThrow(/Reentrant/);
        owner.calculation.release();
        expect(trace.bytes()).toBe(200);
        expect(owner.resources().currentBytes).toBe(200);
      };
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'gm_time_marks_layout' && phase === 'before') close();
        const result = operation();
        if (name === 'gm_time_marks_layout' && phase === 'after') close();
        return result;
      });
      vi.spyOn(meter, 'work').mockImplementation(() => {
        if (phase === 'work') close();
      });
      expect(() => owner.calculation.layout(50)).toThrow(/disposed/);
      expect(trace.bytes()).toBe(0);
    }
  );

  it('reacquires views after growth from every transfer and native callback', async () => {
    const { create, meter, core } = await fixture(variant);
    const owner = create(undefined, undefined);
    vi.spyOn(meter, 'call').mockImplementation((_name, operation) => {
      core.memory.grow(1);
      const result = operation();
      core.memory.grow(1);
      return result;
    });
    vi.spyOn(meter, 'work').mockImplementation(() => {
      core.memory.grow(1);
    });
    owner.calculation.prepare(-0, 100, 100, rows, 'now');
    const result = owner.calculation.layout(50);
    expect(result).toEqual([
      { value: 0, label: 'a', labelWidth: 6.2, align: 'start' },
      { value: 50, label: 'now', labelWidth: 18.6, align: 'center' },
      { value: 100, label: 'b', labelWidth: 6.2, align: 'end' },
    ]);
    expect(owner.resources().currentBytes).toBe(200);
  });

  it.each([new Error('primary ABI'), undefined])(
    'preserves the first thrown value during failed deferred cleanup: %s',
    async (primary) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, () => {
        throw new Error('unregister');
      });
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        if (name === 'gm_time_marks_layout') {
          try {
            owner.calculation.release();
          } catch {
            /* Exercise a primary caller failure. */
          }
          throw primary;
        }
        if (name === 'free') throw new Error('secondary cleanup');
        return operation();
      });
      let caught = false;
      try {
        owner.calculation.layout(50);
      } catch (error) {
        caught = true;
        expect(error).toBe(primary);
      }
      expect(caught).toBe(true);
      expect(trace.bytes()).toBe(0);
      expect(owner.resources().currentBytes).toBe(0);
    }
  );

  it.each(['before', 'after'] as const)(
    'recovers registration failure %s insertion and keeps the factory usable',
    async (phase) => {
      const trace = traceWasm();
      traces.push(trace);
      const root = await createHeightGridFactory({ wasm: variant });
      disposers.push(root.release);
      const original = Map.prototype.set;
      const failure = new Error('registration failure');
      const replacement = new Proxy(original, {
        apply: (target, receiver, args) => {
          const key = args[0];
          const matches =
            key &&
            typeof key === 'object' &&
            'prepare' in key &&
            'layout' in key;
          if (matches && phase === 'before') throw failure;
          const result = Reflect.apply(target, receiver, args);
          if (matches && phase === 'after') throw failure;
          return result;
        },
      });
      const spy = vi
        .spyOn(Map.prototype, 'set')
        .mockImplementation(replacement);
      expect(() => createTimelineMarksCalculation(root)).toThrow(failure);
      spy.mockRestore();
      expect(trace.bytes()).toBe(0);
      expect(
        createTimelineMarksCalculation(root).plan(0, 100, 100).shiftStep
      ).toBe(1);
      root.release();
      expect(trace.bytes()).toBe(0);
    }
  );

  it.each(['before', 'after'] as const)(
    'reclaims registration if the factory closes %s insertion',
    async (phase) => {
      const trace = traceWasm();
      traces.push(trace);
      const root = await createHeightGridFactory({ wasm: variant });
      disposers.push(root.release);
      const replacement = new Proxy(Map.prototype.set, {
        apply: (target, receiver, args) => {
          const key = args[0];
          const matches =
            key &&
            typeof key === 'object' &&
            'prepare' in key &&
            'layout' in key;
          if (matches && phase === 'before') root.release();
          const result = Reflect.apply(target, receiver, args);
          if (matches && phase === 'after') root.release();
          return result;
        },
      });
      const spy = vi
        .spyOn(Map.prototype, 'set')
        .mockImplementation(replacement);
      expect(() => createTimelineMarksCalculation(root)).toThrow(
        /disposed|closed/
      );
      spy.mockRestore();
      expect(trace.bytes()).toBe(0);
      expect(trace.freed).toHaveLength(1);
      root.release();
      expect(trace.freed).toHaveLength(1);
    }
  );

  it('leaves all shared native observation switches unchanged', async () => {
    const { create, trace } = await fixture(variant);
    const before = trace.calls.filter((name) => name.endsWith('_observe'));
    const owner = create(undefined, undefined);
    owner.calculation.plan(0, 100, 100);
    owner.calculation.prepare(0, 100, 100, rows, 'now');
    owner.calculation.layout(50);
    owner.calculation.release();
    expect(trace.calls.filter((name) => name.endsWith('_observe'))).toEqual(
      before
    );
  });

  it('rejects oversized UTF16 ownership before any allocation or native input write', async () => {
    const { create, trace } = await fixture(variant);
    const owner = create(undefined, undefined);
    owner.calculation.prepare(0, 100, 100, rows, 'old');
    const saved = owner.calculation.layout(50);
    // Reuse one JS string; a failed byte-size guard must not allocate gigabytes.
    const label = 'a'.repeat(2 ** 21);
    const oversized = Array.from({ length: 600 }, (_, value) => ({
      value,
      label,
    }));
    const before = trace.calls.length;
    trace.refuse(true);
    expect(() =>
      owner.calculation.prepare(0, 100, 100, oversized, 'new')
    ).toThrow(RangeError);
    trace.refuse(false);
    expect(trace.calls.slice(before)).toEqual(['gm_time_marks_plan']);
    expect(owner.calculation.layout(50)).toEqual(saved);
    expect(owner.resources().currentBytes).toBe(200);
  });

  it.each([
    'malloc-before',
    'malloc-after',
    'candidate',
    'text',
    'native-before',
    'native-after',
    'free-before',
    'free-after',
  ] as const)(
    'reclaims temporary growth and active storage when prepare closes at %s',
    async (phase) => {
      const { create, meter, trace } = await fixture(variant);
      const owner = create(undefined, undefined);
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      owner.calculation.prepare(0, 100, 100, rows, 'old');
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        const before = trace.bytes();
        owner.calculation.release();
        expect(owner.resources().currentBytes).toBe(before);
        expect(trace.bytes()).toBe(before);
      };
      vi.spyOn(meter, 'call').mockImplementation((name, operation) => {
        const group =
          name === 'malloc'
            ? 'malloc'
            : name === 'free'
              ? 'free'
              : name === 'gm_time_marks_layout'
                ? 'native'
                : '';
        if (phase === `${group}-before`) close();
        const result = operation();
        if (phase === `${group}-after`) close();
        return result;
      });
      vi.spyOn(meter, 'work').mockImplementation((name) => {
        if (
          (phase === 'candidate' && name.endsWith('candidateInputBytes')) ||
          (phase === 'text' && name.endsWith('textInputBytes'))
        )
          close();
      });
      expect(() =>
        owner.calculation.prepare(
          0,
          100,
          100,
          [{ value: 50, label: 'x'.repeat(1000) }],
          'new'
        )
      ).toThrow(/disposed/);
      expect(closed).toBe(true);
      expect(trace.bytes()).toBe(0);
      expect(owner.resources().currentBytes).toBe(0);
      const freed = trace.freed.length;
      owner.calculation.release();
      expect(trace.freed).toHaveLength(freed);
    }
  );
});
