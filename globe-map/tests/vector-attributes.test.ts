// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import {
  decodeAttributes,
  encodeAttributes,
} from '../src/vector-attributes.ts';

it('reads ordinary tile metadata without visiting every JSON field to restore special values', () => {
  const metadata = {
    features: [
      { id: '14/14421/6480/0', properties: { name: '名古屋', height: 12 } },
    ],
  };
  const bytes = encodeAttributes(metadata);
  using parse = vi.spyOn(JSON, 'parse');
  const result = decodeAttributes(bytes);
  expect(parse.mock.calls.filter(([, reviver]) => reviver)).toHaveLength(0);
  expect(result).toEqual(metadata);
});

it('restores exact integers, escaped strings and literal backslashes in nested tile attributes', () => {
  const values = [
    {
      id: 9007199254740993n,
      values: ['\u0000i42', '\u0000s', '\\u0000i42', -5n],
    },
  ];
  expect(decodeAttributes(encodeAttributes(values))).toEqual(values);
});
