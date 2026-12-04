// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData } from '../src/index';
import type { IconLayer, IconMode, GlobeMap, IconImage } from '../src/types';

const maps: GlobeMap[] = [],
  layers: IconLayer[] = [];
const pins: IconImage[] = [];
for (const mode of [
  'surface',
  'billboard',
  'billboard-perspective',
] as IconMode[]) {
  const figure = document.createElement('figure'),
    caption = document.createElement('figcaption'),
    canvas = document.createElement('canvas');
  caption.textContent = mode;
  figure.append(caption, canvas);
  document.querySelector('main')!.append(figure);
  const globeData = await createGlobeData();
  const map = await globeData.createGlobeMap(canvas, {
    view: { pitch: 0, lng: 0, lat: 35, z: 12000000, bearing: 35 },
  });
  const image = await map.data.addIcon({
    id: 'arrow',
    image: '/tests/assets/arrow.svg',
  });
  pins.push(
    await map.data.addIcon({ id: 'pin', image: '/assets/drop-pin.svg' })
  );
  const source = map.data.addSource({ id: 'locations', type: 'points' });
  source.add([
    { id: 1, lng: -20, lat: 15, z: 0 },
    { id: 2, lng: 0, lat: 35, z: 0 },
    { id: 3, lng: 20, lat: 55, z: 0 },
  ]);
  layers.push(
    map.addLayer({
      id: 'arrows',
      type: 'icons',
      source,
      style: {
        image,
        mode,
        width: 48,
        height: 72,
        anchor: [0.375, 1],
        color: [1, 0.75, 0.2, 1],
      },
    })
  );
  maps.push(map);
}
for (const id of ['rotation', 'bearing', 'altitude'])
  document.getElementById(id)!.addEventListener('input', () => {
    const value = Number(
      (document.getElementById(id) as HTMLInputElement).value
    );
    if (id === 'rotation')
      for (const layer of layers) layer.setStyle({ rotation: value });
    else
      for (const map of maps)
        map.setView(id === 'bearing' ? { bearing: value } : { z: value });
  });
document.getElementById('individual')!.addEventListener('change', () => {
  const checked = (document.getElementById('individual') as HTMLInputElement)
    .checked;
  layers.forEach((layer, index) => {
    if (checked)
      layer.setFeatureStyles([
        {
          id: 1,
          image: pins[index],
          color: [0.3, 0.8, 1, 1],
          scaleX: 0.6,
          scaleY: 0.6,
        },
        {
          id: 2,
          rotation: {
            value: 180,
            interpolation: { mode: 'feedback', durationMs: 1200 },
          },
          opacity: 0.7,
        },
        {
          id: 3,
          color: [1, 0.3, 0.5, 1],
          scaleX: {
            value: 1.5,
            interpolation: { mode: 'feedback', durationMs: 1200 },
          },
        },
      ]);
    else layer.clearFeatureStyles([1, 2, 3]);
  });
});
document.getElementById('ready')!.textContent = 'Images ready';
Object.assign(window, { iconDriver: { maps, layers } });
