// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { defineConfig } from 'vite';
import emsdkEnv from 'emsdk-env/vite';
import { resolve } from 'node:path';

// npm exec vite build -- --config tests/manual/icon-reference.config.ts
// Override MASSIVE_SPRITES_ROOT when the original repository is not a sibling.
export default defineConfig({
  publicDir: false,
  plugins: [
    emsdkEnv({
      srcDir: 'tests/manual/icon-reference',
      outDir: 'artifacts/icon-reference',
      common: {
        options: [
          '-std=c++20',
          '-O3',
          '-msimd128',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-ffp-contract=off',
          '-isystem',
          resolve(
            process.env.MASSIVE_SPRITES_ROOT ?? '../../massive-sprites',
            'massive-sprites/wasm'
          ),
        ],
        linkOptions: ['--no-entry', '-msimd128'],
        linkDirectives: { STANDALONE_WASM: 1, FILESYSTEM: 0 },
        exports: ['_reference_input', '_reference_compute'],
      },
      targets: {
        'reference-f32': {},
        'reference-f64': { defines: { MSP_INPUT_F64: 1 } },
      },
    }),
  ],
  build: {
    outDir: 'artifacts/icon-reference/js',
    lib: {
      entry: 'tests/manual/icon-reference/entry.ts',
      formats: ['es'],
      fileName: () => 'reference.mjs',
    },
    rolldownOptions: { checks: { bundlerTimings: false } },
  },
});
