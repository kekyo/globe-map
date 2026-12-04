// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/manual/measure-point-transport.ts'],
    testTimeout: 180_000,
    fileParallelism: false,
  },
});
