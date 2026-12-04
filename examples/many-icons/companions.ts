// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { IconImage, IconLayer, LinkedIconImage } from 'globe-map';
import { transition, type Settings } from './settings.ts';

/** Scale metre-sized images at the near and far camera altitude limits. */
export const zoomSizeScale = (config: Settings, altitude: number) =>
  config.limited && config.sizing === 'meters'
    ? altitude / Math.max(500, Math.min(10000, altitude))
    : 1;

const badgeWidth = (config: Settings) => (config.sizing === 'meters' ? 54 : 28);
const badgeSize = (config: Settings, altitude: number) => {
  const scale = zoomSizeScale(config, altitude);
  const width = badgeWidth(config) * scale;
  return {
    width,
    height: width * 0.56,
    lineWidth: (config.sizing === 'meters' ? 3 : 2) * scale,
  };
};
const digitSize = (width: number, places: number, col: number) => ({
  width: width / (places + 1),
  height: width * 0.44,
  distance: (Math.abs(col - (places - 1) / 2) * width) / (places + 1),
});

const placement = (config: Settings, time: number) => {
  const orbit = config.companion === 'orbit';
  return {
    distance: config.companion === 'center' ? 0 : badgeWidth(config) * 1.8,
    bearing: orbit ? time * 90 : config.companion === 'shift' ? 120 : 0,
    rotation:
      config.childRotation - (config.childSpin && orbit ? time * 45 : 0),
  };
};

export const setCompanions = (
  layer: Pick<IconLayer, 'setLinkedImages'>,
  symbols: { marker: IconImage; digits: readonly IconImage[] },
  config: Settings,
  ids: readonly number[],
  time: number,
  altitude: number
) => {
  if (config.companion === 'hidden') {
    layer.setLinkedImages([]);
    return;
  }
  const { distance, bearing, rotation } = placement(config, time);
  const { width, height, lineWidth } = badgeSize(config, altitude);
  const images: LinkedIconImage[] = [
    {
      id: 'badge',
      image: symbols.marker,
      width,
      height,
      mode: config.childMode,
      origin: { at: config.origin },
      anchor: [config.childAnchor === 'left' ? 0 : 0.5, 0.5],
      distance,
      bearing,
      rotation,
      order: config.behind ? -2 : 1,
      ...(config.leader && {
        leaderLine: {
          width: lineWidth,
          color: [0.2, 0.96, 0.66, 1],
        },
      }),
    },
  ];
  if (config.label) {
    // Each glyph stays in the badge's image plane, including between orbit updates.
    const places = String(ids.length - 1).length;
    for (let col = 0; col < places; col++) {
      const unit = 10 ** (places - 1 - col);
      images.push({
        id: 'digit-' + col,
        image: symbols.digits[0],
        featureImages: ids.map((id) => ({
          id,
          image: symbols.digits[Math.floor(id / unit) % 10],
        })),
        origin: { image: 'badge', at: 'center' },
        mode: 'parent-image',
        ...digitSize(width, places, col),
        bearing: col < (places - 1) / 2 ? 270 : 90,
        order: config.behind ? -1 : 2,
      });
    }
  }
  layer.setLinkedImages(images);
};

/** Resize the shared badge and its typeset digits while retaining the orbit and per-point images. */
export const resizeCompanions = (
  layer: Pick<IconLayer, 'updateLinkedImage'>,
  config: Settings,
  count: number,
  altitude: number
) => {
  if (config.companion === 'hidden') return;
  const { width, height, lineWidth } = badgeSize(config, altitude);
  layer.updateLinkedImage('badge', {
    width,
    height,
    ...(config.leader && { leaderLineWidth: lineWidth }),
  });
  if (config.label) {
    const places = String(count - 1).length;
    for (let col = 0; col < places; col++)
      layer.updateLinkedImage('digit-' + col, digitSize(width, places, col));
  }
};

export const moveCompanions = (
  layer: Pick<IconLayer, 'updateLinkedImage'>,
  config: Settings,
  time: number,
  timestamp: number,
  change: 'tick' | 'placement' | 'rotation'
) => {
  const { bearing, distance, rotation } = placement(config, time);
  const duration = config.hz === 1 ? 1000 : 250;
  const spin = transition(config.rotateMode, config.rotateEase, duration);
  layer.updateLinkedImage(
    'badge',
    {
      ...(change !== 'rotation' && {
        bearing: {
          value: bearing,
          interpolation: transition(
            config.bearingMode,
            config.bearingEase,
            duration
          ),
        },
      }),
      // An angular tick must not restart the radius transition.
      ...(change === 'placement' && {
        distance: {
          value: distance,
          interpolation: transition(
            config.distanceMode,
            config.distanceEase,
            duration
          ),
        },
      }),
      ...((change !== 'tick' || config.childSpin) && {
        rotation: { value: rotation, interpolation: spin },
      }),
    },
    timestamp
  );
};
