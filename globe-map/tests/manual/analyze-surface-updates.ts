// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const files = [
  'artifacts/step19-surface-updates.json',
  'artifacts/step19-coordinate-updates.json',
  'artifacts/step19-baseline.json',
];
const sources = await Promise.all(
  files.map(async (file) => {
    const raw = await readFile(file, 'utf8');
    return {
      file,
      sha256: createHash('sha256').update(raw).digest('hex'),
      data: JSON.parse(raw),
    };
  })
);
const statistics = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length || sorted.some((value) => !Number.isFinite(value)))
    throw new Error('Missing or invalid samples.');
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1)!,
  };
};
const summarize = (report: any) => ({
  repetition: report.repetition,
  options: report.options,
  hash: report.hash,
  example: report.example,
  view: report.view,
  input: statistics(report.samples.map((sample: any) => sample.inputMs)),
  frame: statistics(report.samples.map((sample: any) => sample.frame.cpuMs)),
  heights: statistics(
    report.samples.map(
      (sample: any) =>
        sample.frame.operations.gm_points_resolve_heights?.ms ?? 0
    )
  ),
  memoryCapacity: statistics(
    report.samples.map((sample: any) => sample.frame.memoryBytes)
  ),
  surface: Object.fromEntries(
    Object.keys(report.samples[0].frame.surface).map((key) => [
      key,
      statistics(
        report.samples.map((sample: any) => sample.frame.surface[key])
      ),
    ])
  ),
  heightWork: Object.fromEntries(
    Object.keys(report.samples[0].frame.heightWork ?? {}).map((key) => [
      key,
      statistics(
        report.samples.map((sample: any) => sample.frame.heightWork[key])
      ),
    ])
  ),
});
const key = (report: any) =>
  JSON.stringify([
    report.repetition,
    report.options.count,
    report.options.updatedCount,
    report.options.motion,
    report.options.input ?? 'records',
    report.options.terrain,
    report.options.cloud,
    report.options.recording,
    report.options.legacyResize,
    report.options.warmup,
    report.options.samples,
  ]);
const current = sources[0].data;
for (const baseline of sources.slice(1)) {
  if (
    baseline.data.cpu !== current.cpu ||
    JSON.stringify(baseline.data.environment) !==
      JSON.stringify(current.environment)
  )
    throw new Error(`Incomparable environment: ${baseline.file}`);
}
const reports = current.reports.map(summarize);
const pairs = reports.flatMap((after: any) => {
  const baseline =
    after.options.motion === 'horizontal' ? sources[1] : sources[2];
  // Baseline1 did not include compact vertical inputs or partial vertical updates.
  const candidates = baseline.data.reports.filter(
    (report: any) => key(report) === key(after)
  );
  if (!candidates.length) return [];
  if (candidates.length !== 1) throw new Error('Ambiguous baseline.');
  const before = summarize(candidates[0]);
  if (before.hash !== after.hash)
    throw new Error(`Displayed pixels differ: ${key(after)}`);
  if (
    JSON.stringify(before.example) !== JSON.stringify(after.example) ||
    JSON.stringify(before.view) !== JSON.stringify(after.view)
  )
    throw new Error(`Drawing state or camera differs: ${key(after)}`);
  return [
    {
      baseline: baseline.file,
      repetition: after.repetition,
      options: after.options,
      before,
      after,
      heightMedianRatio: after.heights.median / before.heights.median,
      heightP95Ratio: after.heights.p95 / before.heights.p95,
      heightsReduced:
        after.heights.median < before.heights.median &&
        after.heights.p95 < before.heights.p95,
      frameReduced:
        after.frame.median < before.frame.median &&
        after.frame.p95 < before.frame.p95,
      frameWithinRegressionBound:
        after.frame.median <= before.frame.median * 1.5 + 2 &&
        after.frame.p95 <= before.frame.p95 * 1.5 + 2,
    },
  ];
});
if (reports.length !== 48 || pairs.length !== 30)
  throw new Error('Incomplete measurement matrix.');
for (const report of reports.filter(
  (report: any) => report.options.motion === 'vertical'
)) {
  for (const name of ['searches', 'radialRayBuilds'])
    if (report.surface[name].max !== 0)
      throw new Error('Unexpected vertical surface search.');
  for (const name of ['gradientNodes', 'terrainStatusQueries'])
    if (report.heightWork[name].max !== 0)
      throw new Error('Unexpected vertical terrain sampling.');
  if (report.heightWork.heightEvaluations.max !== report.options.updatedCount)
    throw new Error('Unexpected height evaluation count.');
}
const output = 'artifacts/step19-surface-updates-summary.json';
await writeFile(
  output,
  JSON.stringify(
    {
      sources: sources.map(({ file, sha256 }) => ({ file, sha256 })),
      environment: current.environment,
      cpu: current.cpu,
      policy: current.policy,
      comparison:
        'Preserved baselines from the same machine, recorded before this change; sequential before/after measurements, not interleaved builds. Vertical records include stages2 and3; horizontal pairs isolate stage3 relative to stage2. No baseline exists for other vertical conditions.',
      reports,
      pairs,
    },
    null,
    2
  )
);
console.log(
  JSON.stringify({
    output,
    reports: reports.length,
    pairs: pairs.length,
    allPixelHashesMatch: true,
    reducedHeights: pairs.filter((pair: any) => pair.heightsReduced).length,
    reducedFrames: pairs.filter((pair: any) => pair.frameReduced).length,
    frameRegressions: pairs.filter(
      (pair: any) => !pair.frameWithinRegressionBound
    ).length,
  })
);
