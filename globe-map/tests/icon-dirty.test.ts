// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core';
import { createPointStore } from '../src/points';
import { createValueStore } from '../src/value-store';
import { createIconGeometry } from '../src/icon-geometry';
import { createCamera } from '../src/camera';

it.each(['scalar', 'simd'] as const)(
  'retains the extent of reusable corner values after removal and growth in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
      core,
      points.nativePoints(),
      values.nativeOwner(),
      0
    );
    const camera = createCamera(
      core,
      { pitch: 0, lng: 0, lat: 0, z: 10000, bearing: 0 },
      800,
      600,
      45
    );
    const prepare = () => {
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      return geometry.frame();
    };
    try {
      expect(prepare().cornerExtent).toBe(0);
      points.add(
        Array.from({ length: 9 }, (_, id) => ({
          id,
          lng: id * 0.001,
          lat: 0,
          z: 0,
        }))
      );
      let frame = prepare();
      expect(frame.cornerExtent).toBe(9);
      expect(frame.capacity).toBeGreaterThan(9);
      const retained = Array.from(frame.corners.slice(8 * 16, 9 * 16));
      points.remove([8]);
      points.updateMany(
        Array.from({ length: 8 }, (_, id) => ({ id, lng: 0.01 + id * 0.001 })),
        0
      );
      frame = prepare();
      expect(frame.cornerExtent).toBe(9);
      expect(
        Array.from(frame.cornerRanges.slice(0, frame.cornerRangeCount * 2))
      ).toEqual([0, 8]);
      expect(Array.from(frame.corners.slice(8 * 16, 9 * 16))).toEqual(retained);
      // Reusing the same slot and coordinates needs its retained GPU value:
      // native equality detection deliberately omits this corner upload.
      points.add([{ id: 8, lng: 0.008, lat: 0, z: 0 }]);
      frame = prepare();
      expect(frame.cornerExtent).toBe(9);
      expect(frame.cornerRangeCount).toBe(0);
      expect(frame.indexCount).toBe(9 * 6);
      points.remove([4]);
      points.updateMany(
        Array.from({ length: 9 }, (_, id) => id)
          .filter((id) => id !== 4)
          .map((id) => ({ id, lng: 0.02 + id * 0.001 })),
        0
      );
      frame = prepare();
      expect(frame.cornerExtent).toBe(9);
      expect(
        Array.from(frame.cornerRanges.slice(0, frame.cornerRangeCount * 2))
      ).toEqual([0, 9]);
      const capacity = frame.capacity;
      points.add(
        Array.from({ length: capacity }, (_, id) => ({
          id: id + 1000,
          lng: 0,
          lat: 0,
          z: 0,
        }))
      );
      frame = prepare();
      expect(frame.capacity).toBeGreaterThan(capacity);
      expect(frame.cornerExtent).toBe(capacity + 8);
      points.remove([
        ...Array.from({ length: 9 }, (_, id) => id).filter((id) => id !== 4),
        ...Array.from({ length: capacity }, (_, id) => id + 1000),
      ]);
      frame = prepare();
      expect(frame.cornerExtent).toBe(capacity + 8);
      expect(frame.indexCount).toBe(0);
      expect(prepare().cornerExtent).toBe(capacity + 8);
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'updates only affected icon geometry and shares source revisions in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const first = createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        0
      ),
      second = createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        0
      );
    const camera = createCamera(
      core,
      { pitch: 0, lng: 0, lat: 0, z: 10000, bearing: 0 },
      800,
      600,
      45
    );
    const prepare = () => {
      first.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      second.prepare(camera, 'surface', 'pixels', [0.5, 1]);
      return first.frame();
    };
    try {
      points.add(
        Array.from({ length: 1000 }, (_, id) => ({ id, lng: 0, lat: 0, z: 0 }))
      );
      expect(prepare().computedQuads).toBe(1000);
      let frame = prepare();
      expect(frame.computedQuads).toBe(0);
      expect(frame.cornerRangeCount).toBe(0);
      expect(frame.paintRangeCount).toBe(0);
      expect(frame.sorted).toBe(false);
      expect(frame.orderChanged).toBe(false);
      values.apply([0.5, {}, {}, {}, {}, {}, 0, 0, 0, 0.5], 0, undefined);
      frame = prepare();
      expect(frame.computedQuads).toBe(0);
      expect(frame.paintRangeCount).toBe(0);
      expect(frame.sorted).toBe(false);
      const before = Array.from(frame.corners.slice(222 * 16, 223 * 16));
      points.updateMany([{ id: 222, lng: 0.001 }], 0);
      frame = prepare();
      expect(frame.computedQuads).toBe(1);
      expect(second.frame().computedQuads).toBe(1);
      expect(frame.cornerRangeCount).toBe(1);
      expect(Array.from(frame.cornerRanges.slice(0, 2))).toEqual([222, 1]);
      expect(frame.paintRangeCount).toBe(0);
      expect(Array.from(frame.corners.slice(222 * 16, 223 * 16))).not.toEqual(
        before
      );
      expect(frame.orderChanged).toBe(true);
      expect(frame.orderRangeCount).toBe(1);
      expect(Array.from(frame.orderRanges.slice(0, 2))).toEqual([0, 223]);
      expect(prepare().computedQuads).toBe(0);
      points.remove([222]);
      frame = prepare();
      expect(frame.indexCount).toBe(999 * 6);
      expect(frame.computedQuads).toBe(0);
      points.add([{ id: 222, lng: 0, lat: 0, z: 0 }]);
      frame = prepare();
      expect(frame.computedQuads).toBe(1);
      expect(frame.indexCount).toBe(1000 * 6);
      camera.update(
        { pitch: 0, lng: 0, lat: 0, z: 10000, bearing: 35 },
        800,
        600
      );
      frame = prepare();
      expect(frame.computedQuads).toBe(1000);
      expect(frame.sorted).toBe(false);
      const old = frame.corners.buffer,
        allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      frame = prepare();
      expect(frame.corners.buffer).not.toBe(old);
      expect(frame.corners.buffer).toBe(core.memory.buffer);
      expect(frame.computedQuads).toBe(0);
      expect(frame.cornerRangeCount).toBe(0);
      core.api.free(allocation);
      points.updateMany(
        Array.from({ length: 10 }, (_, id) => ({ id, lng: 0.001 })),
        0
      );
      first.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      expect(first.frame().computedQuads).toBe(10);
      expect(first.frame().scannedSlots).toBe(256);
      points.updateMany([{ id: 900, lng: 0.002 }], 0);
      core.api.gm_points_height_bounds(points.nativePoints());
      frame = prepare();
      expect(frame.computedQuads).toBe(1);
      expect(frame.scannedSlots).toBe(256);
      expect(second.frame().computedQuads).toBe(11);
      expect(second.frame().scannedSlots).toBe(512);
      expect(prepare().scannedSlots).toBe(0);
    } finally {
      second.dispose();
      first.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps far-to-near order and insertion order at equal depth in %s',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        0
      ),
      camera = createCamera(
        core,
        { pitch: 0, lng: 0, lat: 0, z: 10000, bearing: 0 },
        800,
        600,
        45
      );
    const input = Array.from({ length: 10000 }, (_, id) => ({
      id,
      lng: 0,
      lat: 0,
      z: ((id * 7919) % 97) * 80,
      generation: id,
    }));
    const verify = () => {
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 1]);
      const frame = geometry.frame();
      expect(frame.indexCount).toBe(input.length * 6);
      const expected = input
        .slice()
        .sort((a, b) => a.z - b.z || a.generation - b.generation);
      expect(
        Array.from({ length: input.length }, (_, i) => frame.indices[i * 6] / 4)
      ).toEqual(expected.map((item) => item.id));
    };
    try {
      points.add(input.map(({ id, lng, lat, z }) => ({ id, lng, lat, z })));
      verify();
      // A pair of depth changes crosses equal-depth runs in opposite directions.
      input[15].z = 13;
      input[103].z = 7180;
      points.updateMany(
        [15, 103].map((id) => ({ id, z: input[id].z })),
        0
      );
      verify();
      points.remove([99]);
      points.add([{ id: 99, lng: 0, lat: 0, z: 0 }]);
      input[99] = { ...input[99], z: 0, generation: 10000 };
      verify();
      for (let id = 0; id < input.length; id += 31)
        input[id] = { ...input[id], z: ((id * 4421) % 83) * 100 };
      points.updateMany(
        input
          .filter((item) => item.id % 31 === 0)
          .map(({ id, z }) => ({ id, z })),
        0
      );
      verify();
      points.updateMany(
        input.map(({ id }) => ({ id, z: 0 })),
        0
      );
      for (const item of input) item.z = 0;
      verify();
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s icon visibility correct for sub-float heights, reused IDs and moving features',
  async (variant) => {
    const core = await createCore(variant),
      clock = core.api.gm_clock_create(),
      points = createPointStore(core);
    const values = createValueStore(
      core,
      clock,
      [1, 24, 32, 0, 1, 1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 1e12],
        [0, 1e12],
        [-1e12, 1e12],
        [0, 1e12],
        [0, 1e12],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    );
    const geometry = createIconGeometry(
        core,
        points.nativePoints(),
        values.nativeOwner(),
        0
      ),
      camera = createCamera(
        core,
        { pitch: 0, lng: 0, lat: 0, z: 12000000, bearing: 0 },
        1600,
        600,
        45
      );
    const visible = () => {
      geometry.prepare(camera, 'billboard', 'pixels', [0.5, 0.5]);
      return geometry.frame().indexCount / 6;
    };
    try {
      points.add([
        { id: 'front', lng: 0, lat: 0, z: 0 },
        { id: 'back', lng: 180, lat: 0, z: 0 },
        { id: 'surface', lng: 80, lat: 0, z: 0 },
        { id: 'elevated', lng: 80, lat: 0, z: 5000000 },
      ]);
      expect(visible()).toBe(2);
      // Double coordinates may change without crossing a float ULP. Visibility
      // must still use the updated double height and world position.
      points.updateMany([{ id: 'front', z: -1e-8 }]);
      expect(visible()).toBe(1);
      points.updateMany([{ id: 'front', z: 0 }]);
      expect(visible()).toBe(2);
      points.remove(['front']);
      points.add([{ id: 'replacement', lng: 0, lat: 0, z: -1e-8 }]);
      expect(visible()).toBe(1);
      points.updateMany([{ id: 'replacement', z: 0 }]);
      expect(visible()).toBe(2);
      points.updateMany([{ id: 'elevated', lng: 180, z: 0 }]);
      expect(visible()).toBe(1);
      points.remove(['back']);
      expect(visible()).toBe(1);
      camera.update(
        { pitch: 0, lng: 180, lat: 0, z: 12000000, bearing: 0 },
        1600,
        600
      );
      expect(visible()).toBe(1);
      expect(points.size()).toBe(3);
    } finally {
      geometry.dispose();
      values.dispose();
      points.dispose();
      camera.dispose();
      core.api.gm_clock_destroy(clock);
    }
  }
);
