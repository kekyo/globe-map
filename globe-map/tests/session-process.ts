// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ChildProcess, SpawnOptions } from 'node:child_process';

/** Starts a command with a private D-Bus session on Linux.
 * @param command Executable, without shell expansion.
 * @param args Arguments passed unchanged to the executable.
 * @param options Standard process options; no shell is invoked.
 * @returns The child used to observe command completion.
 * @remarks The private bus prevents Chromium from moving into a desktop systemd
 * scope while Mutter reads its cgroup. dbus-run-session owns the bus daemon,
 * stops it after the command, and preserves the command's exit status.
 * Desktop services are not activated on this private test bus.
 * Other platforms launch the command directly.
 */
export const startTestSession = (
  command: string,
  args: readonly string[],
  options: Omit<SpawnOptions, 'shell'>
): ChildProcess =>
  process.platform === 'linux'
    ? spawn(
        'dbus-run-session',
        [
          '--config-file',
          fileURLToPath(new URL('./session-bus.conf', import.meta.url)),
          '--',
          command,
          ...args,
        ],
        options
      )
    : spawn(command, [...args], options);
