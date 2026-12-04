// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { startTestSession } from './tests/session-process.ts';

// Keep the public Vitest CLI and its arguments unchanged. The extra process
// isolates Linux tests from desktop D-Bus services, while retaining the display.
const cli = fileURLToPath(
  new URL('./vitest.mjs', import.meta.resolve('vitest/package.json'))
);
const child = startTestSession(
  process.execPath,
  [cli, 'run', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    detached: process.platform === 'linux',
  }
);
const forward = (signal: NodeJS.Signals): void => {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  try {
    if (process.platform === 'linux') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
};
const interrupt = () => forward('SIGINT');
const terminate = () => forward('SIGTERM');
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
try {
  process.exitCode = await new Promise<number>((done, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) =>
      done(code ?? (signal ? 128 + constants.signals[signal] : 1))
    );
  });
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
}
