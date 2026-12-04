// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildWasm } from 'emsdk-env';

type CoverageExports = Readonly<{
  memory: WebAssembly.Memory;
  _initialize: () => void;
  malloc: (bytes: number) => number;
  free: (pointer: number) => void;
  gm_live_store_create: (
    retention: number,
    tolerance: number,
    validTime: number
  ) => number;
  gm_live_store_reserve: (store: number, bytes: number) => number;
  gm_live_store_parse: (store: number, bytes: number) => number;
  gm_live_store_destroy: (store: number) => void;
  gm_live_admission_receipt: (admission: number, index: number) => number;
  gm_live_admission_destroy: (admission: number) => void;
  gm_live_receipt_row: (receipt: number, index: number, out: number) => number;
  gm_live_observation_retain: (observation: number) => number;
  gm_live_observation_destroy: (observation: number) => void;
  gm_live_snapshot_patch: (
    previous: number,
    rows: number,
    count: number,
    replace: number,
    out: number
  ) => number;
  gm_live_snapshot_destroy: (snapshot: number) => void;
  gm_live_coverage_create: () => number;
  gm_live_coverage_destroy: (owner: number) => void;
  gm_live_coverage_prepare_add_operation: (
    owner: number,
    generation: bigint,
    time: number,
    sequence: bigint,
    id: number,
    observation: number
  ) => number;
  gm_live_coverage_prepare_add_snapshot: (
    owner: number,
    generation: bigint,
    time: number,
    sequence: bigint,
    snapshot: number
  ) => number;
  gm_live_coverage_prepare_remove: (owner: number, candidate: number) => number;
  gm_live_coverage_edit_handle: (edit: number) => number;
  gm_live_coverage_publish: (edit: number) => number;
  gm_live_coverage_finish: (edit: number, commit: number) => void;
  gm_live_coverage_generation_end: (
    owner: number,
    generation: bigint
  ) => number;
  gm_live_coverage_observation: (
    owner: number,
    generation: bigint,
    time: number,
    id: number
  ) => number;
  gm_live_coverage_count: (owner: number) => bigint;
  gm_live_store_memory: () => number;
  gm_live_snapshot_memory: () => number;
  gm_live_coverage_memory: () => number;
}>;
let directory: string;
let binaries: Record<string, string>;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-coverage-wasm-'));
  const sources = [
    'allocation-observation.c',
    'live-coverage.c',
    'live-snapshot.c',
    'live-store.c',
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
          '_gm_live_store_create',
          '_gm_live_store_reserve',
          '_gm_live_store_parse',
          '_gm_live_store_destroy',
          '_gm_live_admission_receipt',
          '_gm_live_admission_destroy',
          '_gm_live_receipt_row',
          '_gm_live_observation_retain',
          '_gm_live_observation_destroy',
          '_gm_live_snapshot_patch',
          '_gm_live_snapshot_destroy',
          '_gm_live_coverage_create',
          '_gm_live_coverage_destroy',
          '_gm_live_coverage_prepare_add_operation',
          '_gm_live_coverage_prepare_add_snapshot',
          '_gm_live_coverage_prepare_remove',
          '_gm_live_coverage_edit_handle',
          '_gm_live_coverage_publish',
          '_gm_live_coverage_finish',
          '_gm_live_coverage_generation_end',
          '_gm_live_coverage_observation',
          '_gm_live_coverage_count',
          '_gm_live_store_memory',
          '_gm_live_snapshot_memory',
          '_gm_live_coverage_memory',
          '_malloc',
          '_free',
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

it.each(['scalar', 'simd'])(
  'matches ordered adopted groups through reversible edits in %s WASM',
  async (variant) => {
    const { instance } = await WebAssembly.instantiate(
      await readFile(binaries[variant]),
      { env: { emscripten_notify_memory_growth: () => {} } }
    );
    const api = instance.exports as unknown as CoverageExports;
    api._initialize();
    const store = api.gm_live_store_create(100, 10, 0),
      owner = api.gm_live_coverage_create(),
      scratch = api.malloc(256);
    expect(store && owner && scratch).not.toBe(0);
    const points: {
      id: number;
      observed: number | null;
      end: number | null;
      issued: number | null;
      timeless: boolean;
      key: number;
      pointer: number;
    }[] = [];
    const snapshots: { pointer: number; points: number[] }[] = [
      { pointer: 0, points: [] },
    ];
    type Candidate = {
      handle: number;
      generation: bigint;
      time: number;
      sequence: number;
      snapshot: number | null;
      point: number;
      deleted: boolean;
    };
    let active: Candidate[] = [];
    let random = 0x5133dc;
    const next = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random >>> 8;
    };
    try {
      for (let index = 0; index < 20; ++index) {
        const data = {
          id: (index % 4) + 1,
          observed: index % 3 === 0 ? null : index % 5,
          end: index === 0 ? -0 : index % 7 === 0 ? null : index * 100,
          issued: index % 6 === 0 ? null : index % 5,
          timeless: index % 7 === 0,
        };
        const input = api.gm_live_store_reserve(store, 200),
          view = new DataView(api.memory.buffer, input, 200);
        new Uint8Array(api.memory.buffer, input, 200).fill(0);
        view.setUint32(0, 1, true);
        view.setUint32(8, 192, true);
        view.setUint32(16, 1, true);
        view.setUint32(56, 144, true);
        view.setUint32(64, 1, true);
        view.setFloat64(72, data.id, true);
        view.setFloat64(88, data.observed ?? 0, true);
        view.setFloat64(96, data.end ?? 0, true);
        view.setFloat64(104, data.issued ?? 0, true);
        view.setUint32(
          152,
          64 |
            (data.observed !== null ? 2 : 0) |
            (data.end !== null ? 4 : 0) |
            (data.issued !== null ? 8 : 0) |
            (data.end !== null && data.end === (data.observed ?? 0) ? 128 : 0),
          true
        );
        view.setUint32(188, data.timeless ? 3 : 0, true);
        const admission = api.gm_live_store_parse(store, 200);
        expect(admission).not.toBe(0);
        expect(
          api.gm_live_receipt_row(
            api.gm_live_admission_receipt(admission, 0),
            0,
            scratch
          )
        ).toBe(1);
        const row = new DataView(api.memory.buffer, scratch, 32),
          key = row.getUint32(0, true),
          pointer = row.getUint32(4, true);
        expect(api.gm_live_observation_retain(pointer)).toBe(1);
        api.gm_live_admission_destroy(admission);
        points.push({ ...data, key, pointer });
      }
      for (let group = 0; group < 5; ++group) {
        const selected = [
          group * 4,
          group * 4 + 1,
          group * 4 + 2,
          group * 4 + 3,
        ].slice(0, (group % 4) + 1);
        const rows = new DataView(api.memory.buffer, scratch, 128);
        new Uint8Array(api.memory.buffer, scratch, 128).fill(0);
        for (const [i, index] of selected.entries()) {
          rows.setUint32(i * 32, points[index].key, true);
          rows.setUint32(i * 32 + 4, points[index].pointer, true);
        }
        expect(
          api.gm_live_snapshot_patch(
            0,
            scratch,
            selected.length,
            1,
            scratch + 128
          )
        ).toBe(0);
        snapshots.push({
          pointer: new DataView(api.memory.buffer).getUint32(
            scratch + 128,
            true
          ),
          points: selected,
        });
      }
      const check = (expected: readonly Candidate[], label: string) => {
        expect(api.gm_live_coverage_count(owner), label).toBe(
          BigInt(expected.length)
        );
        for (const generation of [1n, 2n]) {
          let end = -Infinity;
          for (let time = 0; time < 4; ++time) {
            const adopted = new Map<number, number>();
            for (const unit of expected
              .filter(
                (unit) => unit.generation === generation && unit.time === time
              )
              .sort((a, b) => a.sequence - b.sequence)) {
              if (unit.snapshot !== null) {
                adopted.clear();
                for (const index of snapshots[unit.snapshot].points)
                  adopted.set(points[index].id, index);
              } else {
                const point = points[unit.point],
                  oldIndex = adopted.get(point.id);
                if (unit.deleted) adopted.delete(point.id);
                else {
                  const old =
                    oldIndex === undefined ? undefined : points[oldIndex];
                  if (
                    !old ||
                    !(point.timeless || point.observed === old.observed) ||
                    (point.issued ?? -Infinity) >= (old.issued ?? -Infinity)
                  )
                    adopted.set(point.id, unit.point);
                }
              }
            }
            for (let id = 1; id <= 4; ++id) {
              const index = adopted.get(id),
                point = index === undefined ? undefined : points[index];
              expect(
                api.gm_live_coverage_observation(
                  owner,
                  generation,
                  time,
                  points[id - 1].key
                ),
                label
              ).toBe(point?.pointer ?? 0);
              if (point && !point.timeless)
                end = Math.max(
                  end,
                  point.end === 0 ? 0 : (point.end ?? -Infinity)
                );
            }
          }
          expect(
            api.gm_live_coverage_generation_end(owner, generation),
            label
          ).toBe(end);
        }
      };
      for (let step = 0; step < 500; ++step) {
        const remove =
          active.length > 0 && (active.length >= 40 || next() % 3 === 0);
        let edit: number, expected: Candidate[];
        if (remove) {
          const index = next() % active.length;
          edit = api.gm_live_coverage_prepare_remove(
            owner,
            active[index].handle
          );
          expected = active.filter((_, i) => i !== index);
        } else {
          const generation = BigInt((next() % 2) + 1),
            time = next() % 4,
            point = next() % points.length;
          const snapshot = next() % 4 === 0 ? next() % snapshots.length : null,
            deleted = next() % 5 === 0;
          edit =
            snapshot !== null
              ? api.gm_live_coverage_prepare_add_snapshot(
                  owner,
                  generation,
                  time,
                  BigInt(step + 1),
                  snapshots[snapshot].pointer
                )
              : api.gm_live_coverage_prepare_add_operation(
                  owner,
                  generation,
                  time,
                  BigInt(step + 1),
                  points[point].key,
                  deleted ? 0 : points[point].pointer
                );
          expected = [
            ...active,
            {
              handle: api.gm_live_coverage_edit_handle(edit),
              generation,
              time,
              sequence: step + 1,
              snapshot,
              point,
              deleted,
            },
          ];
        }
        expect(edit, `prepare ${step}`).not.toBe(0);
        check(active, `prepared ${step}`);
        expect(api.gm_live_coverage_publish(edit)).toBe(0);
        check(expected, `published ${step}`);
        const commit = next() % 5 !== 0;
        api.gm_live_coverage_finish(edit, Number(commit));
        if (commit) active = expected;
        check(active, `finished ${step}`);
      }
    } finally {
      api.gm_live_store_destroy(store);
      for (const point of points)
        api.gm_live_observation_destroy(point.pointer);
      for (const snapshot of snapshots)
        api.gm_live_snapshot_destroy(snapshot.pointer);
      api.gm_live_coverage_destroy(owner);
      api.free(scratch);
    }
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_store_memory(), 10)
      )
    ).toEqual(Array(10).fill(0));
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_snapshot_memory(), 3)
      )
    ).toEqual(Array(3).fill(0));
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_coverage_memory(), 5)
      )
    ).toEqual(Array(5).fill(0));
  }
);
