// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core';
import type { GlobeView, LngLat, ScreenPoint, SurfaceLocation } from './types';

// Camera geometry stays in Wasm double precision until GPU uniform upload.
export const RADIUS = 6_378_137;
/** XYZ tiles stop at atan(sinh(pi)); keep the camera inside the same latitude range. */
export const MAX_LATITUDE = (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI;
/**
 * Creates an owned Wasm camera.
 * @param core - Coordinate heap.
 * @param view - Normalized camera view.
 * @param width - CSS width.
 * @param height - CSS height.
 * @param fov - Vertical field of view in degrees.
 * @returns Camera with in-place updates; release it when its owner is disposed.
 */
export const createCamera = (
  core: CoordinateCore,
  view: GlobeView,
  width: number,
  height: number,
  fov: number
) => {
  const api = core.api;
  const pointer = api.gm_camera_create(
    view.lng,
    view.lat,
    view.z,
    view.bearing,
    view.pitch,
    width,
    height,
    fov
  );
  if (!pointer) throw new Error('Camera allocation failed.');
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Camera has been disposed.');
  };
  return {
    core,
    pointer,
    update: (next: GlobeView, nextWidth: number, nextHeight: number): void => {
      active();
      api.gm_camera_update(
        pointer,
        next.lng,
        next.lat,
        next.z,
        next.bearing,
        next.pitch,
        nextWidth,
        nextHeight,
        fov
      );
      width = nextWidth;
      height = nextHeight;
    },
    viewport: () => ({ width, height }),
    projectLine: (location: LngLat) => {
      active();
      const result = api.gm_camera_project_line(
        pointer,
        location.lng,
        location.lat
      );
      if (!result) return null;
      const values = core.doubles(result, 3);
      return { x: values[0], y: values[1], inverseDepth: -1 / values[2] };
    },
    project: (location: LngLat): ScreenPoint | null => {
      active();
      const result = api.gm_camera_project(pointer, location.lng, location.lat);
      if (!result) return null;
      const values = core.doubles(result, 2);
      return { x: values[0], y: values[1] };
    },
    unproject: (point: ScreenPoint): LngLat | null => {
      active();
      const result = api.gm_camera_unproject(pointer, point.x, point.y);
      if (!result) return null;
      const values = core.doubles(result, 2);
      return { lng: values[0], lat: values[1] };
    },
    /** Returns the height of the actual triangle hit, or zero for the reference sphere. */
    pickSurface: (point: ScreenPoint): SurfaceLocation | null => {
      active();
      const result = api.gm_camera_unproject(pointer, point.x, point.y);
      if (!result) return null;
      const values = core.doubles(result, 3);
      return { lng: values[0], lat: values[1], z: values[2] };
    },
    pan: (dx: number, dy: number, origin: ScreenPoint): GlobeView => {
      active();
      if (![dx, dy, origin.x, origin.y].every(Number.isFinite))
        throw new RangeError('Pan distances and origin must be finite.');
      const values = core.doubles(
        api.gm_camera_pan(pointer, dx, dy, origin.x, origin.y),
        5
      );
      return {
        lng: values[0],
        lat: values[1],
        z: values[2],
        bearing: values[3],
        pitch: values[4],
      };
    },
    zoom: (altitude: number, anchor: ScreenPoint): GlobeView => {
      active();
      if (![altitude, anchor.x, anchor.y].every(Number.isFinite))
        throw new RangeError('Zoom altitude and anchor must be finite.');
      const values = core.doubles(
        api.gm_camera_zoom(pointer, altitude, anchor.x, anchor.y, MAX_LATITUDE),
        5
      );
      return {
        lng: values[0],
        lat: values[1],
        z: values[2],
        bearing: values[3],
        pitch: values[4],
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      api.gm_camera_destroy(pointer);
    },
  };
};

/** Owned Wasm camera and projection operations. */
export type Camera = ReturnType<typeof createCamera>;
