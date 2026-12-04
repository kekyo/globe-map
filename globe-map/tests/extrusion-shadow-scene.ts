// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { setFixtureTerrain } from './registered-heights.ts';
import { createGlobeData } from '../src/index.ts';
import { sampleCanvasPixels } from './canvas-pixels.ts';

/** Measures the response of the two visible walls of a diamond-shaped building.
 * @returns Wall coverage and brightness under opposing lights and a shared backlight. */
export const observeWallLighting = async () => {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:320px;height:240px;position:fixed;inset:0';
  document.body.append(canvas);
  const globeData = await createGlobeData();
  const map = await globeData.createGlobeMap(canvas, {
    view: { lng: 136.885, lat: 35.17, z: 900, pitch: 35, bearing: 0 },
    antialias: false,
  });
  try {
    map.setGroundColor('#000000');
    const center = map.unproject({ x: 160, y: 120 })!;
    const source = map.data.addSource({ id: 'footprint', type: 'vector' });
    const ring = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
    ];
    source.replaceGeometry({
      features: [{ id: 1, properties: { height: 160 } }],
      paths: [{ feature: 0, kind: 'outer', start: 0, count: ring.length }],
      coordinates: Float64Array.from(
        ring.flatMap(([x, y]) => [
          center.lng + x * 0.0012,
          center.lat + y * 0.001,
          NaN,
        ])
      ),
    });
    map.addLayer({
      id: 'building',
      type: 'fill',
      source,
      extrusion: { heightProperty: 'height' },
      paint: { color: '#ff0000' },
    });
    const gl = canvas.getContext('webgl2')!;
    const capture = (action: () => void) =>
      new Promise<Uint8Array>((resolve) => {
        const off = map.on('render', () => {
          off();
          const pixels = new Uint8Array(canvas.width * canvas.height * 4);
          gl.readPixels(
            0,
            0,
            canvas.width,
            canvas.height,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels
          );
          resolve(pixels);
        });
        action();
      });
    const fixed = {
      mode: 'fixed',
      ambient: 0.2,
      softness: 0,
      directionToLight: [-1, 0, 0.75],
    } as const;
    const plain = await capture(() => map.resize());
    const left = await capture(() => map.setLighting(fixed));
    const right = await capture(() =>
      map.setLighting({ ...fixed, directionToLight: [1, 0, 0.75] })
    );
    const backlit = await capture(() =>
      map.setLighting({ ...fixed, directionToLight: [0.55, 1, 0.25] })
    );
    const disabled = await capture(() =>
      map.setLighting({ ...fixed, extrusionShading: false })
    );
    // A near-overhead sun just south of this isolated convex building lights
    // both south-facing walls at grazing incidence. Neither wall has a blocker.
    const pitch = (35 * Math.PI) / 180;
    const grazing = await capture(() =>
      map.setLighting({
        ...fixed,
        extrusionShading: false,
        shadowStrength: 1,
        directionToLight: [
          0,
          Math.sin(pitch) - 0.003 * Math.cos(pitch),
          Math.cos(pitch) + 0.003 * Math.sin(pitch),
        ],
      })
    );
    const grazingHigh = await capture(() =>
      map.setQuality({ shadowQuality: 'high' })
    );
    const wallDifferences: number[][] = [[], []];
    const counts = [0, 0],
      indirect = [0, 0];
    let changedWhileDisabled = 0;
    for (let i = 0; i < plain.length; i += 4) {
      // Unlit walls are 72% red. Only compare pixels belonging to a wall in both poses.
      if (plain[i] !== 184 || plain[i + 1] !== 0) continue;
      if (disabled[i] !== plain[i]) changedWhileDisabled++;
      if (Math.abs(left[i] - right[i]) <= 30) continue;
      const side = left[i] > right[i] ? 0 : 1;
      counts[side]++;
      indirect[side] += backlit[i];
      if (
        [i - 8, i + 8, i - 8 * canvas.width, i + 8 * canvas.width].every(
          (p) => plain[p] === 184
        )
      ) {
        wallDifferences[0].push(Math.abs(grazing[i] - plain[i]));
        wallDifferences[1].push(Math.abs(grazingHigh[i] - plain[i]));
      }
    }
    return {
      counts,
      shadedSides: indirect.map((sum, i) => sum / counts[i]),
      changedWhileDisabled,
      grazingDarkening: wallDifferences.map(
        (values) =>
          values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)]
      ),
      error: gl.getError(),
    };
  } finally {
    map.release();
    map.data.release();
    canvas.remove();
  }
};

/** Measures shadow coverage on a street, a neighboring roof and a courtyard wall.
 * @param antialias Requested scene antialiasing.
 * @returns Red channel samples and shadow draw counts for the same view under each setting. */
export const observeCastShadows = async (antialias: boolean) => {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:320px;height:240px;position:fixed;inset:0';
  document.body.append(canvas);
  const view = { lng: 136.885, lat: 35.17, z: 500, bearing: 0, pitch: 0 };
  const fixed = {
    mode: 'fixed',
    directionToLight: [-1, 0, 1],
    ambient: 0.2,
    softness: 0,
  } as const;
  const globeData = await createGlobeData();
  const map = await globeData.createGlobeMap(canvas, {
    view,
    lighting: fixed,
    antialias,
  });
  try {
    map.setGroundColor('#dedede');
    const geo = (x: number, y: number) => ({
      lng: view.lng + x / (111319.49 * Math.cos((view.lat * Math.PI) / 180)),
      lat: view.lat + y / 111319.49,
    });
    const rect = (west: number, south: number, east: number, north: number) => [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ];
    const add = (id: string, rings: number[][][], height: number) => {
      const source = map.data.addSource({ type: 'vector', id: id + '-source' });
      source.replaceGeometry({
        features: [{ id, properties: { height } }],
        paths: rings.map((ring, i) => ({
          feature: 0,
          kind: i ? 'hole' : 'outer',
          start: i * 5,
          count: ring.length,
        })),
        coordinates: Float64Array.from(
          rings.flat().flatMap(([x, y]) => {
            const { lng, lat } = geo(x, y);
            return [lng, lat, NaN];
          })
        ),
      });
      return map.addLayer({
        id,
        source,
        type: 'fill',
        extrusion: { heightProperty: 'height' },
        paint: { color: '#e08070' },
      });
    };
    add('pavement', [rect(-5, -48, 115, -35)], 0);
    const tower = add('tower', [rect(-64, -55, -36, 60)], 80);
    add('annex', [rect(-10, 10, 20, 40)], 12);
    add(
      'courtyard',
      [rect(50, -105, 135, -52), rect(64, -96, 94, -62).reverse()],
      70
    );

    const gl = canvas.getContext('webgl2')!;
    const draw = gl.drawArrays.bind(gl);
    let shadowDraws = 0,
      shadowSize = 0;
    gl.drawArrays = (...args) => {
      if (gl.getParameter(gl.DRAW_BUFFER0) === gl.NONE) {
        shadowDraws++;
        shadowSize = gl.getParameter(gl.VIEWPORT)[2];
      }
      draw(...args);
    };
    // Under a nadir camera, the viewing ray through an elevated sample hits
    // the local ground plane at (x, y) * cameraHeight / (cameraHeight - z).
    const point = (x: number, y: number, z: number) => {
      const scale = view.z / (view.z - z);
      const p = map.project(geo(x * scale, y * scale))!;
      return [p.x, p.y] as const;
    };
    const sample = () => {
      const [ground, roof, clear, towerRoof, lowWall, highWall, pavement] =
        sampleCanvasPixels(canvas, [
          point(10, -25, 0),
          point(5, 25, 12),
          point(145, 15, 0),
          point(-50, 0, 80),
          point(94, -80, 22),
          point(94, -80, 58),
          point(10, -40, 0),
        ]).map(([red]) => red);
      return {
        ground,
        roof,
        clear,
        tower: towerRoof,
        lowWall,
        highWall,
        pavement,
        shadowDraws,
        shadowSize,
      };
    };
    const capture = (action: () => void) =>
      new Promise<ReturnType<typeof sample>>((resolve) => {
        const off = map.on('render', () => {
          off();
          resolve(sample());
        });
        shadowDraws = shadowSize = 0;
        action();
      });
    const unshadowed = await capture(() => map.resize());
    const enabled = { ...fixed, shadowStrength: 1 };
    const shadowed = await capture(() => map.setLighting(enabled));
    const defaultQuality = map.getQuality().shadowQuality;
    const high = await capture(() => {
      map.setQuality({ shadowQuality: 'high' });
      if (map.getQuality().shadowQuality !== 'high')
        throw new Error('High shadow quality was not applied.');
    });

    const extension = gl.getExtension('WEBGL_lose_context')!;
    await new Promise<void>((resolve) => {
      const off = map.on('contextlost', () => {
        off();
        resolve();
      });
      extension.loseContext();
    });
    await new Promise(requestAnimationFrame);
    const restored = await capture(() => extension.restoreContext());
    const standard = await capture(() =>
      map.setQuality({ shadowQuality: 'standard' })
    );

    const softer = await capture(() =>
      map.setLighting({ ...enabled, shadowStrength: 0.5 })
    );
    const reversed = await capture(() =>
      map.setLighting({ ...enabled, directionToLight: [1, 0, 1] })
    );
    const flat = await capture(() =>
      map.setLighting({ ...enabled, extrusionShading: false })
    );
    // A command submitted between frames can start after the next rAF timestamp.
    await new Promise<void>((resolve) => {
      const off = map.on('idle', () => {
        off();
        resolve();
      });
      tower.setFeatureExtrusionScale('tower', 0);
    });
    const collapsed = await capture(() => map.resize());
    const reset = await capture(() => map.setLighting(fixed));
    const belowSeaLevel = await capture(() => {
      tower.clearFeatureExtrusionScale('tower');
      setFixtureTerrain(map, {
        sourceId: 'survey',
        id: 'basin',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        sampleLocation: 'nodes',
        width: 2,
        height: 2,
        halo: 0,
        bounds: {
          west: view.lng - 1,
          east: view.lng + 1,
          south: view.lat - 1,
          north: view.lat + 1,
        },
        values: new Float32Array(4).fill(-900),
        validity: new Uint8Array(4).fill(1),
      });
    });
    const basinShadow = await capture(() => map.setLighting(enabled));
    return {
      unshadowed,
      shadowed,
      defaultQuality,
      high,
      standard,
      restored,
      softer,
      reversed,
      flat,
      collapsed,
      reset,
      belowSeaLevel,
      basinShadow,
      error: gl.getError(),
    };
  } finally {
    map.release();
    map.data.release();
    canvas.remove();
  }
};
