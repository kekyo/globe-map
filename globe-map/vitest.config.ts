// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    alias: [
      {
        find: /^@playwright\/mcp$/,
        replacement: fileURLToPath(
          new URL('./tests/playwright-mcp.ts', import.meta.url)
        ),
      },
    ],
    // Browser-backed assertions can take several software-rendered frames per observation.
    expect: { poll: { timeout: 15_000 } },
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    // Keep a single worker even when --fileParallelism is passed on its own.
    maxWorkers: 1,
    maxConcurrency: 1,
  },
});
