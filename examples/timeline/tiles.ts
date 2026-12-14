// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap, TimelineArea } from 'globe-map';
import { bounds } from './server/subscriptions.ts';

export const drawTiles = (
  map: GlobeMap,
  canvas: HTMLCanvasElement,
  tiles: TimelineArea['tiles']
) => {
  const ratio = window.devicePixelRatio;
  canvas.width = canvas.clientWidth * ratio;
  canvas.height = canvas.clientHeight * ratio;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  ctx.strokeStyle = 'rgba(22,172,195,.85)';
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  for (const tile of tiles) {
    const { west, east, north, south } = bounds(tile);
    const edge = (a: number, b: number, c: number, d: number) => {
      let connected = false;
      for (let i = 0; i <= 12; i++) {
        const point = map.project({
          lng: a + ((c - a) * i) / 12,
          lat: b + ((d - b) * i) / 12,
        });
        if (point) {
          if (connected) ctx.lineTo(point.x, point.y);
          else ctx.moveTo(point.x, point.y);
        }
        connected = !!point;
      }
    };
    for (const lng of [west, east]) edge(lng, north, lng, south);
    for (const lat of [north, south]) edge(west, lat, east, lat);
  }
  ctx.stroke();
};
