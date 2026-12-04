// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { BinaryReader, BinaryWriter } from '@bufbuild/protobuf/wire';
import {
  decodeMvtLayer,
  indexMvtPointFeatures,
  indexMvtTile,
} from '../src/mvt-decoding.ts';

it('decodes the Tokyo Bay ocean with its three islands and original buffered coordinates', async () => {
  // Recorded OpenMapTiles response. Map data © OpenStreetMap contributors, https://www.openstreetmap.org/copyright
  const bytes = await readFile(
    new URL('./fixtures/mvt/tokyo-bay.mvt', import.meta.url)
  );
  const block = indexMvtTile(bytes).get('water');
  const { part, originalIds } = decodeMvtLayer(
    block,
    { z: 11, x: 1819, y: 807 },
    'water'
  );
  const { features, paths, space, coordinates } = part.data;
  expect(space).toEqual({
    projection: 'web-mercator',
    z: 11,
    x: 1819,
    y: 807,
    extent: 4096,
  });
  expect(part.data.clipToTile).toBe(true);
  const ocean = features.findIndex((f) => originalIds.get(f.id) === 13810);
  const rings = paths.filter((p) => p.feature === ocean);
  expect(rings.map((p) => p.kind)).toEqual(['outer', 'hole', 'hole', 'hole']);
  expect(features[ocean].properties.class).toBe('ocean');
  expect(coordinates).toContain(-64);
});

it('retains every supported geometry of an arbitrary named layer and its multipart point membership', async () => {
  const bytes = await readFile(
    new URL('./fixtures/mvt/survey.mvt', import.meta.url)
  );
  const blocks = indexMvtTile(bytes);
  const tile = { z: 0, x: 0, y: 0 };
  const { part, points, originalIds } = decodeMvtLayer(
    blocks.get('survey areas'),
    tile,
    'survey areas'
  );
  expect([...originalIds.values()]).toEqual([9, 10, 11]);
  expect(points.map((p) => p.id)).toEqual(part.data.features[0].pointIds);
  expect(points).toHaveLength(2);
  expect(part.data.paths.map((p) => p.kind)).toEqual([
    'line',
    'line',
    'outer',
    'hole',
    'outer',
  ]);
  expect(
    decodeMvtLayer(blocks.get('water'), tile, 'water').part.data.features[0]
      .properties
  ).toEqual({ ele: 375 });
  expect(
    decodeMvtLayer(blocks.get('missing'), tile, 'missing').part.data.features
  ).toEqual([]);
});

it('keeps 64-bit IDs and attributes exact and assigns shared edge points to a single tile', () => {
  const max = 0xffff_ffff_ffff_ffffn;
  const points = new BinaryWriter()
    .uint32(8)
    .uint64(max)
    .uint32(18)
    .bytes(Uint8Array.of(0, 0))
    .uint32(24)
    .uint32(1)
    // MoveTo (0, 8), then (16, 8), in a tile with extent 16.
    .uint32(34)
    .bytes(Uint8Array.of(17, 0, 16, 32, 0))
    .finish();
  const attribute = new BinaryWriter().uint32(40).uint64(max).finish();
  const layer = new BinaryWriter()
    .uint32(120)
    .uint32(2)
    .uint32(10)
    .string('pins')
    // An unsupported record still has a wire ordinal.
    .uint32(18)
    .bytes(Uint8Array.of(24, 4))
    .uint32(40)
    .uint32(16)
    .uint32(18)
    .bytes(points)
    .uint32(26)
    .string('serial')
    .uint32(34)
    .bytes(attribute)
    .finish();
  const tiles = [0, 1].map((x) =>
    decodeMvtLayer(layer, { z: 1, x, y: 0 }, 'pins')
  );
  for (const tile of tiles) {
    const feature = tile.part.data.features[0];
    expect(tile.originalIds.get(feature.id)).toBe(max);
    expect(feature.properties.serial).toBe(max);
    const point = indexMvtPointFeatures(layer, tile.part.data.space!)(layer, 0);
    expect(point).toEqual({ id: feature.id, properties: { serial: max } });
    expect(point.id).toMatch(/\/1$/);
    expect(feature.pointIds).toEqual([tile.points[0].id]);
  }
  expect(tiles.flatMap((tile) => tile.points.map((p) => p.lng))).toEqual([
    -180, 0,
  ]);
  expect(tiles[0].points[0].id).not.toBe(tiles[1].points[0].id);
});

it('rejects nonfinite attributes used by a resident feature', () => {
  const point = new BinaryWriter()
    .uint32(18)
    .bytes(Uint8Array.of(0, 0))
    .uint32(24)
    .uint32(1)
    .uint32(34)
    .bytes(Uint8Array.of(9, 2, 2))
    .finish();
  const value = new BinaryWriter().uint32(25).double(NaN).finish();
  const block = new BinaryWriter()
    .uint32(120)
    .uint32(2)
    .uint32(18)
    .bytes(point)
    .uint32(26)
    .string('height')
    .uint32(34)
    .bytes(value)
    .finish();
  expect(() => decodeMvtLayer(block, { z: 0, x: 0, y: 0 }, 'points')).toThrow(
    /attribute/
  );
  const corrected = new BinaryWriter()
    .uint32(120)
    .uint32(2)
    .uint32(18)
    .bytes(Uint8Array.from([...point, 18, 2, 0, 1]))
    .uint32(26)
    .string('height')
    .uint32(34)
    .bytes(value)
    .uint32(34)
    .bytes(new BinaryWriter().uint32(25).double(48).finish())
    .finish();
  expect(
    decodeMvtLayer(corrected, { z: 0, x: 0, y: 0 }, 'points').part.data
      .features[0].properties.height
  ).toBe(48);
});

it('reads a feature header once while joining packed and unpacked fields in wire order', () => {
  const point = new BinaryWriter()
    .uint32(34)
    .bytes(Uint8Array.of(17, 2))
    .uint32(16)
    .uint32(0)
    .uint32(32)
    .uint32(4)
    .uint32(24)
    .uint32(1)
    .uint32(18)
    .bytes(Uint8Array.of(0))
    .uint32(34)
    .bytes(Uint8Array.of())
    .uint32(34)
    .bytes(Uint8Array.of(4, 6))
    .finish();
  const block = new BinaryWriter()
    .uint32(120)
    .uint32(2)
    .uint32(18)
    .bytes(point)
    .uint32(26)
    .string('name')
    .uint32(34)
    .bytes(new BinaryWriter().uint32(10).string('駅').finish())
    .finish();
  const tags = vi.spyOn(BinaryReader.prototype, 'tag');
  try {
    const data = decodeMvtLayer(block, { z: 0, x: 0, y: 0 }, 'poi');
    expect([...data.tilePoints]).toEqual([0, 1, 2, 0, 3, 5]);
    expect(data.part.data.features[0].properties.name).toBe('駅');
    // Only the feature has a field 3 with wire type 0 (geometry type).
    expect(
      tags.mock.results.filter(
        ({ value }) => value?.[0] === 3 && value[1] === 0
      )
    ).toHaveLength(1);
  } finally {
    tags.mockRestore();
  }
});

it('decodes dense polygon coordinates without staging a second full vertex array', async () => {
  const bytes = await readFile(
    new URL('./fixtures/mvt/tokyo-bay.mvt', import.meta.url)
  );
  const block = indexMvtTile(bytes).get('water');
  const at = { z: 11, x: 1819, y: 807 };
  const copies = vi.spyOn(Float64Array, 'from');
  try {
    const { part, tilePoints } = decodeMvtLayer(block, at, 'water');
    const { coordinates, paths } = part.data;
    expect(coordinates.length).toBeGreaterThan(100);
    expect(coordinates.byteLength).toBe(coordinates.buffer.byteLength);
    for (const path of paths) {
      const last = (path.start + path.count - 1) * 3;
      expect(coordinates.subarray(last, last + 3)).toEqual(
        coordinates.subarray(path.start * 3, path.start * 3 + 3)
      );
    }
    const reopened = decodeMvtLayer(block, at, 'water', {
      coordinates,
      tilePoints,
    });
    expect(reopened.part.data.coordinates).toBe(coordinates);
    expect(reopened.part.data.paths).toEqual(paths);
    expect(
      copies.mock.calls.filter(
        ([src]) => Array.isArray(src) && src.length >= coordinates.length
      )
    ).toHaveLength(0);
  } finally {
    copies.mockRestore();
  }
});

it('decodes dense layers without creating byte views for every feature and packed field', () => {
  // One line with a multi-byte x delta, split between two packed fields.
  const line = [24, 2, 34, 3, 9, 2, 4, 34, 4, 10, 128, 1, 6];
  const count = 256;
  const block = Uint8Array.from([
    120,
    2,
    ...Array.from({ length: count }, () => [18, line.length, ...line]).flat(),
  ]);
  const views = vi.spyOn(Uint8Array.prototype, 'subarray');
  try {
    const tile = decodeMvtLayer(block, { z: 0, x: 0, y: 0 }, 'streets');
    const created = views.mock.calls.length;
    expect(tile.featureCount).toBe(count);
    expect([...tile.part.data.coordinates.slice(-6)]).toEqual([
      1,
      2,
      NaN,
      65,
      5,
      NaN,
    ]);
    expect(created).toBeLessThan(count);
  } finally {
    views.mockRestore();
  }
});

it.each(
  [
    // A truncated varint must not consume the tag of the next packed field.
    [18, 9, 24, 1, 34, 2, 9, 128, 34, 1, 0],
    // The geometry's length must fit in the feature even if there are more layer bytes.
    [18, 6, 24, 1, 34, 3, 9, 2, 40, 16],
    // An unknown field with a mismatched wire type also ends at the feature boundary.
    [18, 9, 24, 1, 34, 3, 9, 2, 2, 26, 1, 40, 16],
  ].map((fields) => ({ fields }))
)(
  'rejects truncated field $fields without borrowing bytes from its neighbour',
  ({ fields }) => {
    expect(() =>
      decodeMvtLayer(
        Uint8Array.of(120, 2, ...fields),
        { z: 0, x: 0, y: 0 },
        'poi'
      )
    ).toThrow();
  }
);
