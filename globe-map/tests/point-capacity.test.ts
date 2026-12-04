// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
let directory: string;
let executable: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chronical-point-capacity-'));
  executable = join(directory, 'capacity');
  const source = join(directory, 'capacity.c');
  // Exercise the production reserve functions with wasm32's byte limit. Every
  // allocator is a rejecting probe, so even the RED version allocates no large
  // buffers. Including these C files keeps private admission paths private.
  await writeFile(
    source,
    String.raw`
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <float.h>
static unsigned allocations;
static void *probe_malloc(size_t size) { (void)size; ++allocations; return NULL; }
static void *probe_calloc(size_t count, size_t size) { (void)count; (void)size; ++allocations; return NULL; }
static void *probe_realloc(void *memory, size_t size) { (void)memory; (void)size; ++allocations; return NULL; }
#undef SIZE_MAX
#define SIZE_MAX UINT32_MAX
#define malloc probe_malloc
#define calloc probe_calloc
#define realloc probe_realloc
#include "points.c"
#include "state.c"
#undef malloc
#undef calloc
#undef realloc

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    GmPoints points = {0};
    GmState state = {0};
    int result;
    if (!strcmp(argv[1], "positions")) {
        result = gm_points_reserve(&points, (uint32_t)(SIZE_MAX / sizeof(GmPointPosition)) + 1);
    } else if (!strcmp(argv[1], "rounded-positions")) {
        uint32_t capacity = 256;
        while (capacity <= SIZE_MAX / sizeof(GmPointPosition) / 2) capacity *= 2;
        result = gm_points_reserve(&points, capacity + 1);
    } else if (!strcmp(argv[1], "handles")) {
        const uint32_t handles[2] = {UINT32_MAX, 0};
        const double input[6] = {0};
        result = gm_points_put(&points, input, handles, 2);
    } else if (!strcmp(argv[1], "features")) {
        result = reserve_features(&state, (uint32_t)(SIZE_MAX / (3 * sizeof(GmValue))) + 1);
    } else if (!strcmp(argv[1], "work") || !strcmp(argv[1], "longitude-work")) {
        unsigned axes = !strcmp(argv[1], "work") ? 3 : 1;
        result = reserve_work(&state, (uint32_t)(SIZE_MAX / (axes * sizeof(GmValue))) + 1, axes);
    } else return 3;
    printf("{\"result\":%d,\"allocations\":%u,\"positions\":%u,\"features\":%u,\"work\":%u}",
        result, allocations, points.capacity, state.capacity, state.work_capacity);
    return 0;
}
`
  );
  await run('gcc', [
    '-std=c99',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-ffunction-sections',
    '-fdata-sections',
    '-I',
    resolve('native'),
    source,
    resolve('native/core.c'),
    resolve('native/attributes.c'),
    resolve('native/allocation-observation.c'),
    '-Wl,--gc-sections',
    '-lm',
    '-o',
    executable,
  ]);
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([
  'positions',
  'rounded-positions',
  'handles',
  'features',
  'work',
  'longitude-work',
])(
  'rejects unrepresentable %s capacity before any allocation or state change',
  async (kind) => {
    const { stdout } = await run(executable, [kind]);
    expect(JSON.parse(stdout)).toEqual({
      result: 0,
      allocations: 0,
      positions: 0,
      features: 0,
      work: 0,
    });
  }
);
