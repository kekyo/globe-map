// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { verifyPackedGlobe } from './packed-globe-browser.ts';
import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it('builds and installs globe-map from its own sources in an isolated consumer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'standalone-globe-'));
  const source = join(directory, 'source');
  const consumer = join(directory, 'consumer');
  try {
    const checkout = resolve('..');
    const { stdout } = await run('git', [
      '-C',
      checkout,
      'ls-files',
      '-z',
      '--',
      'package.json',
      'package-lock.json',
      '.prettierrc',
      'globe-map',
      'examples',
      'README_pack.md',
      'LICENSE',
      'images/globe-map-128.png',
      ':!globe-map/tests',
      ':!globe-map/benchmarks',
      ':!globe-map/wasm/*.wasm',
      ':!globe-map/wasm/assets.mjs',
      ':!globe-map/wasm/assets.cjs',
    ]);
    for (const file of stdout.split('\0').filter(Boolean)) {
      const destination = join(source, file);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(checkout, file), destination);
    }
    await run('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], {
      cwd: source,
    });
    await run('npm', ['run', 'build'], {
      cwd: source,
      env: { ...process.env, NODE_ENV: 'production' },
    });
    await run('npm', ['run', 'pack'], {
      cwd: source,
    });
    const archives = join(source, 'artifacts');
    const archive = (await readdir(archives)).find((name) =>
      name.endsWith('.tgz')
    )!;
    expect(archive).toBeDefined();
    await mkdir(consumer);
    await writeFile(
      join(consumer, 'package.json'),
      '{"name":"test-consumer","private":true,"type":"module"}'
    );
    await run(
      'npm',
      [
        'install',
        '--offline',
        '--no-audit',
        '--no-fund',
        join(archives, archive),
      ],
      { cwd: consumer }
    );
    // npm ls also lists declared but uninstalled optional peers.
    const lock = JSON.parse(
      await readFile(join(consumer, 'package-lock.json'), 'utf8')
    );
    expect(Object.keys(lock.packages).sort()).toEqual([
      '',
      'node_modules/globe-map',
    ]);
    const { stdout: exports } = await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import {createGlobeData} from 'globe-map';
      import {attachPointerControls} from 'globe-map/controls';
      import {createBenchmark} from 'globe-map/benchmark';
      console.log([createGlobeData,attachPointerControls,createBenchmark].map(f=>typeof f).join(','));
    `,
      ],
      { cwd: consumer }
    );
    expect(exports.trim()).toBe('function,function,function');
    await verifyPackedGlobe(consumer);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 300_000);
