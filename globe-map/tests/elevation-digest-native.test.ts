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
import { legacyHeightGridDigest } from './height-digest-legacy-fixture.ts';
import type { LegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const run = promisify(execFile);
const variants = ['host', 'sanitized'] as const;
type Variant = (typeof variants)[number];
interface Fixture {
  readonly metadata: Uint8Array;
  readonly values: Float32Array;
  readonly validity: Uint8Array;
  readonly budget: number;
}
const reports: Record<string, unknown>[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(
    join(tmpdir(), 'step19-elevation-digest-inventory-driver-')
  );
  for (const variant of variants)
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'elevation-digest',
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
    'native/elevation-digest.c',
    'native/elevation-digest.h',
    'native/elevation-samples.c',
    'native/elevation-samples.h',
    'native/sha256.c',
    'native/sha256.h',
    'tests/native/elevation-digest.c',
    'tests/elevation-digest-native.test.ts',
    'tests/native/Makefile',
  ])
    sources[path] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, sources, reports }, null, 2) + '\n'
  );
  if (process.env.GM_ELEVATION_DIGEST_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});
const execute = async (variant: Variant, args: string[]): Promise<string> => {
  const { stdout, stderr } = await run(join(directory, variant), args, {
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      ASAN_OPTIONS: 'detect_leaks=1',
      UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
    },
  });
  expect(stderr).toBe('');
  return stdout.trim();
};
// Node's independent SHA implementation consumes the existing canonical byte
// layout, not a stream assembled by the product under test.
// https://nodejs.org/api/crypto.html#hashupdatedata-inputencoding
// https://nodejs.org/api/crypto.html#hashdigestencoding
const canonical = ({ metadata, values, validity }: Fixture): Buffer => {
  const output = Buffer.alloc(
    4 + metadata.byteLength + values.length * 4 + validity.length
  );
  output.writeUInt32LE(metadata.byteLength, 0);
  output.set(metadata, 4);
  for (let i = 0; i < values.length; i++)
    output.writeFloatLE(values[i], 4 + metadata.byteLength + i * 4);
  output.set(validity, 4 + metadata.byteLength + values.length * 4);
  return output;
};
const verify = async (
  variant: Variant,
  name: string,
  fixtures: Fixture[],
  historical: string[] | undefined
): Promise<void> => {
  const records: Buffer[] = [];
  for (const fixture of fixtures) {
    expect(fixture.values.length).toBe(fixture.validity.length);
    const header = Buffer.alloc(12);
    header.writeUInt32LE(fixture.values.length, 0);
    header.writeUInt32LE(fixture.metadata.byteLength, 4);
    header.writeUInt32LE(fixture.budget, 8);
    const bytes = canonical(fixture);
    records.push(header, bytes.subarray(4));
  }
  const path = join(directory, name + '.bin');
  await writeFile(path, Buffer.concat(records));
  const rows = (await execute(variant, ['compare', path])).split('\n');
  expect(rows).toHaveLength(fixtures.length);
  for (let i = 0; i < fixtures.length; i++) {
    const [digest, processed, metadata, values, masks] = rows[i].split(' ');
    const fixture = fixtures[i],
      bytes = canonical(fixture);
    expect(digest, `${name} ${i}`).toBe(
      createHash('sha256').update(bytes).digest('hex')
    );
    if (historical)
      expect(digest, `${name} historical ${i}`).toBe(historical[i]);
    expect([processed, metadata, values, masks].map(Number)).toEqual([
      bytes.length,
      fixture.metadata.length,
      fixture.values.length * 4,
      fixture.validity.length,
    ]);
  }
  const report = {
    scenario: name,
    variant,
    cases: fixtures.length,
    historicalComparisons: historical?.length ?? 0,
    bytes: fixtures.reduce(
      (sum, fixture) => sum + canonical(fixture).length,
      0
    ),
    corpus: path,
  };
  reports.push(report);
  console.info(JSON.stringify(report));
};
for (const variant of variants) {
  it.each([
    'lifecycle',
    'invalid',
    'budgets',
    'cancellation',
    'allocation',
    'saturation',
    'observation',
  ])(
    `preserves ${variant} digest %s ownership, exact byte budgets and rejected-call atomicity`,
    async (scenario) => {
      const report = JSON.parse(await execute(variant, [scenario]));
      expect(report.scenario).toBe(scenario);
      expect(report.currentBytes).toBe(0);
      expect(report.accountingChecks).toBeGreaterThan(0);
      if (scenario === 'allocation') expect(report.rejections).toBe(4);
      reports.push({ variant, ...report });
      console.info(JSON.stringify({ variant, ...report }));
    }
  );
  it(`matches canonical little-endian bytes, mask order and all padding residues on ${variant}`, async () => {
    const fixtures: Fixture[] = [];
    for (let length = 0; length <= 130; length++) {
      // Includes subnormals and signed zero, without nonfinite/malformed Samples.
      const values = new Float32Array([
        -0,
        42,
        0,
        -1,
        2 ** -149,
        1.5,
        (2 - 2 ** -23) * 2 ** 126,
      ]);
      const validity = new Uint8Array([1, 1, 0, 1, 1, 1, 1]);
      const metadata = Uint8Array.from(
        { length },
        (_, i) => (i * 131 + length * 17) & 255
      );
      for (const budget of [1, 2, 3, 4, 7, 63, 64, 65, 256, 0xffffffff])
        fixtures.push({ metadata, values, validity, budget });
    }
    await verify(variant, 'boundaries', fixtures, undefined);
  });
  it(`matches deterministic opaque metadata and sample/mask changes on ${variant}`, async () => {
    let seed = 0x4d657472;
    const random = (): number =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const fixtures: Fixture[] = [],
      seen = new Set<number>(),
      signs = new Set<boolean>(),
      masks = new Set<number>();
    for (let n = 0; n < 256; n++) {
      const count = 1 + (random() % 257),
        length = random() % 1025;
      const metadata = Uint8Array.from({ length }, () => {
        const value = random() >>> 24;
        seen.add(value);
        return value;
      });
      const values = new Float32Array(count),
        validity = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        validity[i] = (random() >>> 16) % 3 ? 1 : 0;
        masks.add(validity[i]);
        if (!validity[i]) continue;
        const negative = !!((random() >>> 16) & 1);
        signs.add(negative);
        const value = (random() % 100000) / 8;
        values[i] = i % 13 ? (negative ? -value : value) : -0;
      }
      fixtures.push({
        metadata,
        values,
        validity,
        budget: [1, 3, 17, 257, 65536][n % 5],
      });
    }
    expect(seen.size).toBe(256);
    expect(signs.size).toBe(2);
    expect(masks.size).toBe(2);
    await verify(variant, 'random', fixtures, undefined);
  });
  it(`agrees with the current application canonical digest including Unicode, zeros and halo order on ${variant}`, async () => {
    const fixtures: Fixture[] = [],
      expected: string[] = [];
    for (const halo of [0, 1] as const)
      for (const verticalReference of ['ellipsoid', '標高🌏\ud800']) {
        const count = (2 + halo * 2) * (2 + halo * 2);
        const values = Float32Array.from({ length: count }, (_, i) =>
          i % 4 === 0 ? -0 : i % 4 === 1 ? 0 : i + 0.5
        );
        const validity = Uint8Array.from({ length: count }, (_, i) =>
          i % 4 === 1 ? 0 : 1
        );
        const grid: LegacyElevationGrid = {
          verticalReference,
          unit: 'meters',
          tilingScheme: 'equirectangular',
          width: 2,
          height: 2,
          sampleLocation: 'cell-centers',
          halo,
          bounds: { west: -0, north: 1, east: 1, south: -0 },
          values,
          validity,
        };
        const metadata = new TextEncoder().encode(
          JSON.stringify([
            verticalReference,
            grid.unit,
            grid.tilingScheme,
            grid.width,
            grid.height,
            grid.sampleLocation,
            grid.halo,
            grid.bounds.west,
            grid.bounds.north,
            grid.bounds.east,
            grid.bounds.south,
          ])
        );
        const positiveBounds = {
          ...grid,
          bounds: { ...grid.bounds, west: 0, south: 0 },
        };
        const digest = await legacyHeightGridDigest(grid);
        expect(await legacyHeightGridDigest(positiveBounds)).toBe(digest);
        expect(
          await legacyHeightGridDigest({
            ...grid,
            values: Float32Array.from(values, (v) => (v === 0 ? 0 : v)),
          })
        ).not.toBe(digest);
        fixtures.push({ metadata, values, validity, budget: 3 });
        expected.push(digest);
      }
    await verify(variant, 'application', fixtures, expected);
  });
  it(`accepts maximum raw/halo samples and metadata beyond 16 MiB on ${variant}`, async () => {
    const report = JSON.parse(await execute(variant, ['limits']));
    expect(report.currentBytes).toBe(0);
    expect(report.syntheticAccountingChecks).toBe(3);
    expect(report.requestedPeakBytes).toBeGreaterThan(0xffffffff);
    expect(report.physicalPeakBytes).toBeLessThan(17 * 1024 * 1024);
    expect(report.digests).toHaveLength(3);
    for (let kind = 0; kind < 3; kind++) {
      const count = kind === 0 ? 1048576 : kind === 1 ? 1056784 : 1,
        metadataLength = kind === 2 ? 16777217 : 0;
      const hash = createHash('sha256'),
        prefix = Buffer.alloc(4),
        window = Buffer.alloc(4096);
      prefix.writeUInt32LE(metadataLength);
      hash.update(prefix);
      for (let offset = 0; offset < metadataLength;) {
        const size = Math.min(window.length, metadataLength - offset);
        for (let i = 0; i < size; i++)
          window[i] = ((offset + i) * 17 + 3) & 255;
        hash.update(window.subarray(0, size));
        offset += size;
      }
      for (let offset = 0; offset < count;) {
        const cells = Math.min(window.length / 4, count - offset);
        for (let i = 0; i < cells; i++) {
          const index = offset + i;
          window.writeFloatLE(
            index % 3 === 0 ? 0 : index % 5 === 0 ? -0 : 42,
            i * 4
          );
        }
        hash.update(window.subarray(0, cells * 4));
        offset += cells;
      }
      for (let offset = 0; offset < count;) {
        const cells = Math.min(window.length, count - offset);
        for (let i = 0; i < cells; i++)
          window[i] = (offset + i) % 3 === 0 ? 0 : 1;
        hash.update(window.subarray(0, cells));
        offset += cells;
      }
      expect(report.digests[kind]).toBe(hash.digest('hex'));
    }
    reports.push({ variant, ...report });
    console.info(JSON.stringify({ variant, ...report }));
  });
}
