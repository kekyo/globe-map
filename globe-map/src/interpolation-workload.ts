// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type {
  GlobeData,
  GlobeMap,
  IconImage,
  InterpolationEasing,
  InterpolationOptions,
  PointUpdate,
} from './types.ts';
import type { createWorkload } from './benchmark-workload.ts';

/** Public-API workload, independent of the uploaded native motion driver. */
export interface PublicInterpolationWorkload {
  /** Which point/appearance properties receive repeating input targets. */
  readonly items: 'position' | 'attributes' | 'multiple' | 'appearance' | 'all';
  /** Immediate updates, arrival or one-input-delta prediction. */
  readonly mode: 'none' | InterpolationOptions['mode'];
  /** Curve and coefficients; the interval is always 2,000 ms. */
  readonly easing: InterpolationEasing;
  /** Prefix of points observed for current values and interpolation, from zero through pointCount. */
  readonly observers: number;
  /** Number of layers referring to the single point source, from 1 through 16. */
  readonly sharedLayers: number;
}

/** @param data Geographic sources. @param map Layer and camera operations. @param input Seeded initial points and destinations.
 * @param options Item selection, curve and observation load. @param cameraMotion Also animate all camera items.
 * @param image Prepared shared pin. @returns Fixed input batches submitted once per 120 frames; evaluation remains in Wasm. */
export const createPublicInterpolationWorkload = (
  data: Pick<GlobeData, 'addSource'>,
  map: Pick<GlobeMap, 'addLayer' | 'setView'>,
  input: ReturnType<typeof createWorkload>,
  options: PublicInterpolationWorkload,
  cameraMotion: boolean,
  image: IconImage
) => {
  if (
    !['position', 'attributes', 'multiple', 'appearance', 'all'].includes(
      options.items
    ) ||
    !['none', 'feedback', 'feedforward'].includes(options.mode) ||
    !Number.isInteger(options.observers) ||
    options.observers < 0 ||
    options.observers > input.points.length ||
    !Number.isInteger(options.sharedLayers) ||
    options.sharedLayers < 1 ||
    options.sharedLayers > 16
  )
    throw new RangeError('Invalid public interpolation workload.');
  const interpolation: InterpolationOptions | null =
    options.mode === 'none'
      ? null
      : { mode: options.mode, durationMs: 2000, easing: { ...options.easing } };
  const coordinates = ['position', 'multiple', 'all'].includes(options.items),
    attributes = ['attributes', 'multiple', 'all'].includes(options.items),
    appearance = ['appearance', 'all'].includes(options.items);
  const source = data.addSource({ id: 'benchmark-points', type: 'points' });
  source.add(
    input.points.map((point) => ({
      ...point,
      ...(attributes ? { attributes: { score: 0 } } : {}),
    }))
  );
  const layers = Array.from({ length: options.sharedLayers }, (_, index) =>
    map.addLayer({
      id: index ? `benchmark-points-${index}` : 'benchmark-points',
      type: 'icons',
      source,
      opacity: { value: 1, interpolation },
      style: {
        image,
        width: 24,
        height: 32,
        anchor: [0.5, 1],
        color: [1, 0.5, 0.05, 1],
      },
    })
  );
  for (let index = 0; index < options.observers; index++) {
    const observer = source.observePoint(input.points[index].id, [
      'current',
      'interpolation',
    ]);
    observer.subscribe(() => {
      observer.getSnapshot();
    });
  }
  const batches = [false, true].map((outward) =>
    input.targets.map((target, index): PointUpdate => {
      const point = outward ? target : input.points[index];
      return {
        id: point.id,
        ...(coordinates
          ? {
              lng: { value: point.lng, interpolation },
              lat: { value: point.lat, interpolation },
              z: { value: point.z, interpolation },
            }
          : {}),
        ...(attributes
          ? {
              attributes: { score: { value: outward ? 10 : 0, interpolation } },
            }
          : {}),
      };
    })
  );
  return {
    /** @param frame One-based deterministic frame index. @param timestampMs Shared monotonic command time. */
    step: (frame: number, timestampMs: number): void => {
      if ((frame - 1) % 120 !== 0) return;
      const outward = Math.floor((frame - 1) / 120) % 2 === 0;
      if (coordinates || attributes)
        source.updateMany(batches[outward ? 1 : 0], timestampMs);
      if (appearance)
        for (const layer of layers) {
          layer.setState(
            { opacity: { value: outward ? 0.5 : 1, interpolation } },
            timestampMs
          );
          layer.setStyle(
            {
              width: { value: outward ? 48 : 24, interpolation },
              height: { value: outward ? 64 : 32, interpolation },
              rotation: { value: outward ? 90 : 0, interpolation },
              scaleX: { value: outward ? 1.25 : 1, interpolation },
              scaleY: { value: outward ? 0.75 : 1, interpolation },
              color: {
                value: outward ? [0.2, 0.8, 1, 0.5] : [1, 0.5, 0.05, 1],
                interpolation,
              },
            },
            timestampMs
          );
        }
      if (cameraMotion)
        map.setView(
          {
            lng: { value: outward ? 139.76 : 139.7, interpolation },
            lat: { value: outward ? 35.72 : 35.7, interpolation },
            z: { value: outward ? 11000 : 10000, interpolation },
            bearing: { value: outward ? 90 : 0, interpolation },
          },
          timestampMs
        );
    },
  };
};
