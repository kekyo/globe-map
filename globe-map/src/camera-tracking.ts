// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from './camera.ts';
import type { GlobeView, LngLat } from './types.ts';

const radians = Math.PI / 180;
const unit = (value: number) => Math.max(-1, Math.min(1, value));

/** Inverts the centre ray on the reference sphere at the current altitude and pitch.
 * @param target Ground location to keep at the screen centre.
 * @param camera Evaluated camera, including any user zoom or tilt in this frame.
 * @param heading Clockwise direction of the centre ray in the local tangent plane.
 * @returns Sub-camera coordinates on the longitude revolution nearest the previous view. */
export const trackingPosition = (
  target: LngLat,
  camera: GlobeView,
  heading: number
): LngLat => {
  const tilt = camera.pitch * radians;
  const arc = Math.asin(unit((1 + camera.z / RADIUS) * Math.sin(tilt))) - tilt;
  const forward = Math.cos(heading * radians) * Math.sin(arc);
  const side = Math.sin(heading * radians) * Math.sin(arc);
  const latitude = target.lat * radians;
  const origin =
    Math.asin(unit(Math.sin(latitude) / Math.hypot(Math.cos(arc), forward))) -
    Math.atan2(forward, Math.cos(arc));
  const delta = Math.atan2(
    side * Math.cos(origin),
    Math.cos(arc) - Math.sin(origin) * Math.sin(latitude)
  );
  const lng = target.lng - delta / radians;
  return {
    lng: lng + 360 * Math.round((camera.lng - lng) / 360),
    lat: origin / radians,
  };
};
