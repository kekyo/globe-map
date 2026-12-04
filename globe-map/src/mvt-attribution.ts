// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { Parser } from 'htmlparser2';
import { copyAttributions } from './state.ts';
import type { Attribution } from './types.ts';

const hidden = new Set(['head', 'script', 'style', 'template', 'noscript']);
const blocks = new Set(['br', 'div', 'p', 'li']);

const linkUrl = (
  href: string | undefined,
  base: string
): string | undefined => {
  if (!href?.trim()) return;
  try {
    const url = new URL(href, base);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    // Keep the credit text even when its destination is malformed.
  }
};

/** Reads text and links in display order without creating DOM nodes or fetching resources.
 * @param value TileJSON attribution text or markup.
 * @param base Final URL of the TileJSON response, used for relative links.
 * @returns Immutable credits, or undefined when the field contains no displayable text. */
export const readMvtAttributions = (
  value: string,
  base: string
): readonly Attribution[] | undefined => {
  const credits: Attribution[] = [];
  let content = '';
  let url: string | undefined;
  let hiddenDepth = 0;
  const flush = () => {
    const text = content.trim().replace(/[\t\n\f\r ]+/g, ' ');
    if (text) credits.push(url ? { text, url } : { text });
    content = '';
  };
  const parser = new Parser({
    onopentag: (name, attributes) => {
      if (hidden.has(name)) hiddenDepth++;
      if (hiddenDepth) return;
      if (name === 'a') {
        flush();
        url = linkUrl(attributes.href, base);
      } else if (blocks.has(name)) content += ' ';
    },
    ontext: (text) => {
      if (!hiddenDepth) content += text;
    },
    onclosetag: (name) => {
      if (hidden.has(name)) hiddenDepth--;
      else if (!hiddenDepth && name === 'a') {
        flush();
        url = undefined;
      } else if (!hiddenDepth && blocks.has(name)) content += ' ';
    },
  });
  parser.end(value);
  flush();
  return credits.length ? copyAttributions(credits) : undefined;
};
