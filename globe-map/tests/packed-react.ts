// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFile } from 'node:child_process';
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { build, preview } from 'vite';
import { expect } from 'vitest';

const run = promisify(execFile);

/** Serve a packed consumer's server-rendered page for the duration of its browser check.
 * @param verify Inspect the hydrated page at the production server URL.
 * @returns When the page check and resource cleanup have completed. */
export const withPackedReact = async (
  verify: (url: string) => Promise<void>
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'globe-react-package-'));
  try {
    await run('npm', ['run', 'pack', '--', '--pack-destination', directory]);
    const archive = (await readdir(directory)).find((file) =>
      file.endsWith('.tgz')
    )!;
    await writeFile(
      join(directory, 'package.json'),
      '{"name":"react-globe-consumer","private":true,"type":"module"}'
    );
    const install = ['install', '--offline', '--no-audit', '--no-fund'];
    await run('npm', [...install, './' + archive], { cwd: directory });
    await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createGlobeData } from 'globe-map';
      if (typeof createGlobeData !== 'function') throw Error('Missing core API');
      try { import.meta.resolve('react'); throw Error('React was installed implicitly'); }
      catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
    `,
      ],
      { cwd: directory }
    );
    const packages: string[] = [];
    for (const name of [
      'react',
      'react-dom',
      '@types/react',
      '@types/react-dom',
    ]) {
      const manifest = JSON.parse(
        await readFile(
          createRequire(import.meta.url).resolve(name + '/package.json'),
          'utf8'
        )
      );
      packages.push(name + '@' + manifest.version);
    }
    await run('npm', [...install, ...packages], { cwd: directory });
    await cp('tests/packed-react', directory, { recursive: true });
    await writeFile(
      join(directory, 'common.cts'),
      `
      import React = require('react');
      import { renderToString } from 'react-dom/server';
      import globe = require('globe-map/react');
      const State = () => React.createElement('output', null, globe.useGlobeSession().status);
      console.log(renderToString(React.createElement(globe.GlobeDataProvider, null, React.createElement(globe.GlobeView, {
        initialOptions:{view:{lng:0,lat:0,z:1000000,bearing:0}},
      }, React.createElement(State)))));
    `
    );
    await run(
      process.execPath,
      [
        createRequire(import.meta.url).resolve('typescript/bin/tsc'),
        '--ignoreConfig',
        '--strict',
        '--module',
        'NodeNext',
        '--target',
        'ES2022',
        '--jsx',
        'react-jsx',
        '--outDir',
        'compiled',
        'app.tsx',
        'common.cts',
      ],
      { cwd: directory }
    );
    const cjs = await run(process.execPath, ['compiled/common.cjs'], {
      cwd: directory,
    });
    expect(cjs.stdout).toContain('<output>loading</output>');
    const esm = await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { createElement } from 'react';
      import { renderToString } from 'react-dom/server';
      import { App } from './compiled/app.js';
      console.log(renderToString(createElement(App)));
    `,
      ],
      { cwd: directory }
    );
    expect(esm.stdout).toContain('aria-label="Live globe"');
    await writeFile(
      join(directory, 'index.html'),
      '<!doctype html><main>' +
        esm.stdout.trim() +
        '</main><script type="module" src="./client.tsx"></script>'
    );
    await writeFile(
      join(directory, 'tsconfig.json'),
      '{"compilerOptions":{"jsx":"react-jsx"}}'
    );
    const config = {
      root: directory,
      configFile: false as const,
      logLevel: 'error' as const,
    };
    await build(config);
    const server = await preview({
      ...config,
      preview: { host: '127.0.0.1', port: 0 },
    });
    try {
      await verify(server.resolvedUrls!.local[0]);
    } finally {
      await server.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
