// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { it, expect, onTestFinished, vi } from 'vitest';
import { build, preview } from 'vite';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import sharp from 'sharp';
import { decodeVideoFrames } from './interpolation-ui-video.ts';
import { stationTile } from './station-tile.ts';
import { station } from '../../examples/many-icons/movement.ts';

it('moves an arrow, follows its interpolated position, and retains its companion across OSM backgrounds', async () => {
  const dir = resolve('artifacts/many-icons-demo');
  await mkdir(dir, { recursive: true });
  const root = resolve('../examples/many-icons');
  const config = {
    root,
    build: { outDir: resolve(dir, 'site'), emptyOutDir: true },
  };
  // Match the demo build for both the JSX transform and the React runtime.
  vi.stubEnv('NODE_ENV', 'production');
  try {
    await build(config);
  } finally {
    vi.unstubAllEnvs();
  }
  const vite = await preview({
    ...config,
    base: '/globe-map/many-icons/',
    preview: { host: '127.0.0.1', port: 0 },
  });
  onTestFinished(() => vite.close());
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  onTestFinished(() => browser.close());
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 960, height: 540 },
    recordVideo: { dir, size: { width: 960, height: 540 } },
  });
  const tile = await sharp({
    create: { width: 256, height: 256, channels: 3, background: '#b2c2d0' },
  })
    .png()
    .toBuffer();
  const world = await readFile(
    new URL('./fixtures/mvt/shortbread-world.mvt', import.meta.url)
  );
  await context.route('https://tile.openstreetmap.org/**', (r) =>
    r.fulfill({ body: tile, contentType: 'image/png' })
  );
  const u = ((station.lng + 180) / 360) * 16384;
  const v =
    ((1 - Math.asinh(Math.tan((station.lat * Math.PI) / 180)) / Math.PI) / 2) *
    16384;
  // At the initial altitude a 5 m fallback roof is below the detail threshold.
  const buildings = Buffer.from(
    stationTile((u % 1) * 4096, (v % 1) * 4096, 80)
  );
  const tilePath = `/14/${Math.floor(u)}/${Math.floor(v)}.mvt`;
  const vectorRequests: string[] = [];
  await context.route('https://vector.openstreetmap.org/**', async (r) => {
    const url = r.request().url();
    vectorRequests.push(url);
    if (url.endsWith('.json'))
      await r.fulfill({
        json: {
          tilejson: '3.0.0',
          tiles: ['./{z}/{x}/{y}.mvt'],
          minzoom: 0,
          maxzoom: 14,
          attribution: 'Vector survey',
        },
      });
    else
      await r.fulfill({
        body: url.endsWith(tilePath)
          ? buildings
          : url.endsWith('/0/0/0.mvt')
            ? world
            : Buffer.alloc(0),
        contentType: 'application/vnd.mapbox-vector-tile',
      });
  });
  const server = await createConnection(
    { capabilities: ['core', 'vision'], outputDir: dir },
    async () => context
  );
  onTestFinished(() => server.close());
  const client = new Client({ name: 'many-icons', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  onTestFinished(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError) throw Error(JSON.stringify(r.content));
    return r.content;
  };
  const wait = async (text: string) => await call('browser_wait_for', { text });
  await call('browser_navigate', {
    url: vite.resolvedUrls!.local[0] + '?test=2',
  });
  await wait('Many icons');
  const page = context.pages()[0];
  const { stdout: version } = await promisify(execFile)('screw-up', [
    'format',
    '--no-wds',
    '-e',
    '{version}',
  ]);
  expect(
    await page
      .getByRole('link', { name: `globe-map ${version.trim()} - Many icons` })
      .isVisible()
  ).toBe(true);
  await call('browser_resize', { width: 375, height: 812 });
  // Measure the browser's native select, including its arrow, with just the selected text.
  for (const name of ['Position API', 'Path']) {
    const fits = await page
      .getByRole('combobox', { name })
      .evaluate((select: HTMLSelectElement) => {
        const probe = select.cloneNode(false) as HTMLSelectElement;
        probe.removeAttribute('id');
        probe.add(new Option(select.selectedOptions[0].text));
        probe.style.cssText =
          'position:absolute;max-width:none;width:max-content';
        select.after(probe);
        const fits = select.offsetWidth >= probe.offsetWidth;
        probe.remove();
        return fits;
      });
    expect(fits, name).toBe(true);
  }
  await call('browser_resize', { width: 960, height: 540 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const select = async (id: string, value: string) =>
    await call('browser_evaluate', {
      function: `()=>{
    const e=document.getElementById(${JSON.stringify(id)}); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('change',{bubbles:true}));}`,
    });
  expect.soft(await page.locator('#tile-type').inputValue()).toBe('raster');
  expect.soft(vectorRequests).toEqual([]);
  expect(
    await page.getByRole('checkbox', { name: 'Apply building heights' }).count()
  ).toBe(0);
  const frosted = await page
    .locator('#controls, #runtime')
    .evaluateAll((panels) =>
      panels.map((panel) => getComputedStyle(panel).backdropFilter)
    );
  expect
    .soft(frosted)
    .toEqual([
      expect.stringContaining('blur('),
      expect.stringContaining('blur('),
    ]);
  // Context antialiasing is selected when the new canvas opens. The demo
  // offers a return link on browsers without multisampled surface support.
  await page.getByText('Renderer', { exact: true }).click();
  expect(await page.locator('#antialias').isChecked()).toBe(false);
  await page.locator('#antialias').check();
  await page.waitForURL('**/*antialias=1');
  await page.locator('#antialias, [role=alert]').waitFor({ state: 'attached' });
  if (await page.locator('#antialias').count()) {
    await page.getByText('Renderer', { exact: true }).click();
    expect(await page.locator('#antialias').isChecked()).toBe(true);
    const actual = await page
      .locator('canvas')
      .evaluate(
        (c: HTMLCanvasElement) =>
          c.getContext('webgl2')!.getContextAttributes()!.antialias
      );
    await wait('MSAA ' + (actual ? 'on' : 'off'));
    await page.locator('#antialias').uncheck();
  } else {
    expect(await page.getByRole('alert').innerText()).toContain(
      'OES_shader_multisample_interpolation'
    );
    await page
      .getByRole('link', { name: 'Retry with antialiasing off' })
      .click();
  }
  await page.waitForURL('**/*antialias=0');
  await wait('Many icons');
  await select('renderScale', '0.75');
  await expect
    .poll(() =>
      page.locator('canvas').evaluate((el: HTMLCanvasElement) => el.width)
    )
    .toBe(720);
  await select('renderScale', '1');
  await expect
    .poll(() =>
      page.locator('canvas').evaluate((el: HTMLCanvasElement) => el.width)
    )
    .toBe(960);
  await select('textureFiltering', 'linear');
  await select('anisotropy', '2');
  await select('tile-type', 'vector-dark');
  await wait('Vector survey');
  const heights = page.getByRole('checkbox', {
    name: 'Apply building heights',
  });
  expect(await heights.isChecked()).toBe(false);
  await expect
    .poll(() => vectorRequests.some((url) => url.endsWith(tilePath)))
    .toBe(true);
  await wait('FPS');
  const stationPixels = async () =>
    await sharp(await page.screenshot())
      .extract({ left: 400, top: 210, width: 160, height: 120 })
      .removeAlpha()
      .raw()
      .toBuffer();
  const flat = await stationPixels();
  // Look at the building to the right of the arrow, below the caption.
  // Losing the whole background for one frame must not count as a taller roof.
  const buildingPixels = (pixels: Buffer) => {
    let count = 0;
    for (let y = 60; y < 100; y++) {
      for (let x = 100; x < 140; x++) {
        const offset = (y * 160 + x) * 3;
        if (pixels[offset] > pixels[0] + 10) count++;
      }
    }
    return count;
  };
  const footprint = buildingPixels(flat);
  expect(footprint).toBeGreaterThan(20);
  await heights.check();
  await expect
    .poll(async () => buildingPixels(await stationPixels()))
    .toBeGreaterThan(footprint + 20);
  await heights.uncheck();
  await expect
    .poll(async () => (await stationPixels()).equals(flat))
    .toBe(true);
  // Loading, measurements and long tile errors wrap to different heights.
  const layout = await page.evaluate(() => {
    const panel = document.getElementById('performance')!;
    const control = document.getElementById('tile-type')!;
    const previous = panel.textContent;
    panel.textContent = 'Loading tiles';
    const before = control.getBoundingClientRect().top;
    panel.textContent = Array(30).fill('12.3 FPS').join(' · ');
    const after = control.getBoundingClientRect().top;
    panel.textContent = previous;
    return { before, after };
  });
  expect(layout.after).toBe(layout.before);
  await call('browser_evaluate', {
    function: "()=>document.getElementById('select-first').click()",
  });
  await wait('Point 0');
  // Point zero starts due east. Its first drawn heading must already match
  // the path, even while the demo is paused before its first input tick.
  expect(await page.locator('#details').textContent()).toContain('90.0°');
  await select('movement', 'linear');
  await select('tracking', 'position');
  await select('companion', 'orbit');
  expect(await page.locator('#companion').inputValue()).toBe('orbit');
  await select('tile-type', 'raster');
  await wait('© OpenStreetMap contributors');
  await call('browser_evaluate', {
    function: `()=>{document.getElementById('select-first').click(); document.getElementById('leader').click()}`,
  });
  await wait('Point 0');
  // At 6500 m the first point is beyond its 5000 m cutoff. Its badge,
  // glyph and leader must disappear along with the arrow, even while paused.
  await select('sizing', 'pixels');
  await call('browser_evaluate', {
    function: `()=>{document.getElementById('label').click(); Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fit fleet').click(); document.getElementById('select-first').click()}`,
  });
  await wait('6500 m');
  const hasInk = async () => {
    const pixels = await sharp(await page.screenshot())
      .extract({ left: 410, top: 200, width: 140, height: 140 })
      .removeAlpha()
      .raw()
      .toBuffer();
    for (let i = 0; i < pixels.length; i += 3) {
      if (
        Math.abs(pixels[i] - 178) > 3 ||
        Math.abs(pixels[i + 1] - 194) > 3 ||
        Math.abs(pixels[i + 2] - 208) > 3
      )
        return true;
    }
    return false;
  };
  await expect.poll(hasInk).toBe(true);
  await call('browser_evaluate', {
    function: "()=>document.getElementById('lod').click()",
  });
  await expect.poll(hasInk).toBe(false);
  await call('browser_evaluate', {
    function: "()=>document.getElementById('lod').click()",
  });
  await expect.poll(hasInk).toBe(true);
  await select('sizing', 'meters');
  await call('browser_evaluate', {
    function: `()=>{document.getElementById('label').click(); Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Reset view').click(); document.getElementById('select-first').click()}`,
  });
  await call('browser_evaluate', {
    function:
      "()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Clear').click()",
  });
  await wait('Click or tap an arrow');
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ id: 1, x: 480, y: 270 }],
  });
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
  await wait('Point 0');
  await call('browser_evaluate', {
    function:
      "()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Clear').click()",
  });
  await wait('Click or tap an arrow');
  await call('browser_mouse_click_xy', { x: 480, y: 270 });
  await wait('Point 0');
  await call('browser_evaluate', {
    function: "()=>document.getElementById('autoRotate').click()",
  });
  await select('primaryRotation', '90');
  await select('childRotation', '45');
  await wait('90.0°');
  await select('tracking', 'heading');
  await wait('90.0° bearing');
  await select('tracking', 'position');
  await call('browser_evaluate', {
    function: "()=>document.getElementById('autoRotate').click()",
  });
  // Point zero travels due east. Keep it at the viewport centre while using
  // the same Shift-drag and Ctrl-drag gestures as the interactive demo.
  await select('sizing', 'pixels');
  await select('mode', 'billboard');
  await call('browser_evaluate', {
    function:
      "()=>{Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fit fleet').click(); document.getElementById('select-first').click()}",
  });
  await wait('0.0° bearing · 0.0° pitch');
  const arrowAngle = async () => {
    const radius = 30,
      size = radius * 2;
    const pixels = await sharp(await page.screenshot())
      .extract({
        left: 480 - radius,
        top: 270 - radius,
        width: size,
        height: size,
      })
      .removeAlpha()
      .raw()
      .toBuffer();
    let tipX = 0,
      tipY = 0;
    for (let i = 0; i < size * size; i++) {
      const x = (i % size) - radius + 0.5,
        y = Math.floor(i / size) - radius + 0.5;
      // The arrow's tail anchor leaves only the nose beyond 18 CSS pixels.
      if (
        x * x + y * y > 18 * 18 &&
        pixels[i * 3] > 200 &&
        pixels[i * 3 + 1] < 120
      ) {
        tipX += x;
        tipY += y;
      }
    }
    return tipX || tipY ? (Math.atan2(tipX, -tipY) * 180) / Math.PI : NaN;
  };
  const expectAngle = async (expected: number) =>
    await expect
      .poll(async () => Math.abs((await arrowAngle()) - expected))
      .toBeLessThan(5);
  await expectAngle(90);
  await page.keyboard.down('Shift');
  await page.mouse.move(640, 270);
  await page.mouse.down();
  await page.mouse.move(600, 150);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await wait('45.0° bearing · 0.0° pitch');
  await expectAngle(45);
  await select('mode', 'billboard-perspective');
  await expectAngle(45);
  await page.keyboard.down('Control');
  await page.mouse.move(520, 460);
  await page.mouse.down();
  await page.mouse.move(520, 220);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await wait('45.0° bearing · 60.0° pitch');
  // The freshly tilted view requests new raster tiles. Record the arrow
  // after the demo resumes reporting frames on the loaded background.
  await wait('FPS');
  // Looking northeast, the forward component of due-east travel is shortened
  // by cos(60°); its sideways component keeps its screen length.
  await expectAngle((Math.atan2(1, Math.cos(Math.PI / 3)) * 180) / Math.PI);
  await select('mode', 'billboard');
  await expectAngle(45);
  // Keep the badge and its white digit the same screen size past the near
  // limit. Their orbit is in metres, so its screen radius still increases.
  await call('browser_evaluate', {
    function:
      "()=>{Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fit fleet').click(); document.getElementById('select-first').click(); document.getElementById('label').click(); document.getElementById('limited').click()}",
  });
  await select('sizing', 'meters');
  await select('rotateMode', 'off');
  await select('childRotation', '0');
  const setAltitude = async (meters: number) => {
    await call('browser_evaluate', {
      function: `()=>{const slider=document.querySelector('input[aria-label="Altitude (m)"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,${meters}); slider.dispatchEvent(new Event('input',{bubbles:true}));}`,
    });
    await wait(meters + ' m · 0.0° bearing · 0.0° pitch');
  };
  const badgePixels = async () => {
    const pixels = await sharp(await page.screenshot())
      .extract({ left: 380, top: 50, width: 200, height: 160 })
      .removeAlpha()
      .raw()
      .toBuffer();
    let left = 200,
      right = -1,
      top = 160,
      bottom = -1,
      digitLeft = 200,
      digitRight = -1;
    for (let i = 0; i < 200 * 160; i++) {
      const x = i % 200,
        y = Math.floor(i / 200),
        at = i * 3;
      if (pixels[at] < 40 && pixels[at + 1] < 80 && pixels[at + 2] < 95) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      } else if (
        pixels[at] > 235 &&
        pixels[at + 1] > 235 &&
        pixels[at + 2] > 235
      ) {
        digitLeft = Math.min(digitLeft, x);
        digitRight = Math.max(digitRight, x);
      }
    }
    return {
      width: right - left + 1,
      digit: digitRight - digitLeft + 1,
      radius: 270 - (50 + (top + bottom + 1) / 2),
    };
  };
  await setAltitude(500);
  await expect
    .poll(async () => (await badgePixels()).width)
    .toBeGreaterThan(50);
  const baseline = await badgePixels();
  expect(baseline.digit).toBeGreaterThan(3);
  await setAltitude(350);
  await expect
    .poll(async () => (await badgePixels()).radius / baseline.radius)
    .toBeCloseTo(500 / 350, 1);
  const near = await badgePixels();
  expect(Math.abs(near.width - baseline.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(near.digit - baseline.digit)).toBeLessThanOrEqual(2);
  await call('browser_evaluate', {
    function:
      "()=>{document.getElementById('limited').click(); document.getElementById('label').click()}",
  });
  await expect
    .poll(async () => (await badgePixels()).width / near.width)
    .toBeCloseTo(500 / 350, 1);
  await call('browser_evaluate', {
    function:
      "()=>{Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Reset view').click(); document.getElementById('select-first').click()}",
  });
  await select('mode', 'surface');
  await select('sizing', 'meters');
  await select('speed', '1');
  await expect
    .poll(async () =>
      JSON.stringify(
        await call('browser_evaluate', {
          function: `()=>document.getElementById('performance')?.textContent`,
        })
      )
    )
    .toContain('FPS');
  const shot = await call('browser_take_screenshot', { type: 'png' });
  const image = (shot as { type: string; data: string }[]).find(
    (b) => b.type === 'image'
  )!;
  await writeFile(
    resolve(dir, 'tracking.png'),
    Buffer.from(image.data, 'base64')
  );
  const pixel = await sharp(Buffer.from(image.data, 'base64'))
    .extract({ left: 700, top: 300, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  expect([...pixel]).toEqual([178, 194, 208]);
  await select('tile-type', 'vector-light');
  await wait('Vector survey');
  await wait('Point 0');
  // Wait for distinct real input samples while recording the interpolated frames.
  await call('browser_evaluate', {
    function: `async()=>{const e=document.getElementById('details'); const target=()=>e.textContent.split('→')[1]?.split('·')[0]; let previous=target();
    for(let i=0;i<4;i++) {await new Promise(resolve=>{const o=new MutationObserver(()=>{if(target()!==previous){o.disconnect();resolve()}});o.observe(e,{subtree:true,childList:true,characterData:true})});previous=target();} }`,
  });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    call('browser_evaluate', {
      function:
        "()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Save metrics').click()",
    }),
  ]);
  const report = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(report).toMatchObject({
    count: 1,
    tile: 'vector-light',
    speed: 1,
    method: 'batch',
    gpu: expect.any(String),
    renderer: { width: 960, height: 540 },
    quality: { textureFiltering: 'linear', anisotropy: 2, renderScale: 1 },
  });
  const video = page.video()!;
  await context.close();
  const file = await video.path();
  const positions: { x: number; y: number }[] = [];
  await decodeVideoFrames(
    file,
    'crop=220:180:370:180',
    220 * 180 * 3,
    (frame) => {
      let x = 0,
        y = 0,
        n = 0;
      for (let i = 0; i < frame.length; i += 3)
        if (
          frame[i] > 170 &&
          frame[i + 1] < 145 &&
          frame[i + 2] < 175 &&
          frame[i] - frame[i + 1] > 60
        ) {
          x += (i / 3) % 220;
          y += Math.floor(i / 3 / 220);
          n++;
        }
      positions.push({ x: n > 12 ? x / n : NaN, y: n > 12 ? y / n : NaN });
    }
  );
  // Every frame from the end of the recording must contain the arrow at the tracked location.
  const tail = positions.slice(-20);
  expect(tail).toHaveLength(20);
  for (const { x, y } of tail) {
    expect(Math.abs(x - 110)).toBeLessThan(10);
    expect(Math.abs(y - 90)).toBeLessThan(10);
  }
  expect(errors).toEqual([]);
});
