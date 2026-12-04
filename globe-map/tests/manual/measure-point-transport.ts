// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { expect, it } from 'vitest';
import { createCore } from '../../src/core';
import { createPointTransport } from '../../src/point-transport';
import { createWorkload } from '../../src/benchmark-workload';
import * as L from '../../src/layout';

// Run with TRANSPORT_MEASUREMENT_OUTPUT=... npx vitest run --config tests/manual/point-transport.config.ts.
// This measures Node input encoding and native command application, without rendering.
it('records repeated point input costs without a timing pass threshold', async () => {
  const destination = process.env.TRANSPORT_MEASUREMENT_OUTPUT;
  if (!destination)
    throw new Error('Set TRANSPORT_MEASUREMENT_OUTPUT to a new JSON file.');
  const sourceFiles: Record<string, { sha256: string; source: string }> = {};
  for (const name of ['interpolation', 'point-transport', 'value-store']) {
    const source = await readFile(`src/${name}.ts`, 'utf8');
    sourceFiles[name] = {
      sha256: createHash('sha256').update(source).digest('hex'),
      source,
    };
  }
  const runs: unknown[] = [];
  const startedAt = new Date().toISOString(),
    loadBefore = loadavg();
  for (let repetition = 0; repetition < 3; repetition++) {
    for (const [count, attributes] of [
      [100, false],
      [10000, false],
      [10000, true],
    ] as const) {
      for (const variant of repetition % 2
        ? (['simd', 'scalar'] as const)
        : (['scalar', 'simd'] as const)) {
        const core = await createCore(variant);
        const owner = core.api.gm_state_create();
        const transport = createPointTransport(core, owner);
        const workload = createWorkload(count, count, 42);
        const interpolation = { mode: 'feedback' as const, durationMs: 2000 };
        const batches = [workload.points, workload.targets].map((points) =>
          points.map((point) => ({
            id: point.id,
            lng: { value: point.lng, interpolation },
            lat: { value: point.lat, interpolation },
            z: { value: point.z, interpolation },
            ...(attributes
              ? { attributes: { score: { value: point.z, interpolation } } }
              : {}),
          }))
        );
        const samples: {
          encodeMs: number;
          applyMs: number;
          totalMs: number;
        }[] = [];
        try {
          const initial = workload.points.map((point) => ({
            ...point,
            ...(attributes ? { attributes: { score: 0 } } : {}),
          }));
          expect(
            core.api.gm_state_apply(owner, transport.encode(L.ADD, initial, 0))
          ).toBe(0);
          for (let index = 0; index < 40; index++) {
            const start = performance.now();
            const bytes = transport.encode(
              L.UPDATE,
              batches[index % 2],
              index * 2000
            );
            const encoded = performance.now();
            const status = core.api.gm_state_apply(owner, bytes);
            const end = performance.now();
            expect(status).toBe(0);
            if (index >= 10)
              samples.push({
                encodeMs: encoded - start,
                applyMs: end - encoded,
                totalMs: end - start,
              });
          }
          const state = transport.query([workload.targets[0].id], 80000)[0];
          expect(state?.current).toEqual({
            lng: workload.targets[0].lng,
            lat: workload.targets[0].lat,
            z: workload.targets[0].z,
          });
          runs.push({ repetition, variant, count, attributes, samples });
        } finally {
          core.api.gm_state_destroy(owner);
        }
      }
    }
  }
  await writeFile(
    destination,
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        node: process.version,
        cpu: cpus()[0].model,
        loadBefore,
        loadAfter: loadavg(),
        warmup: 10,
        samplesPerRun: 30,
        sourceFiles,
        runs,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
});
