// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createIconCatalog, createIconImages } from '../src/icon-images.ts';
import { createMeter } from '../src/measurement.ts';
import type { IconImage } from '../src/types.ts';

beforeEach(() => {
  vi.stubGlobal('ImageBitmap', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'bitmap' in value,
  });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

const rgba = (
  width: number,
  height: number,
  color: readonly number[]
): ImageData => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(color, index);
  return { width, height, data } as ImageData;
};

// Real native owners and metering; only decoding and WebGL resources are supplied by the host.
const runtime = async (variant: 'scalar' | 'simd') => {
  const meter = createMeter(() => 0);
  let pixelBytes = 0,
    reservedBytes = 0;
  const charge = meter.imageBytes;
  meter.imageBytes = (pixels, reserved) => {
    pixelBytes += pixels;
    reservedBytes += reserved;
    charge(pixels, reserved);
  };
  const core = await createCore(variant, meter);
  const state = { lost: false, limit: 4096 };
  const live = new Set<WebGLTexture>();
  const deleted: WebGLTexture[] = [];
  const storage: { texture: WebGLTexture; width: number; height: number }[] =
    [];
  const uploads: {
    texture: WebGLTexture;
    x: number;
    y: number;
    width: number;
    height: number;
    pixels: number[];
    buffer: ArrayBufferLike;
  }[] = [];
  const uniforms: number[][] = [];
  let bound: WebGLTexture | null = null;
  const gl = {
    MAX_TEXTURE_SIZE: 3379,
    TEXTURE0: 33984,
    TEXTURE_2D: 3553,
    RGBA8: 32856,
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    NO_ERROR: 0,
    UNPACK_FLIP_Y_WEBGL: 37440,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 37441,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    LINEAR: 9729,
    CLAMP_TO_EDGE: 33071,
    getParameter: () => state.limit,
    isContextLost: () => state.lost,
    createTexture: () => {
      const texture = {} as WebGLTexture;
      live.add(texture);
      return texture;
    },
    deleteTexture: (texture: WebGLTexture) => {
      expect(live.delete(texture)).toBe(true);
      deleted.push(texture);
    },
    activeTexture: () => {},
    bindTexture: (_target: number, texture: WebGLTexture | null) => {
      bound = texture;
    },
    texStorage2D: (
      _target: number,
      _levels: number,
      _format: number,
      width: number,
      height: number
    ) => {
      expect(bound).not.toBeNull();
      storage.push({ texture: bound!, width, height });
    },
    texParameteri: () => {},
    pixelStorei: () => {},
    texSubImage2D: (
      _target: number,
      _level: number,
      x: number,
      y: number,
      width: number,
      height: number,
      _format: number,
      _type: number,
      pixels: Uint8Array
    ) => {
      expect(bound).not.toBeNull();
      uploads.push({
        texture: bound!,
        x,
        y,
        width,
        height,
        pixels: Array.from(pixels),
        buffer: pixels.buffer,
      });
    },
    uniform2fv: (_location: WebGLUniformLocation, values: Float32Array) => {
      uniforms.push(Array.from(values));
    },
    getError: () => 0,
  };
  const changed = vi.fn();
  const images = createIconImages(
    gl as unknown as WebGL2RenderingContext,
    changed,
    meter,
    core
  );
  return {
    core,
    meter,
    state,
    gl,
    live,
    deleted,
    storage,
    uploads,
    uniforms,
    changed,
    images,
    charge: () => ({ pixelBytes, reservedBytes }),
  };
};

describe.each(['scalar', 'simd'] as const)(
  '%s icon image lifetime',
  (variant) => {
    it('uploads a replacement into both views when the atlas reuses a live page', async () => {
      const a = await runtime(variant),
        b = await runtime(variant);
      const catalog = createIconCatalog(() => {}, undefined, a.core);
      try {
        catalog.attach(a.gl as unknown as WebGL2RenderingContext, undefined);
        catalog.attach(b.gl as unknown as WebGL2RenderingContext, undefined);
        await catalog.add({ id: 'kept', image: rgba(1, 1, [0, 0, 0, 255]) });
        const old = await catalog.add({
          id: 'marker',
          image: rgba(1, 1, [255, 0, 0, 255]),
        });
        old.release();
        await catalog.add({
          id: 'marker',
          image: rgba(1, 1, [0, 0, 255, 255]),
        });
        for (const context of [a, b]) {
          expect(context.storage).toHaveLength(1);
          expect(context.uploads.at(-1)?.pixels).toEqual([0, 0, 255, 255]);
        }
      } finally {
        catalog.dispose();
        a.images.dispose();
        b.images.dispose();
      }
    });

    it.each([
      'id-before',
      'id-after',
      'abort',
      'pending-before',
      'pending-after',
    ] as const)(
      'permits the same ID after %s registration rejection',
      async (failure) => {
        const r = await runtime(variant);
        r.state.lost = true;
        const data = rgba(1, 1, [10, 20, 30, 255]);
        const kept = await r.images.add({ id: 'kept', image: data });
        const reason = new Error(failure);
        const NativeAbort = AbortController;
        const setAdd = Set.prototype.add,
          mapSet = Map.prototype.set;
        let injected = 0;
        const reject = (value: unknown): boolean => {
          if (injected) return false;
          const matched = failure.startsWith('id-')
            ? value === 'retry'
            : value instanceof NativeAbort;
          if (matched) injected++;
          return matched;
        };
        try {
          if (failure === 'abort') {
            vi.stubGlobal('AbortController', function () {
              injected++;
              throw reason;
            });
          } else {
            Set.prototype.add = function (value: unknown) {
              if (!reject(value)) return Reflect.apply(setAdd, this, [value]);
              if (failure.endsWith('after'))
                Reflect.apply(setAdd, this, [value]);
              throw reason;
            };
            // The new adapter binds ID reservations to tokens; preserve the same fault boundary.
            Map.prototype.set = function (key: unknown, value: unknown) {
              if (!failure.startsWith('id-') || !reject(key))
                return Reflect.apply(mapSet, this, [key, value]);
              if (failure.endsWith('after'))
                Reflect.apply(mapSet, this, [key, value]);
              throw reason;
            };
          }
          try {
            await expect(
              r.images.add({ id: 'retry', image: data })
            ).rejects.toBe(reason);
          } finally {
            Set.prototype.add = setAdd;
            Map.prototype.set = mapSet;
            vi.stubGlobal('AbortController', NativeAbort);
          }
          expect(injected).toBe(1);
          expect(r.core.getAtlasMemory().images).toBe(1);
          expect(r.charge().pixelBytes).toBe(4);
          expect(r.images.fromHandle(r.images.handle(kept))).toBe(kept);
          const retry = await r.images.add({ id: 'retry', image: data });
          expect(retry.id).toBe('retry');
          retry.release();
          kept.release();
        } finally {
          Set.prototype.add = setAdd;
          Map.prototype.set = mapSet;
          vi.stubGlobal('AbortController', NativeAbort);
          r.images.dispose();
        }
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
      }
    );

    it.each([
      'freeze-before',
      'freeze-after',
      'record-before',
      'record-after',
      'handle-before',
      'handle-after',
    ] as const)(
      'rolls back native ownership and actual charge after %s acceptance rejection',
      async (failure) => {
        const r = await runtime(variant);
        r.state.lost = true;
        const data = rgba(1, 1, [80, 60, 40, 128]);
        const kept = await r.images.add({ id: 'kept', image: data });
        const reason = new Error(failure);
        const freeze = Object.freeze,
          set = Map.prototype.set;
        let injected = 0;
        try {
          if (failure.startsWith('freeze')) {
            Object.freeze = ((value: unknown) => {
              if (
                injected ||
                !value ||
                typeof value !== 'object' ||
                !('id' in value) ||
                value.id !== 'retry'
              )
                return freeze(value);
              injected++;
              if (failure.endsWith('after')) freeze(value);
              throw reason;
            }) as typeof Object.freeze;
          } else {
            Map.prototype.set = function (key: unknown, value: unknown) {
              const image = failure.startsWith('record') ? key : value;
              const match =
                !!image &&
                typeof image === 'object' &&
                'id' in image &&
                image.id === 'retry';
              if (
                injected ||
                !match ||
                (failure.startsWith('handle') && typeof key !== 'number')
              )
                return Reflect.apply(set, this, [key, value]);
              injected++;
              if (failure.endsWith('after'))
                Reflect.apply(set, this, [key, value]);
              throw reason;
            };
          }
          try {
            await expect(
              r.images.add({ id: 'retry', image: data })
            ).rejects.toBe(reason);
          } finally {
            Object.freeze = freeze;
            Map.prototype.set = set;
          }
          expect(injected).toBe(1);
          expect(r.core.getAtlasMemory().images).toBe(1);
          expect(r.charge()).toEqual({ pixelBytes: 4, reservedBytes: 0 });
          expect(r.images.fromHandle(r.images.handle(kept))).toBe(kept);
          const retry = await r.images.add({ id: 'retry', image: data });
          expect(retry.id).toBe('retry');
          retry.release();
          kept.release();
        } finally {
          Object.freeze = freeze;
          Map.prototype.set = set;
          r.images.dispose();
        }
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
      }
    );

    it.each(['storage', 'pixels'] as const)(
      'releases an unpublished texture after %s throws and retries the same image',
      async (phase) => {
        const r = await runtime(variant);
        const data = rgba(2, 3, [200, 100, 50, 128]);
        const reason = new Error(`${phase} rejected`);
        const storage = r.gl.texStorage2D,
          upload = r.gl.texSubImage2D;
        try {
          if (phase === 'storage')
            r.gl.texStorage2D = () => {
              throw reason;
            };
          else
            r.gl.texSubImage2D = () => {
              throw reason;
            };
          await expect(r.images.add({ id: 'retry', image: data })).rejects.toBe(
            reason
          );
          r.gl.texStorage2D = storage;
          r.gl.texSubImage2D = upload;
          expect(r.live.size).toBe(0);
          expect(r.meter.resources()).toMatchObject({ created: 1, freed: 1 });
          expect(r.core.getAtlasMemory().images).toBe(0);
          expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
          const image = await r.images.add({ id: 'retry', image: data });
          expect(r.uploads.at(-1)?.pixels).toEqual(
            Array.from(rgba(2, 3, [100, 50, 25, 128]).data)
          );
          image.release();
        } finally {
          r.gl.texStorage2D = storage;
          r.gl.texSubImage2D = upload;
          r.images.dispose();
        }
        expect(r.live.size).toBe(0);
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
      }
    );

    it('does not return a successfully registered image after disposal inside GPU upload', async () => {
      const r = await runtime(variant);
      const upload = r.gl.texSubImage2D;
      r.gl.texSubImage2D = (...args) => {
        r.images.dispose();
        // Native pixels must remain borrowed until WebGL has consumed this view.
        expect(r.core.getAtlasMemory()).toMatchObject({
          owners: 1,
          images: 1,
          rgbaBytes: 4,
        });
        expect(() => r.images.nativeOwner()).toThrow(/disposed/);
        expect(r.live.size).toBe(1);
        upload(...args);
      };
      try {
        await expect(
          r.images.add({
            id: 'disposed',
            image: rgba(1, 1, [10, 20, 30, 255]),
          })
        ).rejects.toThrow(/disposed/);
        expect(r.live.size).toBe(0);
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
        expect(r.meter.resources().created).toBe(r.meter.resources().freed);
        expect(r.uploads[0].pixels).toEqual([10, 20, 30, 255]);
      } finally {
        r.images.dispose();
      }
    });

    it('uploads only additions until dimensions change, then restores every image without multiplying alpha twice', async () => {
      const r = await runtime(variant);
      const firstData = rgba(2, 3, [200, 100, 50, 128]);
      firstData.data.set([20, 40, 60, 255], 8);
      firstData.data.set([30, 60, 90, 85], 20);
      const original = firstData.data.slice();
      const expected = Array.from(rgba(2, 3, [100, 50, 25, 128]).data);
      expected.splice(8, 4, 20, 40, 60, 255);
      expected.splice(20, 4, 10, 20, 30, 85);
      try {
        const first = await r.images.add({ id: 'first', image: firstData });
        const second = await r.images.add({
          id: 'second',
          image: rgba(1, 1, [20, 40, 60, 255]),
        });
        expect(firstData.data).toEqual(original);
        expect(r.storage.map(({ width, height }) => [width, height])).toEqual([
          [64, 64],
        ]);
        expect(r.uploads.map(({ width, height }) => [width, height])).toEqual([
          [2, 3],
          [1, 1],
        ]);
        expect(r.uploads[0].pixels).toEqual(expected);
        r.images.retain(first);
        expect(() => first.release()).toThrow(/referenced/);
        expect(r.images.fromHandle(r.images.handle(first))).toBe(first);
        r.images.release(first);
        const large = await r.images.add({
          id: 'large',
          image: rgba(64, 64, [10, 20, 30, 255]),
        });
        expect(r.storage.map(({ width, height }) => [width, height])).toEqual([
          [64, 64],
          [128, 64],
        ]);
        expect(
          r.uploads.slice(2).map(({ width, height }) => [width, height])
        ).toEqual([
          [2, 3],
          [1, 1],
          [64, 64],
        ]);
        const page = r.core.doubles(
          r.core.api.gm_icon_images_info(
            r.images.nativeOwner(),
            r.images.handle(first)
          ),
          6
        )[0];
        r.images.bindPage(page, {} as WebGLUniformLocation);
        expect(r.uniforms.at(-1)).toEqual(
          Array.from(new Float32Array([1 / 128, 1 / 64]))
        );
        expect(r.uploads).toHaveLength(5);
        const bytes = r.charge().pixelBytes;
        r.images.lose();
        r.images.lose();
        expect(r.live.size).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: bytes, reservedBytes: 0 });
        expect(r.core.getAtlasMemory()).toMatchObject({
          images: 3,
          rgbaBytes: bytes,
        });
        r.images.bindPage(page, {} as WebGLUniformLocation);
        expect(
          r.uploads.slice(5).map(({ width, height }) => [width, height])
        ).toEqual([
          [2, 3],
          [1, 1],
          [64, 64],
        ]);
        expect(r.uploads[5].pixels).toEqual(r.uploads[0].pixels);
        expect(
          r.uploads
            .slice(5)
            .every(({ buffer }) => buffer === r.core.memory.buffer)
        ).toBe(true);
        first.release();
        second.release();
        large.release();
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
        expect(r.live.size).toBe(0);
      } finally {
        r.images.dispose();
      }
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
      expect(r.meter.resources().created).toBe(r.meter.resources().freed);
    });

    it.each(['second-upload', 'gl-error'] as const)(
      'retains registered images and retries every upload after %s during page restoration',
      async (failure) => {
        const r = await runtime(variant);
        r.state.lost = true;
        const first = await r.images.add({
          id: 'first',
          image: rgba(1, 1, [200, 100, 50, 128]),
        });
        const second = await r.images.add({
          id: 'second',
          image: rgba(1, 1, [20, 40, 60, 255]),
        });
        const page = r.core.doubles(
          r.core.api.gm_icon_images_info(
            r.images.nativeOwner(),
            r.images.handle(first)
          ),
          6
        )[0];
        const upload = r.gl.texSubImage2D;
        let count = 0;
        r.state.lost = false;
        if (failure === 'second-upload')
          r.gl.texSubImage2D = (...args) => {
            if (++count === 2) throw new Error('second image rejected');
            upload(...args);
          };
        else r.gl.getError = () => 1282;
        try {
          expect(() =>
            r.images.bindPage(page, {} as WebGLUniformLocation)
          ).toThrow();
          expect(r.live.size).toBe(0);
          expect(r.core.getAtlasMemory().images).toBe(2);
          expect(r.charge()).toEqual({ pixelBytes: 8, reservedBytes: 0 });
          r.gl.texSubImage2D = upload;
          r.gl.getError = () => 0;
          const before = r.uploads.length;
          r.images.bindPage(page, {} as WebGLUniformLocation);
          expect(r.uploads.slice(before).map(({ pixels }) => pixels)).toEqual([
            [100, 50, 25, 128],
            [20, 40, 60, 255],
          ]);
          expect(r.live.size).toBe(1);
          expect(r.images.fromHandle(r.images.handle(first))).toBe(first);
          expect(r.images.fromHandle(r.images.handle(second))).toBe(second);
        } finally {
          r.gl.texSubImage2D = upload;
          r.gl.getError = () => 0;
          r.images.dispose();
        }
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.live.size).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
      }
    );

    it('restores an existing image at the grown page size after JS acceptance fails', async () => {
      const r = await runtime(variant);
      const kept = await r.images.add({
        id: 'kept',
        image: rgba(64, 64, [200, 100, 50, 128]),
      });
      const handle = r.images.handle(kept);
      const page = r.core.doubles(
        r.core.api.gm_icon_images_info(r.images.nativeOwner(), handle),
        6
      )[0];
      const originalPixels = r.uploads[0].pixels.slice();
      const reason = new Error('registration after growth rejected');
      const set = Map.prototype.set;
      let rejected = 0;
      try {
        Map.prototype.set = function (key: unknown, value: unknown) {
          if (
            !rejected &&
            key &&
            typeof key === 'object' &&
            'id' in key &&
            key.id === 'retry'
          ) {
            rejected++;
            throw reason;
          }
          return Reflect.apply(set, this, [key, value]);
        };
        try {
          await expect(
            r.images.add({ id: 'retry', image: rgba(1, 1, [20, 40, 60, 255]) })
          ).rejects.toBe(reason);
        } finally {
          Map.prototype.set = set;
        }
        expect(rejected).toBe(1);
        expect(r.core.getAtlasMemory().images).toBe(1);
        expect(r.charge().pixelBytes).toBe(64 * 64 * 4);
        expect(r.images.fromHandle(handle)).toBe(kept);
        const nativePage = r.core.doubles(
          r.core.api.gm_icon_images_page(r.images.nativeOwner(), page),
          4
        );
        expect(Array.from(nativePage).slice(0, 2)).toEqual([128, 64]);
        const before = r.uploads.length;
        r.images.bindPage(page, {} as WebGLUniformLocation);
        expect(r.storage.map(({ width, height }) => [width, height])).toEqual([
          [64, 64],
          [128, 64],
        ]);
        expect(
          r.uploads.slice(before).map(({ width, height }) => [width, height])
        ).toEqual([[64, 64]]);
        expect(r.uploads.at(-1)?.pixels).toEqual(originalPixels);
        expect(r.uniforms.at(-1)).toEqual(
          Array.from(new Float32Array([1 / 128, 1 / 64]))
        );
        expect(r.live.size).toBe(1);
        const retry = await r.images.add({
          id: 'retry',
          image: rgba(1, 1, [20, 40, 60, 255]),
        });
        expect(r.storage).toHaveLength(2);
        retry.release();
        kept.release();
      } finally {
        Map.prototype.set = set;
        r.images.dispose();
      }
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
      expect(r.live.size).toBe(0);
      expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
    });

    it('waits to admit another image until the current GPU borrow has finished', async () => {
      const r = await runtime(variant);
      const upload = r.gl.texSubImage2D;
      let second: Promise<IconImage> | undefined;
      let entered = false;
      let during = 0;
      r.gl.texSubImage2D = (...args) => {
        if (!entered) {
          entered = true;
          second = r.images.add({
            id: 'second',
            image: rgba(1, 1, [20, 40, 60, 255]),
          });
          during = r.core.getAtlasMemory().images;
        }
        upload(...args);
      };
      try {
        const first = await r.images.add({
          id: 'first',
          image: rgba(1, 1, [200, 100, 50, 128]),
        });
        const next = await second!;
        expect(during).toBe(1);
        expect(r.core.getAtlasMemory().images).toBe(2);
        expect(r.storage).toHaveLength(1);
        expect(r.live.size).toBe(1);
        expect(r.uploads.map(({ pixels }) => pixels)).toEqual([
          [100, 50, 25, 128],
          [20, 40, 60, 255],
        ]);
        expect(r.images.fromHandle(r.images.handle(next))).toBe(next);
        first.release();
        next.release();
      } finally {
        r.gl.texSubImage2D = upload;
        if (second) {
          try {
            await second;
          } catch {
            /* The main assertion reports the failed admission. */
          }
        }
        r.images.dispose();
      }
      expect(r.live.size).toBe(0);
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
      expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
    });

    it('does not let an older failed registration erase a same-name replacement admitted after GPU release', async () => {
      const r = await runtime(variant);
      const upload = r.gl.texSubImage2D;
      const reason = new Error('old upload rejected');
      let replacement: Promise<IconImage> | undefined;
      let entered = false;
      let during = 0;
      r.gl.texSubImage2D = (...args) => {
        if (!entered) {
          entered = true;
          const old = r.images.fromHandle(1);
          old.release();
          expect(() => r.images.validate(old)).toThrow();
          replacement = r.images.add({
            id: 'same',
            image: rgba(1, 1, [20, 40, 60, 255]),
          });
          during = r.core.getAtlasMemory().images;
          upload(...args);
          throw reason;
        }
        upload(...args);
      };
      try {
        await expect(
          r.images.add({ id: 'same', image: rgba(1, 1, [200, 100, 50, 128]) })
        ).rejects.toBe(reason);
        const next = await replacement!;
        expect(during).toBe(1);
        expect(r.images.fromHandle(r.images.handle(next))).toBe(next);
        expect(r.core.getAtlasMemory().images).toBe(1);
        expect(r.charge().pixelBytes).toBe(4);
        await expect(
          r.images.add({ id: 'same', image: rgba(1, 1, [1, 2, 3, 255]) })
        ).rejects.toThrow(/unique/);
        next.release();
      } finally {
        r.gl.texSubImage2D = upload;
        if (replacement) {
          try {
            await replacement;
          } catch {
            /* Keep the main failure visible. */
          }
        }
        r.images.dispose();
      }
      expect(r.live.size).toBe(0);
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
      expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
    });

    it('abandons a transfer invalidated by heap growth and retries with current native pixels', async () => {
      const r = await runtime(variant);
      r.state.lost = true;
      const kept = await r.images.add({
        id: 'kept',
        image: rgba(1, 1, [200, 100, 50, 128]),
      });
      const upload = r.gl.texSubImage2D;
      let allocation = 0;
      r.state.lost = false;
      r.gl.texSubImage2D = (...args) => {
        if (!allocation)
          allocation = r.core.allocate(r.core.memory.buffer.byteLength + 1024);
        upload(...args);
      };
      try {
        await expect(
          r.images.add({ id: 'retry', image: rgba(1, 1, [20, 40, 60, 255]) })
        ).rejects.toThrow();
        expect(r.live.size).toBe(0);
        expect(r.core.getAtlasMemory().images).toBe(1);
        expect(r.charge()).toEqual({ pixelBytes: 4, reservedBytes: 0 });
        expect(r.images.fromHandle(r.images.handle(kept))).toBe(kept);
        r.gl.texSubImage2D = upload;
        const before = r.uploads.length;
        const next = await r.images.add({
          id: 'retry',
          image: rgba(1, 1, [20, 40, 60, 255]),
        });
        expect(r.uploads.slice(before).map(({ pixels }) => pixels)).toEqual([
          [100, 50, 25, 128],
          [20, 40, 60, 255],
        ]);
        expect(
          r.uploads
            .slice(before)
            .every(({ buffer }) => buffer === r.core.memory.buffer)
        ).toBe(true);
        kept.release();
        next.release();
      } finally {
        r.gl.texSubImage2D = upload;
        if (allocation) r.core.api.free(allocation);
        r.images.dispose();
      }
      expect(r.live.size).toBe(0);
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
    });

    it.each([false, true])(
      'closes only its owned bitmap clone when disposal is late=%s',
      async (late) => {
        const r = await runtime(variant);
        const borrowed = { bitmap: true, width: 2, height: 3, close: vi.fn() };
        const clone = { bitmap: true, width: 2, height: 3, close: vi.fn() };
        let finish!: (image: ImageBitmap) => void;
        const decode = vi.fn(
          async () =>
            await new Promise<ImageBitmap>((resolve) => {
              finish = resolve;
            })
        );
        vi.stubGlobal('createImageBitmap', decode);
        vi.stubGlobal('OffscreenCanvas', function () {
          return {
            getContext: () => ({
              drawImage: () => {},
              getImageData: () => rgba(2, 3, [200, 100, 50, 128]),
            }),
          };
        });
        try {
          const pending = r.images.add({
            id: 'bitmap',
            image: borrowed as unknown as ImageBitmap,
          });
          expect(decode).toHaveBeenCalledWith(borrowed, {
            imageOrientation: 'none',
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'default',
          });
          if (late) r.images.dispose();
          finish(clone as unknown as ImageBitmap);
          if (late) await expect(pending).rejects.toThrow(/disposed/);
          else {
            const image = await pending;
            expect(r.uploads[0].pixels).toEqual(
              Array.from(rgba(2, 3, [100, 50, 25, 128]).data)
            );
            image.release();
          }
          expect(clone.close).toHaveBeenCalledTimes(1);
          expect(borrowed.close).not.toHaveBeenCalled();
        } finally {
          r.images.dispose();
        }
        expect(r.live.size).toBe(0);
        expect(r.core.getAtlasMemory().currentBytes).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
      }
    );

    it('cleans up an internal scheduling exception and honors native references acquired outside the JS registry', async () => {
      const r = await runtime(variant);
      const reason = new Error('schedule rejected');
      r.changed.mockImplementationOnce(() => {
        throw reason;
      });
      try {
        await expect(
          r.images.add({ id: 'retry', image: rgba(1, 1, [10, 20, 30, 255]) })
        ).rejects.toBe(reason);
        expect(r.core.getAtlasMemory().images).toBe(0);
        expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
        expect(r.live.size).toBe(0);
        const image = await r.images.add({
          id: 'retry',
          image: rgba(1, 1, [10, 20, 30, 255]),
        });
        const owner = r.images.nativeOwner(),
          handle = r.images.handle(image);
        // Native styles can retain an image without passing through images.retain.
        expect(r.core.api.gm_icon_images_reference(owner, handle, 1)).toBe(1);
        expect(() => image.release()).toThrow(/referenced/);
        expect(r.images.fromHandle(handle)).toBe(image);
        expect(r.core.api.gm_icon_images_reference(owner, handle, -1)).toBe(1);
        image.release();
        image.release();
      } finally {
        r.images.dispose();
      }
      expect(r.live.size).toBe(0);
      expect(r.core.getAtlasMemory().currentBytes).toBe(0);
      expect(r.charge()).toEqual({ pixelBytes: 0, reservedBytes: 0 });
    });
  }
);
