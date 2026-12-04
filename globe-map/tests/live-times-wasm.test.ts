// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildWasm } from 'emsdk-env';

type TimeExports = Readonly<{
  memory: WebAssembly.Memory;
  _initialize: () => void;
  malloc: (bytes: number) => number;
  free: (pointer: number) => void;
  gm_live_times_create: () => number;
  gm_live_times_destroy: (index: number) => void;
  gm_live_times_error: (index: number) => number;
  gm_live_times_prepare: (
    index: number,
    generation: bigint,
    time: number,
    receipt: number,
    delta: number
  ) => number;
  gm_live_times_publish: (edit: number) => number;
  gm_live_times_finish: (edit: number, commit: number) => void;
  gm_live_times_range: (
    index: number,
    generation: bigint,
    receiptFloor: number,
    timeFloor: number,
    start: number,
    end: number
  ) => number;
  gm_live_times_write: (
    index: number,
    generation: bigint,
    receiptFloor: number,
    timeFloor: number,
    out: number,
    capacity: number
  ) => number;
  gm_live_times_memory: () => number;
}>;
let directory: string;
let binaries: Record<string, string>;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-times-wasm-'));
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
        linkOptions: ['--no-entry'],
        linkDirectives: {
          STANDALONE_WASM: 1,
          ALLOW_MEMORY_GROWTH: 1,
          INITIAL_MEMORY: 2097152,
          STACK_SIZE: 65536,
          FILESYSTEM: 0,
        },
        exports: [
          '_gm_live_times_create',
          '_gm_live_times_destroy',
          '_gm_live_times_error',
          '_gm_live_times_prepare',
          '_gm_live_times_publish',
          '_gm_live_times_finish',
          '_gm_live_times_range',
          '_gm_live_times_write',
          '_gm_live_times_memory',
          '_malloc',
          '_free',
        ],
      },
      targets: {
        scalar: { sources: ['live-times.c', 'allocation-observation.c'] },
        simd: {
          sources: ['live-times.c', 'allocation-observation.c'],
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

it.each(['scalar', 'simd'])(
  'matches receipt-filtered unique times and signed endpoints in %s WASM',
  async (variant) => {
    const { instance } = await WebAssembly.instantiate(
      await readFile(binaries[variant]),
      { env: { emscripten_notify_memory_growth: () => {} } }
    );
    const api = instance.exports as unknown as TimeExports;
    api._initialize();
    const index = api.gm_live_times_create(),
      output = api.malloc(256);
    expect(index).not.toBe(0);
    expect(output).not.toBe(0);
    const records: { generation: bigint; time: number; receipt: number }[] = [];
    const steps: readonly (readonly [
      bigint,
      number,
      number,
      number,
      boolean,
    ])[] = [
      [1n, 80, 90, 1, true],
      [1n, 85, 85, 1, true],
      [1n, 90, 90, 1, true],
      [2n, -0, -10, 1, true],
      [2n, 0, 10, 1, true],
      [2n, 0, 10, 1, true],
      [2n, 0, 10, -1, true],
      [2n, 0, 10, -1, false],
      [2n, 0, 10, -1, true],
      [1n, 80, 100, 1, true],
      [1n, 90, 90, -1, false],
      [1n, 80, 100, -1, true],
      [9007199254740991n, 0, 100, 1, true],
      [2n, -0, -10, -1, true],
      [2n, 0, 10, 1, true],
    ];
    try {
      for (const [generation, time, receipt, delta, commit] of steps) {
        const edit = api.gm_live_times_prepare(
          index,
          generation,
          time,
          receipt,
          delta
        );
        expect(edit).not.toBe(0);
        expect(api.gm_live_times_publish(edit)).toBe(0);
        api.gm_live_times_finish(edit, Number(commit));
        expect(api.gm_live_times_error(index)).toBe(0);
        if (commit) {
          if (delta > 0) records.push({ generation, time, receipt });
          else
            records.splice(
              records.findIndex(
                (value) =>
                  value.generation === generation &&
                  Object.is(value.time, time) &&
                  value.receipt === receipt
              ),
              1
            );
        }
        for (const gen of [1n, 2n, 9007199254740991n])
          for (const floor of [-Infinity, 0, 90, 100])
            for (const lower of [-Infinity, 0, 90]) {
              const selected = records.filter(
                (value) =>
                  value.generation === gen &&
                  value.receipt >= floor &&
                  value.time >= lower
              );
              const values = [
                ...new Set(selected.map((value) => value.time)),
              ].sort((a, b) => a - b);
              expect(
                api.gm_live_times_range(
                  index,
                  gen,
                  floor,
                  lower,
                  output,
                  output + 8
                )
              ).toBe(Number(selected.length > 0));
              expect(
                Array.from(new Float64Array(api.memory.buffer, output, 2))
              ).toEqual(
                selected.length
                  ? [
                      Math.min(...selected.map((value) => value.time)),
                      Math.max(...selected.map((value) => value.time)),
                    ]
                  : [0, 0]
              );
              expect(
                api.gm_live_times_write(index, gen, floor, lower, 0, 0)
              ).toBe(values.length);
              expect(
                api.gm_live_times_write(index, gen, floor, lower, output, 32)
              ).toBe(values.length);
              expect(
                Array.from(
                  new Float64Array(api.memory.buffer, output, values.length)
                )
              ).toEqual(values);
            }
        expect(
          new Float64Array(api.memory.buffer, api.gm_live_times_memory(), 5)[4]
        ).toBe(0);
      }
    } finally {
      api.free(output);
      api.gm_live_times_destroy(index);
    }
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_times_memory(), 5)
      )
    ).toEqual([0, 0, 0, 0, 0]);
  }
);
