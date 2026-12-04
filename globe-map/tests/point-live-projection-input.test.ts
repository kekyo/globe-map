// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import { createPointLiveProjectionEncoder } from '../src/point-live-projection-input.ts';
import type { PointLiveProjectionChange } from '../src/point-live-projection-types.ts';
import type { PointHistoryPoint } from '../src/point-history-types.ts';

let heights: ReturnType<typeof createPointHeightContext>;
beforeAll(async () => {
  heights = createPointHeightContext(await createCore('scalar'), 'sphere');
});
afterAll(() => heights.dispose());

// Read the native wire contract independently of the generated encoder constants.
const read = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, size: number) =>
    new TextDecoder().decode(bytes.subarray(at, at + size));
  const rows = [];
  expect(view.getUint32(4, true)).toBe(0);
  let at = 8;
  for (let index = 0; index < view.getUint32(0, true); index++) {
    const size = view.getUint32(at, true),
      idLength = view.getUint32(at + 12, true);
    const segmentType = view.getUint32(at + 32, true),
      segmentLength = view.getUint32(at + 36, true);
    const segmentAt = at + 112 + Math.ceil(idLength / 8) * 8;
    const attributesAt = segmentAt + Math.ceil(segmentLength / 8) * 8;
    const attributes: Record<string, unknown> = {};
    const end = attributesAt + view.getUint32(at + 96, true);
    for (
      let attribute = attributesAt;
      attribute < end;
      attribute += view.getUint32(attribute, true)
    ) {
      const nameLength = view.getUint32(attribute + 4, true),
        type = view.getUint32(attribute + 8, true);
      const valueLength = view.getUint32(attribute + 12, true),
        valueAt = attribute + 16 + nameLength;
      Object.defineProperty(attributes, text(attribute + 16, nameLength), {
        value:
          type === 1
            ? null
            : type === 2
              ? Boolean(bytes[valueAt])
              : type === 3
                ? view.getFloat64(valueAt, true)
                : text(valueAt, valueLength),
        enumerable: true,
      });
    }
    expect(end).toBe(at + size);
    expect(view.getUint32(at + 100, true)).toBe(0);
    rows.push({
      op: view.getUint32(at + 4, true),
      id:
        view.getUint32(at + 8, true) === 1
          ? view.getFloat64(at + 16, true)
          : text(at + 112, idLength),
      lifetime: view.getFloat64(at + 24, true),
      segment:
        segmentType === 0
          ? null
          : segmentType === 1
            ? view.getFloat64(at + 40, true)
            : text(segmentAt, segmentLength),
      lng: view.getFloat64(at + 48, true),
      lat: view.getFloat64(at + 56, true),
      z: view.getFloat64(at + 64, true),
      height: view.getFloat64(at + 72, true),
      heightFlags: view.getUint32(at + 80, true),
      reference: view.getUint32(at + 84, true),
      unit: view.getUint32(at + 88, true),
      placement: view.getUint32(at + 92, true),
      attributes,
      version: view.getFloat64(at + 104, true),
    });
    at += size;
  }
  expect(at).toBe(bytes.length);
  return rows;
};

const point = (id: string | number = 'a'): PointHistoryPoint => ({
  id,
  lng: 170,
  lat: -30,
  z: 12,
  attributes: {},
});
const upsert = (
  value = point(),
  segment: string | number | null = null
): PointLiveProjectionChange => ({
  id: value.id,
  point: value,
  record: { lifetime: 1, segment },
});

it('preserves typed identities, segment values, UTF-8 and complete scalar attributes in the native wire', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const attributes = JSON.parse(
    '{"空🌏":"値🌸","bool":true,"none":null,"number":-3.5,"zero":-0,"__proto__":"own","":false}'
  );
  const rows = read(
    encoder.encode([
      upsert({ ...point('点🌏'), attributes }, '経路🌸'),
      upsert(point(-0), -0),
      upsert(point('0'), '0'),
      upsert(point(''), null),
    ])
  );
  expect(rows[0]).toMatchObject({
    op: 0,
    id: '点🌏',
    lifetime: 1,
    segment: '経路🌸',
    lng: 170,
    lat: -30,
    z: 12,
    attributes,
    heightFlags: 0,
  });
  expect(Object.is(rows[0].attributes.zero, -0)).toBe(true);
  expect(Object.is(rows[1].id, -0)).toBe(true);
  expect(Object.is(rows[1].segment, -0)).toBe(true);
  expect(rows[2]).toMatchObject({ id: '0', segment: '0' });
  expect(rows[3]).toMatchObject({ id: '', segment: null });
  expect(rows.map((row) => row.version)).toEqual([1, 2, 3, 4]);
});

it('uses the existing height context and distinguishes absent height, omitted value and measured zero', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const height = {
    value: null,
    unit: 'feet',
    reference: 'source-datum',
    placement: 'relative-to-terrain',
  } as const;
  const rows = read(
    encoder.encode([
      upsert(point()),
      upsert({ ...point(), height }),
      upsert({ ...point(), height: { ...height, value: -0 } }),
      upsert({
        ...point(),
        height: {
          value: 40,
          unit: 'meters',
          reference: 'unknown',
          placement: 'clamp-to-terrain',
        },
      }),
    ])
  );
  expect(rows[0]).toMatchObject({
    heightFlags: 0,
    height: 0,
    reference: 0,
    unit: 0,
    placement: 0,
  });
  expect(rows[1]).toMatchObject({
    heightFlags: 1,
    height: 0,
    reference: heights.referenceId('source-datum'),
    unit: 1,
    placement: 2,
  });
  expect(rows[2].heightFlags).toBe(3);
  expect(Object.is(rows[2].height, -0)).toBe(true);
  expect(rows[3]).toMatchObject({
    heightFlags: 3,
    height: 40,
    reference: 0xffffffff,
    unit: 0,
    placement: 1,
  });
});

it('writes deletes with only their identity and accepts an empty change list', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const bytes = encoder.encode([
    { id: '削除', point: null, record: null },
    { id: 7, point: null, record: null },
  ]);
  const rows = read(bytes);
  expect(rows.map((row) => row.id)).toEqual(['削除', 7]);
  for (const row of rows)
    expect(row).toMatchObject({
      op: 1,
      lifetime: 0,
      segment: null,
      lng: 0,
      lat: 0,
      z: 0,
      height: 0,
      heightFlags: 0,
      reference: 0,
      unit: 0,
      placement: 0,
      attributes: {},
      version: 0,
    });
  expect(encoder.encode([])).toEqual(new Uint8Array(8));
});

it('keeps observation identity without retaining a numeric snapshot or caller-owned bytes', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const observed = { ...point(), attributes: { value: 1 } };
  const first = encoder.encode([upsert(observed)]);
  observed.lng = 22;
  observed.attributes.value = 5;
  const second = encoder.encode([upsert(observed)]);
  const replacement = encoder.encode([upsert({ ...observed })]);
  expect(read(first)[0]).toMatchObject({
    version: 1,
    lng: 170,
    attributes: { value: 1 },
  });
  expect(read(second)[0]).toMatchObject({
    version: 1,
    lng: 22,
    attributes: { value: 5 },
  });
  expect(read(replacement)[0].version).toBe(2);
});

it.each([
  { id: NaN, point: null, record: null },
  { id: Infinity, point: null, record: null },
  { id: '\ud800', point: null, record: null },
  { ...upsert(), point: { ...point(), id: 'other' } },
  { ...upsert(), point: { ...point(), lng: Infinity } },
  { ...upsert(), point: { ...point(), lng: undefined } },
  { ...upsert(), point: { ...point(), lat: null } },
  { ...upsert(), point: { ...point(), z: '3' } },
  { ...upsert(), point: { ...point(), lat: 91 } },
  { ...upsert(), point: { ...point(), z: NaN } },
  { ...upsert(), point: null },
  { ...upsert(), record: null },
  { ...upsert(), record: { lifetime: 0, segment: null } },
  { ...upsert(), record: { lifetime: 1.5, segment: null } },
  {
    ...upsert(),
    record: { lifetime: Number.MAX_SAFE_INTEGER + 1, segment: null },
  },
  { ...upsert(), record: { lifetime: 1, segment: Infinity } },
  { ...upsert(), record: { lifetime: 1, segment: '\udfff' } },
  { ...upsert(), point: { ...point(), attributes: { value: {} } } },
  { ...upsert(), point: { ...point(), attributes: undefined } },
  { ...upsert(), point: { ...point(), attributes: { value: NaN } } },
  { ...upsert(), point: { ...point(), attributes: { value: '\ud800' } } },
  { ...upsert(), point: { ...point(), attributes: { '\ud800': 'value' } } },
  {
    ...upsert(),
    point: {
      ...point(),
      height: {
        value: NaN,
        unit: 'meters',
        reference: 'sphere',
        placement: 'absolute',
      },
    },
  },
  {
    ...upsert(),
    point: {
      ...point(),
      height: {
        value: 1,
        unit: 'yards',
        reference: 'sphere',
        placement: 'absolute',
      },
    },
  },
] as unknown as PointLiveProjectionChange[])(
  'rejects malformed input before returning any native buffer (%#)',
  (invalid) => {
    const encoder = createPointLiveProjectionEncoder(heights);
    const accepted = upsert();
    expect(() => encoder.encode([accepted, invalid])).toThrow();
    expect(read(encoder.encode([accepted]))[0].version).toBe(1);
  }
);

it('bounds the input count and the complete packed buffer size', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const maximum = encoder.encode(
    Array.from({ length: 100_000 }, (_, id) => ({
      id,
      point: null,
      record: null,
    }))
  );
  expect(new DataView(maximum.buffer).getUint32(0, true)).toBe(100_000);
  expect(maximum.length).toBe(8 + 112 * 100_000);
  expect(() => encoder.encode(Array(100_001).fill(upsert()))).toThrow(
    /100.?000|limit|capacity/i
  );
  expect(() =>
    encoder.encode([
      { id: 'x'.repeat(64 * 1024 * 1024), point: null, record: null },
    ])
  ).toThrow(/64 MiB|limit|capacity/i);
});

it('accepts finite large coordinates, boundary latitudes and original metadata fields outside the projection', () => {
  const encoder = createPointLiveProjectionEncoder(heights);
  const change = {
    id: 'a',
    point: { ...point(), lng: Number.MAX_VALUE, lat: 90, z: -Number.MAX_VALUE },
    record: {
      lifetime: Number.MAX_SAFE_INTEGER,
      segment: null,
      observedUtcTimeMs: 100,
    },
  };
  expect(read(encoder.encode([change]))[0]).toMatchObject({
    lng: Number.MAX_VALUE,
    lat: 90,
    z: -Number.MAX_VALUE,
    lifetime: Number.MAX_SAFE_INTEGER,
  });
});
