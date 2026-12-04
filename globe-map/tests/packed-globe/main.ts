// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';

const mount = async () => {
  const canvas = document.querySelector('canvas')!;
  const wasm =
    new URLSearchParams(location.search).get('wasm') === 'scalar'
      ? 'scalar'
      : 'simd';
  const globeData = await createGlobeData({ wasm });
  const map = await globeData.createGlobeMap(canvas, {
    view: { lng: 0, lat: 0, z: 12_000_000, bearing: 0 },
    antialias: false,
  });
  const controls = attachPointerControls(map, canvas);
  const gl = canvas.getContext('webgl2')!;
  const nextRender = <T>(read: () => T) =>
    new Promise<T>((resolve) => {
      const unsubscribe = map.on('render', () => {
        unsubscribe();
        resolve(read());
      });
    });
  const nextPixel = () =>
    nextRender(() => {
      const pixel = new Uint8Array(4);
      gl.readPixels(
        gl.drawingBufferWidth / 2,
        gl.drawingBufferHeight / 2,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixel
      );
      return [...pixel];
    });
  const painted = nextPixel();
  map.setGroundColor('#224466');
  const source = map.data.addSource({ id: 'region', type: 'vector' });
  source.replaceFeatures([
    {
      id: 'region',
      properties: { name: 'square' },
      geometry: {
        type: 'polygon',
        outer: [
          { lng: -8, lat: -8 },
          { lng: 8, lat: -8 },
          { lng: 8, lat: 8 },
          { lng: -8, lat: 8 },
        ],
      },
    },
  ]);
  const layer = map.addLayer({
    id: 'region',
    type: 'fill',
    source,
    paint: { color: '#ed3768' },
  });
  const fill = await painted;
  performance.mark('first-globe-frame');
  const projected = map.project({ lng: 0, lat: 0 })!;
  const toggle = async (visible: boolean) => {
    const pixel = nextPixel();
    layer.setState({ visible });
    return await pixel;
  };
  const details = async () => {
    const ready = new Promise<void>((resolve) => {
      const off = map.on('idle', () => {
        off();
        resolve();
      });
    });
    layer.setState({ visible: false });
    map.setView({ lng: 0, lat: 0, z: 1600, pitch: 40, bearing: 0 });
    await ready;
    const at = (x: number, y: number) => map.unproject({ x, y })!;
    const center = at(240, 180);
    const ring = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1],
    ].map(([x, y]) => ({
      lng: center.lng + x * 0.001,
      lat: center.lat + y * 0.001,
    }));
    const shapes = map.data.addSource({ id: 'details', type: 'vector' });
    shapes.replaceGeometry({
      features: [
        { id: 'tower', properties: { top: 300, base: 40 } },
        { id: 'border', properties: {} },
      ],
      paths: [
        { feature: 0, kind: 'outer', start: 0, count: 5 },
        { feature: 1, kind: 'line', start: 5, count: 2 },
      ],
      coordinates: Float64Array.from(
        [...ring, at(60, 275), at(420, 275)].flatMap((p) => [p.lng, p.lat, NaN])
      ),
    });
    const tower = map.addLayer({
      id: 'tower',
      type: 'fill',
      source: shapes,
      extrusion: { heightProperty: 'top', baseProperty: 'base' },
      paint: { color: '#ff0000' },
    });
    map.addLayer({
      id: 'border',
      type: 'line',
      source: shapes,
      paint: { color: '#ffdd00', width: 4, dash: [3, 2], lines: 'lines' },
    });
    const image = await map.data.addIcon({
      id: 'caption',
      image: new ImageData(new Uint8ClampedArray([0, 255, 255, 255]), 1, 1),
    });
    const points = map.data.addSource({ id: 'labels', type: 'points' });
    const labels = map.addLayer({
      id: 'labels',
      type: 'icons',
      source: points,
      style: { image, width: 1, height: 1 },
    });
    const painted = nextRender(() => {
      const { width, height } = canvas;
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const offset = (x: number, y: number) =>
        4 * ((height - 1 - y) * width + x);
      const faces: Record<string, unknown> = {};
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = offset(x, y);
          if (pixels[i] > 100 && pixels[i + 1] < 10 && pixels[i + 2] < 10) {
            const face = pixels[i] > 230 ? 'roof' : 'wall';
            faces[face] ??= tower.pickExtrusion({ x: x + 0.5, y: y + 0.5 });
          }
        }
      // Count distinct ink runs across an interior portion of the boundary.
      let runs = 0,
        previousInk = false;
      for (let x = 80; x <= 400; x++) {
        const i = offset(x, 275);
        const ink =
          pixels[i] > 220 && pixels[i + 1] > 180 && pixels[i + 2] < 30;
        if (ink && !previousInk) runs++;
        previousInk = ink;
      }
      const caption = [
        [82, 98],
        [100, 80],
        [118, 98],
        [100, 102],
      ].map(([x, y]) => {
        const i = offset(x, y);
        return pixels[i] < 5 && pixels[i + 1] > 250 && pixels[i + 2] > 250;
      });
      return { faces, runs, caption };
    });
    labels.setLineLabels([
      {
        image,
        path: globeData.createLineLabelPath([
          at(60, 120),
          at(100, 80),
          at(140, 120),
        ]),
        width: 95,
        height: 8,
      },
    ]);
    return await painted;
  };
  return {
    fill,
    projected,
    position: map.unproject(projected),
    wasm: map.getRenderingInfo().wasm,
    toggle,
    details,
    view: map.getView,
    glError: () => gl.getError(),
    dispose: () => {
      controls.release();
      map.release();
      map.data.release();
      return {
        layer: layer.getState().disposed,
        source: source.getState().disposed,
        touchAction: canvas.style.touchAction,
      };
    },
  };
};
Object.assign(window, { consumerGlobe: mount() });
