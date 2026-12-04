// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createHash } from 'node:crypto';
import type { InlineConfig } from 'vite';

/** Configures dependency discovery for the pages and modules loaded by a browser fixture.
 * @param entries Entry paths relative to the Vite root, including modules injected by the driver.
 * @returns Vite options that share prebundles only between fixtures with the same entries.
 * @remarks Vite can reuse its dependency cache when only the entry list changes.
 * Discovering missing imports during navigation invalidates URLs already sent to the browser. */
export const fixtureDependencies = (
  ...entries: [string, ...string[]]
): Pick<InlineConfig, 'cacheDir' | 'optimizeDeps'> => {
  const key = createHash('sha256')
    .update(JSON.stringify(entries))
    .digest('hex');
  return {
    cacheDir: `node_modules/.vite/fixtures/${key}`,
    optimizeDeps: { entries },
  };
};
