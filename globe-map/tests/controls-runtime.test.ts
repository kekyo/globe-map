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
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { ControlsRuntimeSample } from './controls-runtime-harness.ts';

it('keeps pointer anchors, observation and recovery consistent in Chromium', async () => {
  await mkdir('artifacts', { recursive: true });
  const root = process.env.STEP19_CONTROLS_OUTPUT
    ? resolve(process.env.STEP19_CONTROLS_OUTPUT)
    : await mkdtemp(resolve('artifacts/step19-controls-runtime-'));
  await mkdir(root, { recursive: true });
  const output = join(root, 'browser');
  // Every execution has a new output directory; failed captures are also evidence.
  await mkdir(output);
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [
      {
        name: 'controls-runtime-favicon',
        configureServer: (server) => {
          server.middlewares.use('/favicon.ico', (_request, response) => {
            response.statusCode = 204;
            response.end();
          });
        },
      },
    ],
    ...fixtureDependencies('tests/controls-runtime.html'),
    server: { host: '127.0.0.1', port: 0, watch: null },
  });
  await vite.listen();
  const url = vite.resolvedUrls!.local[0] + 'tests/controls-runtime.html';
  let recording = false;
  let server: Awaited<ReturnType<typeof createConnection>> | undefined,
    client: Client | undefined;
  const result: Record<string, unknown> = {
    mode: 'browser',
    startedAt: new Date().toISOString(),
  };
  const save = () =>
    writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2));
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = await client!.callTool(
      { name, arguments: args },
      undefined,
      { timeout: 120000 }
    );
    expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
    return (
      (answer.content as { text?: string }[]).find((item) => item.text)?.text ??
      ''
    );
  };
  const evaluate = async <T = unknown>(code: string): Promise<T> => {
    const text = (await call('browser_evaluate', { function: code }))
      .split('### Result\n')[1]
      .split('\n###')[0];
    return text === 'undefined' ? (undefined as T) : JSON.parse(text);
  };
  try {
    server = await createConnection({
      capabilities: ['core', 'vision', 'devtools'],
      browser: {
        browserName: 'chromium',
        isolated: true,
        launchOptions: {
          headless: true,
          executablePath: process.env.CHROMIUM_PATH,
          args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        },
        contextOptions: { viewport: { width: 800, height: 600 } },
      },
      outputDir: output,
    });
    client = new Client({ name: 'controls-runtime', version: '1.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);

    await call('browser_navigate', { url });
    await evaluate(
      `async()=>{while(!window.controlsRuntime) await new Promise(requestAnimationFrame);return true;}`
    );
    result.metadata = await evaluate('()=>controlsRuntime.metadata()');
    const sendInput = async (
      type: string,
      x: number,
      y: number,
      tool: string,
      args: Record<string, unknown>,
      sampleIndex: number | null = null
    ) => {
      await evaluate(
        `()=>controlsRuntime.expectInput('${type}',${x},${y},${sampleIndex})`
      );
      await call(tool, args);
      return await evaluate<ControlsRuntimeSample | null>(
        '()=>controlsRuntime.inputDelivered()'
      );
    };
    const all: ControlsRuntimeSample[][] = [];
    for (const enabled of [false, true]) {
      const samples: ControlsRuntimeSample[] = [];
      const pass = { enabled, samples, input: null as unknown };
      result[enabled ? 'on' : 'off'] = pass;
      await evaluate(`()=>controlsRuntime.start(${enabled})`);
      if (enabled) {
        await call('browser_start_video', {
          filename: join(output, 'controls.webm'),
          size: { width: 800, height: 600 },
          fps: 25,
        });
        recording = true;
      }
      const sample = async (
        input: ControlsRuntimeSample | null | undefined = undefined
      ) => {
        const value =
          input === undefined
            ? await evaluate<ControlsRuntimeSample>(
                `()=>controlsRuntime.sample(${samples.length})`
              )
            : input;
        if (value === null)
          throw new Error('The pointer input did not capture a frame.');
        samples.push(value);
        await save();
        expect(value.glError).toBe(0);
        expect(value.errors).toEqual([]);
        expect(value.cyan).not.toBeNull();
        expect(value.projected).not.toBeNull();
        expect(
          Math.hypot(
            value.cyan!.x + 0.5 - value.projected!.x,
            value.cyan!.y + 0.5 - value.projected!.y
          )
        ).toBeLessThan(1);
        return value;
      };
      await sample();
      await call('browser_mouse_move_xy', { x: 360, y: 240 });
      await sendInput('pointerdown', 360, 240, 'browser_mouse_down', {});
      for (const x of [380, 400, 420, 440]) {
        const value = await sample(
          await sendInput(
            'pointermove',
            x,
            240,
            'browser_mouse_move_xy',
            { x, y: 240 },
            samples.length
          )
        );
        expect(
          Math.hypot(value.projected!.x - x, value.projected!.y - 240)
        ).toBeLessThan(0.00001);
      }
      await sendInput('pointerup', 440, 240, 'browser_mouse_up', {});
      await evaluate('()=>controlsRuntime.reset()');
      await sample();
      await call('browser_mouse_move_xy', { x: 360, y: 240 });
      await sendInput('pointerdown', 360, 240, 'browser_mouse_down', {});
      await evaluate(
        `()=>controlsRuntime.modifier('pitch','pointerdown',360,240)`
      );
      for (const y of [220, 200]) {
        await evaluate(
          `()=>{controlsRuntime.before();controlsRuntime.modifier('pitch','pointermove',410,${y});}`
        );
        const value = await sample();
        expect(value.view.pitch).toBe((240 - y) * 0.25);
        expect(
          Math.hypot(value.projected!.x - 360, value.projected!.y - y)
        ).toBeLessThan(0.00001);
      }
      await sendInput('pointerup', 360, 240, 'browser_mouse_up', {});
      await evaluate('()=>controlsRuntime.reset()');
      await sample();
      await call('browser_mouse_move_xy', { x: 360, y: 240 });
      await sendInput('pointerdown', 360, 240, 'browser_mouse_down', {});
      await evaluate(
        `()=>controlsRuntime.modifier('rotation','pointerdown',360,240)`
      );
      for (const [x, y] of [
        [370, 180],
        [340, 140],
      ]) {
        await evaluate(
          `()=>{controlsRuntime.before();controlsRuntime.modifier('rotation','pointermove',${x},${y});}`
        );
        const value = await sample(),
          scale = Math.hypot(60, 40) / Math.hypot(x - 300, y - 200);
        expect(
          Math.hypot(
            value.projected!.x - (300 + (x - 300) * scale),
            value.projected!.y - (200 + (y - 200) * scale)
          )
        ).toBeLessThan(0.00001);
      }
      await sendInput('pointerup', 360, 240, 'browser_mouse_up', {});
      await evaluate('()=>controlsRuntime.reset()');
      await sample();
      await call('browser_mouse_move_xy', { x: 360, y: 240 });
      const wheel = await sample(
        await sendInput(
          'wheel',
          360,
          240,
          'browser_mouse_wheel',
          { deltaX: 0, deltaY: -120 },
          samples.length
        )
      );
      expect(wheel.view.z).toBeCloseTo(3_000_000 * Math.exp(-0.18), 6);
      expect(
        Math.hypot(wheel.projected!.x - 360, wheel.projected!.y - 240)
      ).toBeLessThan(0.00001);
      const still = await sample();
      expect(still.hash).toBe(wheel.hash);
      expect(still.view).toEqual(wheel.view);
      expect(still.geometry.createdMeshes).toBe(wheel.geometry.createdMeshes);
      if (enabled)
        for (const name of [
          'bufferBytes',
          'textureBytes',
          'createdGPUResources',
          'computedQuads',
        ] as const)
          expect(still.frame![name], `static ${name}`).toBe(0);
      await evaluate('()=>controlsRuntime.restore()');
      const recovered = await sample();
      expect(recovered.hash).toBe(still.hash);
      expect(recovered.view).toEqual(still.view);
      await call('browser_take_screenshot', {
        filename: join(output, enabled ? 'on.png' : 'off.png'),
      });
      pass.input = await evaluate('()=>controlsRuntime.finish()');
      for (const value of samples) {
        expect(value.resources.controls.owners).toBe(1);
        expect(value.resources.controls.exclusiveBytes).toBe(
          samples[0].resources.controls.exclusiveBytes
        );
      }
      all.push(samples);
      await save();
      if (enabled) {
        const stopped = await call('browser_stop_video', {});
        recording = false;
        result.videoFiles = [
          ...stopped.matchAll(/\[Video\]\(([^)\r\n]+\.webm)\)/g),
        ].map((match) => match[1]);
        await save();
      }
    }
    expect(
      all[0].map(({ view, projected, hash, cyan }) => ({
        view,
        projected,
        hash,
        cyan,
      }))
    ).toEqual(
      all[1].map(({ view, projected, hash, cyan }) => ({
        view,
        projected,
        hash,
        cyan,
      }))
    );
    const off = (
      result.off as {
        input: {
          start: Record<string, number>;
          end: Record<string, number>;
          frames: unknown[];
        };
      }
    ).input;
    const on = (
      result.on as {
        input: {
          start: Record<string, number>;
          end: Record<string, number>;
          frames: {
            controls: Record<string, number>;
            operations: Record<string, unknown>;
          }[];
          inputs: {
            type: string;
            trusted: boolean;
            control: boolean;
            shift: boolean;
          }[];
        };
      }
    ).input;
    expect(off.end).toEqual(off.start);
    expect(off.frames).toEqual([]);
    expect(on.end.gestures - on.start.gestures).toBe(9);
    expect(on.end.allocations - on.start.allocations).toBe(0);
    expect(on.end.positions - on.start.positions).toBeGreaterThan(9);
    expect(
      on.inputs.some((value) => value.type === 'wheel' && value.trusted)
    ).toBe(true);
    expect(
      on.inputs.some(
        (value) =>
          value.type === 'pointermove' && !value.trusted && value.control
      )
    ).toBe(true);
    expect(
      on.inputs.some(
        (value) => value.type === 'pointermove' && !value.trusted && value.shift
      )
    ).toBe(true);
    expect(on.frames.length).toBeGreaterThan(0);
    for (const frame of on.frames) {
      expect(Object.values(frame.controls).every((value) => value === 0)).toBe(
        true
      );
      expect(frame.operations.gm_camera_local).toBeUndefined();
    }
    result.released = await evaluate('()=>controlsRuntime.dispose()');
    await save();
    const released = result.released as {
      resources: Record<string, unknown>;
      gpu: Record<string, number>;
    };
    for (const name of [
      'controls',
      'draw',
      'geometry',
      'meshes',
      'requests',
      'images',
      'packets',
      'composition',
    ])
      expect(
        Object.values(released.resources[name] as Record<string, number>),
        name
      ).toEqual(
        Object.values(released.resources[name] as Record<string, number>).map(
          () => 0
        )
      );
    expect(Object.values(released.gpu).every((count) => count === 0)).toBe(
      true
    );

    // Decode video pixels independently of raw-canvas hashes. The marker lies
    // below the canvas, so a window recording with browser chrome is not mistaken
    // for the content recording. Neither filenames nor stream order select it.
    const videos: {
      file: string;
      frames: { index: number; phase: number; x: number; y: number }[];
    }[] = [];
    for (const file of result.videoFiles as string[]) {
      const { stdout } = await promisify(execFile)(
        'ffmpeg',
        [
          '-v',
          'error',
          '-i',
          file,
          '-vf',
          'scale=400:300',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 }
      );
      const frames: {
        index: number;
        phase: number;
        x: number;
        y: number;
      }[] = [];
      for (
        let at = 0, index = 0;
        at < stdout.length;
        at += 400 * 300 * 3, ++index
      ) {
        const white = (x: number, y: number) => {
          const p = at + (y * 400 + x) * 3;
          return stdout[p] > 200 && stdout[p + 1] > 200 && stdout[p + 2] > 200;
        };
        if (!white(1, 201) || white(5, 201)) continue;
        let phase = 0;
        for (let bit = 0; bit < 5; ++bit)
          if (white(1 + bit * 4, 210)) phase |= 1 << bit;
        if (phase >= all[1].length) continue;
        let x = 0,
          y = 0,
          count = 0;
        for (let py = 40; py < 160; ++py)
          for (let px = 100; px < 250; ++px) {
            const p = at + (py * 400 + px) * 3;
            if (stdout[p] < 60 && stdout[p + 1] > 180 && stdout[p + 2] > 180) {
              x += px;
              y += py;
              ++count;
            }
          }
        if (count)
          frames.push({
            index,
            phase,
            x: (x / count + 0.5) * 2,
            y: (y / count + 0.5) * 2,
          });
      }
      if (new Set(frames.map((frame) => frame.phase)).size === all[1].length)
        videos.push({ file, frames });
    }
    result.videoCandidates = videos;
    await save();
    expect(videos).toHaveLength(1);
    const video = videos[0];
    for (const frame of video.frames) {
      const expected = all[1][frame.phase].projected!;
      expect(
        Math.hypot(frame.x - expected.x, frame.y - expected.y),
        `video phase ${frame.phase} frame ${frame.index}`
      ).toBeLessThan(3);
    }
    const indexes = all[1].map(
      (value) =>
        video.frames.find((frame) => frame.phase === value.index)!.index
    );
    await promisify(execFile)('ffmpeg', [
      '-v',
      'error',
      '-i',
      video.file,
      '-vf',
      `select='${indexes.map((index) => `eq(n,${index})`).join('+')}',scale=400:300,tile=4x4`,
      '-frames:v',
      '1',
      join(output, 'contact.png'),
    ]);
    result.completedAt = new Date().toISOString();
    result.status = 'passed';
    await save();
  } catch (error) {
    result.status = 'failed';
    result.error = String(error);
    await save();
    if (client) {
      try {
        result.lastInput = await evaluate(
          '()=>window.controlsRuntime?.finish()'
        );
      } catch (diagnosticError) {
        result.inputError = String(diagnosticError);
      }
      await save();
    }
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    // Attempt every release even when an earlier cleanup fails.
    for (const release of [
      async () => {
        if (recording)
          await client?.callTool({
            name: 'browser_stop_video',
            arguments: {},
          });
      },
      async () => {
        if (client) {
          await client.callTool({
            name: 'browser_evaluate',
            arguments: {
              function: '()=>{window.controlsRuntime?.dispose();return true;}',
            },
          });
        }
      },
      async () => {
        if (client)
          await client.callTool({ name: 'browser_close', arguments: {} });
      },
      async () => {
        if (client) {
          await client.close();
        }
      },
      async () => {
        await server?.close();
      },
      async () => {
        await vite.close();
      },
    ]) {
      try {
        await release();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    result.cleanupErrors = cleanupErrors.map(String);
    if (cleanupErrors.length) result.status = 'failed';
    try {
      await save();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length)
      throw new AggregateError(cleanupErrors, 'Fixture cleanup failed.');
  }
}, 180_000);
