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
import { encodePointLiveSnapshots } from '../src/point-live-store-input.ts';
import type { PointLiveStorePoint } from '../src/point-live-store-types.ts';
import type { LiveHistoryEvaluation } from './reference/live-history.ts';
import {
  interpolateLinearTemporalPosition,
  interpolateTemporalPosition,
} from './reference/temporal-interpolation.ts';

type EvaluationExports = Readonly<{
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
  gm_live_evaluation_create: (
    info: number,
    rows: number,
    count: number,
    age: number,
    error: number
  ) => number;
  gm_live_evaluation_retain: (owner: number) => number;
  gm_live_evaluation_destroy: (owner: number) => void;
  gm_live_evaluation_info: (owner: number) => number;
  gm_live_evaluation_count: (owner: number) => number;
  gm_live_evaluation_find: (owner: number, id: number) => number;
  gm_live_evaluation_read: (
    owner: number,
    first: number,
    count: number
  ) => number;
  gm_live_evaluation_bytes: (owner: number) => bigint;
  gm_live_evaluation_memory: () => number;
  gm_live_evaluation_observe: (enabled: number) => number;
  gm_live_store_memory: () => number;
}>;
type Candidate = {
  point: PointLiveStorePoint;
  right?: PointLiveStorePoint;
  normalized?: boolean;
  rightNormalized?: boolean;
  lifetime?: number;
  rightLifetime?: number;
  received?: number;
  event?: number;
};
type Fixture = {
  name: string;
  rows: readonly Candidate[];
  time?: number | null;
  maxAge?: number | null;
  clock?: 'arrival' | 'event';
  start?: number;
  end?: number;
  status?: LiveHistoryEvaluation['status'];
  received?: number | null;
  event?: number | null;
  expired?: number;
  onlyPinned?: boolean;
  approximate?: boolean;
};
const maximumDate = 8_640_000_000_000_000;
const point = (id: string | number = 'a'): PointLiveStorePoint => ({
  id,
  lng: 0,
  lat: 0,
  z: 0,
  observedUtcTimeMs: 0,
  attributes: {},
});
const metadata = (
  interpolation: 'application' | 'linear' | 'step' | 'discrete' = 'application'
) => ({
  kind: 'sample' as const,
  interpolation,
  timeBasis: 'source' as const,
  issuedUtcTimeMs: null,
  endInclusive: false,
});
const height = {
  value: 10,
  unit: 'meters' as const,
  reference: 'datum\ud800',
  placement: 'absolute' as const,
};
const left = {
  ...point(),
  lng: 170,
  lat: 10,
  z: 20,
  endUtcTimeMs: 100,
  height,
  metadata: metadata('linear'),
};
const right = {
  ...left,
  lng: -170,
  lat: 30,
  z: 40,
  observedUtcTimeMs: 10,
  height: { ...height, value: 30 },
};
const zeros: PointLiveStorePoint = {
  id: -0,
  lng: -0,
  lat: -0,
  z: -0,
  observedUtcTimeMs: -0,
  endUtcTimeMs: 0,
  segment: -0,
  attributes: {
    zero: -0,
    '\ufeffkey': 'quote"\\\n\ufeff',
    yes: true,
    no: false,
    empty: null,
    large: 1e30,
  },
  metadata: { ...metadata('step'), issuedUtcTimeMs: -0, endInclusive: true },
  height: {
    ...height,
    value: -0,
    unit: 'feet',
    placement: 'relative-to-terrain',
  },
};
let randomSeed = 0x162530;
const random = () => {
  randomSeed = (Math.imul(randomSeed, 1664525) + 1013904223) >>> 0;
  return randomSeed;
};
const randomFixtures: Fixture[] = Array.from(
  { length: 12 },
  (_, iteration) => ({
    name: `mixed ordered values and JSON charges ${iteration}`,
    time: 37,
    start: 0,
    end: 100,
    maxAge: iteration % 3 ? null : 35,
    approximate: true,
    rows: Array.from({ length: 10 }, (_, index) => {
      const sample: PointLiveStorePoint = {
        ...point(index % 2 ? `id-${index}\ufeff` : index),
        lng: (random() % 360) - 180,
        lat: (random() % 181) - 90,
        z: (random() % 100000) / 7,
        observedUtcTimeMs: index % 3 ? 0 : null,
        endUtcTimeMs: 100,
        attributes: {
          scalar: random() * 1e-20,
          quote: `${random()}\n"\\`,
          empty: null,
        },
        ...(index % 2
          ? {
              metadata: {
                ...metadata(
                  (['application', 'linear', 'step', 'discrete'] as const)[
                    index % 4
                  ]
                ),
                issuedUtcTimeMs: iteration,
              },
            }
          : {}),
        ...(index % 3
          ? { height: { ...height, value: index % 4 ? random() / 13 : null } }
          : {}),
      };
      return {
        point: sample,
        normalized: index % 2 === 0,
        ...(index % 4
          ? {
              right: {
                ...sample,
                lng: (random() % 360) - 180,
                lat: (random() % 181) - 90,
                z: (random() % 100000) / 7,
                ...(sample.height
                  ? {
                      height: {
                        ...sample.height,
                        value:
                          sample.height.value === null ? null : random() / 13,
                      },
                    }
                  : {}),
              },
            }
          : {}),
      };
    }),
  })
);
const fixtures: readonly Fixture[] = [
  {
    name: 'raw signed values and exact UTF-8 JSON charge',
    rows: [{ point: zeros }],
    time: -0,
    received: -0,
    event: -0,
  },
  {
    name: 'reconstructed positive zeros without modifying shared observations',
    rows: [{ point: zeros, normalized: true }],
    time: -0,
  },
  {
    name: 'coordinate-axis interpolation and original height',
    rows: [{ point: left, right }],
    time: 5,
  },
  {
    name: 'great-circle interpolation',
    rows: [{ point: { ...left, metadata: metadata() }, right }],
    time: 5,
    approximate: true,
  },
  {
    name: 'ambiguous antipodes hold the earlier point',
    rows: [
      {
        point: { ...point(), metadata: metadata() },
        right: { ...point(), lng: 180, observedUtcTimeMs: 10 },
      },
    ],
    time: 5,
  },
  {
    name: 'first endpoint bypasses incompatible height meanings',
    rows: [
      { point: left, right: { ...right, height: { ...height, unit: 'feet' } } },
    ],
    time: 0,
  },
  {
    name: 'last endpoint retains left height when right omits the property',
    rows: [{ point: left, right: { ...right, height: undefined } }],
    time: 10,
  },
  {
    name: 'last endpoint adds the complete right height',
    rows: [
      {
        point: { ...left, height: undefined },
        right: {
          ...right,
          height: { ...height, unit: 'feet', placement: 'relative-to-terrain' },
        },
      },
    ],
    time: 10,
  },
  {
    name: 'interior height incompatibility holds the earlier point',
    rows: [
      {
        point: left,
        right: { ...right, height: { ...height, reference: 'other' } },
      },
    ],
    time: 5,
  },
  {
    name: 'normalized endpoint zeros are applied before interpolation',
    rows: [
      {
        point: {
          ...zeros,
          metadata: { ...zeros.metadata!, interpolation: 'linear' },
        },
        right: {
          ...zeros,
          metadata: { ...zeros.metadata!, interpolation: 'linear' },
          endUtcTimeMs: 10,
        },
        normalized: true,
        rightNormalized: true,
      },
    ],
    time: 0,
  },
  {
    name: 'a changed lifetime prevents interpolation',
    rows: [{ point: left, right, rightLifetime: 101 }],
    time: 5,
  },
  {
    name: 'a changed typed segment prevents interpolation',
    rows: [
      { point: { ...left, segment: 1 }, right: { ...right, segment: '1' } },
    ],
    time: 5,
  },
  {
    name: 'a changed publication prevents interpolation',
    rows: [
      {
        point: left,
        right: {
          ...right,
          metadata: { ...metadata('linear'), issuedUtcTimeMs: 1 },
        },
      },
    ],
    time: 5,
  },
  {
    name: 'step movement holds its earlier coordinates',
    rows: [{ point: { ...left, metadata: metadata('step') }, right }],
    time: 5,
  },
  {
    name: 'inclusive maximum observation age',
    rows: [{ point: point() }],
    time: 5,
    maxAge: 5,
  },
  {
    name: 'expired age contributes to the initial expired count',
    rows: [{ point: point() }],
    time: 6,
    maxAge: 5,
    expired: 3,
  },
  {
    name: 'exclusive validity end',
    rows: [{ point: { ...point(), endUtcTimeMs: 10 } }],
    time: 10,
  },
  {
    name: 'inclusive validity endpoint',
    rows: [
      {
        point: {
          ...point(),
          endUtcTimeMs: 10,
          metadata: { ...metadata(), endInclusive: true },
        },
      },
    ],
    time: 10,
  },
  {
    name: 'instant expires on the next integer millisecond',
    rows: [
      { point: { ...point(), metadata: { ...metadata(), kind: 'instant' } } },
    ],
    time: 1,
  },
  {
    name: 'the maximum UTC instant remains valid at its endpoint',
    rows: [
      {
        point: {
          ...point(),
          observedUtcTimeMs: maximumDate,
          metadata: { ...metadata(), kind: 'instant' },
        },
      },
    ],
    time: maximumDate,
  },
  {
    name: 'timeless values survive age and validity restrictions',
    rows: [
      {
        point: {
          ...point(),
          endUtcTimeMs: 1,
          metadata: { ...metadata(), timeBasis: 'timeless' },
        },
      },
    ],
    time: 1000,
    maxAge: 0,
    status: 'gap',
  },
  {
    name: 'receipt-based age preserves the sign outside JSON payloads',
    rows: [
      {
        point: { ...point(), observedUtcTimeMs: null },
        received: -0,
        normalized: true,
      },
    ],
    time: 0,
    clock: 'arrival',
  },
  {
    name: 'event-based fallback age',
    rows: [
      {
        point: { ...point(), observedUtcTimeMs: null },
        received: 100,
        event: 5,
      },
    ],
    time: 10,
    maxAge: 5,
  },
  {
    name: 'typed identities and source order survive filtering',
    rows: [
      { point: point('1') },
      { point: { ...point(1), observedUtcTimeMs: -10 } },
      { point: point('\ufefflast'), lifetime: Number.MAX_SAFE_INTEGER },
    ],
    time: 0,
    maxAge: 0,
  },
  ...(['ready', 'empty', 'gap', 'out-of-range'] as const).map((status) => ({
    name: `empty ${status} metadata and pinned JSON charge`,
    rows: [],
    status,
    time: null,
    received: null,
    event: null,
    onlyPinned: true,
  })),
  ...randomFixtures,
];
let directory: string;
let context: ReturnType<typeof createPointHeightContext>;
const modules = new Map<string, EvaluationExports>();
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const align = (value: number) => Math.ceil(value / 8) * 8;
beforeAll(async () => {
  context = createPointHeightContext(await createCore('scalar'), 'sphere');
  directory = await mkdtemp(join(tmpdir(), 'chronical-live-evaluation-wasm-'));
  const sources = [
    'allocation-observation.c',
    'live-evaluation.c',
    'live-store.c',
    'history-position.c',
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
          '_malloc',
          '_free',
          '_gm_live_store_create',
          '_gm_live_store_reserve',
          '_gm_live_store_parse',
          '_gm_live_store_destroy',
          '_gm_live_admission_receipt',
          '_gm_live_admission_destroy',
          '_gm_live_receipt_row',
          '_gm_live_store_memory',
          '_gm_live_evaluation_create',
          '_gm_live_evaluation_retain',
          '_gm_live_evaluation_destroy',
          '_gm_live_evaluation_info',
          '_gm_live_evaluation_count',
          '_gm_live_evaluation_find',
          '_gm_live_evaluation_read',
          '_gm_live_evaluation_bytes',
          '_gm_live_evaluation_memory',
          '_gm_live_evaluation_observe',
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
  for (const variant of ['scalar', 'simd']) {
    const { instance } = await WebAssembly.instantiate(
      await readFile(result.outFiles[variant]),
      { env: { emscripten_notify_memory_growth: () => {} } }
    );
    const api = instance.exports as unknown as EvaluationExports;
    api._initialize();
    modules.set(variant, api);
  }
});
afterAll(async () => {
  for (const api of modules.values()) {
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_evaluation_memory(), 5)
      )
    ).toEqual(Array(5).fill(0));
    expect(
      Array.from(
        new Float64Array(api.memory.buffer, api.gm_live_store_memory(), 10)
      )
    ).toEqual(Array(10).fill(0));
  }
  context?.dispose();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const expected = (fixture: Fixture): LiveHistoryEvaluation => {
  const time = fixture.time === undefined ? 0 : fixture.time,
    clock = fixture.clock ?? 'event';
  const points: LiveHistoryEvaluation['points'][number][] = [],
    records: LiveHistoryEvaluation['records'][number][] = [];
  let expiredCount = fixture.expired ?? 0;
  for (const row of fixture.rows) {
    const value: PointLiveStorePoint = row.normalized
      ? JSON.parse(JSON.stringify(row.point))
      : row.point;
    const basis =
      value.observedUtcTimeMs ??
      (clock === 'arrival' ? (row.received ?? 2) : (row.event ?? 0));
    const timeless = value.metadata?.timeBasis === 'timeless';
    const instant =
      value.metadata?.kind === 'instant' ||
      value.metadata?.interpolation === 'discrete';
    const end = value.endUtcTimeMs ?? Infinity;
    const expiry = timeless
      ? Infinity
      : instant
        ? basis >= maximumDate
          ? Infinity
          : basis + 1
        : value.metadata?.endInclusive
          ? end >= maximumDate
            ? Infinity
            : end + 1
          : end;
    if (
      (!timeless && fixture.maxAge != null && time! - basis > fixture.maxAge) ||
      time! >= expiry
    ) {
      ++expiredCount;
      continue;
    }
    let selected = {
      id: value.id,
      lng: value.lng,
      lat: value.lat,
      z: value.z,
      attributes: value.attributes,
      ...(value.height ? { height: value.height } : {}),
    };
    let interpolation = null;
    const target: PointLiveStorePoint | undefined =
      row.rightNormalized && row.right
        ? JSON.parse(JSON.stringify(row.right))
        : row.right;
    if (
      target &&
      (row.lifetime ?? 100) === (row.rightLifetime ?? row.lifetime ?? 100) &&
      (value.segment ?? null) === (target.segment ?? null) &&
      (value.metadata?.issuedUtcTimeMs ?? null) ===
        (target.metadata?.issuedUtcTimeMs ?? null) &&
      ['application', 'linear'].includes(
        value.metadata?.interpolation ?? 'application'
      )
    ) {
      const start = fixture.start ?? 0,
        end = fixture.end ?? 10;
      const position = (
        value.metadata?.interpolation === 'linear'
          ? interpolateLinearTemporalPosition
          : interpolateTemporalPosition
      )(value, target, (time! - start) / (end - start));
      if (position) {
        selected = { ...selected, ...position };
        interpolation = { startUtcTimeMs: start, endUtcTimeMs: end };
      }
    }
    points.push(selected);
    records.push({
      id: value.id,
      observedUtcTimeMs: value.observedUtcTimeMs,
      receivedUtcTimeMs: row.received ?? 2,
      ageBasisUtcTimeMs: basis,
      lifetime: row.lifetime ?? 100,
      segment: value.segment ?? null,
      interpolation,
      ...(value.metadata ? { metadata: value.metadata } : {}),
    });
  }
  return {
    utcTimeMs: time,
    complete: true,
    status: points.length
      ? 'ready'
      : fixture.status === 'gap' || fixture.status === 'out-of-range'
        ? fixture.status
        : 'empty',
    points,
    records,
    expiredCount,
    clock,
    generation: 2,
    revision: 7,
    receivedUtcTimeMs: fixture.received === undefined ? 2 : fixture.received,
    eventUtcTimeMs: fixture.event === undefined ? 0 : fixture.event,
    receiptUncertain: false,
    onlyPinned: fixture.onlyPinned ?? false,
  };
};

const read = (
  api: EvaluationExports,
  owner: number,
  slice: readonly [number, number] | null
): LiveHistoryEvaluation => {
  const info = Array.from(
    new Float64Array(api.memory.buffer, api.gm_live_evaluation_info(owner), 15)
  );
  const first = slice?.[0] ?? 0,
    count = slice?.[1] ?? info[3];
  const pointer = api.gm_live_evaluation_read(owner, first, count);
  expect(pointer).not.toBe(0);
  const view = new DataView(api.memory.buffer),
    bytes = new Uint8Array(api.memory.buffer);
  const points: LiveHistoryEvaluation['points'][number][] = [],
    records: LiveHistoryEvaluation['records'][number][] = [];
  for (let index = 0, at = pointer + 8; index < count; ++index) {
    const u32 = (offset: number) => view.getUint32(at + offset, true),
      f64 = (offset: number) => view.getFloat64(at + offset, true);
    let tail = at + 216;
    const id =
      u32(8) === 1
        ? f64(16)
        : decoder.decode(bytes.subarray(tail, tail + u32(12)));
    tail += align(u32(12));
    const segment =
      u32(100) === 0
        ? null
        : u32(100) === 1
          ? f64(88)
          : decoder.decode(bytes.subarray(tail, tail + u32(104)));
    tail += align(u32(104));
    const attributes: Record<string, string | number | boolean | null> = {},
      attributesEnd = tail + u32(136);
    while (tail < attributesEnd) {
      const keyBytes = view.getUint32(tail + 4, true),
        kind = view.getUint32(tail + 8, true),
        valueBytes = view.getUint32(tail + 12, true);
      const key = decoder.decode(
          bytes.subarray(tail + 16, tail + 16 + keyBytes)
        ),
        value = tail + 16 + keyBytes;
      Object.defineProperty(attributes, key, {
        enumerable: true,
        value:
          kind === 1
            ? null
            : kind === 2
              ? bytes[value] !== 0
              : kind === 3
                ? view.getFloat64(value, true)
                : decoder.decode(bytes.subarray(value, value + valueBytes)),
      });
      tail += view.getUint32(tail, true);
    }
    const flags = u32(96);
    points.push({
      id,
      lng: f64(56),
      lat: f64(64),
      z: f64(72),
      attributes,
      ...(flags & 16
        ? {
            height: {
              value: flags & 32 ? f64(80) : null,
              unit: u32(116) ? ('feet' as const) : ('meters' as const),
              reference: context.referenceName(u32(108))!,
              placement: (
                ['absolute', 'clamp-to-terrain', 'relative-to-terrain'] as const
              )[u32(120)],
            },
          }
        : {}),
    });
    records.push({
      id,
      observedUtcTimeMs: flags & 2 ? f64(32) : null,
      receivedUtcTimeMs: f64(144),
      ageBasisUtcTimeMs: f64(152),
      lifetime: f64(160),
      segment,
      interpolation: u32(208)
        ? { startUtcTimeMs: f64(192), endUtcTimeMs: f64(200) }
        : null,
      ...(flags & 64
        ? {
            metadata: {
              kind: (['sample', 'instant', 'interval'] as const)[u32(124)],
              interpolation: (
                ['application', 'linear', 'step', 'discrete'] as const
              )[u32(128)],
              timeBasis: (
                ['source', 'constant', 'arrival', 'timeless'] as const
              )[u32(132)],
              issuedUtcTimeMs: flags & 8 ? f64(48) : null,
              endInclusive: Boolean(flags & 128),
            },
          }
        : {}),
    });
    at += u32(0);
  }
  return {
    utcTimeMs: info[1] ? info[0] : null,
    status: (['ready', 'empty', 'gap', 'out-of-range'] as const)[info[2]],
    points,
    records,
    expiredCount: info[4],
    clock: info[5] ? 'event' : 'arrival',
    generation: info[6],
    revision: info[7],
    receivedUtcTimeMs: info[9] ? info[8] : null,
    eventUtcTimeMs: info[11] ? info[10] : null,
    receiptUncertain: Boolean(info[12]),
    complete: Boolean(info[13]),
    onlyPinned: Boolean(info[14]),
  };
};

it.each(
  ['scalar', 'simd'].flatMap((variant) =>
    fixtures.map((fixture) => ({ variant, fixture, name: fixture.name }))
  )
)('$variant preserves $name', ({ variant, fixture }) => {
  const api = modules.get(variant)!;
  const store = api.gm_live_store_create(1000, 300000, 1),
    scratch = api.malloc(128 + Math.max(1, fixture.rows.length) * 264);
  expect(store && scratch).not.toBe(0);
  let admission = 0,
    owner = 0,
    storeAlive = true;
  try {
    const snapshots = fixture.rows
      .flatMap((row) => [row.point, ...(row.right ? [row.right] : [])])
      .map((point) => ({
        receivedUtcTimeMs: 0,
        eventUtcTimeMs: 0,
        points: [point],
      }));
    if (snapshots.length) {
      const input = encodePointLiveSnapshots(snapshots, context),
        pointer = api.gm_live_store_reserve(store, input.length);
      new Uint8Array(api.memory.buffer, pointer, input.length).set(input);
      admission = api.gm_live_store_parse(store, input.length);
      expect(admission).not.toBe(0);
    }
    new Uint8Array(
      api.memory.buffer,
      scratch,
      128 + Math.max(1, fixture.rows.length) * 264
    ).fill(0);
    const view = new DataView(api.memory.buffer),
      f64 = (offset: number, value: number) =>
        view.setFloat64(scratch + offset, value, true),
      u32 = (offset: number, value: number) =>
        view.setUint32(scratch + offset, value, true);
    const requested = fixture.time === undefined ? 0 : fixture.time,
      received = fixture.received === undefined ? 2 : fixture.received,
      event = fixture.event === undefined ? 0 : fixture.event;
    f64(0, requested ?? 0);
    f64(8, received ?? 0);
    f64(16, event ?? 0);
    view.setBigUint64(scratch + 24, 2n, true);
    view.setBigUint64(scratch + 32, 7n, true);
    u32(40, Number(requested !== null));
    u32(44, Number(received !== null));
    u32(48, Number(event !== null));
    u32(
      52,
      ['ready', 'empty', 'gap', 'out-of-range'].indexOf(
        fixture.status ?? 'ready'
      )
    );
    u32(56, Number(fixture.clock !== 'arrival'));
    u32(60, 1);
    u32(68, Number(fixture.onlyPinned));
    u32(72, fixture.expired ?? 0);
    let receipt = 0;
    for (const [index, candidate] of fixture.rows.entries()) {
      const leftAt = 128 + index * 144,
        rightAt = 128 + fixture.rows.length * 144 + index * 120;
      for (const [endpoint, at] of [
        leftAt,
        ...(candidate.right ? [rightAt] : []),
      ].entries()) {
        expect(
          api.gm_live_receipt_row(
            api.gm_live_admission_receipt(admission, receipt++),
            0,
            scratch + 80
          )
        ).toBe(1);
        u32(at, view.getUint32(scratch + 84, true));
        view.setBigUint64(
          scratch + at + 8,
          BigInt(10 + index + endpoint),
          true
        );
        view.setBigUint64(scratch + at + 16, 2n, true);
        view.setBigUint64(scratch + at + 24, 1n, true);
        f64(at + 56, candidate.received ?? 2);
        f64(at + 64, candidate.event ?? 0);
        u32(at + 88, 1);
        view.setBigUint64(
          scratch + at + 104,
          BigInt(
            endpoint
              ? (candidate.rightLifetime ?? candidate.lifetime ?? 100)
              : (candidate.lifetime ?? 100)
          ),
          true
        );
        u32(at + 112, 1);
        u32(
          at + 116,
          Number(endpoint ? candidate.rightNormalized : candidate.normalized)
        );
      }
      if (candidate.right) u32(leftAt + 120, scratch + rightAt);
      f64(leftAt + 128, fixture.start ?? 0);
      f64(leftAt + 136, fixture.end ?? 10);
    }
    const work = Array.from(
      new Float64Array(api.memory.buffer, api.gm_live_evaluation_observe(1), 6)
    );
    owner = api.gm_live_evaluation_create(
      scratch,
      fixture.rows.length ? scratch + 128 : 0,
      fixture.rows.length,
      fixture.maxAge ?? -1,
      scratch + 112
    );
    expect(new DataView(api.memory.buffer).getInt32(scratch + 112, true)).toBe(
      0
    );
    expect(owner).not.toBe(0);
    if (admission) {
      api.gm_live_admission_destroy(admission);
      admission = 0;
    }
    api.gm_live_store_destroy(store);
    storeAlive = false;
    expect(
      new Float64Array(
        api.memory.buffer,
        api.gm_live_evaluation_observe(0),
        6
      )[4]
    ).toBe(work[4]);
    const actual = read(api, owner, null),
      reference = expected(fixture);
    if (fixture.approximate) {
      for (const [index, value] of actual.points.entries())
        for (const axis of ['lng', 'lat', 'z'] as const)
          expect(value[axis]).toBeCloseTo(reference.points[index][axis], 10);
      expect({ ...actual, points: [] }).toEqual({ ...reference, points: [] });
      expect(
        actual.points.map(({ lng: _lng, lat: _lat, z: _z, ...rest }) => rest)
      ).toEqual(
        reference.points.map(({ lng: _lng, lat: _lat, z: _z, ...rest }) => rest)
      );
    } else expect(actual).toEqual(reference);
    expect(api.gm_live_evaluation_bytes(owner)).toBe(
      BigInt(encoder.encode(JSON.stringify(actual)).length)
    );
    expect(api.gm_live_evaluation_count(owner)).toBe(reference.points.length);
    for (const [index, value] of actual.points.entries()) {
      const encoded =
        typeof value.id === 'string'
          ? encoder.encode(value.id)
          : new Uint8Array();
      const text = encoded.length ? api.malloc(encoded.length) : 0;
      try {
        if (text)
          new Uint8Array(api.memory.buffer, text, encoded.length).set(encoded);
        new Uint8Array(api.memory.buffer, scratch + 80, 24).fill(0);
        const id = new DataView(api.memory.buffer, scratch + 80, 24);
        id.setUint32(0, typeof value.id === 'string' ? 2 : 1, true);
        id.setUint32(4, encoded.length, true);
        id.setFloat64(
          8,
          typeof value.id === 'number' ? (value.id === 0 ? -0 : value.id) : 0,
          true
        );
        id.setUint32(16, text, true);
        expect(api.gm_live_evaluation_find(owner, scratch + 80)).toBe(index);
      } finally {
        if (text) api.free(text);
      }
    }
    if (actual.points.length > 1) {
      const partial = read(api, owner, [1, 1]);
      expect(partial.points).toEqual(actual.points.slice(1, 2));
      expect(partial.records).toEqual(actual.records.slice(1, 2));
    }
    expect(
      api.gm_live_evaluation_read(owner, actual.points.length + 1, 0)
    ).toBe(0);
    expect(api.gm_live_evaluation_retain(owner)).toBe(1);
    api.gm_live_evaluation_destroy(owner);
    expect(read(api, owner, null)).toEqual(actual);
  } finally {
    if (owner) api.gm_live_evaluation_destroy(owner);
    if (admission) api.gm_live_admission_destroy(admission);
    if (storeAlive) api.gm_live_store_destroy(store);
    api.free(scratch);
  }
});
