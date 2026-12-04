// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData } from '../src/index.ts';
import { createObservedTestView } from './globe-fixture.ts';
import type { FrameMeasurement } from '../src/benchmark.ts';
import type { GlobeMap } from '../src/types.ts';
import type { VectorId } from '../src/vector-types.ts';

const canvasForBuildings = () => {
  const canvas = document.createElement('canvas');
  canvas.style.cssText =
    'position:fixed;inset:0;width:640px;height:480px;z-index:1000';
  document.body.append(canvas);
  return canvas;
};

const options = {
  view: { lng: 0, lat: 0, z: 1800, pitch: 40, bearing: 0 },
  antialias: false,
};

const idleAfter = (map: GlobeMap, update: () => void) =>
  new Promise<void>((resolve) => {
    const off = map.on('idle', () => {
      off();
      resolve();
    });
    update();
  });

const addBuildings = (
  map: GlobeMap,
  centers: { id: VectorId; lng: number; lat: number }[],
  halfWidth: number
) => {
  const source = map.data.addSource({ type: 'vector', id: 'footprints' });
  const ring = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ];
  source.replaceGeometry({
    features: centers.map(({ id }) => ({
      id,
      properties: { top: 300, base: 30 },
    })),
    paths: centers.map((_, i) => ({
      kind: 'outer',
      feature: i,
      start: i * ring.length,
      count: ring.length,
    })),
    coordinates: Float64Array.from(
      centers.flatMap(({ lng, lat }) =>
        ring.flatMap(([dx, dy]) => [
          lng + halfWidth * dx,
          lat + halfWidth * dy,
          NaN,
        ])
      )
    ),
  });
  return map.addLayer({
    type: 'fill',
    id: 'buildings',
    source,
    extrusion: { heightProperty: 'top', baseProperty: 'base' },
    placement: { mode: 'constant', heightMeters: 100 },
    paint: { color: '#ff0000' },
  });
};

/** Records two independent rises and identifies the rendered roof and facade in each column. */
export const observeBuildingPair = async () => {
  const canvas = canvasForBuildings();
  const globeData = await createGlobeData();
  const map = await globeData.createGlobeMap(canvas, options);
  try {
    await idleAfter(map, () => map.setGroundColor('#000000'));
    const center = map.unproject({ x: 320, y: 240 })!;
    const pair = [
      { id: 7, lng: center.lng - 0.002, lat: center.lat },
      { id: '7', lng: center.lng + 0.002, lat: center.lat },
    ];
    const layer = addBuildings(map, pair, 0.0008);
    const gl = canvas.getContext('webgl2')!;
    const columns = pair.map(({ lng, lat }) =>
      Math.floor(map.project({ lng, lat })!.x)
    );
    const column = new Uint8Array(4 * canvas.height);
    // Read back the submitted frame while the default drawing buffer is still valid.
    const readBuildings = () =>
      columns.map((x) => {
        gl.readPixels(
          x,
          0,
          1,
          canvas.height,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          column
        );
        let top = canvas.height,
          wall = -1;
        for (let y = 0; y < canvas.height; y++) {
          const i = 4 * (canvas.height - 1 - y);
          if (column[i] > 110 && column[i + 1] < 20 && column[i + 2] < 20) {
            top = Math.min(top, y);
            if (column[i] < 210 && wall < 0) wall = y;
          }
        }
        const pick = (y: number) =>
          layer.pickExtrusion({ x: x + 0.5, y: y + 0.5 }) ?? null;
        return {
          top,
          roofId: pick(top + 1),
          wallId: wall >= 0 ? pick(wall) : null,
        };
      });
    let samples: ReturnType<typeof readBuildings>[] = [];
    const off = map.on('render', () => {
      samples.push(readBuildings());
    });
    await idleAfter(map, () => {
      layer.setFeatureExtrusionScale(7, 0);
      layer.setFeatureExtrusionScale('7', 0);
    });
    const initial = samples.at(-1)!;
    samples = [];
    const t = performance.now();
    await idleAfter(map, () => {
      layer.setFeatureExtrusionScale(
        7,
        { value: 1, interpolation: { mode: 'feedback', durationMs: 1200 } },
        t
      );
      layer.setFeatureExtrusionScale(
        '7',
        { value: 0.5, interpolation: { mode: 'feedback', durationMs: 1000 } },
        t + 1400
      );
    });
    const animated = samples;
    samples = [];
    await idleAfter(map, () => layer.setExtrusionScale(0.5));
    const combined = samples.at(-1)!;
    await idleAfter(map, () => layer.clearFeatureExtrusionScale('7'));
    const cleared = samples.at(-1)!;
    off();
    return { initial, animated, combined, cleared, error: gl.getError() };
  } finally {
    map.release();
    map.data.release();
    canvas.remove();
  }
};

/** Measures the geometry and scale transfers of an independently animated 32-by-32 building grid. */
export const observeBuildingBatch = async () => {
  const canvas = canvasForBuildings();
  const frames: FrameMeasurement[] = [];
  const observer = await createObservedTestView(
    canvas,
    options,
    (frame) => {
      if (frame) frames.push(frame);
    },
    () => {}
  );
  const { map } = observer;
  try {
    observer.setRecording(true);
    await idleAfter(map, () => map.setGroundColor('#000000'));
    const center = map.unproject({ x: 320, y: 240 })!;
    const grid = Array.from({ length: 1024 }, (_, id) => ({
      id,
      lng: center.lng + ((id % 32) - 15.5) * 0.0002,
      lat: center.lat + (Math.floor(id / 32) - 15.5) * 0.0002,
    }));
    const layer = addBuildings(map, grid, 0.00007);
    await idleAfter(map, () => layer.setExtrusionScale(1));
    const sum = (key: string) =>
      frames.reduce((total, f) => total + (f.work[key] ?? 0), 0);
    const meshBytes = sum('extrusion.uploadBytes'),
      defaultIndexBytes = sum('extrusion.featureIndexBytes');
    const flatAt = performance.now();
    frames.length = 0;
    await idleAfter(map, () => {
      for (const { id } of grid) layer.setFeatureExtrusionScale(id, 0, flatAt);
    });
    const indexBytes = sum('extrusion.featureIndexBytes'),
      initialScales = sum('extrusion.featureScaleBytes');
    frames.length = 0;
    const gl = canvas.getContext('webgl2')!;
    const draw = gl.drawArrays.bind(gl);
    let draws = 0;
    // Each footprint contributes two roof triangles and eight side triangles.
    gl.drawArrays = (mode, start, count) => {
      if (mode === gl.TRIANGLES && count === 30 * grid.length) draws++;
      draw(mode, start, count);
    };
    try {
      const start = performance.now();
      await idleAfter(map, () => {
        for (const { id } of grid)
          layer.setFeatureExtrusionScale(
            id,
            {
              value: (1 + (id % 3)) * 0.25,
              interpolation: { mode: 'feedback', durationMs: 600 },
            },
            start
          );
      });
    } finally {
      gl.drawArrays = draw;
    }
    const active = frames
      .map((f) => f.work['extrusion.featureScaleBytes'] ?? 0)
      .filter((bytes) => bytes > 0);
    return {
      features: grid.length,
      meshBytes,
      defaultIndexBytes,
      indexBytes,
      initialScales,
      draws,
      frames: frames.length,
      activeFrameBytes: active,
      meshDuringAnimation: sum('extrusion.uploadBytes'),
      indicesDuringAnimation: sum('extrusion.featureIndexBytes'),
      error: gl.getError(),
    };
  } finally {
    map.release();
    map.data.release();
    canvas.remove();
  }
};
