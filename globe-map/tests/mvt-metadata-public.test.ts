// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, expect, it, vi } from 'vitest';
import { createGlobeData, readMvtMetadata } from '../src/index.ts';

afterEach(() => vi.unstubAllGlobals());

it('inspects a service before drawing and reuses its inventory without a second request', async () => {
  const request = vi.fn(async () =>
    Response.json({
      tilejson: '3.0.0',
      tiles: ['../tiles/{z}/{x}/{y}'],
      minzoom: 3,
      maxzoom: 10,
      attribution: 'Survey',
      vector_layers: [{ id: 'roads', minzoom: 1, maxzoom: 8 }],
    })
  );
  vi.stubGlobal('fetch', request);
  const metadata = await readMvtMetadata(
    'https://example.org/maps/info.json',
    new AbortController().signal
  );
  expect(metadata.layers?.get('roads')).toEqual({ minZoom: 3, maxZoom: 8 });
  expect(metadata.urlTemplate).toBe('https://example.org/tiles/{z}/{x}/{y}');
  using data = await createGlobeData();
  const source = data.addSource({ id: 'roads', type: 'mvt-xyz', metadata });
  expect(source.attributions).toEqual([{ text: 'Survey' }]);
  expect(request).toHaveBeenCalledTimes(1);
});

it('distinguishes absent, empty, invalid and cancelled inventories', async () => {
  const url = 'https://example.org/maps',
    controller = new AbortController();
  const read = () => readMvtMetadata(url, controller.signal);
  let layers: unknown;
  const request = vi.fn(async () =>
    Response.json({
      tilejson: '3.0.0',
      tiles: ['/{z}/{x}/{y}'],
      vector_layers: layers,
    })
  );
  vi.stubGlobal('fetch', request);
  expect((await read()).layers).toBeUndefined();
  layers = [];
  expect((await read()).layers?.size).toBe(0);
  layers = [{ id: '' }];
  await expect(read()).rejects.toThrow('layer ID');
  controller.abort();
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(request).toHaveBeenCalledTimes(3);
});
