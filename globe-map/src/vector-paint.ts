// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { VectorPaint } from './vector-types.ts';

/** Validates and copies vector display paint, including public/project inputs.
 * @param type Display kind. @param input Paint overrides. @param previous Previous complete paint, if any.
 * @returns Immutable complete paint. */
export const vectorPaint = (
  type: 'line' | 'fill',
  input: Partial<VectorPaint>,
  previous?: VectorPaint
): VectorPaint => {
  const paint: VectorPaint = {
    ...(previous ?? {
      color: type === 'line' ? '#ffae38' : '#368ccc',
      width: 3,
      unit: 'pixels',
      lines: 'all',
      cap: 'round',
      join: 'round',
    }),
    ...input,
  };
  if (
    Object.keys(paint).some(
      (key) =>
        !['color', 'width', 'unit', 'lines', 'cap', 'join', 'dash'].includes(
          key
        )
    ) ||
    ('dash' in paint &&
      (type !== 'line' ||
        (paint.dash !== null &&
          (!Array.isArray(paint.dash) ||
            paint.dash.length !== 2 ||
            !Array.from(paint.dash).every(
              (n) => Number.isFinite(n) && n > 0
            ))))) ||
    typeof paint.color !== 'string' ||
    !/^#[\da-f]{6}$/i.test(paint.color) ||
    !Number.isFinite(paint.width) ||
    paint.width <= 0 ||
    !['pixels', 'meters'].includes(paint.unit) ||
    paint.width > (paint.unit === 'pixels' ? 128 : 100000) ||
    !['all', 'lines', 'outlines'].includes(paint.lines) ||
    !['round', 'butt', 'square'].includes(paint.cap) ||
    !['round', 'bevel', 'miter'].includes(paint.join)
  )
    throw new RangeError('Invalid vector paint.');
  if (paint.dash)
    return Object.freeze({
      ...paint,
      dash: Object.freeze([paint.dash[0], paint.dash[1]] as const),
    });
  return Object.freeze(paint);
};
