// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'vite';
import emsdkEnv from 'emsdk-env/vite';

const run = promisify(execFile);
const variants = ['host', 'sanitized', 'scalar', 'simd'] as const;
type Variant = (typeof variants)[number];
interface ShaDriver extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  readonly _initialize: () => void;
  readonly test_contract: () => void;
  readonly test_reset: () => void;
  readonly test_input: () => number;
  readonly test_push: (count: number) => void;
  readonly test_finish: () => number;
  readonly test_allocations: () => number;
  readonly test_updates: () => number;
  readonly test_finishes: () => number;
  readonly test_large: () => number;
}
interface Message {
  readonly bytes: Uint8Array;
  readonly schedule: number;
}
const wasm = new Map<Variant, ShaDriver>();
const reports: Record<string, unknown>[] = [];
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step19-sha256-inventory-driver-'));
  for (const variant of ['host', 'sanitized']) {
    await run('make', [
      '-f',
      'tests/native/Makefile',
      'sha256',
      `OUT=${join(directory, variant)}`,
      ...(variant === 'sanitized'
        ? [
            'CFLAGS=-std=c99 -Wall -Wextra -Werror -O1 -g -ffunction-sections -fdata-sections -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie',
          ]
        : []),
    ]);
  }
  // Use the same documented Vite/emsdk-env route as json-number-native.test.ts.
  // These standalone modules never add exports or generated assets to the core.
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
          options: ['-std=c99', '-O3', '-Wall', '-Wextra', '-Werror'],
          linkOptions: [
            '--no-entry',
            '-Wl,--wrap=malloc,--wrap=calloc,--wrap=realloc',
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
            '_test_allocations',
            '_test_updates',
            '_test_finishes',
            '_test_large',
          ],
        },
        targets: {
          scalar: { sources: ['sha256.c', resolve('tests/native/sha256.c')] },
          simd: {
            sources: ['sha256.c', resolve('tests/native/sha256.c')],
            options: ['-msimd128'],
            linkOptions: ['-msimd128'],
          },
        },
      }),
      {
        name: 'sha256-driver',
        resolveId: (id) =>
          id === resolve('sha256-driver') ? '\0sha256-driver' : undefined,
        load: (id) =>
          id === '\0sha256-driver' ? 'export const ready = true;' : undefined,
      },
    ],
    build: { write: false, lib: { entry: 'sha256-driver', formats: ['es'] } },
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
    const api = instance.exports as ShaDriver;
    api._initialize();
    wasm.set(variant, api);
  }
});
afterAll(async () => {
  if (!directory) return;
  const sources: Record<string, string> = {};
  for (const file of [
    'native/sha256.c',
    'native/sha256.h',
    'tests/native/sha256.c',
    'tests/sha256-native.test.ts',
    'tests/native/Makefile',
  ])
    sources[file] = createHash('sha256')
      .update(await readFile(file))
      .digest('hex');
  await writeFile(
    join(directory, 'summary.json'),
    JSON.stringify({ directory, sources, reports }, null, 2) + '\n'
  );
  if (process.env.GM_SHA256_KEEP === '1')
    console.info(JSON.stringify({ driverDirectory: directory }));
  else await rm(directory, { recursive: true, force: true });
});

// Node's independent implementation is used only by the test oracle.
// https://nodejs.org/api/crypto.html#hashupdatedata-inputencoding
// https://nodejs.org/api/crypto.html#hashdigestencoding
const hash = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
const verify = async (
  messages: readonly Message[],
  name: string,
  variant: Variant
): Promise<void> => {
  const parts: Buffer[] = [];
  for (const { bytes, schedule } of messages) {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(bytes.length, 0);
    header.writeUInt32LE(schedule, 4);
    parts.push(header, Buffer.from(bytes));
  }
  const path = join(directory, name + '.bin');
  await writeFile(path, Buffer.concat(parts));
  let rows: string[];
  let growths = 0;
  const api = wasm.get(variant);
  if (api) {
    rows = messages.map(({ bytes, schedule }) => {
      api.test_reset();
      const pointer = api.test_input(),
        halfway = Math.floor(bytes.length / 2);
      const finish = (): string =>
        Buffer.from(
          new Uint8Array(api.memory.buffer, api.test_finish(), 32)
        ).toString('hex');
      let prefix = halfway ? '' : finish();
      for (let offset = 0, window = 0; offset < bytes.length;) {
        let count = Math.min(
          schedule || [1, 31, 64, 65, 4096, 7][window++ % 6],
          4096,
          bytes.length - offset
        );
        if (offset < halfway) count = Math.min(count, halfway - offset);
        const input = new Uint8Array(api.memory.buffer, pointer, count);
        input.set(bytes.subarray(offset, offset + count));
        api.test_push(count);
        offset += count;
        if (!growths && offset < bytes.length) {
          api.memory.grow(1);
          expect(input.byteLength).toBe(0);
          growths++;
        }
        if (offset === halfway) prefix = finish();
      }
      return `${finish()} ${prefix} ${api.test_allocations()} ${api.test_updates()} ${api.test_finishes()}`;
    });
    expect(growths).toBe(1);
  } else {
    const result = await run(join(directory, variant), [path], {
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        ASAN_OPTIONS: 'detect_leaks=1',
        UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
      },
    });
    expect(result.stderr).toBe('');
    rows = result.stdout.trim().split('\n');
  }
  expect(rows).toHaveLength(messages.length);
  let updateCalls = 0,
    finishCalls = 0;
  for (let i = 0; i < messages.length; i++) {
    const { bytes, schedule } = messages[i];
    const [actual, prefix, allocations, updates, finishes] = rows[i].split(' ');
    const label = `${name} ${variant} message${i} length${bytes.length} schedule${schedule}`;
    expect(actual, label).toBe(hash(bytes));
    expect(prefix, label).toBe(
      hash(bytes.subarray(0, Math.floor(bytes.length / 2)))
    );
    expect(allocations, label).toBe('0');
    expect(Number(finishes), label).toBe(4);
    expect(Number(updates), label).toBeGreaterThanOrEqual(bytes.length ? 1 : 0);
    updateCalls += Number(updates);
    finishCalls += Number(finishes);
  }
  const report = {
    scenario: name,
    variant,
    messages: messages.length,
    digestComparisons: messages.length * 2,
    bytes: messages.reduce((sum, item) => sum + item.bytes.length, 0),
    maximumBytes: Math.max(...messages.map((item) => item.bytes.length)),
    updateCalls,
    finishCalls,
    allocations: 0,
    growths,
    corpus: path,
  };
  reports.push(report);
  console.info(JSON.stringify(report));
};

it.each(variants)(
  'preserves %s state/output on rejected calls and allows repeated finish, continuation and reset without allocation',
  async (variant) => {
    const api = wasm.get(variant);
    if (api) api.test_contract();
    else {
      const result = await run(join(directory, variant), [], {
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1',
          UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
        },
      });
      expect(result.stderr).toBe('');
      expect(result.stdout.trim()).toBe('ok contract allocations=0');
    }
    const report = {
      scenario: 'contract',
      variant,
      allocations: 0,
      simulatedMaximumBytes: '2305843009213693951',
    };
    reports.push(report);
    console.info(JSON.stringify(report));
  }
);

it.each(variants)(
  'matches published SHA-256 vectors and a million bytes through %s split input',
  async (variant) => {
    // NIST one/two-block examples; external implementation code is not copied.
    // https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Standards-and-Guidelines/documents/examples/SHA256.pdf
    const vectors = [
      {
        bytes: Buffer.alloc(0),
        expected:
          'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      },
      {
        bytes: Buffer.from('abc'),
        expected:
          'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      },
      {
        bytes: Buffer.from(
          'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'
        ),
        expected:
          '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      },
      {
        bytes: Buffer.alloc(1_000_000, 0x61),
        expected:
          'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
      },
    ];
    for (const vector of vectors)
      expect(hash(vector.bytes)).toBe(vector.expected);
    await verify(
      vectors.map(({ bytes }) => ({ bytes, schedule: 0 })),
      'known',
      variant
    );
  }
);

it.each(variants)(
  'preserves every padding residue and chunk boundary on %s',
  async (variant) => {
    const lengths = [
      ...Array.from({ length: 131 }, (_, i) => i),
      191,
      192,
      193,
      255,
      256,
      257,
      511,
      512,
      513,
      4095,
      4096,
      4097,
    ];
    const messages: Message[] = [];
    for (const length of lengths) {
      const bytes = Uint8Array.from(
        { length },
        (_, i) => (i * 131 + length * 17) & 255
      );
      for (const schedule of [1, 2, 3, 31, 63, 64, 65, 4096, 0])
        messages.push({ bytes, schedule });
    }
    await verify(messages, 'boundaries', variant);
  }
);

it.each(variants)(
  'matches independent SHA-256 for deterministic binary messages on %s',
  async (variant) => {
    let seed = 0x4a536861;
    const random = (): number =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const seen = new Set<number>(),
      buckets = new Set<number>();
    const messages: Message[] = [];
    for (let i = 0; i < 256; i++) {
      const length = random() % 16385;
      buckets.add(Math.min(15, Math.floor(length / 1024)));
      const bytes = Uint8Array.from({ length }, () => {
        const byte = random() >>> 24;
        seen.add(byte);
        return byte;
      });
      messages.push({ bytes, schedule: i % 2 ? 0 : 63 + (i % 3) });
    }
    expect(seen.size).toBe(256);
    expect(buckets.size).toBe(16);
    await verify(messages, 'random', variant);
  }
);

it.each(variants)(
  'hashes 512 MiB plus one byte with a fixed input window on %s',
  async (variant) => {
    const block = Uint8Array.from(
      { length: 4096 },
      (_, i) => (i * 17 + 3) & 255
    );
    const expected = createHash('sha256');
    for (let i = 0; i < 131072; i++) expected.update(block);
    expected.update(new Uint8Array([0x7f]));
    const expectedHex = expected.digest('hex');
    const started = performance.now();
    let actual: string, allocations: number, updates: number, finishes: number;
    const api = wasm.get(variant);
    if (api) {
      const pointer = api.test_large();
      actual = Buffer.from(
        new Uint8Array(api.memory.buffer, pointer, 32)
      ).toString('hex');
      allocations = api.test_allocations();
      updates = api.test_updates();
      finishes = api.test_finishes();
    } else {
      const result = await run(join(directory, variant), ['large'], {
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1',
          UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
        },
      });
      expect(result.stderr).toBe('');
      const values = result.stdout.trim().split(' ');
      actual = values[0];
      [allocations, updates, finishes] = values.slice(1).map(Number);
    }
    const milliseconds = performance.now() - started;
    expect(actual).toBe(expectedHex);
    expect(allocations).toBe(0);
    expect(updates).toBe(131073);
    expect(finishes).toBe(2);
    const report = {
      scenario: 'large',
      variant,
      bytes: 536870913,
      windowBytes: 4096,
      digest: actual,
      allocations,
      updates,
      finishes,
      milliseconds,
    };
    reports.push(report);
    console.info(JSON.stringify(report));
  }
);
