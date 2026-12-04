// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildCandidateVariables, runScriptOnceToText } from 'funcity';
import { expect, test } from 'vitest';

test.each([
  ['c', 'native/layout.h'],
  ['typescript', 'src/layout.ts'],
])(
  'renders the complete %s layout from the funcity template',
  async (target, path) => {
    const sourceId = 'scripts/layout.fc';
    const template = fs.readFileSync(sourceId, 'utf8');
    const banner = fs.readFileSync('.prettierbanner', 'utf8').trimEnd();
    const output = await runScriptOnceToText(template, {
      sourceId,
      variables: buildCandidateVariables({ target, banner }),
    });
    expect(output).toBe(fs.readFileSync(path, 'utf8'));
  }
);

test('generates the native layout header with the configured project banner', () => {
  const directory = fs.mkdtempSync(join(tmpdir(), 'globe-map-assets-'));
  try {
    fs.cpSync('scripts', join(directory, 'scripts'), { recursive: true });
    fs.mkdirSync(join(directory, 'native'));
    fs.mkdirSync(join(directory, 'src'));
    const banner = '// Test project\n// Test license\n';
    fs.writeFileSync(join(directory, '.prettierbanner'), banner);

    execFileSync(process.execPath, [resolve('scripts/build-assets.mjs')], {
      cwd: directory,
    });

    const header = fs.readFileSync(join(directory, 'native/layout.h'), 'utf8');
    expect(header.slice(0, banner.length)).toBe(banner);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('regenerating the Wasm entry points preserves the tagged build version', () => {
  const cwd = fs.mkdtempSync(join(tmpdir(), 'globe-map-release-'));
  try {
    for (const path of [
      '.prettierbanner',
      'package.json',
      'scripts',
      'native/layout.h',
      'src/layout.ts',
      'wasm/assets.cjs',
      'wasm/assets.mjs',
    ])
      fs.cpSync(path, join(cwd, path), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8' });
    git('init', '--quiet', '--initial-branch=release');
    git('add', '.');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--no-gpg-sign',
      '-m',
      'Release'
    );
    git('tag', '1.2.3');

    execFileSync(process.execPath, [resolve('scripts/build-assets.mjs')], {
      cwd,
    });
    const version = execFileSync('screw-up', ['format', '-e', '{version}'], {
      cwd,
      encoding: 'utf8',
    });
    expect(version.trim()).toBe('1.2.3');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
