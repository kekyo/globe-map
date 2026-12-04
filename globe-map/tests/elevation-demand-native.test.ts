// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  legacyElevationDemand,
  legacyElevationTileBounds,
  type LegacyDemandSettings,
  type LegacyDemandBounds,
  type LegacyDemandTile,
} from './elevation-demand-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
const world: LegacyDemandBounds = {
  west: -180,
  north: 90,
  east: 180,
  south: -90,
};
interface Case {
  readonly name: string;
  readonly source: LegacyDemandSettings;
  readonly bounds: LegacyDemandBounds;
  readonly selection: { tiles: LegacyDemandTile[]; limited: boolean };
}
interface Output {
  readonly index: number;
  readonly budget: number;
  readonly limited: number;
  readonly maximumZoom: number;
  readonly tiles: {
    z: number;
    x: number;
    y: number;
    bounds: number[];
    bits: string[];
  }[];
}
const cases: Case[] = [];
const source = (
  scheme: LegacyDemandSettings['tilingScheme']
): LegacyDemandSettings => ({
  tilingScheme: scheme,
  sampleLocation: 'cell-centers',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 22,
});
const tile = (
  settings: LegacyDemandSettings,
  z: number,
  x: number,
  y: number
): LegacyDemandTile => ({
  z,
  x,
  y,
  bounds: legacyElevationTileBounds(z, x, y, settings.tilingScheme),
});
const add = (
  name: string,
  settings: LegacyDemandSettings,
  tiles: LegacyDemandTile[],
  limited: boolean,
  bounds: LegacyDemandBounds
) => {
  cases.push({
    name,
    source: { ...settings },
    bounds: { ...bounds },
    selection: { tiles, limited },
  });
};
for (const scheme of ['web-mercator', 'equirectangular'] as const) {
  const settings = source(scheme);
  add(`${scheme}-empty`, settings, [], false, world);
  add(`${scheme}-empty-limited`, settings, [], true, world);
  add(`${scheme}-root`, settings, [tile(settings, 0, 0, 0)], false, world);
  add(
    `${scheme}-duplicates`,
    settings,
    Array.from({ length: 100 }, () => tile(settings, 2, 3, 1)),
    false,
    world
  );
  for (const minZoom of [0, 5, 8]) {
    const leaves = Array.from({ length: 256 }, (_, i) =>
      tile(settings, 8, i, 128)
    );
    add(
      `${scheme}-whole-region-${minZoom}`,
      { ...settings, minZoom },
      leaves,
      false,
      world
    );
  }
  for (const sampleLocation of ['nodes', 'cell-centers'] as const)
    for (const tileSize of [2, 276, 277, 280, 281, 1024])
      for (const count of [64, 65])
        add(
          `${scheme}-${sampleLocation}-${tileSize}-${count}`,
          { ...settings, sampleLocation, tileSize, minZoom: 8, maxZoom: 8 },
          Array.from({ length: count }, (_, i) => tile(settings, 8, i, 128)),
          false,
          world
        );
  // Fixed-capacity output must still see late high-zoom leaves and invalid tails.
  for (const count of [512, 1024])
    add(
      `${scheme}-large-input-${count}`,
      settings,
      Array.from({ length: count }, (_, i) => tile(settings, 10, i, 512)),
      false,
      world
    );
  for (let z = 1; z <= 22; z++) {
    const side = 2 ** z,
      columns = side * (scheme === 'equirectangular' ? 2 : 1);
    add(
      `${scheme}-latitude-edges-${z}`,
      { ...settings, minZoom: z },
      [0, 1, side / 2 - 1, side / 2, side - 2, side - 1].map((y, i) =>
        tile(settings, z, i % columns, y)
      ),
      false,
      world
    );
    add(
      `${scheme}-wrap-${z}`,
      { ...settings, minZoom: z },
      [
        tile(settings, z, 0, side / 2),
        tile(settings, z, columns - 1, side / 2),
      ],
      false,
      { west: 170, north: 10, east: 190, south: -10 }
    );
  }
}
const eq = source('equirectangular');
const region = { west: -90, north: 45, east: 0, south: 0 };
add(
  'touch-only-excluded',
  eq,
  [
    tile(eq, 2, 0, 0),
    {
      ...tile(eq, 2, 1, 1),
      bounds: { west: -180, north: 45, east: -90, south: 0 },
    },
    {
      ...tile(eq, 2, 2, 1),
      bounds: { west: 0, north: 45, east: 90, south: 0 },
    },
    {
      ...tile(eq, 2, 3, 1),
      bounds: { west: -90, north: 90, east: 0, south: 45 },
    },
    {
      ...tile(eq, 2, 4, 1),
      bounds: { west: -90, north: 0, east: 0, south: -45 },
    },
  ],
  false,
  region
);
add(
  'overlap-is-positive',
  eq,
  [
    {
      ...tile(eq, 2, 2, 1),
      bounds: { west: -90, north: 45, east: 1e-10, south: -1e-10 },
    },
  ],
  false,
  region
);
add(
  'filter-input-bounds-recompute-output',
  eq,
  [{ ...tile(eq, 4, 23, 7), bounds: region }],
  false,
  region
);
add('negative-zero-metadata', eq, [tile(eq, 2, 4, 2)], true, {
  west: -0,
  north: -0,
  east: 180,
  south: -90,
});

// Deterministic variety uses upper PRNG bits, avoiding alternating low-bit bias.
let seed = 0x19d3d4;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
const coverages = [
  world,
  region,
  { west: 170, north: 90, east: 190, south: -90 },
  { west: -180, north: 90, east: 180, south: 80 },
  { west: -180, north: -80, east: 180, south: -90 },
  { west: 138, north: 36, east: 140, south: 34 },
];
for (const scheme of ['web-mercator', 'equirectangular'] as const)
  for (const sampleLocation of ['nodes', 'cell-centers'] as const)
    for (let i = 0; i < 90; i++) {
      const minZoom = (random() >>> 16) % 10;
      const settings = {
        ...source(scheme),
        sampleLocation,
        minZoom,
        tileSize: [2, 64, 256, 277, 281, 512, 1024][(random() >>> 16) % 7],
      };
      const count = [1, 3, 30, 64, 65, 128, 256][i % 7];
      const leaves: LegacyDemandTile[] = [];
      for (let j = 0; j < count; j++) {
        if (j && (random() >>> 16) % 5 === 0) {
          leaves.push(leaves[(random() >>> 16) % j]);
          continue;
        }
        const z = minZoom + ((random() >>> 16) % (23 - minZoom)),
          side = 2 ** z;
        leaves.push(
          tile(
            settings,
            z,
            random() % (side * (scheme === 'equirectangular' ? 2 : 1)),
            random() % side
          )
        );
      }
      add(
        `${scheme}-${sampleLocation}-seeded-${i}`,
        settings,
        leaves,
        ((random() >>> 16) & 1) !== 0,
        coverages[i % coverages.length]
      );
    }
const coordinates = (bounds: LegacyDemandBounds) => [
  bounds.west,
  bounds.north,
  bounds.east,
  bounds.south,
];
const numberText = (value: number) =>
  Object.is(value, -0) ? '-0' : String(value);
const corpusText =
  [
    String(cases.length),
    ...cases.flatMap(({ source, bounds, selection }) => [
      [
        source.tilingScheme === 'web-mercator' ? 0 : 1,
        source.sampleLocation === 'nodes' ? 0 : 1,
        source.tileSize,
        source.minZoom,
        source.maxZoom,
        ...coordinates(bounds),
        selection.tiles.length,
        Number(selection.limited),
      ]
        .map(numberText)
        .join(' '),
      ...selection.tiles.map((t) =>
        [t.z, t.x, t.y, 0xffffffff, ...coordinates(t.bounds)]
          .map(numberText)
          .join(' ')
      ),
    ]),
  ].join('\n') + '\n';
const bits = (value: number) => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0).toString(16).padStart(16, '0');
};
let directory: string;
const reports: unknown[] = [];
beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-elevation-demand-inventory-driver-')
  );
  await writeFile(join(directory, 'corpus.txt'), corpusText);
  await writeFile(
    join(directory, 'cases.json'),
    JSON.stringify(cases, null, 2) + '\n'
  );
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'elevation-demand',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
});
afterAll(async () => {
  if (!directory) return;
  const sources: Record<string, string> = {};
  for (const path of [
    'native/elevation-demand.c',
    'native/elevation-demand.h',
    'native/requests.c',
    'native/requests.h',
    'tests/native/elevation-demand.c',
    'tests/elevation-demand-native.test.ts',
    'tests/elevation-demand-legacy-fixture.ts',
    'tests/native/Makefile',
  ])
    sources[path] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify(
      { directory, sources, cases: cases.length, reports },
      null,
      2
    ) + '\n'
  );
  if (process.env.GM_ELEVATION_DEMAND_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
for (const variant of variants) {
  it.each(['basic', 'invalid', 'alias', 'budgets', 'adjacency', 'requests'])(
    `prepares DEM %s on ${variant}`,
    async (scenario) => {
      const { stdout, stderr } = await run(
        join(directory, variant),
        [scenario],
        {
          env: {
            ...process.env,
            ASAN_OPTIONS: 'detect_leaks=1',
            UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
          },
        }
      );
      expect(stderr).toBe('');
      const report = JSON.parse(stdout);
      expect(report.scenario).toBe(scenario);
      expect(report.allocationCalls).toBe(0);
      expect(report.requestBytes).toBe(0);
      if (scenario === 'invalid')
        expect(report.invalidCalls).toBeGreaterThan(40);
      if (scenario === 'alias') expect(report.aliasCases).toBe(4);
      if (scenario === 'requests') expect(report.requestCases).toBe(7);
      reports.push({ variant, ...report });
      console.info(JSON.stringify({ variant, ...report }));
    }
  );
  it(`matches the frozen ordered JavaScript demand oracle on ${variant}`, async () => {
    const { stdout, stderr } = await run(
      join(directory, variant),
      ['corpus', join(directory, 'corpus.txt')],
      {
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1',
          UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
        },
      }
    );
    expect(stderr).toBe('');
    const outputs: Output[] = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(outputs).toHaveLength(cases.length);
    const differences: unknown[] = [];
    let coordinatesCompared = 0,
      maxAbsoluteDifference = 0,
      maxUlp = 0n;
    for (const [index, actual] of outputs.entries()) {
      const input = cases[index];
      const expected = legacyElevationDemand(
        input.source,
        input.bounds,
        input.selection
      );
      const message = `${index}: ${input.name}`;
      expect(actual.index, message).toBe(index);
      expect(actual.budget, message).toBe(expected.budget);
      expect(actual.limited, message).toBe(Number(expected.limited));
      expect(actual.maximumZoom, message).toBe(expected.maximumZoom);
      expect(
        actual.tiles.map((t) => [t.z, t.x, t.y]),
        message
      ).toEqual(expected.tiles.map((t) => [t.z, t.x, t.y]));
      for (const [row, entry] of expected.tiles.entries())
        for (const [axis, value] of coordinates(entry.bounds).entries()) {
          coordinatesCompared++;
          const native = actual.tiles[row],
            expectedBits = bits(value);
          if (input.source.tilingScheme === 'equirectangular' || axis % 2 === 0)
            expect(
              native.bits[axis],
              `${message} row ${row} axis ${axis}`
            ).toBe(expectedBits);
          else {
            const absolute = Math.abs(native.bounds[axis] - value);
            expect(
              absolute,
              `${message} row ${row} axis ${axis}`
            ).toBeLessThanOrEqual(
              8 * Number.EPSILON * Math.max(1, Math.abs(value))
            );
            if (native.bits[axis] !== expectedBits) {
              const a = BigInt('0x' + native.bits[axis]),
                b = BigInt('0x' + expectedBits),
                ulp = a > b ? a - b : b - a;
              if (ulp > maxUlp) maxUlp = ulp;
              maxAbsoluteDifference = Math.max(maxAbsoluteDifference, absolute);
              differences.push({
                index,
                name: input.name,
                row,
                axis,
                xyz: [entry.z, entry.x, entry.y],
                javascript: value,
                native: native.bounds[axis],
                javascriptBits: expectedBits,
                nativeBits: native.bits[axis],
                absolute,
                ulp: String(ulp),
              });
            }
          }
        }
    }
    expect(outputs.filter((o) => o.limited).length).toBeGreaterThan(50);
    expect(outputs.filter((o) => !o.limited).length).toBeGreaterThan(50);
    expect(cases.some((c) => c.source.minZoom === 22)).toBe(true);
    const report = {
      variant,
      cases: cases.length,
      coordinatesCompared,
      differentLatitudes: differences.length,
      maxAbsoluteDifference,
      maxUlp: String(maxUlp),
      limitation:
        'Host libm coordinate diagnostics do not prove Wasm correction-coverage parity; the application connection must pass that later gate.',
    };
    await writeFile(
      join(directory, `${variant}-outputs.json`),
      JSON.stringify(outputs) + '\n'
    );
    await writeFile(
      join(directory, `${variant}-bounds-differences.json`),
      JSON.stringify({ ...report, differences }, null, 2) + '\n'
    );
    reports.push(report);
    console.info(JSON.stringify(report));
  });
}
