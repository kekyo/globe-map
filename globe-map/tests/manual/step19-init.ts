// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Page, CDPSession } from 'playwright';

/** Installs allocation sampling alongside the existing CPU profiler through Playwright MCP.
 * @param options MCP-owned page. @returns Completion after host bindings are installed. */
export default async (options: { page: Page }): Promise<void> => {
  let profiler: CDPSession | undefined;
  await options.page.exposeFunction('__step12Cpu', async (active: boolean) => {
    if (active) {
      if (profiler) throw new Error('CPU profiler is already active.');
      profiler = await options.page.context().newCDPSession(options.page);
      await profiler.send('Profiler.enable');
      await profiler.send('Profiler.setSamplingInterval', { interval: 1000 });
      await profiler.send('Profiler.start');
      return null;
    }
    if (!profiler) throw new Error('CPU profiler is not active.');
    const { profile } = await profiler.send('Profiler.stop');
    await profiler.detach();
    profiler = undefined;
    return profile;
  });
  let session: CDPSession | undefined;
  await options.page.exposeFunction(
    '__step19Allocations',
    async (active: boolean) => {
      if (active) {
        if (session) throw new Error('Allocation sampling is already active.');
        session = await options.page.context().newCDPSession(options.page);
        await session.send('HeapProfiler.enable');
        await session.send('HeapProfiler.startSampling', {
          samplingInterval: 32768,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
        return null;
      }
      if (!session) throw new Error('Allocation sampling is not active.');
      const { profile } = await session.send('HeapProfiler.stopSampling');
      await session.detach();
      session = undefined;
      return profile;
    }
  );
};
