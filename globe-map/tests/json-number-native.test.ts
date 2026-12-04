// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'vite';
import emsdkEnv from 'emsdk-env/vite';

const run = promisify(execFile);
const variants = ['host', 'sanitized', 'scalar', 'simd'] as const;
type Variant = (typeof variants)[number];
interface NumberDriver extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly _initialize: () => void;
  readonly test_contract: () => void;
  readonly test_reset: () => void;
  readonly test_input: () => number;
  readonly test_push: (count: number) => void;
  readonly test_finish: () => number;
  readonly test_bits: () => bigint;
  readonly test_longest: () => number;
}
const wasm = new Map<Variant, NumberDriver>();
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-json-number-'));
  for (const variant of ['host', 'sanitized']) {
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'json-number',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -ffp-contract=off -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
  }
  // Build a standalone test module through the same plugin as the library.
  // The virtual entry avoids adding test exports or assets to the public core.
  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    plugins: [
      emsdkEnv({
        srcDir: resolve('native'),
        outDir: directory,
        buildDir: join(directory, 'objects'),
        common: {
          includeDirs: [resolve('native')],
          options: [
            '-std=c99',
            '-O3',
            '-Wall',
            '-Wextra',
            '-Werror',
            '-ffp-contract=off',
          ],
          linkOptions: [
            '--no-entry',
            '-Wl,--wrap=strtod,--wrap=malloc,--wrap=calloc,--wrap=realloc',
          ],
          linkDirectives: {
            STANDALONE_WASM: 1,
            ALLOW_MEMORY_GROWTH: 1,
            INITIAL_MEMORY: 2097152,
            STACK_SIZE: 65536,
            FILESYSTEM: 0,
          },
          exports: [
            '_test_contract',
            '_test_reset',
            '_test_input',
            '_test_push',
            '_test_finish',
            '_test_bits',
            '_test_longest',
          ],
        },
        targets: {
          scalar: {
            sources: ['json-number.c', resolve('tests/native/json-number.c')],
          },
          simd: {
            sources: ['json-number.c', resolve('tests/native/json-number.c')],
            options: ['-msimd128'],
            linkOptions: ['-msimd128'],
          },
        },
      }),
      {
        name: 'json-number-driver',
        resolveId: (id) =>
          id === resolve('json-number-driver')
            ? '\0json-number-driver'
            : undefined,
        load: (id) =>
          id === '\0json-number-driver'
            ? 'export const ready = true;'
            : undefined,
      },
    ],
    build: {
      write: false,
      lib: { entry: 'json-number-driver', formats: ['es'] },
    },
  });
  for (const variant of ['scalar', 'simd'] as const) {
    const module = await WebAssembly.compile(
      await readFile(join(directory, variant + '.wasm'))
    );
    const imports: WebAssembly.Imports = {};
    for (const item of WebAssembly.Module.imports(module)) {
      expect(item.kind).toBe('function');
      (imports[item.module] ??= {})[item.name] = () => {
        throw new Error(`Unexpected WASM import: ${item.module}.${item.name}`);
      };
    }
    const instance = await WebAssembly.instantiate(module, imports);
    const api = instance.exports as NumberDriver;
    api._initialize();
    api.test_contract();
    wasm.set(variant, api);
  }
});
afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

const bits = (value: number): string => {
  const bytes = new ArrayBuffer(8);
  const view = new DataView(bytes);
  view.setFloat64(0, value, false);
  return view.getBigUint64(0, false).toString(16).padStart(16, '0');
};
const verify = async (
  tokens: readonly string[],
  name: string,
  variant: Variant
): Promise<void> => {
  const parts: Buffer[] = [];
  const expected = tokens.map((token) => {
    const bytes = Buffer.from(token);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length);
    parts.push(length, bytes);
    try {
      const value: unknown = JSON.parse(token);
      return typeof value === 'number' &&
        bytes.length <= 16 * 1024 * 1024 &&
        token.trim() === token
        ? bits(value)
        : undefined;
    } catch {
      return undefined;
    }
  });
  let rows: string[];
  const api = wasm.get(variant);
  if (api) {
    let grew = false;
    rows = tokens.map((token) => {
      const bytes = Buffer.from(token);
      api.test_reset();
      const pointer = api.test_input();
      for (let offset = 0, window = 0; offset < bytes.length; window++) {
        const count = Math.min(
          [1, 31, 4096][window % 3],
          bytes.length - offset
        );
        new Uint8Array(api.memory.buffer, pointer, count).set(
          bytes.subarray(offset, offset + count)
        );
        api.test_push(count);
        offset += count;
        if (!grew && offset < bytes.length) {
          api.memory.grow(1);
          grew = true;
        }
      }
      return `${api.test_finish()} ${BigInt.asUintN(64, api.test_bits()).toString(16).padStart(16, '0')} ${api.test_longest()} 0`;
    });
    expect(grew).toBe(true);
  } else {
    const path = join(directory, name + '.bin');
    await writeFile(path, Buffer.concat(parts));
    const { stdout, stderr } = await run(join(directory, variant), [path], {
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        ASAN_OPTIONS: 'detect_leaks=1',
        UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
      },
    });
    expect(stderr).toBe('');
    rows = stdout.trim().split('\n');
  }
  expect(rows).toHaveLength(tokens.length);
  for (let i = 0; i < rows.length; i++) {
    const [accepted, actual, length, allocations] = rows[i].split(' ');
    const label = `${name} token ${i}: ${tokens[i].slice(0, 80)}`;
    expect(accepted, label).toBe(expected[i] === undefined ? '0' : '1');
    if (expected[i] !== undefined) expect(actual, label).toBe(expected[i]);
    expect(Number(length), label).toBeLessThan(1120);
    expect(allocations, label).toBe('0');
  }
  console.info(
    JSON.stringify({
      scenario: name,
      variant,
      cases: tokens.length,
      rejected: expected.filter((value) => value === undefined).length,
      maxInputBytes: tokens.reduce(
        (maximum, token) => Math.max(maximum, Buffer.byteLength(token)),
        0
      ),
      maxCanonicalBytes: rows.reduce(
        (maximum, row) => Math.max(maximum, Number(row.split(' ')[2])),
        0
      ),
      directAllocations: 0,
    })
  );
};

it.each(variants)(
  '%s accepts JSON grammar and preserves signed zero, length limits and exponent cancellation',
  async (variant) => {
    const longZeros = 16 * 1024 * 1024 - 32;
    await verify(
      [
        '0',
        '-0',
        '0.0',
        '-0.00e99999',
        '1',
        '-1.25',
        '10e+3',
        '1E-3',
        '1e9999999999999999999999999',
        '-1e9999999999999999999999999',
        '1e-9999999999999999999999999',
        '-1e-9999999999999999999999999',
        '',
        '-',
        '+1',
        '.1',
        '1.',
        '00',
        '-01',
        '1e',
        '1e+',
        '1e-',
        '0x1',
        'NaN',
        'Infinity',
        'null',
        'true',
        '[1]',
        '{}',
        ' 1',
        '1 ',
        '1\t',
        '1_0',
        '1,2',
        '1\u0000',
        '１',
        '1'.repeat(16 * 1024 * 1024),
        '1'.repeat(16 * 1024 * 1024 + 1),
        '0.' + '0'.repeat(20000) + '123e20003',
        '123' + '0'.repeat(20000) + 'e-20000',
        '1e+' + '0'.repeat(20000) + '3',
        '-0e-' + '9'.repeat(20000),
        '0.' + '0'.repeat(longZeros) + `1e${longZeros + 1}`,
        '1' + '0'.repeat(longZeros) + `e-${longZeros}`,
      ],
      'grammar',
      variant
    );
  }
);

it.each(variants)(
  '%s matches JSON.parse around rounding midpoints in every finite binary64 exponent range',
  async (variant) => {
    const tokens: string[] = [];
    const fractionLimit = 1n << 52n;
    // Exact dyadic midpoints are rendered with BigInt arithmetic, independently
    // of the production decimal accumulator and the host's strtod.
    for (let exponent = 0; exponent < 2047; exponent++) {
      for (const fraction of [0n, fractionLimit - 2n, fractionLimit - 1n]) {
        const significand =
          exponent === 0 ? fraction : fractionLimit + fraction;
        const power = exponent === 0 ? -1075 : exponent - 1023 - 53;
        const numerator = 2n * significand + 1n;
        const coefficient =
          power < 0
            ? numerator * 5n ** BigInt(-power)
            : numerator << BigInt(power);
        const scale = power < 0 ? -power : 0;
        const padding = 1200;
        const extended = coefficient * 10n ** BigInt(padding);
        for (const offset of [-1n, 0n, 1n]) {
          const token = `${extended + offset}e-${scale + padding}`;
          tokens.push(token, '-' + token);
        }
      }
    }
    expect(tokens).toHaveLength(36846);
    await verify(tokens, 'midpoints', variant);
  }
);

it.each(variants)(
  '%s matches deterministic long decimal mantissas with mixed exponents and signs',
  async (variant) => {
    let seed = 0xa91743d2;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const tokens: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const length = 1 + (random() % 1800);
      let digits = String(1 + (random() % 9));
      for (let j = 1; j < length; j++) digits += random() % 10;
      const point = 1 + (random() % length);
      const mantissa =
        point === length
          ? digits
          : digits.slice(0, point) + '.' + digits.slice(point);
      tokens.push(
        `${(random() >>> 16) & 1 ? '-' : ''}${mantissa}e${Number(random() % 2401) - 1200}`
      );
    }
    expect(tokens.some((token) => token.startsWith('-'))).toBe(true);
    expect(tokens.some((token) => !token.startsWith('-'))).toBe(true);
    await verify(tokens, 'random', variant);
  }
);
