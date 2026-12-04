// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Run with node tests/manual/analyze-step19.ts [input.json] [output.json].
// Keep raw runs; summaries never pool different environments or on/off samples.
const input = process.argv[2] ?? 'artifacts/step19-baseline.json';
const output = process.argv[3] ?? 'artifacts/step19-baseline-summary.json';
const raw = await readFile(input, 'utf8');
const data = JSON.parse(raw);
const statistics = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
};
const summaries = data.reports.map((report: any, index: number) => ({
  repetition: report.repetition,
  purpose:
    index % 20 < 15 ? 'matrix' : index % 20 < 19 ? 'overhead' : 'forcedResize',
  ...report.options,
  inputMs: statistics(report.samples.map((sample: any) => sample.inputMs)),
  submissionMs: statistics(
    report.samples.map((sample: any) => sample.submissionMs)
  ),
  frameCpuMs: report.options.recording
    ? statistics(report.samples.map((sample: any) => sample.frame?.cpuMs ?? 0))
    : null,
  heightMs: report.options.recording
    ? statistics(
        report.samples.map(
          (sample: any) =>
            sample.frame?.operations.gm_points_resolve_heights?.ms ?? 0
        )
      )
    : null,
  encodingMs: report.options.recording
    ? statistics(
        report.samples.map(
          (sample: any) => sample.input?.stages.pointEncoding?.ms ?? 0
        )
      )
    : null,
  applyMs: report.options.recording
    ? statistics(
        report.samples.map(
          (sample: any) => sample.input?.operations.gm_state_apply?.ms ?? 0
        )
      )
    : null,
  prepareMs: report.options.recording
    ? statistics(
        report.samples.map(
          (sample: any) => sample.input?.stages.inputPreparation?.ms ?? 0
        )
      )
    : null,
  surface: report.samples[0].frame?.surface,
  work: report.samples[0].input?.work,
  hash: report.hash,
}));
const overhead = [];
for (let repetition = 0; repetition < 3; repetition++)
  for (const count of [10000, 100000])
    for (const updatedCount of [10, count]) {
      const select = (recording: boolean) =>
        summaries.find(
          (entry: any) =>
            entry.purpose === 'overhead' &&
            entry.repetition === repetition &&
            entry.count === count &&
            entry.updatedCount === updatedCount &&
            entry.recording === recording
        );
      const on = select(true),
        off = select(false);
      if (!on || !off) throw new Error('Missing paired recording runs.');
      if (on.hash !== off.hash)
        throw new Error('Recording changed the displayed pixels.');
      overhead.push({
        repetition,
        count,
        updatedCount,
        inputDeltaMs: on.inputMs.median - off.inputMs.median,
        submissionDeltaMs: on.submissionMs.median - off.submissionMs.median,
        hash: on.hash,
      });
    }
await writeFile(
  output,
  JSON.stringify(
    {
      source: input,
      sourceSha256: createHash('sha256').update(raw).digest('hex'),
      convention:
        'Upper median as in step18, nearest-rank p95 and maximum, in milliseconds. Stage times are inclusive and must not be summed. Unobserved values are null. Idle samples without any map submission have zero frame work.',
      summaries,
      overhead,
    },
    null,
    2
  )
);
