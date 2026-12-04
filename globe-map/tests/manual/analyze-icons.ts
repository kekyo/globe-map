// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';

// node tests/manual/analyze-icons.ts INPUT.json.gz OUTPUT.json
interface Sample {
  readonly cpuMs: number;
  readonly wasmMs: number;
  readonly [key: string]: unknown;
}
interface Run {
  readonly scenario: {
    readonly count: number;
    readonly distribution: string;
    readonly workload: string;
    readonly wasm: string;
    readonly imageSet?: string;
  };
  readonly initialMs: number;
  readonly imageRegistrationMs?: number;
  readonly environment: unknown;
  readonly samples: readonly Sample[];
}
const input = process.argv[2],
  output = process.argv[3];
if (!input || !output)
  throw new Error('Specify an archive and summary output.');
const archive = JSON.parse(
  (await promisify(gunzip)(await readFile(input))).toString()
) as { provenance: { head: string; host: unknown }; runs: Run[] };
const groups = new Map<string, Run[]>();
for (const run of archive.runs) {
  const { count, distribution, workload, wasm } = run.scenario;
  const key = JSON.stringify({
    count,
    distribution,
    workload,
    wasm,
    imageSet: run.scenario.imageSet ?? 'single',
  });
  const group = groups.get(key) ?? [];
  group.push(run);
  groups.set(key, group);
}
const quantiles = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length * 0.5)],
    p95: sorted[Math.floor(sorted.length * 0.95)],
    min: sorted[0],
    max: sorted.at(-1),
  };
};
const rows = [...groups].map(([key, runs]) => {
  const samples = runs.flatMap((run) => run.samples);
  const metrics: Record<string, ReturnType<typeof quantiles>> = {};
  for (const name of [
    'cpuMs',
    'wasmMs',
    'wasmCalls',
    'bufferBytes',
    'fullUploads',
    'partialUploads',
    'textureBytes',
    'drawCalls',
    'memoryBytes',
    'memoryGrowths',
    'updatedPoints',
    'computedQuads',
    'sorts',
    'batches',
    'pageSwitches',
    'copiedVertexBytes',
    'viewRebuilds',
    'cornerBytes',
    'paintBytes',
    'orderBytes',
    'imagePixelBytes',
    'imageReservedBytes',
    'createdGPUResources',
    'freedGPUResources',
  ]) {
    const values = samples.map((sample) => sample[name]);
    if (values.every((value) => typeof value === 'number'))
      metrics[name] = quantiles(values as number[]);
  }
  return {
    ...JSON.parse(key),
    runs: runs.length,
    samples: samples.length,
    initialMs: quantiles(runs.map((run) => run.initialMs)),
    imageRegistrationMs: runs.every(
      (run) => run.imageRegistrationMs !== undefined
    )
      ? quantiles(runs.map((run) => run.imageRegistrationMs!))
      : undefined,
    jsMs: quantiles(samples.map((sample) => sample.cpuMs - sample.wasmMs)),
    ...metrics,
  };
});
await writeFile(
  output,
  JSON.stringify(
    {
      head: archive.provenance.head,
      host: archive.provenance.host,
      environment: archive.runs[0].environment,
      rows,
    },
    null,
    2
  ) + '\n'
);
