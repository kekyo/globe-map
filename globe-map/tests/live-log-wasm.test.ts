// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildWasm } from 'emsdk-env';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import {
  encodePointLiveBatch,
  encodePointLiveSnapshots,
} from '../src/point-live-store-input.ts';
import type {
  PointLiveStorePoint,
  PointLiveStoreSnapshot,
  PointLiveStoreBatch,
} from '../src/point-live-store-types.ts';
import {
  createLiveHistory,
  createLiveHistoryBudget,
} from './reference/live-history.ts';

type LiveLogExports = Readonly<{
  memory: WebAssembly.Memory;
  _initialize: () => void;
  gm_live_log_create: (
    retention: number,
    tolerance: number,
    validTime: number,
    checkpointInterval: number
  ) => number;
  gm_live_log_reserve: (log: number, bytes: number) => number;
  gm_live_log_accept: (log: number, bytes: number) => number;
  gm_live_log_store: (log: number) => number;
  gm_live_log_info: (log: number) => number;
  gm_live_log_times: (log: number, clock: number, generation: number) => number;
  gm_live_log_destroy: (log: number) => void;
  gm_live_log_observe: (enabled: number) => number;
  gm_live_log_memory: () => number;
  gm_live_store_observe: (enabled: number) => number;
  gm_live_store_info: (store: number) => number;
  gm_live_store_memory: () => number;
}>;

let directory: string;
let binaries: Record<string, string>;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-log-wasm-'));
  const sources = [
    'allocation-observation.c',
    'live-log.c',
    'live-store.c',
    'live-snapshot.c',
    'json-size.c',
    'attributes.c',
    'interpolation.c',
    'core.c',
  ];
  const result = await buildWasm({
    srcDir: resolve('native'),
    outDir: directory,
    rule: {
      common: {
        options: [
          '-std=c99',
          '-O3',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-ffp-contract=off',
        ],
        includeDirs: [resolve('native'), resolve('deps/ryu')],
        linkOptions: ['--no-entry'],
        linkDirectives: {
          STANDALONE_WASM: 1,
          ALLOW_MEMORY_GROWTH: 1,
          INITIAL_MEMORY: 2097152,
          STACK_SIZE: 65536,
          FILESYSTEM: 0,
        },
        exports: [
          '_gm_live_log_create',
          '_gm_live_log_reserve',
          '_gm_live_log_accept',
          '_gm_live_log_store',
          '_gm_live_log_info',
          '_gm_live_log_times',
          '_gm_live_log_destroy',
          '_gm_live_log_observe',
          '_gm_live_log_memory',
          '_gm_live_store_observe',
          '_gm_live_store_info',
          '_gm_live_store_memory',
        ],
      },
      targets: {
        scalar: {
          sources,
          sourceGroups: [
            { sources: ['../deps/ryu/ryu/d2s.c'], defines: { NDEBUG: 1 } },
          ],
        },
        simd: {
          sources,
          sourceGroups: [
            { sources: ['../deps/ryu/ryu/d2s.c'], defines: { NDEBUG: 1 } },
          ],
          options: ['-msimd128'],
          linkOptions: ['-msimd128'],
        },
      },
    },
  });
  binaries = result.outFiles;
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it('matches retained receipt charges and both clock indexes in scalar and SIMD WASM', async () => {
  const apis: LiveLogExports[] = [];
  for (const variant of ['scalar', 'simd']) {
    const { instance } = await WebAssembly.instantiate(
      await readFile(binaries[variant]),
      { env: { emscripten_notify_memory_growth: () => {} } }
    );
    const api = instance.exports as unknown as LiveLogExports;
    api._initialize();
    apis.push(api);
  }
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const options = { retentionMs: 600_000, checkpointInterval: 3 };
  const referenceBudget = createLiveHistoryBudget(256 * 1024 * 1024);
  const reference = createLiveHistory(options, referenceBudget);
  const logs = apis.map((api) =>
    api.gm_live_log_create(
      options.retentionMs,
      300_000,
      0,
      options.checkpointInterval
    )
  );
  const points: PointLiveStorePoint[] = Array.from({ length: 10 }, (_, id) => ({
    id,
    lng: id,
    lat: id / 10,
    z: -id,
    observedUtcTimeMs: null,
    attributes: { name: `item-${id}`, empty: null, active: true },
  }));
  const units: (
    { snapshot: PointLiveStoreSnapshot } | { batch: PointLiveStoreBatch }
  )[] = [
    { snapshot: { receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points } },
    {
      snapshot: {
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        points: [...points].reverse().map((point) => ({
          ...point,
          lng: point.id === 0 ? -0 : point.lng,
          attributes: Object.fromEntries(
            Object.entries(point.attributes).reverse()
          ),
        })),
      },
    },
    {
      snapshot: {
        receivedUtcTimeMs: 20,
        eventUtcTimeMs: 20,
        points: points.map((point) =>
          point.id === 3 ? { ...point, lng: 33 } : point
        ),
      },
    },
    {
      snapshot: {
        receivedUtcTimeMs: 30,
        eventUtcTimeMs: 30,
        points: points.slice(0, 8),
      },
    },
    {
      batch: {
        receivedUtcTimeMs: 40,
        eventUtcTimeMs: 40,
        operations: [
          { kind: 'sample', point: { ...points[0], lng: 55 } },
          { kind: 'delete', id: 4 },
          {
            kind: 'sample',
            eventUtcTimeMs: 400_000,
            point: { ...points[1], id: 'future' },
          },
          {
            kind: 'sample',
            point: {
              ...points[0],
              id: '0',
              attributes: { '\ufeffname': '\ufefftext' },
            },
          },
        ],
      },
    },
    { batch: { receivedUtcTimeMs: 50, eventUtcTimeMs: 50, operations: [] } },
    { snapshot: { receivedUtcTimeMs: 60, eventUtcTimeMs: 60, points: [] } },
    { snapshot: { receivedUtcTimeMs: 70, eventUtcTimeMs: null, points } },
    {
      batch: {
        receivedUtcTimeMs: 80,
        eventUtcTimeMs: 80,
        operations: [
          { kind: 'sample', point: { ...points[0], lng: 80 } },
          { kind: 'delete', id: 'future' },
        ],
      },
    },
    {
      batch: {
        receivedUtcTimeMs: 90,
        eventUtcTimeMs: 90,
        operations: [
          {
            kind: 'sample',
            point: {
              ...points[0],
              id: 'timeless',
              metadata: {
                kind: 'sample',
                timeBasis: 'timeless',
                endInclusive: false,
                interpolation: 'discrete',
                issuedUtcTimeMs: null,
              },
            },
          },
        ],
      },
    },
  ];
  try {
    expect(logs.every(Boolean)).toBe(true);
    // One reference operation is followed by the same operation in both fresh
    // cores, keeping global sequence digits identical in operation JSON charges.
    for (const unit of units) {
      const bytes =
        'snapshot' in unit
          ? encodePointLiveSnapshots([unit.snapshot], context)
          : encodePointLiveBatch(unit.batch, context);
      if ('snapshot' in unit) reference.accept(unit.snapshot);
      else reference.acceptBatch(unit.batch);
      for (let index = 0; index < apis.length; index++) {
        const api = apis[index],
          log = logs[index];
        const input = api.gm_live_log_reserve(log, bytes.length);
        expect(input).not.toBe(0);
        new Uint8Array(api.memory.buffer, input, bytes.length).set(bytes);
        expect(api.gm_live_log_accept(log, bytes.length)).toBe(0);
        const state = reference.getState(),
          info = new Float64Array(
            api.memory.buffer,
            api.gm_live_log_info(log),
            2
          );
        expect(Array.from(info)).toEqual([
          state.recordCount,
          state.managedBytes,
        ]);
        const latest = new Float64Array(
          api.memory.buffer,
          api.gm_live_store_info(api.gm_live_log_store(log)),
          12
        );
        expect(latest[9]).toBe(state.latestBytes);
        expect(
          new Float64Array(api.memory.buffer, api.gm_live_store_memory(), 10)[9]
        ).toBe(0);
        for (const clock of ['arrival', 'event'] as const) {
          reference.configureClock(clock);
          const pointer = api.gm_live_log_times(
            log,
            Number(clock === 'event'),
            1
          );
          expect(pointer).not.toBe(0);
          const count = new Float64Array(api.memory.buffer, pointer, 1)[0];
          expect(
            Array.from(new Float64Array(api.memory.buffer, pointer + 8, count))
          ).toEqual(reference.recordTimes());
        }
      }
    }
  } finally {
    for (let index = 0; index < apis.length; index++) {
      apis[index].gm_live_log_destroy(logs[index]);
      expect(
        Array.from(
          new Float64Array(
            apis[index].memory.buffer,
            apis[index].gm_live_log_memory(),
            3
          )
        )
      ).toEqual([0, 0, 0]);
      expect(
        Array.from(
          new Float64Array(
            apis[index].memory.buffer,
            apis[index].gm_live_store_memory(),
            10
          )
        )
      ).toEqual(Array(10).fill(0));
    }
    reference.release();
    context.dispose();
  }
});

it.each(['scalar', 'simd'])(
  'keeps repeated %s snapshot observations bounded independently of receipt count',
  async (variant) => {
    const { instance } = await WebAssembly.instantiate(
      await readFile(binaries[variant]),
      { env: { emscripten_notify_memory_growth: () => {} } }
    );
    const api = instance.exports as unknown as LiveLogExports;
    api._initialize();
    const core = await createCore('scalar'),
      context = createPointHeightContext(core, 'sphere');
    const log = api.gm_live_log_create(600_000, 300_000, 0, 1000);
    const points: PointLiveStorePoint[] = Array.from(
      { length: 1000 },
      (_, id) => ({
        id,
        lng: id / 10,
        lat: 0,
        z: 0,
        observedUtcTimeMs: null,
        attributes: { name: String(id) },
      })
    );
    let firstBytes = 0;
    try {
      expect(log).not.toBe(0);
      for (let time = 0; time < 30; time++) {
        const bytes = encodePointLiveSnapshots(
          [{ receivedUtcTimeMs: time, eventUtcTimeMs: time, points }],
          context
        );
        const input = api.gm_live_log_reserve(log, bytes.length);
        new Uint8Array(api.memory.buffer, input, bytes.length).set(bytes);
        expect(api.gm_live_log_accept(log, bytes.length)).toBe(0);
        const info = new Float64Array(
          api.memory.buffer,
          api.gm_live_log_info(log),
          2
        );
        if (!time) firstBytes = info[1];
        expect(Array.from(info)).toEqual([time + 1, firstBytes + time * 96]);
        const memory = new Float64Array(
          api.memory.buffer,
          api.gm_live_store_memory(),
          10
        );
        expect(memory[2]).toBeLessThanOrEqual(2000);
      }
      const before = Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_log_info(log), 2)
      );
      const latestBefore = Array.from(
        new Float64Array(
          api.memory.buffer,
          api.gm_live_store_info(api.gm_live_log_store(log)),
          12
        )
      );
      const invalid = encodePointLiveSnapshots(
        [
          { receivedUtcTimeMs: 100, eventUtcTimeMs: 100, points },
          {
            receivedUtcTimeMs: 101,
            eventUtcTimeMs: 101,
            points: [{ ...points[0], lat: 91 }],
          },
        ],
        context
      );
      const input = api.gm_live_log_reserve(log, invalid.length);
      new Uint8Array(api.memory.buffer, input, invalid.length).set(invalid);
      expect(api.gm_live_log_accept(log, invalid.length)).toBeLessThan(0);
      expect(
        Array.from(
          new Float64Array(api.memory.buffer, api.gm_live_log_info(log), 2)
        )
      ).toEqual(before);
      expect(
        Array.from(
          new Float64Array(
            api.memory.buffer,
            api.gm_live_store_info(api.gm_live_log_store(log)),
            12
          )
        )
      ).toEqual(latestBefore);
      const retry = encodePointLiveSnapshots(
        [
          { receivedUtcTimeMs: 100, eventUtcTimeMs: 100, points },
          { receivedUtcTimeMs: 101, eventUtcTimeMs: 101, points },
        ],
        context
      );
      const retriedInput = api.gm_live_log_reserve(log, retry.length);
      new Uint8Array(api.memory.buffer, retriedInput, retry.length).set(retry);
      expect(api.gm_live_log_accept(log, retry.length)).toBe(0);
      expect(
        Array.from(
          new Float64Array(api.memory.buffer, api.gm_live_log_info(log), 2)
        )
      ).toEqual([32, firstBytes + 31 * 96]);
    } finally {
      api.gm_live_log_destroy(log);
      expect(
        Array.from(
          new Float64Array(api.memory.buffer, api.gm_live_log_memory(), 3)
        )
      ).toEqual([0, 0, 0]);
      expect(
        Array.from(
          new Float64Array(api.memory.buffer, api.gm_live_store_memory(), 10)
        )
      ).toEqual(Array(10).fill(0));
      context.dispose();
    }
  }
);

it('retains a single changed observation without copying a 100000-ID logged collection', async () => {
  const { instance } = await WebAssembly.instantiate(
    await readFile(binaries.simd),
    { env: { emscripten_notify_memory_growth: () => {} } }
  );
  const api = instance.exports as unknown as LiveLogExports;
  api._initialize();
  const core = await createCore('scalar'),
    context = createPointHeightContext(core, 'sphere');
  const log = api.gm_live_log_create(600_000, 300_000, 0, 32);
  const points: PointLiveStorePoint[] = Array.from(
    { length: 100_000 },
    (_, id) => ({
      id,
      lng: id / 1000,
      lat: 0,
      z: 0,
      observedUtcTimeMs: null,
      attributes: {},
    })
  );
  try {
    expect(log).not.toBe(0);
    const initial = encodePointLiveSnapshots(
      [{ receivedUtcTimeMs: 0, eventUtcTimeMs: 0, points }],
      context
    );
    const initialInput = api.gm_live_log_reserve(log, initial.length);
    new Uint8Array(api.memory.buffer, initialInput, initial.length).set(
      initial
    );
    expect(api.gm_live_log_accept(log, initial.length)).toBe(0);
    const work = Array.from(
      new Float64Array(api.memory.buffer, api.gm_live_log_observe(1), 5)
    );
    const storeWork = Array.from(
      new Float64Array(api.memory.buffer, api.gm_live_store_observe(1), 8)
    );
    const changed = encodePointLiveBatch(
      {
        receivedUtcTimeMs: 1,
        eventUtcTimeMs: 1,
        operations: [{ kind: 'sample', point: { ...points[70007], lng: 90 } }],
      },
      context
    );
    const input = api.gm_live_log_reserve(log, changed.length);
    new Uint8Array(api.memory.buffer, input, changed.length).set(changed);
    expect(api.gm_live_log_accept(log, changed.length)).toBe(0);
    const delta = Array.from(
      new Float64Array(api.memory.buffer, api.gm_live_log_observe(1), 5),
      (value, index) => value - work[index]
    );
    expect(delta[0]).toBe(1);
    expect(delta[1]).toBe(1);
    expect(delta[2]).toBeLessThan(10);
    expect(delta[3]).toBeLessThan(10);
    expect(delta[4]).toBe(1);
    const afterStore = new Float64Array(
      api.memory.buffer,
      api.gm_live_store_observe(1),
      8
    );
    expect(afterStore[4] - storeWork[4]).toBeLessThan(500);
    expect(afterStore[7] - storeWork[7]).toBe(0);
    const memory = new Float64Array(
      api.memory.buffer,
      api.gm_live_store_memory(),
      10
    );
    expect(memory[2]).toBe(100_001);
    expect(memory[4]).toBe(100_000);
    expect(memory[9]).toBe(0);
  } finally {
    api.gm_live_log_destroy(log);
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_log_memory(), 3)
      )
    ).toEqual([0, 0, 0]);
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_store_memory(), 10)
      )
    ).toEqual(Array(10).fill(0));
    context.dispose();
  }
});
