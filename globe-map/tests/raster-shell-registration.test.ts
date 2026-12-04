// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from '../src/camera.ts';
import {
  createRasterGeometry,
  createRasterGeometrySharing,
} from '../src/raster-geometry.ts';
import type { RasterPatch } from '../src/raster-geometry.ts';
import { defaultQuality } from '../src/quality.ts';

// Supplemental post-GREEN checks: the main six sharing tests use only the old
// engine API for RED. These checks require the new scoped registry API.
const isPatch = (value: unknown): value is RasterPatch =>
  typeof value === 'object' &&
  value !== null &&
  'buffers' in value &&
  typeof value.buffers === 'function' &&
  'retain' in value &&
  typeof value.retain === 'function';

for (const variant of ['scalar', 'simd'] as const) {
  for (const kind of ['new', 'borrowed'] as const) {
    it(
      'rolls back ' +
        variant +
        ' ' +
        kind +
        ' shell registration before and after insertion',
      async () => {
        const core = await createCore(variant);
        const camera = createCamera(
          core,
          { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
          800,
          600,
          45
        );
        const buffers = new Set<object>(),
          arrays = new Set<object>();
        const gl = {
          ARRAY_BUFFER: 1,
          ELEMENT_ARRAY_BUFFER: 2,
          createBuffer: () => {
            const value = {};
            buffers.add(value);
            return value;
          },
          createVertexArray: () => {
            const value = {};
            arrays.add(value);
            return value;
          },
          deleteBuffer: (value: object) => {
            expect(buffers.delete(value)).toBe(true);
          },
          deleteVertexArray: (value: object) => {
            expect(arrays.delete(value)).toBe(true);
          },
          bindBuffer: () => {},
          bindVertexArray: () => {},
          bufferData: () => {},
          enableVertexAttribArray: () => {},
          vertexAttribPointer: () => {},
        } as unknown as WebGL2RenderingContext;
        const sharing = createRasterGeometrySharing(gl, core);
        const accepted = createRasterGeometry(
          gl,
          1000,
          undefined,
          false,
          sharing
        );
        const faults = [
          ...(kind === 'new' ? ['map-before', 'map-after'] : ['wrapper']),
          'created-before',
          'created-after',
          'next-before',
          'next-after',
        ];
        try {
          accepted.select(camera, 1, defaultQuality);
          accepted.prepare(camera);
          const patches = [...accepted.patches()];
          expect(patches.length).toBeGreaterThan(0);
          const gpu = patches.map((patch) => patch.buffers());
          const vertices = patches.map((patch) => patch.mesh.vertices.slice());
          const meshMemory = core.getMeshMemory(),
            geometryMemory = core.getGeometryMemory();
          const live = { buffers: buffers.size, arrays: arrays.size };
          for (const fault of faults) {
            const candidate = createRasterGeometry(
              gl,
              kind === 'new' ? 2000 : 1000,
              undefined,
              false,
              sharing
            );
            try {
              candidate.select(camera, 1, defaultQuality);
              const marker = new Error('Refused ' + fault),
                mapSet = Map.prototype.set,
                push = Array.prototype.push;
              const descriptor = Object.getOwnPropertyDescriptor(
                patches[0],
                'mesh'
              );
              if (!descriptor)
                throw new Error('Accepted mesh property is missing.');
              let fired = false,
                registrations = 0,
                failure: unknown;
              try {
                if (fault === 'wrapper') {
                  Object.defineProperty(patches[0], 'mesh', {
                    configurable: true,
                    get: () => {
                      fired = true;
                      throw marker;
                    },
                  });
                } else if (fault.startsWith('map-')) {
                  Map.prototype.set = new Proxy(mapSet, {
                    apply: (target, receiver, args) => {
                      const value: unknown = args[1];
                      if (
                        !fired &&
                        typeof value === 'object' &&
                        value !== null &&
                        'patch' in value &&
                        isPatch(value.patch) &&
                        'lose' in value
                      ) {
                        fired = true;
                        if (fault === 'map-after')
                          Reflect.apply(target, receiver, args);
                        throw marker;
                      }
                      return Reflect.apply(target, receiver, args);
                    },
                  });
                } else {
                  const targetRegistration = fault.startsWith('created-')
                    ? 0
                    : 1;
                  Array.prototype.push = new Proxy(push, {
                    apply: (target, receiver, args) => {
                      if (
                        !fired &&
                        args.length === 1 &&
                        isPatch(args[0]) &&
                        registrations++ === targetRegistration
                      ) {
                        fired = true;
                        if (fault.endsWith('-after'))
                          Reflect.apply(target, receiver, args);
                        throw marker;
                      }
                      return Reflect.apply(target, receiver, args);
                    },
                  });
                }
                try {
                  candidate.prepare(camera);
                } catch (error) {
                  failure = error;
                }
              } finally {
                Map.prototype.set = mapSet;
                Array.prototype.push = push;
                Object.defineProperty(patches[0], 'mesh', descriptor);
              }
              expect(fired, fault).toBe(true);
              expect(failure).toBe(marker);
              expect(candidate.patches()).toEqual([]);
              expect(accepted.patches()).toEqual(patches);
              expect(patches.map((patch) => patch.buffers())).toEqual(gpu);
              expect(
                patches.map((patch) => patch.mesh.vertices.slice())
              ).toEqual(vertices);
              expect({ buffers: buffers.size, arrays: arrays.size }).toEqual(
                live
              );
              const owner = candidate.native();
              const pointer = core.api.gm_geometry_patches(owner);
              const mesh = core.integers(pointer, 2)[1];
              if (kind === 'new') expect(sharing.find(mesh)).toBeUndefined();
              else expect(sharing.find(mesh)).toBe(patches[0]);
              // Retry the same committed native selection after restoring registration.
              candidate.prepare(camera);
              expect(candidate.patches().length).toBeGreaterThan(0);
              for (const patch of candidate.patches()) patch.buffers();
            } finally {
              candidate.dispose();
            }
            expect(core.getMeshMemory()).toEqual(meshMemory);
            expect(core.getGeometryMemory()).toEqual(geometryMemory);
            expect({ buffers: buffers.size, arrays: arrays.size }).toEqual(
              live
            );
            expect(patches.map((patch) => patch.buffers())).toEqual(gpu);
          }
        } finally {
          accepted.dispose();
          sharing.dispose();
          camera.dispose();
        }
        expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
        expect(Object.values(core.getGeometryMemory())).toEqual([0, 0, 0, 0]);
        expect(buffers.size).toBe(0);
        expect(arrays.size).toBe(0);
      }
    );
  }
}
