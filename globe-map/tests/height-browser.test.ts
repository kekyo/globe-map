// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { fixtureDependencies } from './vite-fixture.ts';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import type { FrameMeasurement } from '../src/measurement.ts';

it('observes height-dependent icon positions and records a terrain-free rendering baseline through Playwright MCP', async () => {
  await mkdir('artifacts', { recursive: true });
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    ...fixtureDependencies('tests/height.html'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await vite.listen();
  const server = await createConnection({
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: {
        headless: true,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      },
      contextOptions: {
        viewport: { width: 820, height: 1050 },
        deviceScaleFactor: 1,
      },
    },
    outputDir: resolve('artifacts'),
  });
  const client = new Client({ name: 'height-driver', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (
      (result.content as { type: string; text: string }[]).find(
        (value) => value.type === 'text'
      )?.text ?? ''
    );
  };
  const evaluate = async (body: string) =>
    JSON.parse(
      (await call('browser_evaluate', { function: body }))
        .split('### Result\n')[1]
        .split('\n###')[0]
    );
  try {
    await call('browser_navigate', {
      url: `${vite.resolvedUrls!.local[0]}tests/height.html`,
    });
    await evaluate('async () => { await heightHarness.ready; return true; }');
    const observations = [];
    for (const variant of ['scalar', 'simd']) {
      const results = await evaluate(`async () => {
        const h = heightHarness; await h.mount('${variant}'); const cases = [];
        for (const pitch of [0, 12]) for (const offset of [false, true]) for (const sizeUnit of ['pixels', 'meters']) {
          const ground = await h.configure({ value: 0, reference: 'sphere', pitch, offset, sizeUnit });
          const elevated = await h.configure({ value: 5000, reference: 'sphere', pitch, offset, sizeUnit });
          cases.push({ pitch, offset, sizeUnit, ground, elevated });
        }
        const missing = await h.configure({ value: null, reference: 'sphere', pitch: 0, offset: true, sizeUnit: 'pixels' });
        const mismatch = await h.configure({ value: 5000, reference: 'wgs84-ellipsoid', pitch: 0, offset: true, sizeUnit: 'pixels' });
        return { cases, missing, mismatch };
      }`);
      for (const entry of results.cases) {
        const { ground, elevated, pitch, offset, sizeUnit } = entry;
        expect(ground.rendered.z).toBe(0);
        expect(elevated.rendered.z).toBe(5000);
        expect(ground.bounds).not.toBeNull();
        expect(elevated.bounds).not.toBeNull();
        if (sizeUnit === 'pixels') {
          expect(ground.bounds.width).toBe(24);
          expect(elevated.bounds.width).toBe(24);
        } else
          expect(elevated.bounds.width).toBeGreaterThan(
            ground.bounds.width * 1.8
          );
        if (offset)
          expect(
            Math.hypot(
              elevated.bounds.x - ground.bounds.x,
              elevated.bounds.y - ground.bounds.y
            )
          ).toBeGreaterThan(70);
        else if (pitch === 0)
          for (const bounds of [ground.bounds, elevated.bounds]) {
            expect(Math.abs(bounds.x - 399.5)).toBeLessThan(1);
            expect(Math.abs(bounds.y - 299.5)).toBeLessThan(1);
          }
      }
      expect(results.missing).toMatchObject({
        original: { value: null },
        evaluated: { status: 'missing' },
        rendered: null,
        bounds: null,
      });
      expect(results.mismatch).toMatchObject({
        original: { value: 5000, reference: 'wgs84-ellipsoid' },
        evaluated: { status: 'reference-mismatch' },
        rendered: null,
        bounds: null,
      });
      observations.push({ variant, ...results });
    }
    const baselines = [];
    for (const count of [10000, 100000]) {
      const baseline = await evaluate(`() => heightHarness.baseline(${count})`);
      expect(baseline.samples).toHaveLength(24);
      for (const frame of baseline.samples as FrameMeasurement[]) {
        expect(frame.pointCount).toBe(count);
        expect(frame.computedQuads).toBe(count);
        expect(frame.cornerBytes).toBe(count * 64);
        expect(frame.textureBytes).toBe(0);
        expect(frame.cpuMs).toBeGreaterThanOrEqual(0);
      }
      expect(baseline.stationary).toMatchObject({
        computedQuads: 0,
        cornerBytes: 0,
        paintBytes: 0,
        textureBytes: 0,
      });
      const times = baseline.samples
        .map((frame: FrameMeasurement) => frame.cpuMs)
        .sort((x: number, y: number) => x - y);
      baselines.push({
        ...baseline,
        medianCpuMs: times[Math.floor(times.length / 2)],
        p95CpuMs: times[Math.ceil(times.length * 0.95) - 1],
      });
    }
    const zeroControls = await evaluate(`async () => {
      await heightHarness.mount('scalar'); await heightHarness.configure({ value: 0, reference: 'sphere', pitch: 0, offset: true, sizeUnit: 'pixels' });
      return { height: document.querySelector('#height').value, pitch: document.querySelector('#pitch').value, unit: document.querySelector('#unit').value };
    }`);
    expect(zeroControls).toEqual({ height: '0', pitch: '0', unit: 'pixels' });
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-height-zero.png',
    });
    const elevatedControls = await evaluate(`async () => {
      await heightHarness.configure({ value: 5000, reference: 'sphere', pitch: 12, offset: true, sizeUnit: 'meters' });
      return { height: document.querySelector('#height').value, pitch: document.querySelector('#pitch').value, unit: document.querySelector('#unit').value };
    }`);
    expect(elevatedControls).toEqual({
      height: '5000',
      pitch: '12',
      unit: 'meters',
    });
    await call('browser_take_screenshot', {
      filename: 'artifacts/step18-height-elevated.png',
    });
    await writeFile(
      'artifacts/step18-height-baseline.json',
      JSON.stringify(
        {
          recordedAt: new Date().toISOString(),
          platform: platform(),
          release: release(),
          cpu: cpus()[0]?.model,
          canvas: [800, 600],
          backend: 'simd',
          renderer: 'Chromium SwiftShader',
          observations,
          baselines,
          comparison: {
            cpu: 'Compare median and p95 on the same hardware: baseline * 1.5 + 2 ms.',
            stationary: 'No projection, image upload or corner transfer.',
            cameraMotion:
              '64 corner bytes per active point; no image transfer.',
          },
        },
        null,
        2
      )
    );
  } finally {
    await client.callTool({ name: 'browser_close', arguments: {} });
    await client.close();
    await server.close();
    await vite.close();
  }
});
