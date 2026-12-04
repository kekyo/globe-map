// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Run after the reference-only Vite build. Ordinary tests use the recorded output.
const root = resolve(
  process.env.MASSIVE_SPRITES_ROOT ?? '../../massive-sprites'
);
const revision = (
  await promisify(execFile)('git', ['-C', root, 'rev-parse', 'HEAD'])
).stdout.trim();
if (revision !== 'ccc01f09c1411c5f4ee29676976afa51f9adb3d1')
  throw new Error('Unexpected reference revision.');
const hashes: Record<string, string> = {};
for (const name of [
  'compute_billboard.h',
  'compute_math.h',
  'compute_internal.h',
  'generated/wasm-layout.generated.hpp',
])
  hashes[name] = createHash('sha256')
    .update(await readFile(`${root}/massive-sprites/wasm/${name}`))
    .digest('hex');
const dot = (a: number[], b: number[]): number =>
  a.reduce((sum, value, i) => sum + value * b[i], 0);
const normalized = (v: number[]): number[] =>
  v.map((value) => value / Math.hypot(...v));
const cross = (a: number[], b: number[]): number[] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const cases: unknown[] = [];
for (const precision of ['f32', 'f64']) {
  const bytes = await readFile(
    `artifacts/icon-reference/reference-${precision}.wasm`
  );
  hashes[`reference-${precision}.wasm`] = createHash('sha256')
    .update(bytes)
    .digest('hex');
  const instance = (
    await WebAssembly.instantiate(bytes, {
      wasi_snapshot_preview1: {
        proc_exit: (code: number) => {
          throw new Error(`Reference exited ${code}`);
        },
      },
    })
  ).instance;
  const api = instance.exports as {
    memory: WebAssembly.Memory;
    reference_input: () => number;
    reference_compute: () => number;
    _initialize: () => void;
  };
  api._initialize();
  for (const camera of [
    [-25, -40, 120],
    [35, 50, 90],
  ])
    for (const aspect of [0.6, 4 / 3, 2])
      for (const fov of [30, 80])
        for (const pivot of [
          [0, 0, 0],
          [-35, -20, 0],
          [35, 20, 0],
        ])
          for (const rotation of [0, 30, 90, 180, 270])
            for (const reversed of [false, true]) {
              const normal = normalized(camera),
                right = normalized(cross([0, 1, 0], normal)),
                up = cross(normal, right);
              const tangent = Math.tan((fov * Math.PI) / 360);
              const matrix = Array(16).fill(0) as number[];
              for (let i = 0; i < 3; i++) {
                matrix[i * 4] = right[i] / tangent / aspect;
                matrix[i * 4 + 1] = up[i] / tangent;
                matrix[i * 4 + 3] = -normal[i];
              }
              matrix[12] = -dot(camera, right) / tangent / aspect;
              matrix[13] = -dot(camera, up) / tangent;
              matrix[15] = dot(camera, normal);
              // Offset anchor, non-square quad; test both source and geographic top/bottom conventions.
              const bounds = [-6, 18, reversed ? -8 : 24, reversed ? 24 : -8];
              const input = [
                ...matrix,
                ...camera,
                ...pivot,
                ...bounds,
                rotation,
                ...right,
                ...up,
                aspect,
              ];
              new Float64Array(
                api.memory.buffer,
                api.reference_input(),
                34
              ).set(input);
              const output = [
                ...new Float32Array(
                  api.memory.buffer,
                  api.reference_compute(),
                  26
                ),
              ];
              cases.push({
                precision,
                camera,
                pivot,
                aspect,
                fov,
                matrix,
                bounds,
                rotation,
                right,
                up,
                output,
              });
            }
}
await mkdir('tests/fixtures', { recursive: true });
await writeFile(
  'tests/fixtures/icon-reference.json',
  JSON.stringify({ revision, hashes, cases }) + '\n'
);
console.log(`Saved ${cases.length} original reference outputs.`);
