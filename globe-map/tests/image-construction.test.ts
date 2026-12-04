// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createRasterSourceState } from '../src/raster-source.ts';

const options = {
  id: 'raster',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/base/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};
const gl = { getParameter: () => 4096 } as unknown as WebGL2RenderingContext;

it.each(['scalar', 'simd'] as const)(
  'releases %s request demand when initial image-owner creation fails',
  async (variant) => {
    const raw = await createCore(variant);
    let reject = true;
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_create: (
          ...args: Parameters<typeof raw.api.gm_images_create>
        ) => (reject ? 0 : raw.api.gm_images_create(...args)),
      },
    };
    let owner: ReturnType<typeof createRasterSourceState> | undefined;
    try {
      expect(() => {
        owner = createRasterSourceState(
          options,
          core,
          gl,
          () => {},
          () => {},
          () => {}
        );
      }).toThrow(/allocation/);
      expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
      expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
      reject = false;
      owner = createRasterSourceState(
        options,
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      expect(core.getImageMemory().owners).toBe(1);
    } finally {
      owner?.dispose();
    }
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);

it.each(['scalar', 'simd'] as const)(
  'preserves a %s source and destroys a replacement whose context admission fails',
  async (variant) => {
    const raw = await createCore(variant);
    let reject = false;
    const core = {
      ...raw,
      api: {
        ...raw.api,
        gm_images_set_context: (
          ...args: Parameters<typeof raw.api.gm_images_set_context>
        ) => (reject ? -2 : raw.api.gm_images_set_context(...args)),
      },
    };
    const owner = createRasterSourceState(
      options,
      core,
      gl,
      () => {},
      () => {},
      () => {}
    );
    try {
      owner.source.setContext({
        urlTemplate: '/weather/{z}/{x}/{y}',
        cacheKey: 'time',
      });
      const previous = owner.source.getConfiguration();
      const previousContext = owner.source.getContext();
      reject = true;
      expect(() =>
        owner.source.setConfiguration({ ...previous, tileSize: 512 })
      ).toThrow();
      expect(owner.source.getConfiguration()).toEqual(previous);
      expect(owner.source.getContext()).toEqual(previousContext);
      expect(core.getImageMemory().owners).toBe(1);
      reject = false;
      owner.source.setConfiguration({ ...previous, tileSize: 512 });
      expect(owner.source.getConfiguration().tileSize).toBe(512);
      expect(owner.source.getContext()).toEqual(previousContext);
      expect(core.getImageMemory().owners).toBe(1);
    } finally {
      owner.dispose();
    }
    expect(Object.values(core.getImageMemory())).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
  }
);
