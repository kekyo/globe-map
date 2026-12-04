// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { hydrateRoot } from 'react-dom/client';
import { App } from './app.tsx';

const host = document.querySelector('main')!;
const original = host.querySelector('canvas');
const errors: string[] = [];
const root = hydrateRoot(
  host,
  <App
    onMapChange={(map) => {
      if (map)
        map.data
          .addSource({ id: 'vehicles', type: 'points' })
          .add([{ id: 1, lng: 0, lat: 0, z: 0, attributes: { name: 'bus' } }]);
    }}
  />,
  {
    onRecoverableError: (error) => {
      errors.push(String(error));
    },
  }
);
Object.assign(window, {
  hydration: { original, errors, unmount: () => root.unmount() },
});
