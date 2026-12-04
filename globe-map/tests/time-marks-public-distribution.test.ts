// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

it('loads packed marks APIs and declarations through ESM/CJS with both shared Wasm backends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'globe-map-marks-package-'));
  const run = promisify(execFile);
  try {
    await run('npm', ['run', 'pack', '--', '--pack-destination', directory]);
    const archive = (await readdir(directory)).find((name) =>
      name.endsWith('.tgz')
    )!;
    expect(archive).toBeDefined();
    await run('tar', ['-xzf', join(directory, archive), '-C', directory]);
    await mkdir(join(directory, 'node_modules'));
    await rename(
      join(directory, 'package'),
      join(directory, 'node_modules/globe-map')
    );
    const consumer = `
      import {
        createHeightGridScope, createTimelineMarksCalculation,
        type HeightGridFactory, type TimelineMarksCalculation, type TimelineMarksPlan,
        type TimelineMarkInterval, type TimelineMarkCandidate, type TimelineMark,
        type TimelineMarksCalculationResources,
      } from 'globe-map';
      import { createObservedTimelineMarksCalculation } from 'globe-map/benchmark';
      declare const factory: HeightGridFactory;
      const scope: HeightGridFactory = createHeightGridScope(factory);
      const calculation: TimelineMarksCalculation = createTimelineMarksCalculation(scope);
      const candidate: TimelineMarkCandidate = { value: 0.5, label: 'label' };
      const plan: TimelineMarksPlan = calculation.plan(-0.5, 100.5, 320);
      const interval: TimelineMarkInterval | null = plan.interval;
      const prepared: TimelineMarksPlan = calculation.prepare(-0.5, 100.5, 320, [candidate], 'now');
      const rows: readonly TimelineMark[] = calculation.layout(0.5);
      const backend: 'scalar' | 'simd' = calculation.variant;
      const observed = createObservedTimelineMarksCalculation(scope);
      const resources: TimelineMarksCalculationResources = observed.resources();
      observed.setRecording(true);
      observed.measureInput(() => observed.calculation.prepare(0, 1, 100, [], 'now'));
      // @ts-expect-error Preparation requires the current-time label explicitly.
      calculation.prepare(0, 1, 100, []);
      // @ts-expect-error Axis values are numbers, without string coercion.
      calculation.plan('0', 100, 320);
      // @ts-expect-error Current time is a number.
      calculation.layout('0');
      // @ts-expect-error Candidate values are immutable.
      candidate.value = 1;
      // @ts-expect-error Plans are immutable.
      plan.shiftStep = 1;
      // @ts-expect-error Intervals are immutable too.
      if (interval) interval.count = 1;
      // @ts-expect-error Returned rows are immutable.
      rows[0].label = 'changed';
      // @ts-expect-error The returned collection is readonly.
      rows.push({ value: 0, label: '', labelWidth: 0, align: 'center' });
      // @ts-expect-error Units form a closed union.
      const invalidInterval: TimelineMarkInterval = { unit: 'week', count: 1, approximateMs: 1 };
      // @ts-expect-error Resource readings are immutable.
      resources.currentBytes = 0;
      calculation.release();
      scope.release();
    `;
    const consumers = ['mts', 'cts'].map((extension) =>
      join(directory, `consumer.${extension}`)
    );
    for (const path of consumers) await writeFile(path, consumer);
    const typecheck = await run(process.execPath, [
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      ...consumers,
    ]);
    expect(typecheck.stdout).toBe('');
    expect(typecheck.stderr).toBe('');
    const results: unknown[] = [];
    for (const format of ['mjs', 'cjs']) {
      const { stdout, stderr } = await run(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { createRequire } from 'node:module';
        const require = createRequire(import.meta.url);
        const library = ${format === 'mjs' ? "await import('globe-map')" : "require('globe-map')"};
        const benchmark = ${format === 'mjs' ? "await import('globe-map/benchmark')" : "require('globe-map/benchmark')"};
        const original = WebAssembly.instantiate;
        let instances = 0;
        WebAssembly.instantiate = async (...args) => { instances++; return await original(...args); };
        const results = [];
        for (const wasm of ['scalar', 'simd']) {
          const root = await library.createHeightGridFactory({ wasm });
          const before = instances;
          const scope = library.createHeightGridScope(root);
          const ordinary = library.createTimelineMarksCalculation(root);
          const observed = benchmark.createObservedTimelineMarksCalculation(scope);
          const calc = observed.calculation;
          observed.setRecording(true);
          const candidates = [{ value: 0.25, label: 'aaaaaaaaaa' }, { value: 100.75, label: '😀' }];
          const planned = ordinary.plan(0.25, 100.75, 1000);
          const prepared = observed.measureInput(() => calc.prepare(0.25, 100.75, 1000, candidates, '(現在)'));
          const layout = observed.measureInput(() => calc.layout(50.5));
          const saved = layout.value;
          const frozen = Object.isFrozen(planned) && Object.isFrozen(planned.interval) && Object.isFrozen(saved) && saved.every(Object.isFrozen);
          ordinary.prepare(0.25, 100.75, 1000, candidates, '(現在)');
          const same = JSON.stringify(ordinary.layout(50.5)) === JSON.stringify(saved);
          candidates[0].value = 99;
          candidates[0].label = 'mutated';
          const snapshot = JSON.stringify(calc.layout(50.5)) === JSON.stringify(saved);
          root.release();
          let rootClosed = false, newOwnerClosed = false;
          try { ordinary.layout(0); } catch (error) { rootClosed = /disposed/.test(error.message); }
          try { library.createTimelineMarksCalculation(scope); } catch (error) { newOwnerClosed = /closed/.test(error.message); }
          const sibling = JSON.stringify(calc.layout(50.5)) === JSON.stringify(saved);
          calc.prepare(0, 1, Number.MAX_VALUE, [{ value: 0.5, label: 'ordinary' }], 'now');
          const duplicate = calc.layout(0.5);
          calc.prepare(-0, 1, 1000, [{ value: -0, label: '' }], '');
          const signedZero = Object.is(calc.layout(NaN)[0].value, -0);
          const beforeDispose = observed.resources();
          scope.release();
          const afterDispose = observed.resources();
          results.push({ wasm, variant: calc.variant, planned, prepared, layout, frozen, same, snapshot, rootClosed, newOwnerClosed, sibling, duplicate, signedZero, beforeDispose, afterDispose, noNewInstance: instances === before, detached: saved[0].label === 'aaaaaaaaaa' });
        }
        console.log(JSON.stringify(results));
      `,
        ],
        { cwd: directory }
      );
      expect(stderr).toBe('');
      const values = JSON.parse(stdout);
      expect(values).toHaveLength(2);
      for (const result of values) {
        expect(result.variant).toBe(result.wasm);
        expect(result.planned).toEqual({
          interval: { unit: 'second', count: 1, approximateMs: 1000 },
          shiftStep: 1,
        });
        expect(result.prepared.value).toEqual(result.planned);
        expect(result.prepared.measurement.work).toEqual({
          'timelineMarks.candidateInputBytes': 48,
          'timelineMarks.textInputBytes': 32,
          'timelineMarks.outputBytes': 40,
        });
        expect(result.layout.value).toEqual([
          {
            value: 0.25,
            label: 'aaaaaaaaaa',
            labelWidth: 62.000000000000014,
            align: 'start',
          },
          { value: 50.5, label: '(現在)', labelWidth: 32.4, align: 'center' },
          { value: 100.75, label: '😀', labelWidth: 10, align: 'end' },
        ]);
        expect(result.layout.measurement.work).toEqual({
          'timelineMarks.outputBytes': 96,
        });
        expect(result.layout.measurement.operations.malloc).toBeUndefined();
        expect(result.layout.measurement.operations.free).toBeUndefined();
        for (const key of [
          'frozen',
          'same',
          'snapshot',
          'rootClosed',
          'newOwnerClosed',
          'sibling',
          'signedZero',
          'noNewInstance',
          'detached',
        ])
          expect(result[key], key).toBe(true);
        expect(
          result.duplicate.map((row: { label: string }) => row.label)
        ).toEqual(['ordinary', 'now']);
        expect(result.beforeDispose.currentBytes).toBeGreaterThan(40);
        expect(result.afterDispose.currentBytes).toBe(0);
        expect(result.afterDispose.peakBytes).toBeGreaterThanOrEqual(
          result.beforeDispose.currentBytes
        );
        results.push({ format, ...result });
      }
    }
    const bytes = await readFile(join(directory, archive));
    console.info(
      JSON.stringify({
        scenario: 'distribution',
        conditions: results.length,
        formats: ['ESM', 'CJS'],
        backends: ['scalar', 'simd'],
        nodeNextTypes: ['mts', 'cts'],
        archiveSha256: createHash('sha256').update(bytes).digest('hex'),
      })
    );
    if (process.env.GM_TIME_MARKS_KEEP === '1') {
      await writeFile(
        join(directory, 'marks-results.json'),
        JSON.stringify(results, null, 2) + '\n'
      );
      console.info(JSON.stringify({ directory }));
    }
  } finally {
    if (process.env.GM_TIME_MARKS_KEEP !== '1')
      await rm(directory, { recursive: true, force: true });
  }
});
