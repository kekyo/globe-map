// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createRequire } from 'node:module';

// Load the installed MCP server directly so this Vitest alias can forward to it.
const playwright = createRequire(import.meta.url)(
  '@playwright/mcp'
) as typeof import('@playwright/mcp');

/** Connects to Playwright MCP with a deadline that accommodates software WebGL screenshots.
 * @param config Server and browser options. An explicit action timeout takes precedence.
 * @param contextGetter Optional provider of an existing browser context.
 * @returns The real MCP server used for UI interactions and rendering. */
export const createConnection: typeof playwright.createConnection = async (
  config = {},
  contextGetter
) =>
  await playwright.createConnection(
    {
      ...config,
      timeouts: { action: 30_000, ...config.timeouts },
    },
    contextGetter
  );
