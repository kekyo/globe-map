// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { startTestSession } from './session-process.ts';

it.runIf(process.platform === 'linux')(
  'gives a test command its own D-Bus without the desktop systemd service and closes that bus afterwards',
  async () => {
    const body = [
      "const {execFileSync}=require('node:child_process');",
      "const call=(method,...args)=>execFileSync('gdbus',['call','--session','--dest','org.freedesktop.DBus','--object-path','/org/freedesktop/DBus','--method','org.freedesktop.DBus.'+method,...args],{encoding:'utf8'}).trim();",
      "const systemd=call('NameHasOwner','org.freedesktop.systemd1');",
      "const activatable=call('ListActivatableNames');",
      "const busPid=Number(/uint32 (\\d+)/.exec(call('GetConnectionUnixProcessID','org.freedesktop.DBus'))[1]);",
      'process.stdout.write(JSON.stringify({address:process.env.DBUS_SESSION_BUS_ADDRESS,systemd,activatable,busPid}));',
    ].join('\n');
    const child = startTestSession(process.execPath, ['-e', body], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '',
      errors = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    const code = await new Promise<number | null>((done, reject) => {
      child.once('error', reject);
      child.once('close', (code) => done(code));
    });
    expect(code, errors).toBe(0);
    const observed = JSON.parse(output);
    expect(observed.address).toBeTruthy();
    expect(observed.address).not.toBe(process.env.DBUS_SESSION_BUS_ADDRESS);
    expect(observed.systemd).toBe('(false,)');
    expect(observed.activatable).toBe("(['org.freedesktop.DBus'],)");
    expect(() => process.kill(observed.busPid, 0)).toThrow();
  }
);

it('preserves a failed command exit status', async () => {
  const child = startTestSession(process.execPath, ['-e', 'process.exit(23)'], {
    stdio: 'ignore',
  });
  const code = await new Promise<number | null>((done, reject) => {
    child.once('error', reject);
    child.once('close', (code) => done(code));
  });
  expect(code).toBe(23);
});
