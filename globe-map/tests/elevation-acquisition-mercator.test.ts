// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
  withFactoryHeightGridAcquisition,
} from '../src/height-grid-factory.ts';
import { createRequestSelection } from '../src/request-selection.ts';
import { createTerrain } from '../src/terrain.ts';
import type { TerrainGridSet, TerrainTileSet } from '../src/terrain-types.ts';
import type { HeightGridTiles } from '../src/height-grid-factory-types.ts';
import { defaultQuality } from '../src/quality.ts';
import { createCamera } from './camera-fixture.ts';
import {
  legacyElevationDemand,
  legacyElevationTileBounds,
  type LegacyDemandBounds,
  type LegacyDemandSettings,
  type LegacyDemandTile,
} from './elevation-demand-legacy-fixture.ts';

interface Case {
  readonly name: string;
  readonly source: LegacyDemandSettings;
  readonly bounds: LegacyDemandBounds;
  readonly target: { z: number; x: number; y: number };
  readonly altitude: number;
}
const cases: Case[] = [];
for (const [z, y] of [
  [6, 11],
  [6, 53],
  [7, 55],
  [9, 137],
  [9, 375],
  [10, 949],
  [0, 0],
  [1, 0],
  [1, 1],
  [5, 0],
  [5, 31],
  [22, 2097151],
  [22, 2097152],
]) {
  const x = Math.floor(2 ** z / 2),
    bounds = legacyElevationTileBounds(z, x, y, 'web-mercator');
  cases.push({
    name: `mercator-${z}-${x}-${y}`,
    source: {
      tilingScheme: 'web-mercator',
      sampleLocation: 'nodes',
      tileSize: 2,
      minZoom: z,
      maxZoom: z,
    },
    bounds,
    target: { z, x, y },
    altitude: Math.max(
      200,
      Math.min(
        10_000_000,
        (((bounds.east - bounds.west) * Math.PI) / 180) *
          6_378_137 *
          Math.cos((((bounds.north + bounds.south) / 2) * Math.PI) / 180)
      )
    ),
  });
}
for (const sampleLocation of ['nodes', 'cell-centers'] as const) {
  const target = { z: 6, x: 64, y: 11 },
    bounds = legacyElevationTileBounds(6, 64, 11, 'equirectangular');
  cases.push({
    name: `equirectangular-${sampleLocation}`,
    source: {
      tilingScheme: 'equirectangular',
      sampleLocation,
      tileSize: 2,
      minZoom: 6,
      maxZoom: 6,
    },
    bounds,
    target,
    altitude: 100000,
  });
}
for (const [z, x, y] of [
  [6, 0, 31],
  [6, 63, 32],
  [22, 0, 0],
  [22, 4194303, 4194303],
]) {
  const bounds = legacyElevationTileBounds(z, x, y, 'web-mercator');
  cases.push({
    name: `date-line-${z}-${x}-${y}`,
    source: {
      tilingScheme: 'web-mercator',
      sampleLocation: 'nodes',
      tileSize: 2,
      minZoom: z,
      maxZoom: z,
    },
    bounds,
    target: { z, x, y },
    altitude: z === 22 ? 200 : 100000,
  });
}
for (const sampleLocation of ['nodes', 'cell-centers'] as const) {
  const north = legacyElevationTileBounds(6, 32, 11, 'web-mercator'),
    south = legacyElevationTileBounds(6, 32, 12, 'web-mercator');
  cases.push({
    name: `adjacent-${sampleLocation}`,
    source: {
      tilingScheme: 'web-mercator',
      sampleLocation,
      tileSize: 2,
      minZoom: 6,
      maxZoom: 6,
    },
    bounds: { ...north, south: south.south },
    target: { z: 6, x: 32, y: 11 },
    altitude: 400000,
  });
}
for (const sampleLocation of ['nodes', 'cell-centers'] as const) {
  cases.push({
    name: `budget-${sampleLocation}`,
    source: {
      tilingScheme: 'web-mercator',
      sampleLocation,
      tileSize: 1024,
      minZoom: 6,
      maxZoom: 6,
    },
    bounds: legacyElevationTileBounds(0, 0, 0, 'web-mercator'),
    target: { z: 6, x: 32, y: 32 },
    altitude: 6000000,
  });
}
for (const minZoom of [0, 2]) {
  cases.push({
    name: `hierarchy-${minZoom}`,
    source: {
      tilingScheme: 'web-mercator',
      sampleLocation: 'nodes',
      tileSize: 2,
      minZoom,
      maxZoom: 10,
    },
    bounds: legacyElevationTileBounds(0, 0, 0, 'web-mercator'),
    target: { z: 10, x: 512, y: 512 },
    altitude: 1000000,
  });
}
const bits = (value: number): string => {
  const buffer = new ArrayBuffer(8),
    view = new DataView(buffer);
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false).toString(16).padStart(16, '0');
};
const key = ({ z, x, y }: { z: number; x: number; y: number }) =>
  `${z}/${x}/${y}`;
const setup = async (wasm: 'scalar' | 'simd', value: Case) => {
  const root = await createHeightGridFactory({ wasm }),
    scope = attachHeightGridFactory(root, undefined, undefined),
    terrain = createTerrain(scope.core, 'sphere'),
    requests = createRequestSelection(scope.core),
    display = requests.add(),
    camera = createCamera(
      scope.core,
      {
        lng: (value.bounds.west + value.bounds.east) / 2,
        lat: (value.bounds.north + value.bounds.south) / 2,
        z: value.altitude,
        bearing: 0,
        pitch: 0,
      },
      800,
      600,
      45
    );
  terrain.set({
    sourceId: 'demand',
    revision: 'coverage',
    verticalReference: 'sphere',
    minimumMeters: 0,
    maximumMeters: 100,
    retainPrevious: false,
    grids: [
      {
        id: 'coverage',
        parentId: null,
        level: 0,
        bounds: value.bounds,
        grid: null,
      },
    ],
  });
  requests.select(
    camera,
    { ...value.source, bounds: value.bounds },
    1,
    defaultQuality,
    terrain.native(),
    [{ id: display, visible: true, mode: 2, heightMeters: 0 }]
  );
  // This explicit query belongs only to the independent test oracle. Both
  // consumers below use exactly the same committed native selection.
  const selection = requests.terrain(display),
    expected = legacyElevationDemand(value.source, value.bounds, selection),
    owner = scope.factory.createAcquisition({
      ...value.source,
      bounds: value.bounds,
    });
  withFactoryHeightGridAcquisition(scope.core, owner, (native) =>
    native.updateRequests(requests.pointer, display)
  );
  return {
    root,
    scope,
    terrain,
    requests,
    display,
    camera,
    selection,
    expected,
    owner,
    close: () => {
      owner.release();
      requests.dispose();
      camera.dispose();
      terrain.dispose();
      scope.dispose();
      root.release();
      expect(scope.core.getElevationMemory().currentBytes).toBe(0);
      expect(scope.core.getHeightGridMemory().descriptors).toBe(0);
    },
  };
};
const collect = (s: Awaited<ReturnType<typeof setup>>): LegacyDemandTile[] => {
  const tiles: LegacyDemandTile[] = [];
  for (;;) {
    s.owner.pump();
    const command = s.owner.command();
    if (!command) break;
    if (command.operation !== 'start')
      throw new Error('Expected START during diagnostic enumeration.');
    tiles.push(command.tile);
    s.owner.start(command.id);
    // Enumeration completes each reservation: no JS row input is supplied, and
    // this no-data generation change is not a demand membership change.
    s.owner.missing(command.id);
    s.owner.settle(command.id);
  }
  return tiles;
};
let output: string;
const results: Record<string, unknown>[] = [];
beforeAll(async () => {
  output = await mkdtemp(join(tmpdir(), 'step19-acquisition-mercator-agent-'));
  const files = [
    'tests/elevation-acquisition-mercator.test.ts',
    'tests/elevation-demand-legacy-fixture.ts',
    'src/request-selection.ts',
    'src/elevation-acquisition.ts',
    'src/height-grid-factory.ts',
    'src/terrain.ts',
    'native/elevation-demand.c',
    'native/elevation-acquisition.c',
    'native/terrain.c',
    'native/terrain.h',
  ];
  for (const entry of await readdir('wasm', { withFileTypes: true }))
    if (entry.isFile()) files.push(join('wasm', entry.name));
  const hashes: Record<string, string> = {};
  for (const file of files) {
    const destination = join(output, 'sources', file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(file, destination);
    hashes[file] = createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  }
  await writeFile(
    join(output, 'before.json'),
    JSON.stringify({ hashes, cases }, null, 2) + '\n'
  );
  console.log(`Mercator acquisition evidence: ${output}`);
});
afterAll(async () => {
  await writeFile(
    join(output, 'results.json'),
    JSON.stringify(results, null, 2) + '\n'
  );
});

it.each(['scalar', 'simd'] as const)(
  'compares %s native Mercator demand with exact legacy XYZ order and budgets',
  async (wasm) => {
    const observations: Record<string, unknown>[] = [];
    const report = {
      gate: 'G1',
      wasm,
      observations,
      differentCoordinates: 0,
      comparedCoordinates: 0,
      adjacentEdges: 0,
    };
    results.push(report);
    for (const value of cases) {
      const s = await setup(wasm, value);
      try {
        const info = s.owner.info(),
          actual = collect(s),
          expected = [...s.expected.tiles].sort((a, b) => a.z - b.z),
          differences: Record<string, unknown>[] = [];
        observations.push({
          name: value.name,
          selection: s.selection,
          expected: s.expected,
          actual,
          initialInfo: info,
          differences,
        });
        expect(s.selection.tiles.length, value.name).toBeGreaterThan(0);
        expect(actual.map(key), value.name).toEqual(expected.map(key));
        expect(info.budget).toBe(s.expected.budget);
        expect(info.limited).toBe(s.expected.limited);
        expect(info.records).toBe(expected.length);
        if (value.name.startsWith('budget-')) {
          expect(info.budget).toBe(4);
          expect(info.limited).toBe(true);
        }
        if (value.name.startsWith('hierarchy-')) {
          expect(info.budget).toBe(64);
          expect(info.limited).toBe(true);
          expect(s.selection.tiles.length).toBeGreaterThan(info.budget);
          expect(s.expected.maximumZoom).toBeLessThan(value.source.maxZoom);
          expect(new Set(actual.map((tile) => tile.z)).size).toBeGreaterThan(1);
        }
        for (let index = 0; index < actual.length; index++) {
          for (const axis of ['west', 'north', 'east', 'south'] as const) {
            const native = actual[index].bounds[axis],
              legacy = expected[index].bounds[axis];
            report.comparedCoordinates++;
            if (bits(native) !== bits(legacy)) {
              report.differentCoordinates++;
              const a = BigInt(`0x${bits(native)}`),
                b = BigInt(`0x${bits(legacy)}`);
              differences.push({
                tile: key(actual[index]),
                axis,
                native,
                legacy,
                nativeBits: bits(native),
                legacyBits: bits(legacy),
                ulp: String(a > b ? a - b : b - a),
              });
            }
            if (
              value.source.tilingScheme === 'equirectangular' ||
              axis === 'west' ||
              axis === 'east'
            )
              expect(bits(native)).toBe(bits(legacy));
            else
              expect(Math.abs(native - legacy)).toBeLessThanOrEqual(
                8 * Number.EPSILON * Math.max(1, Math.abs(legacy))
              );
          }
        }
        for (const a of actual)
          for (const b of actual)
            if (a.z === b.z && a.x === b.x && a.y + 1 === b.y) {
              report.adjacentEdges++;
              expect(bits(a.bounds.south)).toBe(bits(b.bounds.north));
            }
        if (value.name.startsWith('adjacent-')) {
          const adjacent = [...actual].sort((a, b) => a.y - b.y);
          expect(adjacent.map(key)).toEqual(['6/32/11', '6/32/12']);
          expect(bits(adjacent[0].bounds.south)).toBe(
            bits(adjacent[1].bounds.north)
          );
        }
        expect(s.owner.info().unsettled).toBe(0);
      } finally {
        s.close();
      }
    }
    await writeFile(
      join(output, `${wasm}-demand.json`),
      JSON.stringify(report, null, 2) + '\n'
    );
    console.info(
      JSON.stringify({
        gate: 'G1',
        wasm,
        cases: observations.length,
        comparedCoordinates: report.comparedCoordinates,
        differentCoordinates: report.differentCoordinates,
        adjacentEdges: report.adjacentEdges,
      })
    );
    // Host libm differences are recorded by the separate native demand probe.
    // This WASM gate requires exact old-JS bounds, without widening admission.
    expect(report.differentCoordinates).toBe(0);
    expect(report.adjacentEdges).toBeGreaterThanOrEqual(2);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retains %s old array terrain at the actual native command bounds across missing and all-missing retries',
  async (wasm) => {
    const observations: Record<string, unknown>[] = [],
      report = { gate: 'G3', wasm, observations };
    results.push(report);
    for (const value of cases.filter(
      (value) =>
        value.source.tileSize === 2 && !value.name.startsWith('hierarchy-')
    )) {
      const s = await setup(wasm, value);
      let missing: HeightGridTiles | undefined,
        valid: HeightGridTiles | undefined,
        empty: HeightGridTiles | undefined;
      try {
        const actual = collect(s),
          expected = [...s.expected.tiles].sort((a, b) => a.z - b.z),
          first = expected[0],
          position = new Float64Array([
            (first.bounds.west + first.bounds.east) / 2,
            (first.bounds.west + first.bounds.east) / 2,
            first.bounds.north,
            (first.bounds.north + first.bounds.south) / 2,
          ]),
          array: TerrainGridSet = {
            sourceId: 'dem',
            revision: 'legacy',
            verticalReference: 'sphere',
            minimumMeters: 0,
            maximumMeters: 100,
            retainPrevious: true,
            grids: expected.map((tile) => ({
              id: key(tile),
              parentId: null,
              level: tile.z,
              bounds: tile.bounds,
              grid: {
                sourceId: 'dem',
                id: key(tile),
                revision: 'legacy',
                verticalReference: 'sphere',
                unit: 'meters',
                width: 2,
                height: 2,
                tilingScheme: value.source.tilingScheme,
                sampleLocation: value.source.sampleLocation,
                halo: 0,
                bounds: tile.bounds,
                values: new Float32Array(4).fill(42),
                validity: new Uint8Array(4).fill(1),
              },
            })),
          },
          opaque = (
            tiles: HeightGridTiles,
            revision: string
          ): TerrainTileSet => ({
            sourceId: 'dem',
            revision,
            verticalReference: 'sphere',
            minimumMeters: 0,
            maximumMeters: 100,
            retainPrevious: true,
            bounds: value.bounds,
            tiles,
          });
        s.terrain.set(array);
        const original = s.terrain.sample(position),
          acceptedKey = s.scope.core.api.gm_terrain_entry_key(
            s.terrain.native(),
            1,
            first.z,
            first.x,
            first.y
          );
        expect(original.statuses).toEqual(new Uint8Array([1, 1]));
        expect(original.heights[0]).toBe(42);
        expect(s.terrain.state.getSnapshot()).toMatchObject({
          minimumMeters: 42,
          maximumMeters: 42,
        });
        expect(acceptedKey).toBeGreaterThan(0);
        const candidate = s.owner.createTiles(null);
        missing = candidate.tiles;
        while (!missing.step(16384)) {}
        const before = s.terrain.state.getSnapshot(),
          bytes = s.scope.core.getElevationMemory().currentBytes,
          exact = actual.every((tile, index) =>
            (['west', 'north', 'east', 'south'] as const).every(
              (axis) =>
                bits(tile.bounds[axis]) === bits(expected[index].bounds[axis])
            )
          );
        let rejected = false;
        try {
          s.terrain.set(opaque(missing, `missing-${candidate.generation}`));
        } catch {
          rejected = true;
        }
        observations.push({
          name: value.name,
          actual,
          expected,
          exactBounds: exact,
          rejected,
          acceptedKey,
          original: {
            heights: [...original.heights],
            heightBits: [...original.heights].map(bits),
            statuses: [...original.statuses],
          },
        });
        if (rejected) {
          expect(s.terrain.state.getSnapshot()).toBe(before);
          expect(s.scope.core.getElevationMemory().currentBytes).toBe(bytes);
          expect(s.terrain.sample(position)).toEqual(original);
        } else {
          expect(s.terrain.sample(position)).toEqual({
            heights: original.heights,
            statuses: new Uint8Array([4, 4]),
          });
        }
        // Any observed mismatch remains a cutover blocker, even though native
        // admission correctly rejects it and preserves the accepted terrain.
        expect(exact, value.name).toBe(true);
        expect(rejected, value.name).toBe(false);
        expect(
          s.scope.core.api.gm_terrain_entry_key(
            s.terrain.native(),
            1,
            first.z,
            first.x,
            first.y
          )
        ).toBe(acceptedKey);
        const fill = (height: number | null) => {
          s.owner.retry();
          for (;;) {
            s.owner.pump();
            const command = s.owner.command();
            if (!command) break;
            if (command.operation !== 'start')
              throw new Error('Expected a retry START.');
            s.owner.start(command.id);
            const text =
                height === null
                  ? 'e,e\ne,e'
                  : `${height},${height}\n${height},${height}`,
              input = new TextEncoder().encode(text),
              decoder = s.scope.factory.createTxt(2, 2, input.length);
            try {
              decoder.write(input);
              while (!decoder.step(65536, 16384)) {}
              const raw = decoder.take();
              try {
                s.owner.success(command.id, raw);
              } finally {
                raw.release();
              }
              s.owner.settle(command.id);
            } finally {
              decoder.release();
            }
          }
        };
        fill(70);
        valid = s.owner.createTiles(missing).tiles;
        while (!valid.step(16384)) {}
        s.terrain.set(opaque(valid, 'native-valid'));
        const native = s.terrain.sample(position);
        expect(native.heights[0]).toBe(70);
        expect(native.statuses).toEqual(new Uint8Array([1, 1]));
        fill(null);
        empty = s.owner.createTiles(valid).tiles;
        while (!empty.step(16384)) {}
        s.terrain.set(opaque(empty, 'native-all-missing'));
        expect(s.terrain.sample(position)).toEqual({
          heights: native.heights,
          statuses: new Uint8Array([4, 4]),
        });
        expect(s.owner.info()).toMatchObject({
          ready: 0,
          noData: actual.length,
        });
        Object.assign(observations[observations.length - 1], {
          nativeRetryHeights: [...native.heights],
          nativeRetryHeightBits: [...native.heights].map(bits),
          final: s.terrain.state.getSnapshot(),
          owner: s.owner.info(),
        });
      } finally {
        empty?.release();
        valid?.release();
        missing?.release();
        s.close();
      }
    }
    await writeFile(
      join(output, `${wasm}-retention.json`),
      JSON.stringify(report, null, 2) + '\n'
    );
    console.info(
      JSON.stringify({
        gate: 'G3',
        wasm,
        cases: observations.length,
        exactBounds: true,
        arrayMissingRetained: true,
        nativeAllMissingRetained: true,
        positionsPerCase: 2,
      })
    );
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s a controlled one-ULP Mercator retention change without changing the accepted terrain',
  async (wasm) => {
    const value = cases.find((value) => value.name === 'mercator-6-32-11')!,
      s = await setup(wasm, value),
      original = value.bounds,
      storage = new ArrayBuffer(8),
      word = new DataView(storage);
    word.setFloat64(0, original.north, false);
    word.setBigUint64(0, word.getBigUint64(0, false) + 1n, false);
    const changed = { ...original, north: word.getFloat64(0, false) },
      input = new TextEncoder().encode('e,e\ne,e'),
      decoder = s.scope.factory.createTxt(2, 2, input.length);
    let tiles: HeightGridTiles | undefined;
    try {
      s.terrain.set({
        sourceId: 'dem',
        revision: 'legacy',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 100,
        retainPrevious: true,
        grids: [
          {
            id: key(value.target),
            parentId: null,
            level: 6,
            bounds: original,
            grid: {
              sourceId: 'dem',
              id: key(value.target),
              revision: 'legacy',
              verticalReference: 'sphere',
              unit: 'meters',
              width: 2,
              height: 2,
              tilingScheme: 'web-mercator',
              sampleLocation: 'nodes',
              halo: 0,
              bounds: original,
              values: new Float32Array(4).fill(42),
              validity: new Uint8Array(4).fill(1),
            },
          },
        ],
      });
      decoder.write(input);
      while (!decoder.step(65536, 16384)) {}
      const raw = decoder.take();
      try {
        // The candidate descriptor itself matches its changed bounds. Rejection
        // therefore exercises the old retained entry, not a malformed grid.
        tiles = s.scope.factory.createTiles(
          {
            width: 2,
            height: 2,
            tilingScheme: 'web-mercator',
            sampleLocation: 'nodes',
          },
          [{ ...value.target, bounds: changed, samples: raw }],
          null
        );
      } finally {
        raw.release();
      }
      while (!tiles.step(16384)) {}
      const accepted = s.terrain.state.getSnapshot(),
        memory = s.scope.core.getElevationMemory().currentBytes,
        position = new Float64Array([
          (original.west + original.east) / 2,
          (original.north + original.south) / 2,
        ]),
        before = s.terrain.sample(position),
        acceptedKey = s.scope.core.api.gm_terrain_entry_key(
          s.terrain.native(),
          1,
          6,
          32,
          11
        ),
        candidate: TerrainTileSet = {
          sourceId: 'dem',
          revision: 'controlled-ulp',
          verticalReference: 'sphere',
          minimumMeters: 0,
          maximumMeters: 100,
          retainPrevious: true,
          bounds: changed,
          tiles,
        };
      expect(() => s.terrain.set(candidate)).toThrow();
      expect(s.terrain.state.getSnapshot()).toBe(accepted);
      expect(s.terrain.sample(position)).toEqual(before);
      expect(s.scope.core.getElevationMemory().currentBytes).toBe(memory);
      expect(
        s.scope.core.api.gm_terrain_entry_key(s.terrain.native(), 1, 6, 32, 11)
      ).toBe(acceptedKey);
      s.terrain.set({ ...candidate, retainPrevious: false });
      expect(s.terrain.sample(position).statuses[0]).toBe(2);
      results.push({
        gate: 'G3-controlled-difference',
        wasm,
        origin:
          'One ULP deliberately injected; not an observed JS/WASM difference.',
        original,
        changed,
        originalBits: bits(original.north),
        changedBits: bits(changed.north),
        oldHeight: before.heights[0],
        oldHeightBits: bits(before.heights[0]),
        rejectedWithRetention: true,
        acceptedWithoutRetention: true,
      });
    } finally {
      tiles?.release();
      decoder.release();
      s.close();
    }
  }
);
