// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import {
  createElevationJson,
  type ElevationJson,
} from '../src/elevation-json-decoding.ts';
import {
  elevationSamplesPointer,
  type ElevationSamples,
} from '../src/elevation-decoding.ts';
import { createMeter } from '../src/measurement.ts';
import { decodeLegacyElevationGrid } from './elevation-json-legacy-fixture.ts';

afterEach(() => vi.restoreAllMocks());

const text = (patch: Record<string, unknown>): string =>
  JSON.stringify({
    format: 'chronical-elevation-grid',
    version: 1,
    verticalReference: 'sphere',
    unit: 'meters',
    tilingScheme: 'equirectangular',
    width: 1,
    height: 1,
    sampleLocation: 'cell-centers',
    halo: 0,
    bounds: { west: 0, north: 1, east: 1, south: 0 },
    values: [42],
    ...patch,
  });
const encoded = (patch: Record<string, unknown>): Uint8Array =>
  new TextEncoder().encode(text(patch));
const finish = (job: ElevationJson, bytes: number, cells: number): void => {
  let complete = false;
  while (!complete) {
    const before = job.info();
    complete = job.step(bytes, cells);
    const after = job.info();
    const work =
      after.utf8Bytes -
      before.utf8Bytes +
      (after.syntaxBytes - before.syntaxBytes) +
      (after.metadataBytes - before.metadataBytes) +
      (after.valueBytes - before.valueBytes);
    expect(work).toBeLessThanOrEqual(bytes);
    expect(
      after.completedSamples - before.completedSamples
    ).toBeLessThanOrEqual(cells);
    if (!complete)
      expect(
        work > 0 ||
          after.completedSamples > before.completedSamples ||
          after.phase !== before.phase
      ).toBe(true);
  }
};
const bits = (values: Float32Array): number[] => [
  ...new Uint32Array(values.buffer, values.byteOffset, values.length),
];

it.each(['scalar', 'simd'] as const)(
  'decodes a %s local JSON cell with independently owned metadata and samples',
  async (variant) => {
    const core = await createCore(variant);
    const bytes = new TextEncoder().encode(
      '{"format":"chronical-elevation-grid","version":1,"verticalReference":"sphere","unit":"meters","tilingScheme":"equirectangular","width":1,"height":1,"sampleLocation":"cell-centers","halo":-0,"bounds":{"west":-0,"north":1,"east":1,"south":-0},"values":[42]}'
    );
    const job = createElevationJson(core, bytes.length);
    try {
      job.write(bytes);
      while (!job.step(7, 1)) {}
      expect(job.info()).toMatchObject({
        width: 1,
        height: 1,
        stride: 1,
        rows: 1,
        count: 1,
        inputLength: bytes.length,
        utf8Bytes: bytes.length,
        syntaxBytes: bytes.length,
        completedSamples: 1,
        tilingScheme: 'equirectangular',
        sampleLocation: 'cell-centers',
        halo: -0,
        west: -0,
        north: 1,
        east: 1,
        south: -0,
        referenceUnits: 6,
        status: 1,
        phase: 5,
        taken: false,
        error: 0,
      });
      const reference = job.readReference(0, 4096);
      expect([...reference]).toEqual([115, 112, 104, 101, 114, 101]);
      expect(reference.buffer).not.toBe(core.memory.buffer);
      const samples = job.take();
      try {
        job.release();
        expect([...reference]).toEqual([115, 112, 104, 101, 114, 101]);
        expect(samples.read()).toEqual({
          values: new Float32Array([42]),
          validity: new Uint8Array([1]),
        });
      } finally {
        samples.dispose();
      }
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'matches %s independent JSON values, geometry and UTF16 across bounded schedules',
  async (variant) => {
    const core = await createCore(variant);
    for (const tilingScheme of ['equirectangular', 'web-mercator'])
      for (const sampleLocation of ['nodes', 'cell-centers'])
        for (const halo of [0, 1]) {
          const count = (3 + 2 * halo) * (2 + 2 * halo);
          const valueText = Array.from({ length: count }, (_, index) =>
            index % 4 === 0
              ? 'null'
              : index % 4 === 1
                ? '-0'
                : String(index * -0.125)
          ).join(',');
          const json = text({
            width: 3,
            height: 2,
            tilingScheme,
            sampleLocation,
            halo,
            verticalReference: 'datum-\ud800-😀-\udc00',
            values: [],
          })
            .replace('"values":[]', `"values":[${valueText}]`)
            .replace('"west":0', '"west":-0')
            .replace('"south":0', '"south":-0');
          const input = new TextEncoder().encode(json);
          const expected = await decodeLegacyElevationGrid(input, undefined);
          for (const budget of [1, 31]) {
            const job = createElevationJson(core, input.length);
            let samples: ElevationSamples | undefined;
            try {
              job.write(input);
              finish(job, budget, 1);
              const info = job.info();
              expect(info).toMatchObject({
                width: 3,
                height: 2,
                stride: 3 + 2 * halo,
                rows: 2 + 2 * halo,
                count,
                tilingScheme,
                sampleLocation,
                halo,
                west: -0,
                south: -0,
                status: 1,
                error: 0,
              });
              expect([...job.readReference(0, 4096)]).toEqual(
                Array.from(
                  { length: expected.verticalReference.length },
                  (_, index) => expected.verticalReference.charCodeAt(index)
                )
              );
              samples = job.take();
              const actual = samples.read();
              expect(bits(actual.values)).toEqual(bits(expected.values));
              expect(actual.validity).toEqual(expected.validity);
              expect(job.info().taken).toBe(true);
              expect(() => job.take()).toThrow(Error);
              expect(() => job.step(1, 1)).toThrow(Error);
            } finally {
              samples?.dispose();
              job.release();
            }
          }
        }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves %s whole-document error priority, duplicate keys and semantic classifications',
  async (variant) => {
    const core = await createCore(variant);
    const base = text({
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      values: [0, 0, 0, 0],
    });
    const cases: [string | Uint8Array, number][] = [
      ['', 0],
      ['{"bad":', 0],
      [new Uint8Array([123, 255]), 0],
      [base.slice(0, -1) + ',"extra":[}', 0],
      [base.slice(0, -1) + ',"extra":null}', 1],
      [
        base
          .replace('"unit":"meters"', '"unit":"feet"')
          .replace('"width":2', '"width":0'),
        2,
      ],
      [base.replace('"width":2', '"width":0'), 3],
      [base.replace('"width":2', '"width":1'), 4],
      [
        base
          .replace('[0,0,0,0]', '[]')
          .replace('"bounds":{', '"bounds":null,"old":{'),
        1,
      ],
      [base.replace('[0,0,0,0]', '[]'), 5],
      [text({ bounds: null, values: [false] }), 6],
      [
        text({
          bounds: { west: 180, north: 1, east: 181, south: 0 },
          values: [false],
        }),
        7,
      ],
      [text({ values: [{ toString: 0 }] }), 8],
      [text({ values: [[{ toString: 0 }]] }), 8],
      [text({ values: [1e40] }), 8],
    ];
    for (const [source, semantic] of cases) {
      const input =
        typeof source === 'string' ? new TextEncoder().encode(source) : source;
      let expected: unknown;
      try {
        await decodeLegacyElevationGrid(input, undefined);
      } catch (error) {
        expected = error;
      }
      expect(expected).toBeInstanceOf(Error);
      const job = createElevationJson(core, input.length);
      try {
        job.write(input);
        const errorClass =
          expected instanceof SyntaxError
            ? SyntaxError
            : expected instanceof TypeError
              ? TypeError
              : RangeError;
        expect(() => finish(job, 7, 1)).toThrow(errorClass);
        const info = job.info();
        expect(info.status).toBe(
          errorClass === SyntaxError ? -5 : errorClass === TypeError ? -2 : -1
        );
        expect(info.error).toBe(semantic);
        expect(() => job.step(7, 1)).toThrow(errorClass);
        expect(job.info()).toEqual(info);
        expect(() => job.take()).toThrow(Error);
        expect(() => job.readReference(0, 1)).toThrow(Error);
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
    const duplicate = new TextEncoder().encode(
      '{"width":false,"values":[[false]],"bounds":[],' +
        base.slice(1, -1) +
        ',"wi\\u0064th":2}'
    );
    const job = createElevationJson(core, duplicate.length);
    try {
      job.write(duplicate);
      finish(job, 1, 1);
      expect(job.info().status).toBe(1);
    } finally {
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s invalid calls atomic and bounds completed reference access',
  async (variant) => {
    const core = await createCore(variant);
    const input = encoded({});
    const create = vi.fn(core.api.gm_elevation_json_create);
    const scoped = {
      ...core,
      api: { ...core.api, gm_elevation_json_create: create },
    };
    for (const length of [
      -1,
      0.5,
      NaN,
      Infinity,
      0x100000000,
      16 * 1024 * 1024 + 1,
    ])
      expect(() => createElevationJson(scoped, length)).toThrow(RangeError);
    expect(create).not.toHaveBeenCalled();
    create.mockReturnValueOnce(0);
    expect(() => createElevationJson(scoped, input.length)).toThrow(
      /allocation/i
    );
    const job = createElevationJson(scoped, input.length);
    try {
      const before = job.info();
      expect(() => job.step(1, 1)).toThrow(Error);
      expect(() => job.take()).toThrow(Error);
      expect(() => job.readReference(0, 1)).toThrow(Error);
      expect(() => job.write(input.subarray(1))).toThrow(RangeError);
      expect(job.info()).toEqual(before);
      job.write(input);
      for (const budget of [0, -1, 1.5, NaN, Infinity, 0x100000000]) {
        expect(() => job.step(budget, 1)).toThrow(RangeError);
        expect(() => job.step(1, budget)).toThrow(RangeError);
        expect(job.info()).toEqual(before);
      }
      expect(() => job.write(input)).toThrow(Error);
      finish(job, 31, 1);
      const complete = job.info();
      for (const offset of [-1, 0.5, NaN, Infinity, 7])
        expect(() => job.readReference(offset, 1)).toThrow(RangeError);
      for (const count of [0, -1, 0.5, NaN, Infinity, 4097])
        expect(() => job.readReference(0, count)).toThrow(RangeError);
      expect(job.readReference(6, 1)).toEqual(new Uint16Array());
      expect(job.info()).toEqual(complete);
      expect(job.step(1, 1)).toBe(true);
      expect(job.info()).toEqual(complete);
      const stale = job.info();
      Object.assign(stale, { width: 123, referenceUnits: 123, status: 0 });
      expect(job.info()).toEqual(complete);
    } finally {
      job.release();
    }
    expect(() => job.info()).toThrow(Error);
    expect(() => job.write(input)).toThrow(Error);
    expect(() => job.step(1, 1)).toThrow(Error);
    expect(() => job.take()).toThrow(Error);
    expect(() => job.readReference(0, 1)).toThrow(Error);
    job.release();
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies %s long UTF16 metadata independently across heap growth without sample readback',
  async (variant) => {
    const core = await createCore(variant);
    const reference =
      'a'.repeat(4095) + '😀' + '\ud800' + 'b'.repeat(65536) + '\udc00Z';
    const input = encoded({ verticalReference: reference });
    const job = createElevationJson(core, input.length);
    let samples: ElevationSamples | undefined;
    try {
      job.write(input);
      job.step(127, 1);
      core.memory.grow(1);
      finish(job, 257, 1);
      expect(job.info().referenceUnits).toBe(reference.length);
      const first = job.readReference(0, 4096);
      expect(first.length).toBe(4096);
      expect(first[4095]).toBe(0xd83d);
      core.memory.grow(1);
      const second = job.readReference(4096, 4096);
      expect(second[0]).toBe(0xde00);
      expect(second[1]).toBe(0xd800);
      for (let offset = 0; offset < reference.length; offset += 4096) {
        const part = job.readReference(offset, 4096);
        expect(part.length).toBeLessThanOrEqual(4096);
        expect([...part]).toEqual(
          Array.from({ length: part.length }, (_, index) =>
            reference.charCodeAt(offset + index)
          )
        );
      }
      samples = job.take();
      expect(job.readReference(reference.length - 2, 4096)).toEqual(
        new Uint16Array([0xdc00, 90])
      );
      job.release();
      core.memory.grow(1);
      expect(first[4095]).toBe(0xd83d);
      expect(second[0]).toBe(0xde00);
      expect(samples.info()).toMatchObject({
        count: 1,
        minimum: 42,
        maximum: 42,
      });
    } finally {
      samples?.dispose();
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'uses one %s input copy and separates reference metadata bytes from sample reads',
  async (variant) => {
    const meter = createMeter(() => 0);
    meter.enabled = true;
    const core = await createCore(variant, meter);
    core.setElevationObservation(true);
    const input = encoded({ verticalReference: 'datum-😀' }),
      original = input.slice();
    const job = createElevationJson(core, input.length);
    let copies = 0;
    const set = Uint8Array.prototype.set;
    const spy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, source, offset) {
        if (source === input) copies++;
        set.call(this, source, offset);
      });
    try {
      const write = meter.measureInput(() => job.write(input));
      expect(write.measurement!.work.elevationJsonInputBytes).toBe(
        input.length
      );
      expect(copies).toBe(1);
      expect(input).toEqual(original);
    } finally {
      spy.mockRestore();
    }
    let samples: ElevationSamples | undefined;
    try {
      finish(job, 7, 1);
      const reference = meter.measureInput(() => job.readReference(0, 4096));
      expect(reference.measurement!.work.elevationJsonReferenceBytes).toBe(16);
      expect(reference.measurement!.work.elevationReadBytes ?? 0).toBe(0);
      samples = job.take();
      expect(core.getElevationStatistics()).toMatchObject({
        acceptedInputBytes: input.length,
        utf8Bytes: input.length,
        txtBytes: 0,
        decodedSamples: 1,
        completedGrids: 1,
        pngContainerBytes: 0,
        pngCrcBytes: 0,
        pngFilterBytes: 0,
      });
      expect(samples.info().minimum).toBe(42);
    } finally {
      samples?.dispose();
      job.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s input copies after refusal or heap growth and defers disposal through the copy',
  async (variant) => {
    const core = await createCore(variant),
      input = encoded({});
    const failure = new Error('input copy refused');
    for (const action of ['throw', 'grow', 'dispose'] as const) {
      const job = createElevationJson(core, input.length);
      const set = Uint8Array.prototype.set;
      let invoked = false,
        live = 0;
      const spy = vi
        .spyOn(Uint8Array.prototype, 'set')
        .mockImplementation(function (this: Uint8Array, source, offset) {
          if (!invoked && source === input) {
            invoked = true;
            expect(() => job.info()).toThrow(/busy/i);
            expect(() => job.step(1, 1)).toThrow(/busy/i);
            if (action === 'dispose') {
              job.release();
              live = core.getElevationMemory().currentBytes;
            }
            set.call(this, source, offset);
            if (action === 'grow') core.memory.grow(1);
            if (action === 'throw') throw failure;
            return;
          }
          set.call(this, source, offset);
        });
      try {
        if (action === 'throw') expect(() => job.write(input)).toThrow(failure);
        else expect(() => job.write(input)).toThrow(Error);
      } finally {
        spy.mockRestore();
      }
      try {
        expect(invoked).toBe(true);
        if (action === 'dispose') {
          expect(live).toBeGreaterThan(0);
          expect(core.getElevationMemory().currentBytes).toBe(0);
        } else {
          job.write(input);
          finish(job, 31, 1);
          expect(job.info().status).toBe(1);
        }
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'retries %s reference copies without advancing hidden state and rejects reentrant disposal',
  async (variant) => {
    const core = await createCore(variant),
      input = encoded({ verticalReference: 'datum-\ud800-😀' });
    const failure = new Error('reference copy refused');
    for (const action of ['throw', 'grow', 'dispose'] as const) {
      const job = createElevationJson(core, input.length);
      job.write(input);
      finish(job, 31, 1);
      const expected = job.readReference(0, 4096),
        set = Uint16Array.prototype.set;
      let invoked = false,
        live = 0;
      const spy = vi
        .spyOn(Uint16Array.prototype, 'set')
        .mockImplementation(function (this: Uint16Array, source, offset) {
          if (
            !invoked &&
            source instanceof Uint16Array &&
            source.buffer === core.memory.buffer
          ) {
            invoked = true;
            expect(() => job.readReference(0, 1)).toThrow(/busy/i);
            if (action === 'dispose') {
              job.release();
              live = core.getElevationMemory().currentBytes;
            }
            set.call(this, source, offset);
            if (action === 'grow') core.memory.grow(1);
            if (action === 'throw') throw failure;
            return;
          }
          set.call(this, source, offset);
        });
      try {
        if (action === 'throw')
          expect(() => job.readReference(0, 4096)).toThrow(failure);
        else expect(() => job.readReference(0, 4096)).toThrow(Error);
      } finally {
        spy.mockRestore();
      }
      try {
        expect(invoked).toBe(true);
        if (action === 'dispose') {
          expect(live).toBeGreaterThan(0);
          expect(core.getElevationMemory().currentBytes).toBe(0);
        } else {
          expect(job.readReference(0, 4096)).toEqual(expected);
          expect(job.info().status).toBe(1);
        }
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'accepts fresh %s same-heap input after construction and shares taken leases across facades only',
  async (variant) => {
    const core = await createCore(variant),
      other = await createCore(variant),
      facade = createCoreFacade(core, undefined);
    const input = encoded({}),
      pointer = core.allocate(input.length);
    let samples: ElevationSamples | undefined,
      retained: ElevationSamples | undefined;
    const job = createElevationJson(facade, input.length);
    try {
      core.memory.grow(1);
      const borrowed = new Uint8Array(
        core.memory.buffer,
        pointer,
        input.length
      );
      borrowed.set(input);
      job.write(borrowed);
      borrowed.fill(0);
      finish(job, 31, 1);
      samples = job.take();
      retained = samples.retain();
      job.release();
      const native = elevationSamplesPointer(core, samples);
      expect(elevationSamplesPointer(facade, retained)).toBe(native);
      expect(() => elevationSamplesPointer(other, samples!)).toThrow(/heap/i);
      expect(() => elevationSamplesPointer(core, { ...samples! })).toThrow(
        /owner/i
      );
      samples.dispose();
      expect(retained.info()).toMatchObject({ references: 1, minimum: 42 });
      expect(() => elevationSamplesPointer(core, samples!)).toThrow(
        /disposed/i
      );
    } finally {
      retained?.dispose();
      samples?.dispose();
      job.release();
      core.api.free(pointer);
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    expect(other.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans %s native results when step, metadata, reference or take callbacks close the job',
  async (variant) => {
    const core = await createCore(variant),
      input = encoded({});
    for (const operation of ['step', 'info', 'reference', 'take'] as const) {
      let job: ElevationJson,
        armed = false;
      const api = {
        ...core.api,
        gm_elevation_json_step: (
          pointer: number,
          bytes: number,
          cells: number
        ): number => {
          const status = core.api.gm_elevation_json_step(pointer, bytes, cells);
          if (armed && operation === 'step') job.release();
          return status;
        },
        gm_elevation_json_info: (pointer: number): number => {
          const result = core.api.gm_elevation_json_info(pointer);
          if (armed && operation === 'info') job.release();
          return result;
        },
        gm_elevation_json_reference: (pointer: number): number => {
          const result = core.api.gm_elevation_json_reference(pointer);
          if (armed && operation === 'reference') job.release();
          return result;
        },
        gm_elevation_json_take: (pointer: number): number => {
          const result = core.api.gm_elevation_json_take(pointer);
          if (armed && operation === 'take') job.release();
          return result;
        },
      };
      job = createElevationJson({ ...core, api }, input.length);
      try {
        job.write(input);
        finish(job, 31, 1);
        armed = true;
        if (operation === 'step')
          expect(() => job.step(1, 1)).toThrow(/disposed/i);
        else if (operation === 'info')
          expect(() => job.info()).toThrow(/disposed/i);
        else if (operation === 'reference')
          expect(() => job.readReference(0, 1)).toThrow(/disposed/i);
        else expect(() => job.take()).toThrow(/disposed/i);
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases %s transferred samples after registration refusal or reentrant self-disposal',
  async (variant) => {
    const core = await createCore(variant),
      input = encoded({});
    const failure = new Error('sample registration refused');
    for (const mode of [
      'throw-before',
      'throw-after',
      'dispose-before',
      'dispose-after',
      'close-job',
    ] as const) {
      const job = createElevationJson(core, input.length);
      job.write(input);
      finish(job, 31, 1);
      const set = WeakMap.prototype.set;
      let rejected: unknown,
        entered = false;
      // Use a synchronous replacement: Vitest spies themselves register WeakMap entries.
      WeakMap.prototype.set = function (
        this: WeakMap<object, unknown>,
        key,
        value
      ) {
        entered = true;
        if (mode === 'throw-after' || mode === 'dispose-after')
          set.call(this, key, value);
        if (mode.startsWith('dispose')) {
          (key as ElevationSamples).dispose();
          if (mode === 'dispose-before') set.call(this, key, value);
          return this;
        }
        if (mode === 'close-job') {
          job.release();
          return set.call(this, key, value);
        }
        throw failure;
      };
      try {
        try {
          job.take();
        } catch (error) {
          rejected = error;
        }
      } finally {
        WeakMap.prototype.set = set;
      }
      try {
        expect(entered).toBe(true);
        if (mode.startsWith('throw')) expect(rejected).toBe(failure);
        else expect(rejected).toBeInstanceOf(Error);
        if (mode !== 'close-job') expect(job.info().taken).toBe(true);
        expect(core.getElevationMemory().sampleBlocks).toBe(0);
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s on/off results equal and separates live ownership from peak reset',
  async (variant) => {
    const meter = createMeter(() => 0),
      core = await createCore(variant, meter);
    const input = encoded({
      width: 2,
      values: [42, null],
      verticalReference: 'datum-\ud800',
    });
    const outcomes: unknown[] = [];
    for (const enabled of [false, true]) {
      meter.enabled = enabled;
      core.setElevationObservation(enabled);
      const before = core.getElevationStatistics();
      const job = createElevationJson(core, input.length);
      let samples: ElevationSamples | undefined;
      try {
        const write = meter.measureInput(() => job.write(input));
        expect(write.measurement === undefined).toBe(!enabled);
        finish(job, 31, 1);
        const snapshot = job.info(),
          reference = job.readReference(0, 4096);
        samples = job.take();
        outcomes.push({
          info: snapshot,
          reference: [...reference],
          read: samples.read(),
        });
        expect(core.getElevationMemory()).toMatchObject({
          decoders: 1,
          sampleBlocks: 1,
          sampleReferences: 1,
          sampleBytes: 10,
        });
        const current = core.getElevationMemory().currentBytes;
        expect(current).toBeGreaterThan(input.length + 10);
        core.resetElevationPeaks();
        expect(core.getElevationMemory().peakBytes).toBe(current);
        job.release();
        expect(core.getElevationMemory()).toMatchObject({
          decoders: 0,
          sampleBlocks: 1,
          sampleBytes: 10,
          inputBytes: 0,
        });
        if (!enabled) expect(core.getElevationStatistics()).toEqual(before);
      } finally {
        samples?.dispose();
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
      core.resetElevationPeaks();
      expect(core.getElevationMemory().peakBytes).toBe(0);
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'releases unpublished %s candidates cancelled in each decoding phase',
  async (variant) => {
    const core = await createCore(variant),
      input = encoded({ verticalReference: 'datum-' + 'a'.repeat(32) });
    for (const phase of [0, 1, 2, 3, 4, 5]) {
      const job = createElevationJson(core, input.length);
      job.write(input);
      try {
        while (job.info().phase < phase) job.step(1, 1);
        expect(job.info().phase).toBe(phase);
        if (phase !== 5) expect(() => job.take()).toThrow(Error);
      } finally {
        job.release();
      }
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'handles maximum %s encoded reference storage and one million native cells',
  async (variant) => {
    const core = await createCore(variant);
    const limit = 16 * 1024 * 1024;
    const units = limit - encoded({ verticalReference: '' }).length;
    const input = encoded({
      verticalReference: 'A' + 'b'.repeat(units - 2) + 'Z',
    });
    expect(input.length).toBe(limit);
    const referenceJob = createElevationJson(core, input.length);
    let referenceSamples: ElevationSamples | undefined;
    try {
      referenceJob.write(input);
      finish(referenceJob, 262144, 65536);
      expect(referenceJob.info()).toMatchObject({
        inputLength: limit,
        referenceUnits: units,
        count: 1,
        status: 1,
      });
      expect(referenceJob.readReference(0, 2)).toEqual(
        new Uint16Array([65, 98])
      );
      expect(referenceJob.readReference(Math.floor(units / 2), 1)).toEqual(
        new Uint16Array([98])
      );
      expect(referenceJob.readReference(units - 2, 4096)).toEqual(
        new Uint16Array([98, 90])
      );
      expect(core.getElevationMemory().metadataBytes).toBeGreaterThan(
        units * 2
      );
      referenceSamples = referenceJob.take();
      referenceJob.release();
      expect(referenceSamples.info()).toMatchObject({
        count: 1,
        validCount: 1,
        minimum: 42,
      });
      expect(core.getElevationMemory()).toMatchObject({
        decoders: 0,
        inputBytes: 0,
        sampleBytes: 5,
      });
    } finally {
      referenceSamples?.dispose();
      referenceJob.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
    const count = 1048576;
    const cells = new TextEncoder().encode(
      text({
        width: 1024,
        height: 1024,
        sampleLocation: 'nodes',
        values: [],
      }).replace(
        '"values":[]',
        '"values":[' + 'null,'.repeat(count - 1) + 'null]'
      )
    );
    const cellJob = createElevationJson(core, cells.length);
    let cellSamples: ElevationSamples | undefined;
    try {
      cellJob.write(cells);
      finish(cellJob, 262144, 65536);
      expect(cellJob.info()).toMatchObject({
        count,
        completedSamples: count,
        width: 1024,
        height: 1024,
        status: 1,
      });
      cellSamples = cellJob.take();
      cellJob.release();
      expect(cellSamples.info()).toMatchObject({
        width: 1024,
        height: 1024,
        count,
        validCount: 0,
        minimum: 0,
        maximum: 0,
        payloadBytes: count * 5,
      });
      expect(core.getElevationMemory().sampleBytes).toBe(count * 5);
    } finally {
      cellSamples?.dispose();
      cellJob.release();
    }
    expect(core.getElevationMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s copy publication when observation throws or disposes its owner',
  async (variant) => {
    const meter = createMeter(() => 0),
      core = await createCore(variant, meter);
    meter.enabled = true;
    const input = encoded({}),
      failure = new Error('copy observation refused');
    for (const operation of ['input', 'reference'] as const) {
      for (const action of ['throw', 'dispose'] as const) {
        const job = createElevationJson(core, input.length);
        if (operation === 'reference') {
          job.write(input);
          finish(job, 31, 1);
        }
        const work = meter.work;
        const spy = vi
          .spyOn(meter, 'work')
          .mockImplementation((name, count) => {
            work(name, count);
            if (
              name ===
              (operation === 'input'
                ? 'elevationJsonInputBytes'
                : 'elevationJsonReferenceBytes')
            ) {
              if (action === 'dispose') job.release();
              else throw failure;
            }
          });
        try {
          const call = () =>
            operation === 'input'
              ? job.write(input)
              : job.readReference(0, 4096);
          if (action === 'throw') expect(call).toThrow(failure);
          else expect(call).toThrow(/disposed/i);
        } finally {
          spy.mockRestore();
        }
        try {
          if (action === 'throw') {
            if (operation === 'input') {
              job.write(input);
              finish(job, 31, 1);
            }
            expect([...job.readReference(0, 4096)]).toEqual([
              115, 112, 104, 101, 114, 101,
            ]);
          }
        } finally {
          job.release();
        }
        expect(core.getElevationMemory().currentBytes).toBe(0);
      }
    }
  }
);
