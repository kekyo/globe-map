// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import type { CoordinateCore } from '../src/core.ts';
import { createPointHeightContext } from '../src/height-context.ts';
import type {
  PointHeightCorrection,
  PointHeightCorrectionGrid,
  SharedPointHeightCorrectionGrid,
} from '../src/height-context-types.ts';
import {
  attachHeightGridFactory,
  createHeightGridFactory,
  withFactoryHeightGridDescriptors,
} from '../src/height-grid-factory.ts';
import type {
  HeightGridDescriptor,
  HeightGridFactory,
  HeightGridGeometry,
} from '../src/height-grid-factory-types.ts';
import { createMeter } from '../src/measurement.ts';

const geometry: HeightGridGeometry = {
  width: 2,
  height: 2,
  tilingScheme: 'equirectangular',
  sampleLocation: 'nodes',
  halo: 0,
  bounds: { west: -1, north: 1, east: 1, south: -1 },
};

const sample = (
  core: CoordinateCore,
  owner: ReturnType<typeof createPointHeightContext>,
  id: string
) => {
  const input = core.allocate(40);
  try {
    core.doubles(input, 3).set([0, 0, 100]);
    expect(
      core.api.gm_height_context_sample_many(
        owner.native(),
        owner.modelId(id),
        owner.referenceId('input-datum'),
        input,
        1,
        input + 24,
        input + 32
      )
    ).toBe(1);
    return {
      height: core.doubles(input + 24, 1)[0],
      status: core.integers(input + 32, 1)[0],
    };
  } finally {
    core.api.free(input);
  }
};

const decode = (factory: HeightGridFactory, text: string) => {
  const bytes = new TextEncoder().encode(text);
  const job = factory.createTxt(2, 2, bytes.length);
  try {
    job.write(bytes);
    while (!job.step(31, 2)) {}
    return job.take();
  } finally {
    job.release();
  }
};

const model = (
  grid: PointHeightCorrectionGrid | SharedPointHeightCorrectionGrid,
  id: string,
  revision: string
): PointHeightCorrection => ({
  id,
  revision,
  fromReference: 'input-datum',
  toReference: 'sphere',
  mode: 'grid',
  grid,
});

const shared = (
  data: HeightGridDescriptor
): SharedPointHeightCorrectionGrid => ({
  unit: 'meters',
  data,
});

const legacy = (
  values: Float32Array,
  validity: Uint8Array
): PointHeightCorrectionGrid => ({
  unit: 'meters',
  ...geometry,
  values,
  validity,
});

for (const wasm of ['scalar', 'simd'] as const)
  for (const format of ['txt', 'json'] as const)
    it(`accepts ${wasm} shared ${format} corrections independently of their input and factory leases`, async () => {
      const factory = await createHeightGridFactory({ wasm });
      const map = attachHeightGridFactory(factory, undefined, undefined);
      const owner = createPointHeightContext(map.core, 'sphere');
      try {
        const bytes = new TextEncoder().encode(
          format === 'txt'
            ? '40,40\n40,40'
            : JSON.stringify({
                format: 'chronical-elevation-grid',
                version: 1,
                verticalReference: 'input-datum',
                unit: 'meters',
                ...geometry,
                values: [40, 40, 40, 40],
              })
        );
        const job =
          format === 'txt'
            ? factory.createTxt(2, 2, bytes.length)
            : factory.createJson(bytes.length);
        job.write(bytes);
        while (!job.step(31, 2)) {}
        const raw = job.take();
        job.release();
        const read = vi.spyOn(raw, 'read');
        const descriptor = factory.createGrid(raw, geometry);
        const grid: SharedPointHeightCorrectionGrid = {
          unit: 'meters',
          data: descriptor,
        };
        const correction: PointHeightCorrection = {
          id: 'offset',
          revision: '1',
          fromReference: 'input-datum',
          toReference: 'sphere',
          mode: 'grid',
          grid,
        };
        owner.setCorrections([correction]);
        expect(sample(map.core, owner, 'offset')).toEqual({
          height: 140,
          status: 1,
        });
        raw.release();
        descriptor.release();
        factory.release();
        expect(sample(map.core, owner, 'offset')).toEqual({
          height: 140,
          status: 1,
        });
        expect(read).not.toHaveBeenCalled();
        expect(map.core.getElevationMemory()).toMatchObject({
          decoders: 0,
          sampleBlocks: 1,
          sampleReferences: 1,
          sampleBytes: 20,
        });
        expect(map.core.getHeightGridMemory()).toMatchObject({
          descriptors: 1,
          ownedPayloadBytes: 0,
          sharedPayloadReferenceBytes: 20,
        });
      } finally {
        owner.dispose();
        map.dispose();
        factory.release();
      }
      expect(map.core.getElevationMemory().currentBytes).toBe(0);
      expect(map.core.getHeightGridMemory()).toEqual({
        descriptors: 0,
        descriptorBytes: 0,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 0,
      });
    });

it.each(['scalar', 'simd'] as const)(
  'preserves %s dependency revisions for shared, independent and legacy definitions',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    const reverse = createPointHeightContext(map.core, 'sphere');
    try {
      const raw = decode(factory, '-0,10\n20,30');
      const independent = decode(factory, '-0,10\n20,30');
      const reads = [vi.spyOn(raw, 'read'), vi.spyOn(independent, 'read')];
      const first = factory.createGrid(raw, geometry);
      const same = factory.createGrid(raw, geometry);
      const other = factory.createGrid(independent, geometry);
      const array = legacy(
        new Float32Array([-0, 10, 20, 30]),
        new Uint8Array(4).fill(1)
      );
      owner.setCorrections([model(shared(first), 'offset', '1')]);
      const key = owner.modelId('offset');
      const revision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      const memory = map.core.getHeightGridMemory();
      const references = raw.info().references;
      map.core.setHeightObservation(true);
      for (const [input, cells] of [
        [shared(same), 0],
        [shared(other), 4],
        [array, 4],
      ] as const) {
        const before = map.core.getHeightStatistics().correctionComparedSamples;
        owner.setCorrections([model(input, 'offset', '1')]);
        expect(
          map.core.getHeightStatistics().correctionComparedSamples - before
        ).toBe(cells);
        expect(
          map.core.api.gm_height_context_model_revision(owner.native(), key)
        ).toBe(revision);
        expect(sample(map.core, owner, 'offset')).toEqual({
          height: 115,
          status: 1,
        });
        expect(map.core.getHeightGridMemory()).toEqual(memory);
        expect(raw.info().references).toBe(references);
      }
      reverse.setCorrections([model(array, 'offset', '1')]);
      const reverseRevision = map.core.api.gm_height_context_model_revision(
        reverse.native(),
        reverse.modelId('offset')
      );
      const before = map.core.getHeightStatistics().correctionComparedSamples;
      reverse.setCorrections([model(shared(other), 'offset', '1')]);
      expect(
        map.core.getHeightStatistics().correctionComparedSamples - before
      ).toBe(4);
      expect(
        map.core.api.gm_height_context_model_revision(
          reverse.native(),
          reverse.modelId('offset')
        )
      ).toBe(reverseRevision);
      array.values.fill(900);
      array.validity.fill(0);
      raw.release();
      independent.release();
      first.release();
      same.release();
      other.release();
      factory.release();
      expect(sample(map.core, owner, 'offset')).toEqual({
        height: 115,
        status: 1,
      });
      expect(sample(map.core, reverse, 'offset')).toEqual({
        height: 115,
        status: 1,
      });
      for (const read of reads) expect(read).not.toHaveBeenCalled();
    } finally {
      reverse.dispose();
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s masked NaNs and signed zeros in same-revision definitions',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const mask = new Uint8Array([1, 0, 0, 1]);
      const words = [0x80000000, 0x7fc01234, 0, 0x42200000];
      const input = legacy(
        new Float32Array(new Uint32Array(words).buffer),
        mask
      );
      owner.setCorrections([model(input, 'offset', '1')]);
      const key = owner.modelId('offset');
      const revision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      map.core.setHeightObservation(true);
      const equalNan = legacy(
        new Float32Array(
          new Uint32Array([words[0], 0xffc05678, words[2], words[3]]).buffer
        ),
        mask
      );
      const before = map.core.getHeightStatistics().correctionComparedSamples;
      owner.setCorrections([model(equalNan, 'offset', '1')]);
      expect(
        map.core.getHeightStatistics().correctionComparedSamples - before
      ).toBe(4);
      const raw = decode(factory, '-0,e\ne,40');
      const data = factory.createGrid(raw, geometry);
      const memory = map.core.getHeightGridMemory();
      for (const changed of [
        legacy(
          new Float32Array(
            new Uint32Array([0, words[1], words[2], words[3]]).buffer
          ),
          mask
        ),
        legacy(
          new Float32Array(
            new Uint32Array([words[0], words[1], 0x80000000, words[3]]).buffer
          ),
          mask
        ),
        legacy(input.values, new Uint8Array([1, 0, 1, 1])),
        shared(data),
      ]) {
        expect(() =>
          owner.setCorrections([model(changed, 'offset', '1')])
        ).toThrow(/revision/i);
        expect(
          map.core.api.gm_height_context_model_revision(owner.native(), key)
        ).toBe(revision);
        expect(sample(map.core, owner, 'offset').status).toBe(3);
        expect(map.core.getHeightGridMemory()).toEqual(memory);
      }
      // Canonical missing +0 is equal across legacy and shared inputs, but is
      // deliberately different from the legacy masked NaN above.
      owner.setCorrections([model(shared(data), 'offset', '2')]);
      const canonicalRevision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      owner.setCorrections([
        model(legacy(new Float32Array([-0, 0, 0, 40]), mask), 'offset', '2'),
      ]);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(canonicalRevision);
      expect(() =>
        owner.setCorrections([model(equalNan, 'offset', '2')])
      ).toThrow(/revision/i);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(canonicalRevision);
    } finally {
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'checks %s shared geometry and keeps unrelated model dependencies on updates',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const raw = decode(factory, '40,40\n40,40');
      const shape = {
        ...geometry,
        bounds: { west: -0, north: 2, east: 2, south: -0 },
      };
      const first = factory.createGrid(raw, shape);
      const zero = factory.createGrid(raw, {
        ...shape,
        bounds: { ...shape.bounds, west: 0, south: 0 },
      });
      const changed = [
        { ...shape, sampleLocation: 'cell-centers' as const },
        { ...shape, tilingScheme: 'web-mercator' as const },
        { ...shape, bounds: { ...shape.bounds, east: 3 } },
      ].map((value) => factory.createGrid(raw, value));
      const rectangularBytes = new TextEncoder().encode('40\n40\n40\n40');
      const rectangularJob = factory.createTxt(1, 4, rectangularBytes.length);
      rectangularJob.write(rectangularBytes);
      while (!rectangularJob.step(31, 2)) {}
      const rectangularRaw = rectangularJob.take();
      rectangularJob.release();
      changed.push(
        factory.createGrid(rectangularRaw, {
          ...shape,
          width: 1,
          height: 4,
          sampleLocation: 'cell-centers',
        })
      );
      rectangularRaw.release();
      const untouched: PointHeightCorrection = {
        id: 'unchanged',
        revision: '1',
        fromReference: 'input-datum',
        toReference: 'sphere',
        mode: 'approximate',
      };
      owner.setCorrections([model(shared(first), 'offset', '1'), untouched]);
      const key = owner.modelId('offset');
      const stableKey = owner.modelId('unchanged');
      const revision = () =>
        map.core.api.gm_height_context_model_revision(owner.native(), key);
      const initialRevision = revision();
      const stableRevision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        stableKey
      );
      map.core.setHeightObservation(true);
      const before = map.core.getHeightStatistics().correctionComparedSamples;
      owner.setCorrections([untouched, model(shared(zero), 'offset', '1')]);
      expect(revision()).toBe(initialRevision);
      expect(map.core.getHeightStatistics().correctionComparedSamples).toBe(
        before
      );
      const memory = map.core.getHeightGridMemory();
      for (const data of changed) {
        expect(() =>
          owner.setCorrections([model(shared(data), 'offset', '1'), untouched])
        ).toThrow(/revision/i);
        expect(revision()).toBe(initialRevision);
        expect(map.core.getHeightGridMemory()).toEqual(memory);
      }
      expect(map.core.getHeightStatistics().correctionComparedSamples).toBe(
        before
      );
      expect(() =>
        owner.setCorrections([
          {
            ...model(shared(first), 'offset', '1'),
            fromReference: 'other-datum',
          },
          untouched,
        ])
      ).toThrow(/revision/i);
      owner.setCorrections([model(shared(first), 'offset', '2'), untouched]);
      expect(revision()).toBeGreaterThan(initialRevision);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), stableKey)
      ).toBe(stableRevision);
      expect(sample(map.core, owner, 'offset')).toEqual({
        height: 140,
        status: 1,
      });
      const updatedRevision = revision();
      owner.setCorrections([untouched]);
      expect(revision()).toBe(0);
      owner.setCorrections([model(shared(first), 'offset', '2'), untouched]);
      expect(revision()).toBeGreaterThan(updatedRevision);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), stableKey)
      ).toBe(stableRevision);
    } finally {
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'observes %s shared admission without sample readback or payload copies',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const meter = createMeter(() => 0);
    const map = attachHeightGridFactory(factory, undefined, meter);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const raw = decode(factory, '40,40\n40,40');
      const read = vi.spyOn(raw, 'read');
      const data = factory.createGrid(raw, geometry);
      const values = vi.spyOn(map.core.api, 'gm_elevation_samples_values');
      const validity = vi.spyOn(map.core.api, 'gm_elevation_samples_mask');
      const captures = [];
      for (const enabled of [false, true]) {
        meter.enabled = enabled;
        map.core.setHeightObservation(enabled);
        const accepted = meter.measureInput(() =>
          owner.setCorrections([model(shared(data), 'offset', '1')])
        );
        captures.push(sample(map.core, owner, 'offset'));
        if (enabled) {
          expect(accepted.measurement).toBeDefined();
          for (const quantity of [
            'gridCopiedBytes',
            'gridWasmInputBytes',
            'gridValidatedSamples',
            'gridRangeSamples',
            'elevationReadBytes',
          ])
            expect(accepted.measurement!.work[quantity] ?? 0).toBe(0);
          expect(
            accepted.measurement!.operations.gm_height_grid_clone_shared.calls
          ).toBe(1);
          expect(
            accepted.measurement!.operations.gm_terrain_correction_equal.calls
          ).toBe(1);
        } else expect(accepted.measurement).toBeUndefined();
      }
      expect(captures).toEqual([
        { height: 140, status: 1 },
        { height: 140, status: 1 },
      ]);
      expect(read).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(validity).not.toHaveBeenCalled();
    } finally {
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s all-missing shared corrections unavailable after source closure',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const raw = decode(factory, 'e,e\ne,e');
      const data = factory.createGrid(raw, geometry);
      owner.setCorrections([model(shared(data), 'offset', '1')]);
      const key = owner.modelId('offset');
      const revision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      owner.setCorrections([
        model(legacy(new Float32Array(4), new Uint8Array(4)), 'offset', '1'),
      ]);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(revision);
      expect(data.info()).toMatchObject({
        validCount: 0,
        minimum: 0,
        maximum: 0,
      });
      raw.release();
      data.release();
      factory.release();
      expect(sample(map.core, owner, 'offset')).toEqual({
        height: NaN,
        status: 3,
      });
      expect(map.core.getElevationMemory().sampleReferences).toBe(1);
    } finally {
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'maintains %s model-count and logical byte budgets for a shared payload',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const small = decode(factory, '40,40\n40,40');
      const data = factory.createGrid(small, geometry);
      const sixtyFour = Array.from({ length: 64 }, (_, i) =>
        model(shared(data), `offset-${i}`, '1')
      );
      owner.setCorrections(sixtyFour);
      const beforeCount = map.core.getHeightGridMemory();
      expect(() =>
        owner.setCorrections([...sixtyFour, model(shared(data), 'extra', '1')])
      ).toThrow(/64/);
      expect(map.core.getHeightGridMemory()).toEqual(beforeCount);
      expect(sample(map.core, owner, 'offset-0')).toEqual({
        height: 140,
        status: 1,
      });
      const encoded = new TextEncoder().encode(
        ('40,'.repeat(1023) + '40\n').repeat(1024)
      );
      const job = factory.createTxt(1024, 1024, encoded.length);
      job.write(encoded);
      while (!job.step(65536, 16384)) {}
      const raw = job.take();
      job.release();
      const large = factory.createGrid(raw, {
        ...geometry,
        width: 1024,
        height: 1024,
      });
      const twelve = Array.from({ length: 12 }, (_, i) =>
        model(shared(large), `large-${i}`, '1')
      );
      owner.setCorrections(twelve);
      const beforeBytes = map.core.getHeightGridMemory();
      const references = raw.info().references;
      const key = owner.modelId('large-0');
      const revision = map.core.api.gm_height_context_model_revision(
        owner.native(),
        key
      );
      expect(() =>
        owner.setCorrections([...twelve, model(shared(large), 'large-12', '1')])
      ).toThrow(/64 MiB/);
      expect(map.core.getHeightGridMemory()).toEqual(beforeBytes);
      expect(raw.info().references).toBe(references);
      expect(
        map.core.api.gm_height_context_model_revision(owner.native(), key)
      ).toBe(revision);
      expect(sample(map.core, owner, 'large-0')).toEqual({
        height: 140,
        status: 1,
      });
      raw.release();
      large.release();
      small.release();
      data.release();
      factory.release();
      expect(map.core.getElevationMemory()).toMatchObject({
        sampleBlocks: 1,
        sampleReferences: 12,
        sampleBytes: 1024 * 1024 * 5,
      });
      expect(map.core.getHeightGridMemory()).toMatchObject({
        descriptors: 12,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 12 * 1024 * 1024 * 5,
      });
      expect(sample(map.core, owner, 'large-0')).toEqual({
        height: 140,
        status: 1,
      });
    } finally {
      owner.dispose();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s foreign, forged, closed and busy descriptors without changing accepted corrections',
  async (wasm) => {
    const factory = await createHeightGridFactory({ wasm });
    const map = attachHeightGridFactory(factory, undefined, undefined);
    const foreign = await createHeightGridFactory({ wasm });
    const foreignScope = attachHeightGridFactory(foreign, undefined, undefined);
    const owner = createPointHeightContext(map.core, 'sphere');
    try {
      const raw = decode(factory, '40,40\n40,40');
      const data = map.factory.createGrid(raw, geometry);
      const closed = factory.createGrid(raw, geometry);
      closed.release();
      const other = decode(foreign, '40,40\n40,40');
      const foreignData = foreign.createGrid(other, geometry);
      const fake: HeightGridDescriptor = { ...data };
      const publicInfo = vi.spyOn(data, 'info').mockImplementation(() => {
        throw new Error('Public metadata must not decide admission');
      });
      owner.setCorrections([model(shared(data), 'offset', '1')]);
      const pointer = owner.native();
      const key = owner.modelId('offset');
      const revision = map.core.api.gm_height_context_model_revision(
        pointer,
        key
      );
      const before = map.core.getHeightGridMemory();
      const references = raw.info().references;
      for (const invalid of [foreignData, fake, closed]) {
        expect(() =>
          owner.setCorrections([model(shared(invalid), 'offset', '2')])
        ).toThrow();
        expect(owner.native()).toBe(pointer);
        expect(
          map.core.api.gm_height_context_model_revision(pointer, key)
        ).toBe(revision);
        expect(map.core.getHeightGridMemory()).toEqual(before);
        expect(raw.info().references).toBe(references);
        expect(sample(map.core, owner, 'offset')).toEqual({
          height: 140,
          status: 1,
        });
      }
      withFactoryHeightGridDescriptors(map.core, [data], () => {
        expect(() =>
          owner.setCorrections([model(shared(data), 'offset', '2')])
        ).toThrow(/busy/i);
      });
      expect(map.core.api.gm_height_context_model_revision(pointer, key)).toBe(
        revision
      );
      expect(map.core.getHeightGridMemory()).toEqual(before);
      expect(raw.info().references).toBe(references);
      // Closing the creating root does not close a descriptor already owned by
      // the independent map scope, nor add a new-job gate to scene acceptance.
      factory.release();
      owner.setCorrections([model(shared(data), 'offset', '2')]);
      expect(sample(map.core, owner, 'offset')).toEqual({
        height: 140,
        status: 1,
      });
      expect(publicInfo).not.toHaveBeenCalled();
      data.release();
    } finally {
      owner.dispose();
      foreignScope.dispose();
      foreign.release();
      map.dispose();
      factory.release();
    }
    expect(map.core.getElevationMemory().currentBytes).toBe(0);
    expect(map.core.getHeightGridMemory().descriptors).toBe(0);
    expect(foreignScope.core.getElevationMemory().currentBytes).toBe(0);
    expect(foreignScope.core.getHeightGridMemory().descriptors).toBe(0);
  }
);
