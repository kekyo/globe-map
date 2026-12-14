// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

it('publishes version tags on the first-parent history of main, including ordinary commits', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'globe-map-pages-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.org');
  git('config', 'commit.gpgSign', 'false');
  git('commit', '--allow-empty', '-m', 'Initial');
  git('switch', '-q', '-c', 'topic');
  git('commit', '--allow-empty', '-m', 'Feature');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-m', 'Merge topic', 'topic');
  git('commit', '--allow-empty', '-m', 'Update README');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const output = join(cwd, 'output');
  const publish = (ref: string, tag: string) => {
    git('switch', '-q', '--detach', ref);
    writeFileSync(output, '');
    execFileSync('bash', [resolve('../.github/scripts/pages-release.sh')], {
      cwd,
      env: { ...process.env, GITHUB_REF_NAME: tag, GITHUB_OUTPUT: output },
    });
    return readFileSync(output, 'utf8').trim();
  };

  expect(publish('main~1', '1.2.3')).toBe('publish=true');
  expect(publish('topic', '1.2.3')).toBe('');
  expect(publish('main', '1.2.3-rc.1')).toBe('');
  expect(publish('main', '1.2.3')).toBe('publish=true');
});
