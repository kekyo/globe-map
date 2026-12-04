// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const input = process.argv[2] ?? 'artifacts/step19-coordinate-updates.json';
const output =
  process.argv[3] ?? 'artifacts/step19-coordinate-updates-summary.json';
const raw = await readFile(input, 'utf8');
const data = JSON.parse(raw);
const statistics = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length || sorted.some((value) => !Number.isFinite(value)))
    throw new Error('Missing or invalid timing samples.');
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1)!,
  };
};
const reports = data.reports.map((report: any) => ({
  repetition: report.repetition,
  options: report.options,
  hash: report.hash,
  input: statistics(report.samples.map((sample: any) => sample.inputMs)),
  frame: statistics(report.samples.map((sample: any) => sample.frame.cpuMs)),
  preparation: statistics(
    report.samples.map((sample: any) => sample.input.stages.inputPreparation.ms)
  ),
  encoding: statistics(
    report.samples.map(
      (sample: any) => sample.input.stages.pointEncoding?.ms ?? 0
    )
  ),
  native: statistics(
    report.samples.map(
      (sample: any) =>
        sample.input.operations[
          report.options.input === 'columns'
            ? 'gm_state_batch_apply'
            : 'gm_state_apply'
        ].ms
    )
  ),
  heights: statistics(
    report.samples.map(
      (sample: any) =>
        sample.frame.operations.gm_points_resolve_heights?.ms ?? 0
    )
  ),
  registration: report.initial.coordinateRegistration ?? null,
  work: report.samples[0].input.work,
}));
const pairs = reports
  .filter((report: any) => report.options.input === 'records')
  .map((before: any) => {
    const after = reports.find(
      (report: any) =>
        report.options.input === 'columns' &&
        report.repetition === before.repetition &&
        report.options.count === before.options.count &&
        report.options.updatedCount === before.options.updatedCount &&
        report.options.terrain === before.options.terrain
    );
    if (!after || after.hash !== before.hash)
      throw new Error('Incomplete pair or different displayed pixels.');
    return {
      repetition: before.repetition,
      count: before.options.count,
      updatedCount: before.options.updatedCount,
      terrain: before.options.terrain,
      before: before.input,
      after: after.input,
      medianRatio: after.input.median / before.input.median,
      p95Ratio: after.input.p95 / before.input.p95,
      inputBytesBefore: before.work.pointEncodedBytes,
      inputBytesAfter: after.work.pointCoordinateInputBytes,
      intermediateRecordsBefore: before.work.intermediatePointRecords,
      intermediateRecordsAfter: after.work.intermediatePointRecords ?? 0,
    };
  });
await writeFile(
  output,
  JSON.stringify(
    {
      source: input,
      sha256: createHash('sha256').update(raw).digest('hex'),
      policy: data.policy,
      environment: data.environment,
      cpu: data.cpu,
      reports,
      pairs,
    },
    null,
    2
  )
);
console.log(
  JSON.stringify({ output, reports: reports.length, pairs: pairs.length })
);
