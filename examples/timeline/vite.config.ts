// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { defineConfig } from 'vite';
import prettierMax from 'prettier-max';
import screwUp from 'screw-up';

export default defineConfig(({ command }) => ({
  base: './',
  // Serve the current library sources in development and bundle the workspace package for production.
  resolve: { tsconfigPaths: command === 'serve' },
  plugins: [
    prettierMax({ generatePrettierConfig: false }),
    screwUp({
      outputMetadataFile: true,
      outputMetadataFilePath: 'generated/packageMetadata.ts',
      outputMetadataKeys: ['version'],
      checkWorkingDirectoryStatus: false,
    }),
  ],
  // Type checking takes longer than bundling this example.
  build: {
    rolldownOptions: {
      checks: { bundlerTimings: false },
      onLog(level, log, forward) {
        // MUI marks React Server Component boundaries. This entry is entirely client-rendered.
        if (
          log.code === 'MODULE_LEVEL_DIRECTIVE' &&
          log.message.includes('use client') &&
          log.message.includes('@mui/')
        )
          return;
        forward(level, log);
      },
    },
  },
}));
