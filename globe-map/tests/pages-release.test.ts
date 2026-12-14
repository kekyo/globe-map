// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

it('publishes only tags whose commits are reachable from origin/main', () => {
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

  const output = join(cwd, 'output');
  const publish = (commit: string, ref: string) => {
    git('switch', '-q', '--detach', commit);
    writeFileSync(output, '');
    execFileSync('bash', [resolve('../.github/scripts/pages-release.sh')], {
      cwd,
      env: { ...process.env, GITHUB_REF: ref, GITHUB_OUTPUT: output },
    });
    return readFileSync(output, 'utf8').trim() === 'publish=true';
  };

  const tag = 'refs/tags/1.2.3';
  expect(publish('main', tag)).toBe(false);
  git('update-ref', 'refs/remotes/origin/main', 'main');
  expect(publish('main', 'refs/heads/main')).toBe(false);
  expect(publish('main', tag)).toBe(true);
  expect(publish('main~1', tag)).toBe(true);
  expect(publish('topic', tag)).toBe(true);
  expect(publish('main', 'refs/tags/v1.2.3')).toBe(true);
  git('commit', '--allow-empty', '-m', 'Unmerged change');
  expect(publish('HEAD', tag)).toBe(false);
});
