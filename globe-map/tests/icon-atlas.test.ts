// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { createCore } from '../src/core.ts';
import { createIconAtlas } from '../src/icon-atlas.ts';
import { createMeter } from '../src/measurement.ts';

it.each(['scalar', 'simd'] as const)(
  'queries %s disposal eligibility without changing image references or a pending admission',
  async (variant) => {
    const core = await createCore(variant);
    const atlas = createIconAtlas(core);
    const raw = new Uint8Array([1, 2, 3, 255]);
    try {
      const handle = atlas.register(raw, 1, 1, 64);
      const memory = core.getAtlasMemory();
      expect(atlas.canRemove(handle)).toBe(true);
      expect(atlas.canRemove(0)).toBe(false);
      expect(atlas.canRemove(handle + 1)).toBe(false);
      expect(atlas.reference(handle, 1)).toBe(true);
      expect(atlas.canRemove(handle)).toBe(false);
      expect(atlas.remove(handle)).toBe(false);
      expect(atlas.reference(handle, -1)).toBe(true);
      expect(atlas.canRemove(handle)).toBe(true);
      expect(core.getAtlasMemory()).toEqual(memory);
      const pointer = core.api.gm_icon_images_reserve(
        atlas.nativeOwner(),
        1,
        1,
        64
      );
      expect(pointer).toBeGreaterThan(0);
      const pending = core.getAtlasMemory();
      expect(atlas.canRemove(handle)).toBe(false);
      expect(() => atlas.register(raw, 1, 1, 64)).toThrow(/busy/);
      expect(core.getAtlasMemory()).toEqual(pending);
      core.api.gm_icon_images_discard(atlas.nativeOwner());
      expect(atlas.canRemove(handle)).toBe(true);
      expect(atlas.remove(handle)).toBe(true);
      expect(atlas.canRemove(handle)).toBe(false);
    } finally {
      atlas.dispose();
    }
    expect(() => atlas.canRemove(1)).toThrow(/disposed/);
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'copies %s decoded RGBA once and preserves every alpha/channel rounding and row direction',
  async (variant) => {
    const meter = createMeter(() => 0);
    const core = await createCore(variant, meter);
    meter.enabled = true;
    core.setAtlasObservation(true);
    const atlas = createIconAtlas(core);
    const input = new Uint8ClampedArray(256 * 256 * 4);
    const expected = new Uint8Array(input.length);
    for (let alpha = 0; alpha < 256; alpha++) {
      for (let channel = 0; channel < 256; channel++) {
        const offset = (alpha * 256 + channel) * 4;
        input[offset] = input[offset + 1] = input[offset + 2] = channel;
        input[offset + 3] = expected[offset + 3] = alpha;
        expected[offset] =
          expected[offset + 1] =
          expected[offset + 2] =
            Math.round(channel * (alpha / 255));
      }
    }
    const original = input.slice();
    const set = Uint8Array.prototype.set;
    let copies = 0;
    let duringCopy: ReturnType<typeof core.getAtlasMemory> | undefined;
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, ...args) {
        if (args[0] === input) {
          copies++;
          duringCopy = core.getAtlasMemory();
        }
        set.apply(this, args);
      });
    try {
      const measured = meter.measureInput(() =>
        atlas.register(input, 256, 256, 1024)
      );
      const handle = measured.value;
      expect(copies).toBe(1);
      expect(measured.measurement!.work.atlasInputBytes).toBe(input.byteLength);
      expect(input).toEqual(original);
      expect(atlas.pixels(handle)).toEqual(expected);
      expect(Array.from(atlas.info(handle)!)).toEqual([
        1,
        0,
        0,
        256,
        256,
        input.byteLength,
      ]);
      expect(duringCopy).toMatchObject({
        owners: 1,
        images: 0,
        pages: 0,
        rgbaBytes: 0,
      });
      expect(duringCopy!.pendingBytes).toBeGreaterThan(input.byteLength);
      const owned = core.getAtlasMemory();
      expect(owned).toMatchObject({
        owners: 1,
        images: 1,
        pages: 1,
        pendingBytes: 0,
        rgbaBytes: input.byteLength,
      });
      expect(owned.currentBytes).toBe(owned.metadataBytes + owned.rgbaBytes);
      expect(owned.peakBytes).toBeGreaterThanOrEqual(duringCopy!.currentBytes);
      const asymmetric = Uint8Array.from({ length: 24 }, (_, index) =>
        index % 4 === 3 ? 255 : index + 1
      );
      const next = atlas.register(asymmetric, 2, 3, 1024);
      expect(atlas.pixels(next)).toEqual(asymmetric);
      expect(Array.from(atlas.pageImages(1)!)).toEqual([handle, next]);
      expect(core.getAtlasStatistics().premultipliedPixels).toBe(65536 + 6);
    } finally {
      copy.mockRestore();
      atlas.dispose();
    }
    expect(core.getAtlasMemory()).toMatchObject({
      owners: 0,
      images: 0,
      pages: 0,
      metadataBytes: 0,
      rgbaBytes: 0,
      pendingBytes: 0,
      currentBytes: 0,
    });
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s page and image order independent of reused handles and protects referenced images',
  async (variant) => {
    const core = await createCore(variant);
    const atlas = createIconAtlas(core);
    try {
      const first = atlas.register(
        new Uint8Array(73 * 73 * 4).fill(255),
        73,
        73,
        73
      );
      const second = atlas.register(new Uint8Array([1, 2, 3, 255]), 1, 1, 73);
      expect(Array.from(atlas.pages())).toEqual([1, 2]);
      expect(Array.from(atlas.page(1)!)).toEqual([73, 73, 1, 73 * 73 * 4]);
      expect(atlas.texels(1)).toEqual(new Float32Array([1 / 73, 1 / 73]));
      expect(atlas.reference(first, 1)).toBe(true);
      expect(atlas.remove(first)).toBe(false);
      expect(atlas.reference(first, -1)).toBe(true);
      expect(atlas.reference(first, -1)).toBe(false);
      expect(atlas.remove(first)).toBe(true);
      expect(Array.from(atlas.pages())).toEqual([2]);
      expect(atlas.page(1)).toBeUndefined();
      expect(atlas.texels(1)).toBeUndefined();
      expect(atlas.pageImages(1)).toBeUndefined();
      expect(atlas.info(first)).toBeUndefined();
      expect(atlas.pixels(first)).toBeUndefined();
      const reused = atlas.register(new Uint8Array([4, 5, 6, 255]), 1, 1, 73);
      expect(reused).toBe(first);
      expect(Array.from(atlas.pageImages(2)!)).toEqual([second, first]);
      // Image descriptors share one scratch; page and ID arrays do not.
      const scratch = atlas.info(first)!;
      const page = atlas.page(2)!;
      const ids = atlas.pageImages(2)!;
      const oldPage = page.slice();
      atlas.pixels(second);
      expect(Array.from(scratch)).toEqual(Array.from(atlas.info(second)!));
      expect(page).toEqual(oldPage);
      expect(Array.from(ids)).toEqual([second, first]);
    } finally {
      atlas.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'reacquires every %s borrowed view after heap growth, including growth during reserve',
  async (variant) => {
    const core = await createCore(variant);
    const api = { ...core.api };
    const atlas = createIconAtlas({ ...core, api });
    let allocation = 0;
    try {
      const input = new Uint8Array([30, 60, 90, 255]);
      const handle = atlas.register(input, 1, 1, 64);
      const old = [
        atlas.info(handle)!,
        atlas.pixels(handle)!,
        atlas.page(1)!,
        atlas.texels(1)!,
        atlas.pages(),
        atlas.pageImages(1)!,
      ];
      const expected = old.map((view) => Array.from(view));
      allocation = core.allocate(core.memory.buffer.byteLength + 1024);
      expect(old.every((view) => view.byteLength === 0)).toBe(true);
      const fresh = [
        atlas.info(handle)!,
        atlas.pixels(handle)!,
        atlas.page(1)!,
        atlas.texels(1)!,
        atlas.pages(),
        atlas.pageImages(1)!,
      ];
      expect(fresh.map((view) => Array.from(view))).toEqual(expected);
      expect(fresh.every((view) => view.buffer === core.memory.buffer)).toBe(
        true
      );
      core.api.free(allocation);
      allocation = 0;
      api.gm_icon_images_reserve = (owner, width, height, limit) => {
        const pointer = core.api.gm_icon_images_reserve(
          owner,
          width,
          height,
          limit
        );
        allocation = core.allocate(core.memory.buffer.byteLength + 1024);
        return pointer;
      };
      const next = atlas.register(input, 1, 1, 64);
      expect(atlas.pixels(next)).toEqual(input);
      expect(atlas.pixels(handle)).toEqual(input);
    } finally {
      if (allocation) core.api.free(allocation);
      atlas.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'discards only its own %s failed admission and retries after reserve, commit or copy rejection',
  async (variant) => {
    const core = await createCore(variant);
    const reserve = vi.fn(core.api.gm_icon_images_reserve);
    const commit = vi.fn(core.api.gm_icon_images_commit);
    const discard = vi.fn(core.api.gm_icon_images_discard);
    const atlas = createIconAtlas({
      ...core,
      api: {
        ...core.api,
        gm_icon_images_reserve: reserve,
        gm_icon_images_commit: commit,
        gm_icon_images_discard: discard,
      },
    });
    const pixels = new Uint8Array([200, 100, 50, 128]);
    try {
      const first = atlas.register(pixels, 1, 1, 64);
      const old = Array.from(atlas.info(first)!);
      const oldPixels = atlas.pixels(first)!.slice();
      for (const failure of ['reserve', 'commit', 'copy']) {
        const before = core.getAtlasMemory().currentBytes;
        const rejected = new Error('copy rejected');
        const set = Uint8Array.prototype.set;
        const copy =
          failure === 'copy'
            ? vi
                .spyOn(Uint8Array.prototype, 'set')
                .mockImplementation(function (this: Uint8Array, ...args) {
                  if (args[0] === pixels) throw rejected;
                  set.apply(this, args);
                })
            : undefined;
        if (failure === 'reserve') reserve.mockReturnValueOnce(0);
        if (failure === 'commit') commit.mockReturnValueOnce(0);
        try {
          expect(() => atlas.register(pixels, 1, 1, 64)).toThrow(
            failure === 'copy' ? rejected : /admission failed/
          );
        } finally {
          copy?.mockRestore();
        }
        expect(core.getAtlasMemory()).toMatchObject({
          currentBytes: before,
          pendingBytes: 0,
          images: 1,
        });
        expect(Array.from(atlas.info(first)!)).toEqual(old);
        expect(atlas.pixels(first)).toEqual(oldPixels);
        const retry = atlas.register(pixels, 1, 1, 64);
        expect(atlas.pixels(retry)).toEqual(oldPixels);
        expect(atlas.remove(retry)).toBe(true);
      }
      expect(discard).toHaveBeenCalledTimes(2);
      const calls = reserve.mock.calls.length;
      for (const [width, height, limit] of [
        [0, 1, 64],
        [1.5, 1, 64],
        [1, 1, NaN],
        [1, 1, 0x100000000],
        [1, 1, 0],
        [2, 1, 1],
      ]) {
        expect(() => atlas.register(pixels, width, height, limit)).toThrow(
          RangeError
        );
      }
      expect(() => atlas.register(pixels.subarray(1), 1, 1, 64)).toThrow(
        RangeError
      );
      expect(reserve).toHaveBeenCalledTimes(calls);
      expect(() => atlas.info(1.5)).toThrow(RangeError);
      expect(() => atlas.reference(first, 0 as 1)).toThrow(RangeError);
    } finally {
      atlas.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'protects the outer %s pending image from nested admission and reference changes',
  async (variant) => {
    const core = await createCore(variant);
    const atlas = createIconAtlas(core);
    const raw = new Uint8Array([10, 20, 30, 255]);
    const first = atlas.register(raw, 1, 1, 64);
    const set = Uint8Array.prototype.set;
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, ...args) {
        if (args[0] === raw) {
          expect(() => atlas.register(raw, 1, 1, 64)).toThrow(/pending/);
          expect(atlas.reference(first, 1)).toBe(false);
          expect(atlas.remove(first)).toBe(false);
          expect(Array.from(atlas.pageImages(1)!)).toEqual([first]);
          expect(core.getAtlasMemory().images).toBe(1);
        }
        set.apply(this, args);
      });
    try {
      const next = atlas.register(raw, 1, 1, 64);
      expect(Array.from(atlas.pageImages(1)!)).toEqual([first, next]);
      expect(atlas.pixels(next)).toEqual(raw);
      expect(core.getAtlasMemory().pendingBytes).toBe(0);
    } finally {
      copy.mockRestore();
      atlas.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps %s values independent of observation and resets peaks separately from work',
  async (variant) => {
    const core = await createCore(variant);
    const raw = new Uint8Array([255, 127, 15, 192]);
    const off = createIconAtlas(core);
    const statistics = core.getAtlasStatistics();
    const first = off.register(raw, 1, 1, 64);
    const values = [
      Array.from(off.info(first)!),
      Array.from(off.pixels(first)!),
      Array.from(off.page(1)!),
      Array.from(off.texels(1)!),
    ];
    expect(core.getAtlasStatistics()).toEqual(statistics);
    off.dispose();
    core.setAtlasObservation(true);
    const on = createIconAtlas(core);
    try {
      const next = on.register(raw, 1, 1, 64);
      expect([
        Array.from(on.info(next)!),
        Array.from(on.pixels(next)!),
        Array.from(on.page(1)!),
        Array.from(on.texels(1)!),
      ]).toEqual(values);
      expect(core.getAtlasStatistics()).toMatchObject({
        reserveCalls: 1,
        commits: 1,
        premultipliedPixels: 1,
        createdPages: 1,
      });
      const peak = core.getAtlasMemory().peakBytes;
      expect(peak).toBeGreaterThan(core.getAtlasMemory().currentBytes);
      core.setAtlasObservation(true);
      expect(core.getAtlasMemory().peakBytes).toBe(peak);
      core.resetAtlasPeaks();
      expect(core.getAtlasMemory().peakBytes).toBe(
        core.getAtlasMemory().currentBytes
      );
      const work = core.getAtlasStatistics();
      core.setAtlasObservation(false);
      const extra = on.register(raw, 1, 1, 64);
      on.remove(extra);
      expect(core.getAtlasStatistics()).toEqual(work);
      core.setAtlasObservation(true);
      expect(core.getAtlasMemory().peakBytes).toBe(
        core.getAtlasMemory().currentBytes
      );
    } finally {
      on.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
    core.resetAtlasPeaks();
    expect(core.getAtlasMemory().peakBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'rejects %s wasm32 byte overflow before allocation and permits an ordinary retry',
  async (variant) => {
    const core = await createCore(variant);
    core.setAtlasObservation(true);
    const atlas = createIconAtlas(core);
    try {
      const bytes = core.getAtlasMemory().currentBytes;
      const allocations = core.getAtlasStatistics().allocations;
      expect(
        core.api.gm_icon_images_reserve(
          atlas.nativeOwner(),
          0xffffffff,
          1,
          0xffffffff
        )
      ).toBe(0);
      expect(core.api.gm_icon_images_error(atlas.nativeOwner())).toBe(-3);
      expect(core.getAtlasMemory().currentBytes).toBe(bytes);
      expect(core.getAtlasStatistics().allocations).toBe(allocations);
      expect(
        atlas.register(new Uint8Array([10, 20, 30, 255]), 1, 1, 64)
      ).toBeGreaterThan(0);
    } finally {
      atlas.dispose();
    }
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'cleans up %s allocation rejection and refuses all access after disposal',
  async (variant) => {
    const core = await createCore(variant);
    expect(() =>
      createIconAtlas({
        ...core,
        api: { ...core.api, gm_icon_images_create: () => 0 },
      })
    ).toThrow(/allocation/);
    expect(core.getAtlasMemory().currentBytes).toBe(0);
    const destroy = vi.fn(core.api.gm_icon_images_destroy);
    const atlas = createIconAtlas({
      ...core,
      api: { ...core.api, gm_icon_images_destroy: destroy },
    });
    const raw = new Uint8Array([0, 0, 0, 255]);
    atlas.register(raw, 1, 1, 64);
    atlas.dispose();
    atlas.dispose();
    for (const access of [
      () => atlas.nativeOwner(),
      () => atlas.register(raw, 1, 1, 64),
      () => atlas.reference(1, 1),
      () => atlas.remove(1),
      () => atlas.info(1),
      () => atlas.pixels(1),
      () => atlas.page(1),
      () => atlas.texels(1),
      () => atlas.pages(),
      () => atlas.pageImages(1),
    ])
      expect(access).toThrow(/disposed/);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(core.getAtlasMemory().currentBytes).toBe(0);
  }
);

it.each(['scalar', 'simd'] as const)(
  'keeps the %s admission buffer alive until a reentrant disposal returns from copying',
  async (variant) => {
    const core = await createCore(variant);
    const destroy = vi.fn(core.api.gm_icon_images_destroy);
    const atlas = createIconAtlas({
      ...core,
      api: { ...core.api, gm_icon_images_destroy: destroy },
    });
    const raw = new Uint8Array([10, 20, 30, 128]);
    const set = Uint8Array.prototype.set;
    const copy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementation(function (this: Uint8Array, ...args) {
        if (args[0] === raw) {
          atlas.dispose();
          atlas.dispose();
          expect(() => atlas.nativeOwner()).toThrow(/disposed/);
          expect(core.getAtlasMemory().owners).toBe(1);
          expect(core.getAtlasMemory().pendingBytes).toBeGreaterThan(4);
          expect(destroy).not.toHaveBeenCalled();
        }
        set.apply(this, args);
      });
    try {
      expect(() => atlas.register(raw, 1, 1, 64)).toThrow(/disposed/);
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(core.getAtlasMemory()).toMatchObject({
        owners: 0,
        images: 0,
        pages: 0,
        currentBytes: 0,
      });
    } finally {
      copy.mockRestore();
      atlas.dispose();
    }
  }
);

it.each([
  ['scalar', 'reserve'],
  ['simd', 'reserve'],
  ['scalar', 'commit'],
  ['simd', 'commit'],
] as const)(
  'defers %s native destruction until a reentrant %s call returns',
  async (variant, phase) => {
    const core = await createCore(variant);
    const destroy = vi.fn(core.api.gm_icon_images_destroy);
    const api = { ...core.api, gm_icon_images_destroy: destroy };
    const atlas = createIconAtlas({ ...core, api });
    if (phase === 'reserve') {
      api.gm_icon_images_reserve = (...args) => {
        const result = core.api.gm_icon_images_reserve(...args);
        atlas.dispose();
        expect(core.getAtlasMemory().owners).toBe(1);
        expect(core.getAtlasMemory().pendingBytes).toBeGreaterThan(4);
        expect(destroy).not.toHaveBeenCalled();
        return result;
      };
    } else {
      api.gm_icon_images_commit = (owner) => {
        atlas.dispose();
        expect(core.getAtlasMemory().owners).toBe(1);
        expect(destroy).not.toHaveBeenCalled();
        const handle = core.api.gm_icon_images_commit(owner);
        expect(handle).toBeGreaterThan(0);
        expect(core.getAtlasMemory().images).toBe(1);
        return handle;
      };
    }
    try {
      expect(() =>
        atlas.register(new Uint8Array([1, 2, 3, 255]), 1, 1, 64)
      ).toThrow(/disposed/);
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(core.getAtlasMemory()).toMatchObject({
        owners: 0,
        images: 0,
        pages: 0,
        currentBytes: 0,
      });
    } finally {
      atlas.dispose();
    }
  }
);
