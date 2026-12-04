// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it, vi } from 'vitest';
import { initialSettings } from '../../examples/many-icons/settings.ts';
import {
  setCompanions,
  moveCompanions,
  resizeCompanions,
} from '../../examples/many-icons/companions.ts';
import type { IconImage } from '../src/icon-types.ts';

it.each([
  [250, 0.5],
  [25000, 2.5],
])(
  'limits every part of an ID badge at %i m without changing its orbit radius',
  (altitude, scale) => {
    const layer = { setLinkedImages: vi.fn(), updateLinkedImage: vi.fn() };
    const image = {} as IconImage;
    const config = {
      ...initialSettings,
      companion: 'shift',
      label: true,
      leader: true,
      limited: true,
    };
    const ids = Array.from({ length: 12 }, (_, i) => i);
    setCompanions(
      layer,
      { marker: image, digits: Array(10).fill(image) },
      config,
      ids,
      0,
      altitude
    );
    const [badge, tens, units] = layer.setLinkedImages.mock.calls[0][0];
    expect(badge.width).toBeCloseTo(54 * scale);
    expect(badge.height).toBeCloseTo(54 * 0.56 * scale);
    expect(badge.leaderLine.width).toBeCloseTo(3 * scale);
    expect(badge.distance).toBeCloseTo(97.2);
    for (const digit of [tens, units]) {
      expect(digit.width).toBeCloseTo(18 * scale);
      expect(digit.height).toBeCloseTo(54 * 0.44 * scale);
      expect(digit.distance).toBeCloseTo(9 * scale);
    }
    resizeCompanions(layer, config, ids.length, altitude);
    expect(layer.setLinkedImages).toHaveBeenCalledTimes(1);
    expect(layer.updateLinkedImage.mock.calls).toEqual([
      [
        'badge',
        {
          width: badge.width,
          height: badge.height,
          leaderLineWidth: badge.leaderLine.width,
        },
      ],
      [
        'digit-0',
        { width: tens.width, height: tens.height, distance: tens.distance },
      ],
      [
        'digit-1',
        { width: units.width, height: units.height, distance: units.distance },
      ],
    ]);
  }
);

it('keeps the digits on the rotating badge and interpolates changes of placement', () => {
  const config = {
    ...initialSettings,
    companion: 'center',
    label: true,
    childRotation: 45,
    childAnchor: 'left',
  };
  const ids = Array.from({ length: 12 }, (_, i) => i);
  const badge = {} as IconImage;
  const digits = Array.from({ length: 10 }, () => ({}) as IconImage);
  const layer = { setLinkedImages: vi.fn(), updateLinkedImage: vi.fn() };
  setCompanions(layer, { marker: badge, digits }, config, ids, 0, 2200);
  const graph = layer.setLinkedImages.mock.calls[0][0];
  expect(graph[0]).toMatchObject({
    anchor: [0, 0.5],
    distance: 0,
    rotation: 45,
  });
  expect(graph[1]).toMatchObject({
    bearing: 270,
    mode: 'parent-image',
    origin: { image: 'badge', at: 'center' },
  });
  expect(graph[2].featureImages[11].image).toBe(digits[1]);
  moveCompanions(layer, { ...config, companion: 'shift' }, 1, 100, 'placement');
  expect(layer.setLinkedImages).toHaveBeenCalledTimes(1);
  expect(layer.updateLinkedImage).toHaveBeenCalledWith(
    'badge',
    expect.objectContaining({
      bearing: {
        value: 120,
        interpolation: expect.objectContaining({ mode: 'feedback' }),
      },
      distance: {
        value: 97.2,
        interpolation: expect.objectContaining({ mode: 'feedback' }),
      },
    }),
    100
  );
  moveCompanions(layer, { ...config, companion: 'orbit' }, 2, 200, 'placement');
  expect(layer.updateLinkedImage.mock.calls.map(([id]) => id)).toEqual([
    'badge',
    'badge',
  ]);
});

it('orbits at a fixed radius with a readable label until the user enables spin', () => {
  const layer = { setLinkedImages: vi.fn(), updateLinkedImage: vi.fn() };
  const config = { ...initialSettings, companion: 'orbit', label: true };
  const sprite = {} as IconImage;
  setCompanions(
    layer,
    { marker: sprite, digits: [sprite] },
    config,
    [0],
    1,
    2200
  );
  const [badge] = layer.setLinkedImages.mock.calls[0][0];
  expect(badge.rotation).toBe(0);
  expect(badge.distance).toBeCloseTo(97.2);
  moveCompanions(layer, config, 2, 1000, 'tick');
  expect(layer.updateLinkedImage.mock.calls[0][1]).toEqual({
    bearing: expect.objectContaining({ value: 180 }),
  });
  moveCompanions(layer, { ...config, childSpin: true }, 2, 1001, 'rotation');
  expect(layer.updateLinkedImage.mock.calls[1][1]).toEqual({
    rotation: expect.objectContaining({ value: -90 }),
  });
});
