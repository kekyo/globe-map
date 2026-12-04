// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decodeLegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

const run = promisify(execFile);
let directory: string;
let executable: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-elevation-json-'));
  executable = join(directory, 'elevation-json');
  await run('make', [
    '-f',
    'tests/native/Makefile',
    'elevation-json',
    `OUT=${executable}`,
    ...(process.env.GM_JSON_NATIVE_CFLAGS
      ? [`CFLAGS=${process.env.GM_JSON_NATIVE_CFLAGS}`]
      : []),
  ]);
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});
it.each([
  'lifecycle',
  'syntax',
  'utf8',
  'deep',
  'budgets',
  'float-cast',
  'cancellation',
  'limits',
  'allocation',
  'observation',
])(
  'preserves native local JSON %s semantics and releases owned storage',
  async (scenario) => {
    const { stdout, stderr } = await run(executable, [scenario]);
    expect(stderr).toBe('');
    const report = JSON.parse(stdout);
    expect(report).toMatchObject({ scenario, finalBytes: 0 });
    expect(report.accountingChecks).toBeGreaterThan(0);
    if (scenario === 'allocation') {
      expect(report.allocationSites).toBeGreaterThan(0);
      expect(report.injectedFailures).toBe(report.allocationSites);
    }
    console.info(JSON.stringify(report));
  }
);

const grid = () => ({
  format: 'chronical-elevation-grid',
  version: 1,
  verticalReference: 'unknown',
  unit: 'meters',
  tilingScheme: 'equirectangular',
  width: 2,
  height: 2,
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: 179, north: 1, east: 181, south: -1 },
  values: [0, -1.25, null, 42],
});
const json = (patch: Record<string, unknown>): string =>
  JSON.stringify({ ...grid(), ...patch });
const duplicate = (text: string, field: string, value: string): string =>
  text.slice(0, -1) + `,${JSON.stringify(field)}:${value}}`;
const floatBits = (values: Float32Array): number[] => [
  ...new Uint32Array(values.buffer, values.byteOffset, values.length),
];
const doubleBits = (value: number): string => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false).toString(16).padStart(16, '0');
};
interface Result {
  readonly status: number;
  readonly error: number;
  readonly info: (number | null)[];
  readonly metadataBits: string[];
  readonly reference: number[];
  readonly bits: number[];
  readonly mask: number[];
  readonly finalBytes: number;
  readonly accountingChecks: number;
}
const compare = async (
  text: string | Uint8Array,
  budgets: readonly [number, number],
  expectedError: number | undefined
): Promise<'complete' | 'SyntaxError' | 'TypeError' | 'RangeError'> => {
  const input =
    typeof text === 'string' ? new TextEncoder().encode(text) : text;
  let legacy: Awaited<ReturnType<typeof decodeLegacyElevationGrid>> | undefined;
  let failure: unknown;
  try {
    legacy = await decodeLegacyElevationGrid(input, undefined);
  } catch (error) {
    failure = error;
  }
  const path = join(directory, 'oracle-input.json');
  await writeFile(path, input);
  const { stdout, stderr } = await run(
    executable,
    ['compare', path, ...budgets.map(String)],
    { maxBuffer: 16 * 1024 * 1024 }
  );
  expect(stderr).toBe('');
  const result = JSON.parse(stdout) as Result;
  const label =
    typeof text === 'string' ? text.slice(0, 180) : [...text].join(',');
  expect(result.finalBytes, label).toBe(0);
  expect(result.accountingChecks, label).toBeGreaterThan(0);
  if (!legacy) {
    expect(failure, label).toBeInstanceOf(Error);
    expect(result.status, label).toBe(
      failure instanceof SyntaxError
        ? -5
        : failure instanceof TypeError
          ? -2
          : -1
    );
    if (expectedError !== undefined)
      expect(result.error, label).toBe(expectedError);
    expect(result.bits, label).toEqual([]);
    expect(result.mask, label).toEqual([]);
    return failure instanceof SyntaxError
      ? 'SyntaxError'
      : failure instanceof TypeError
        ? 'TypeError'
        : 'RangeError';
  }
  expect(result.status, label).toBe(1);
  expect(result.error, label).toBe(0);
  const stride = legacy.width + 2 * legacy.halo,
    rows = legacy.height + 2 * legacy.halo;
  expect(result.info.slice(0, 5), label).toEqual([
    legacy.width,
    legacy.height,
    stride,
    rows,
    stride * rows,
  ]);
  expect(result.info[10], label).toBe(stride * rows);
  expect(result.info[11], label).toBe(
    legacy.tilingScheme === 'equirectangular' ? 0 : 1
  );
  expect(result.info[12], label).toBe(
    legacy.sampleLocation === 'nodes' ? 0 : 1
  );
  expect(result.metadataBits, label).toEqual(
    [
      legacy.halo,
      legacy.bounds.west,
      legacy.bounds.north,
      legacy.bounds.east,
      legacy.bounds.south,
    ].map(doubleBits)
  );
  expect(result.reference, label).toEqual(
    Array.from({ length: legacy.verticalReference.length }, (_, i) =>
      legacy.verticalReference.charCodeAt(i)
    )
  );
  expect(result.bits, label).toEqual(floatBits(legacy.values));
  expect(result.mask, label).toEqual([...legacy.validity]);
  return 'complete';
};

it('matches independent JS values, metadata and signs across geometry and step schedules', async () => {
  for (const tilingScheme of ['equirectangular', 'web-mercator'])
    for (const sampleLocation of ['nodes', 'cell-centers'])
      for (const halo of [0, 1]) {
        const width = sampleLocation === 'nodes' ? 3 : 1,
          height = 2;
        const count = (width + 2 * halo) * (height + 2 * halo);
        const values = Array.from({ length: count }, (_, i) =>
          i % 5 === 0 ? null : i % 3 === 0 ? -1.25 : i * 0.01
        );
        const text = json({
          tilingScheme,
          sampleLocation,
          halo,
          width,
          height,
          values,
        });
        for (const budgets of [
          [1, 1],
          [17, 3],
          [65536, 16384],
        ] as const)
          await compare(text, budgets, undefined);
      }
  await compare(
    duplicate(duplicate(json({}), 'halo', '-0'), 'values', '[-0,0,null,42]'),
    [1, 1],
    undefined
  );
  await compare(
    json({ bounds: { west: -0, east: 1, north: 1, south: -0 } })
      .replace('"west":0', '"west":-0')
      .replace('"south":0', '"south":-0'),
    [7, 1],
    undefined
  );
  await compare(json({ values: [null, null, null, null] }), [3, 1], undefined);
});

it('keeps last-wins keys, escaped key identity and whole-document error priority', async () => {
  const valid = json({});
  const cases: readonly [string | Uint8Array, number | undefined][] = [
    [duplicate(json({ width: false }), 'width', '2'), undefined],
    [duplicate(valid, 'width', 'false'), 3],
    ['{"values":[false,{},"x",null],' + valid.slice(1), undefined],
    [duplicate(valid, 'values', '[false,0,0,0]'), 8],
    [duplicate(valid, 'values', '[{"toString":0},0,0,0]'), 8],
    [duplicate(valid, 'values', '[[{"toString":0}],0,0,0]'), 8],
    [valid.replace('"width":2', '"wi\\u0064th":2'), undefined],
    [valid.slice(0, -1) + ',"wi\\u0064th":3}', 5],
    [duplicate(valid, '__proto__', '{}'), 1],
    [duplicate(valid, 'extra', 'null'), 1],
    [
      duplicate(
        valid,
        'bounds',
        '{"west":0,"north":1,"east":1,"south":0,"west":-0}'
      ),
      undefined,
    ],
    [
      duplicate(
        valid,
        'bounds',
        '{"west":0,"north":1,"east":1,"south":0,"extra":0}'
      ),
      6,
    ],
    [json({ values: [1], bounds: null }), 5],
    [json({ values: [false, 0, 0, 0], bounds: null }), 6],
    [json({ width: 1, values: [], bounds: null }), 4],
    [json({ unit: 'feet', width: 1, values: [] }), 2],
    [valid.slice(0, -1) + ',"values":[false,0,0,0],"extra":[}', 0],
    [new Uint8Array([...new TextEncoder().encode('{"bad":'), 0xff]), 0],
    [duplicate(valid, 'values', '[1e99999,0,0,0]'), 8],
  ];
  for (const [text, error] of cases) await compare(text, [3, 1], error);
});

it('preserves UTF16 reference units and the exact BOM, whitespace and escape rules', async () => {
  const references = [
    'unknown',
    'datum\ud800x',
    'datum\udc00x',
    'datum😀',
    'x\u180ex',
    '\u180e',
    '\u0085',
    '\u200b',
    'x\ufeffx',
    'x\u2028x',
  ];
  for (const verticalReference of references)
    await compare(json({ verticalReference }), [1, 1], undefined);
  for (const space of [
    '\u0009',
    '\u000a',
    '\u000b',
    '\u000c',
    '\u000d',
    ' ',
    '\u00a0',
    '\u1680',
    '\u2000',
    '\u200a',
    '\u2028',
    '\u2029',
    '\u202f',
    '\u205f',
    '\u3000',
    '\ufeff',
  ]) {
    await compare(json({ verticalReference: space + 'datum' }), [7, 1], 2);
    await compare(json({ verticalReference: 'datum' + space }), [7, 1], 2);
  }
  for (const verticalReference of ['', 'x\u0000x', 'x\u001fx', 'x\u007fx'])
    await compare(json({ verticalReference }), [1, 1], 2);
  const valid = json({});
  for (const prefix of ['\ufeff', '\ufeff\ufeff', ' \ufeff', '\t\r\n'])
    await compare(prefix + valid, [1, 1], undefined);
  await compare(
    valid.replace('unknown', 'datum\\uD83D\\uDE00'),
    [1, 1],
    undefined
  );
  for (const escaped of ['\\x20', '\\u0g00', '\\', '\n'])
    await compare(valid.replace('unknown', escaped), [1, 1], 0);
});

it('matches JSON.parse and Float32 range/precision boundaries without a native oracle', async () => {
  const tokens = [
    '-0',
    '0',
    '-1.25',
    '0.01',
    '1e-99999',
    '-1e-99999',
    '16777216',
    '16777217',
    '16777216.009',
    '16777216.011',
    '-6378136.75',
    '-6378137',
    '1e99999',
    '1.7014117331926443e38',
    '1.7014117838986683e38',
    '3.5e38',
    '0.' + '0'.repeat(65536) + '42e65538',
  ];
  for (const token of tokens)
    await compare(
      duplicate(json({}), 'values', `[${token},0,null,42]`),
      [31, 1],
      undefined
    );
  const geometry = [
    { version: '1' },
    { halo: 2 },
    { width: 0 },
    { height: 1.5 },
    { width: 1048577 },
    { width: 1048576, height: 1, halo: 1, sampleLocation: 'cell-centers' },
    { values: {} },
    { bounds: [] },
    { bounds: { west: 180, north: 1, east: 181, south: 0 } },
    {
      tilingScheme: 'web-mercator',
      bounds: { west: 0, north: 85.05112877980661, east: 1, south: 0 },
    },
  ];
  for (const patch of geometry) await compare(json(patch), [17, 1], undefined);
});

it('matches the independent decoder for deterministic byte and token syntax mutations', async () => {
  let seed = 0x675c12ab;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const fragments = [
    ',',
    '0',
    'null',
    'true',
    '[]',
    '{}',
    '"\\u0061"',
    '"\\uD800"',
    '"a\n"',
    '1e+',
    ' ',
    '\u0000',
  ];
  const counts = {
    insert: 0,
    remove: 0,
    replace: 0,
    complete: 0,
    SyntaxError: 0,
    TypeError: 0,
    RangeError: 0,
  };
  for (let i = 0; i < 1200; i++) {
    const source = new TextEncoder().encode(
      json({ verticalReference: `datum-日本-😀-${i % 7}` })
    );
    const position = (random() >>> 1) % source.length;
    const operation = i % 3;
    const fragment =
      i % 10 === 0
        ? new Uint8Array([0xff])
        : new TextEncoder().encode(
            fragments[(random() >>> 8) % fragments.length]
          );
    const remove = Math.min(
      1 + ((random() >>> 16) % 8),
      source.length - position
    );
    const bytes = new Uint8Array(
      Buffer.concat([
        source.subarray(0, position),
        operation === 1 ? new Uint8Array() : fragment,
        source.subarray(position + (operation === 0 ? 0 : remove)),
      ])
    );
    counts[
      operation === 0 ? 'insert' : operation === 1 ? 'remove' : 'replace'
    ]++;
    try {
      const outcome = await compare(
        bytes,
        i % 5 === 0 ? [1, 1] : [127, 3],
        undefined
      );
      counts[outcome]++;
    } catch (error) {
      const evidence = await mkdtemp(
        join(tmpdir(), 'step19-elevation-json-mutation-failure-')
      );
      await writeFile(join(evidence, 'input.bin'), bytes);
      await writeFile(
        join(evidence, 'case.json'),
        JSON.stringify(
          { index: i, operation, position, remove, fragment: [...fragment] },
          null,
          2
        )
      );
      throw new Error(
        `JSON mutation ${i}; evidence ${evidence}: ${String(error)}`
      );
    }
  }
  expect(counts.insert).toBe(400);
  expect(counts.remove).toBe(400);
  expect(counts.replace).toBe(400);
  expect(counts.SyntaxError).toBeGreaterThan(0);
  expect(counts.TypeError).toBeGreaterThan(0);
  console.info(
    JSON.stringify({ scenario: 'mutations', cases: 1200, ...counts })
  );
});

it('matches escaped and duplicate keys with overwritten nested values in 200 valid documents', async () => {
  let seed = 0x291f53cd;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const kinds = ['null', 'true', '42', '"ignored"', '[]', '{}'];
  const depths = [0, 1, 2, 3, 7, 31, 63];
  const kindCounts = new Array<number>(kinds.length).fill(0);
  const depthCounts = new Array<number>(depths.length).fill(0);
  let negative = 0,
    positive = 0,
    arrays = 0,
    objects = 0;
  for (let i = 0; i < 200; i++) {
    const kind = i % kinds.length,
      depthIndex = Math.floor(i / kinds.length) % depths.length;
    kindCounts[kind]++;
    depthCounts[depthIndex]++;
    let ignored = kinds[kind];
    for (let level = 0; level < depths[depthIndex]; level++) {
      if ((level + i) % 2) {
        ignored = `[${ignored}]`;
        arrays++;
      } else {
        ignored = `{"ignored":${ignored}}`;
        objects++;
      }
    }
    const width = 2 + (i % 3),
      height = 2 + (Math.floor(i / 3) % 2),
      halo = Math.floor(i / 4) % 2;
    const count = (width + 2 * halo) * (height + 2 * halo);
    const values = Array.from({ length: count }, (_, index) => {
      if (index % 5 === 0) return 'null';
      const magnitude = (index + 1) * 0.25;
      if ((i + index) % 2) {
        negative++;
        return String(-magnitude);
      }
      positive++;
      return String(magnitude);
    });
    const fields: [string, string][] = [
      ['format', '"chronical-elevation-grid"'],
      ['version', '1'],
      ['verticalReference', JSON.stringify(`datum-${i}-\ud800-😀`)],
      ['unit', '"meters"'],
      [
        'tilingScheme',
        JSON.stringify(i % 2 ? 'web-mercator' : 'equirectangular'),
      ],
      ['width', String(width)],
      ['height', String(height)],
      [
        'sampleLocation',
        JSON.stringify(Math.floor(i / 2) % 2 ? 'cell-centers' : 'nodes'),
      ],
      ['halo', halo ? '1' : i % 3 === 0 ? '-0' : '0'],
      [
        'bounds',
        '{"west":false,"north":1,"east":1,"south":-0,"we\\u0073t":-0}',
      ],
      ['values', '[' + values.join(',') + ']'],
    ];
    for (let end = fields.length - 1; end > 0; end--) {
      const index = (random() >>> 1) % (end + 1);
      [fields[end], fields[index]] = [fields[index], fields[end]];
    }
    const text =
      '{"width":false,"bounds":[],"values":' +
      ignored +
      ',' +
      fields
        .map(([key, value], index) => {
          const encoded =
            (i + index) % 3 === 0
              ? '"\\u' +
                key.charCodeAt(0).toString(16).padStart(4, '0') +
                key.slice(1) +
                '"'
              : JSON.stringify(key);
          return encoded + ':' + value;
        })
        .join(',') +
      '}';
    expect(await compare(text, i % 4 === 0 ? [1, 1] : [31, 3], undefined)).toBe(
      'complete'
    );
  }
  expect(kindCounts.every((count) => count > 0)).toBe(true);
  expect(depthCounts.every((count) => count > 0)).toBe(true);
  expect(positive).toBeGreaterThan(0);
  expect(negative).toBeGreaterThan(0);
  expect(arrays).toBeGreaterThan(0);
  expect(objects).toBeGreaterThan(0);
  console.info(
    JSON.stringify({
      scenario: 'valid-structures',
      cases: 200,
      kindCounts,
      depths,
      depthCounts,
      positive,
      negative,
      arrays,
      objects,
    })
  );
});
