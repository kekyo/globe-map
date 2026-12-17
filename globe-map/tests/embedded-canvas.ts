// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const otherCanvas = document.querySelector<HTMLCanvasElement>('#other')!;
const initial = { pitch: 0, lng: 20, lat: 30, z: 12_000_000, bearing: 25 };
const data = await createGlobeData();
const map = await data.createGlobeMap(canvas, { view: initial });
const other = await data.createGlobeMap(otherCanvas, { view: initial });
const controls = attachPointerControls(
  map,
  canvas,
  new URLSearchParams(location.search).has('cooperative')
    ? { touch: { mode: 'cooperative' } }
    : {}
);
const otherControls = attachPointerControls(other, otherCanvas);
let pointerId = 0;
let clicks = 0;
canvas.addEventListener('pointerdown', (event) => {
  pointerId = event.pointerId;
});
document.querySelector('#outside')!.addEventListener('click', () => {
  clicks++;
});

Object.assign(window, {
  embedded: {
    canvas,
    otherCanvas,
    map,
    other,
    controls,
    otherControls,
    initial,
    get pointerId() {
      return pointerId;
    },
    get clicks() {
      return clicks;
    },
    paint: async () => {
      await new Promise<void>((resolve) => {
        const off = map.on('render', () => {
          off();
          resolve();
        });
        map.setView(map.getView());
      });
    },
  },
});
