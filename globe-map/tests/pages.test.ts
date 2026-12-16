// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createConnection } from '@playwright/mcp';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { expect, it, onTestFinished, vi } from 'vitest';

// The release workflow supplies the assembled site, including its directory layout.
const site = process.env.PAGES_SITE;
it.runIf(site)(
  'shows a preview for each demo and opens it at the release version',
  async () => {
    const vite = await preview({
      configFile: false,
      appType: 'mpa',
      base: '/globe-map/',
      build: { outDir: site },
      preview: { host: '127.0.0.1', port: 0 },
    });
    onTestFinished(() => vite.close());
    const browser = await chromium.launch({
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    onTestFinished(() => browser.close());
    const context = await browser.newContext();
    // Opening the map must not depend on the public tile service in CI.
    await context.route('https://tile.openstreetmap.org/**', async (route) => {
      await route.fulfill({
        path: resolve('../images/globe-map-256.png'),
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    });
    const server = await createConnection(
      { outputDir: resolve('artifacts/pages') },
      async () => context
    );
    onTestFinished(() => server.close());
    const client = new Client({ name: 'demo-pages', version: '1' });
    onTestFinished(() => client.close());
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    await client.connect(local);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result.content));
    };

    const url = vite.resolvedUrls!.local[0];
    for (const [path, title] of [
      ['osm', 'OpenStreetMap'],
      ['many-icons', 'Many icons'],
      ['timeline', 'Timeline'],
    ]) {
      await call('browser_navigate', { url });
      const image = context
        .pages()[0]
        .getByRole('article')
        .filter({ hasText: title })
        .getByRole('img');
      expect(await image.isVisible(), `${title} preview`).toBe(true);
      await image.evaluate(async (img: HTMLImageElement) => await img.decode());
      await call('browser_click', { target: `a[href="./${path}/"]` });
      // A demo can open in a new tab. The gallery also shows the map credits.
      const demoUrl = `${url}${path}/`;
      const page = await vi.waitUntil(
        () => context.pages().find((tab) => tab.url() === demoUrl),
        { timeout: 15_000, message: `Opening ${demoUrl}` }
      );
      await page.getByText('© OpenStreetMap contributors').waitFor();
      // A tag such as v1.2.3 is displayed as 1.2.3 by screw-up.
      const { stdout: version } = await promisify(execFile)(
        'screw-up',
        ['format', '--no-wds', '-e', '{version}'],
        { cwd: resolve('../examples', path) }
      );
      const name = `globe-map ${version.trim()} - ${title}`;
      await page.getByRole('link', { name, exact: true }).waitFor();
      expect(page.url()).toBe(demoUrl);
      if (context.pages().length > 1) await page.close();
    }
  }
);
