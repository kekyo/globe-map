// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Page } from 'playwright';

/** Installs native content-area sizing on a headed Chromium page owned by Playwright MCP.
 * @param options MCP page in a context with viewport emulation disabled.
 * @returns Completion once the page can request a window resize.
 */
export default async ({ page }: { page: Page }): Promise<void> => {
  await page.exposeFunction(
    'resizeChromiumTestWindow',
    async (width: number, height: number) => {
      const session = await page.context().newCDPSession(page);
      try {
        const { windowId } = await session.send('Browser.getWindowForTarget');
        await session.send('Browser.setContentsSize', {
          windowId,
          width,
          height,
        });
      } finally {
        await session.detach();
      }
    }
  );
};

/** Resizes a headed Chromium window to fit the requested page viewport.
 * @param call Playwright MCP tool caller on a page with the sizing hook.
 * @param size Desired content width and height in CSS pixels.
 * @returns Completion once the renderer observes the requested size.
 */
export const resizeTestWindow = async (
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  size: { width: number; height: number }
): Promise<void> => {
  await call('browser_evaluate', {
    function: `async () => {
    const { width, height } = ${JSON.stringify(size)};
    if (innerWidth === width && innerHeight === height) return;
    await window.resizeChromiumTestWindow(width, height);
    await new Promise((resolve, reject) => {
      const check = () => {
        if (innerWidth !== width || innerHeight !== height) return;
        clearTimeout(timer);
        window.removeEventListener('resize', check);
        resolve();
      };
      const timer = setTimeout(() => {
        window.removeEventListener('resize', check);
        reject(new Error('Requested window viewport ' + [width, height] + ', observed ' + [innerWidth, innerHeight]));
      }, 10000);
      window.addEventListener('resize', check);
      check();
    });
  }`,
  });
};
