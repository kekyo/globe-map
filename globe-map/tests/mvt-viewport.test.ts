// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createCore } from '../src/core.ts';
import { createCamera } from './camera-fixture.ts';
import { createTerrainRequests } from '../src/terrain-requests.ts';
import { createTerrain } from '../src/terrain.ts';
import { defaultQuality } from '../src/quality.ts';

it.each(['scalar', 'simd'] as const)(
  'requests the visible streets without distant neighbourhoods in a low pitched %s view',
  async (variant) => {
    const core = await createCore(variant);
    const width = 800,
      height = 600;
    const view = { lng: 136.8815, lat: 35.167, z: 420, bearing: 0, pitch: 48 };
    const camera = createCamera(core, view, width, height, 45);
    const requests = createTerrainRequests(core, 'surface');
    try {
      for (const pose of [view, { ...view, lng: 179.999, bearing: 83 }]) {
        camera.update(pose, width, height);
        const { tiles } = requests.select(
          camera,
          0,
          {
            tilingScheme: 'web-mercator',
            tileSize: 512,
            minZoom: 0,
            maxZoom: 22,
          },
          1,
          defaultQuality
        );
        const covered = (lng: number, lat: number) =>
          tiles.some(
            ({ bounds }) =>
              lng >= bounds.west &&
              lng < bounds.east &&
              lat > bounds.south &&
              lat <= bounds.north
          );
        for (const x of [0, width / 2, width])
          for (const y of [0, height / 2, height]) {
            const at = camera.unproject({ x, y })!;
            expect(covered(((at.lng + 540) % 360) - 180, at.lat)).toBe(true);
          }
        // The farthest viewport corner hits the ground less than 2 km away.
        expect(covered(pose.lng, pose.lat + 0.06)).toBe(false);
      }
    } finally {
      requests.dispose();
      camera.dispose();
    }
  }
);

it('selects equally detailed cartography across a nadir city view and coarser tiles toward a pitched horizon', async () => {
  const core = await createCore('scalar');
  const view = { lng: 136.9193, lat: 35.171, z: 29540, bearing: 0, pitch: 0 };
  const width = 2681,
    height = 1685;
  const camera = createCamera(core, view, width, height, 45);
  const requests = createTerrainRequests(core, 'surface');
  const sample = (next: typeof view) => {
    camera.update(next, width, height);
    const { tiles } = requests.select(
      camera,
      0,
      {
        tilingScheme: 'web-mercator',
        tileSize: 512,
        minZoom: 0,
        maxZoom: 14,
      },
      1,
      defaultQuality
    );
    return [0.1, 0.5, 0.9].flatMap((y) =>
      [0.1, 0.5, 0.9].map((x) => {
        const p = camera.unproject({ x: x * width, y: y * height })!;
        return tiles.find(
          ({ bounds }) =>
            bounds.west <= p.lng &&
            p.lng < bounds.east &&
            bounds.south < p.lat &&
            p.lat <= bounds.north
        )?.z;
      })
    );
  };
  try {
    expect(sample(view)).toEqual(Array(9).fill(13));
    // Zoom out and pan so previously visited and newly exposed streets share
    // the same projected scale inside the split/merge hysteresis band.
    sample({ ...view, lng: 136.81, z: 13000 });
    expect(sample({ ...view, z: 33500 })).toEqual(Array(9).fill(13));
    const pitched = sample({ ...view, pitch: 55 });
    expect(pitched[7]).toBeGreaterThan(pitched[1]!);
  } finally {
    requests.dispose();
    camera.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'retains the same building detail on both sides of a tilted %s city after zooming out',
  async (variant) => {
    const core = await createCore(variant);
    const view = { lng: 136.8815, lat: 35.167, z: 4200, bearing: 0, pitch: 25 };
    const camera = createCamera(core, view, 800, 600, 45);
    const requests = createTerrainRequests(core, 'surface');
    const select = () =>
      requests.select(
        camera,
        0,
        {
          tilingScheme: 'web-mercator',
          tileSize: 512,
          minZoom: 0,
          maxZoom: 22,
        },
        1,
        defaultQuality
      ).tiles;
    try {
      for (let bearing = 0; bearing < 360; bearing += 45) {
        camera.update({ ...view, bearing }, 800, 600);
        select();
        camera.update({ ...view, bearing, z: 16800 }, 800, 600);
        const tiles = select();
        const zoom = (x: number, y: number) => {
          const p = camera.unproject({ x, y })!;
          return tiles.find(
            ({ bounds }) =>
              bounds.west <= p.lng &&
              p.lng < bounds.east &&
              bounds.south < p.lat &&
              p.lat <= bounds.north
          )?.z;
        };
        // The local city tiles include footprints from level 13. A near
        // street must keep its buildings regardless of its horizontal offset.
        expect([130, 400, 670].map((x) => zoom(x, 540))).toEqual([13, 13, 13]);
        expect(zoom(400, 65)).toBeLessThan(13);
      }
    } finally {
      requests.dispose();
      camera.dispose();
    }
  }
);

it('keeps the Nagoya Station source tile visible at street level when the DEMGM terrain is added', async () => {
  const core = await createCore('scalar');
  const view = { lng: 136.8815, lat: 35.1709, z: 500, bearing: 0, pitch: 0 };
  const camera = createCamera(core, view, 1600, 1000, 45);
  const requests = createTerrainRequests(core, 'surface');
  const terrain = createTerrain(core, 'sphere');
  const options = {
    tilingScheme: 'web-mercator',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 14,
  } as const;
  try {
    terrain.set({
      sourceId: 'demgm',
      revision: '1',
      verticalReference: 'sphere',
      minimumMeters: -12000,
      maximumMeters: 10000,
      retainPrevious: false,
      grids: [
        {
          id: 'coverage',
          parentId: null,
          level: 0,
          bounds: {
            west: -180,
            east: 180,
            north: 85.05112878,
            south: -85.05112878,
          },
          grid: null,
        },
      ],
    });
    camera.setClip(0.1, 15000000);
    const sphere = requests.select(camera, 0, options, 1, defaultQuality);
    const pending = requests.select(
      camera,
      terrain.native(),
      options,
      1,
      defaultQuality
    );
    for (const { tiles } of [sphere, pending]) {
      expect(tiles.every((tile) => tile.z <= options.maxZoom)).toBe(true);
      expect(
        tiles.some(
          ({ bounds, z }) =>
            z === 14 &&
            bounds.west <= view.lng &&
            view.lng < bounds.east &&
            bounds.south < view.lat &&
            view.lat <= bounds.north
        )
      ).toBe(true);
    }
    // Until the first DEM grid arrives, the rendered surface is still the sphere.
    expect(pending.tiles).toEqual(sphere.tiles);
    const bounds = { west: 136.8, east: 136.95, north: 35.24, south: 35.1 };
    terrain.set({
      sourceId: 'demgm',
      id: 'ridge',
      revision: '2',
      verticalReference: 'sphere',
      unit: 'meters',
      tilingScheme: 'equirectangular',
      width: 2,
      height: 2,
      sampleLocation: 'nodes',
      halo: 0,
      bounds,
      values: new Float32Array(4).fill(400),
      validity: new Uint8Array(4).fill(1),
    });
    const zoomAtStation = (ground: number) =>
      requests
        .select(camera, ground, { ...options, maxZoom: 22 }, 1, defaultQuality)
        .tiles.find(
          ({ bounds }) =>
            bounds.west <= view.lng &&
            view.lng < bounds.east &&
            bounds.south < view.lat &&
            view.lat <= bounds.north
        )!.z;
    expect(zoomAtStation(terrain.native())).toBeGreaterThan(zoomAtStation(0));
  } finally {
    requests.dispose();
    terrain.dispose();
    camera.dispose();
  }
});

it('selects Tokyo Bay neighbours on the globe without a DEM and respects the available zooms', async () => {
  const core = await createCore('scalar'),
    view = { lng: 139.86, lat: 35.48, z: 24000, bearing: 0, pitch: 0 };
  const camera = createCamera(core, view, 1000, 760, 45),
    requests = createTerrainRequests(core, 'surface');
  const select = (minZoom: number, maxZoom: number) =>
    requests.select(
      camera,
      0,
      { tilingScheme: 'web-mercator', tileSize: 512, minZoom, maxZoom },
      1,
      defaultQuality
    ).tiles;
  try {
    expect(select(11, 11)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ z: 11, x: 1819, y: 807 }),
        expect.objectContaining({ z: 11, x: 1820, y: 807 }),
      ])
    );
    const near = select(0, 14).map((tile) => tile.z);
    camera.update({ ...view, z: 2400000 }, 1000, 760);
    const far = select(0, 14).map((tile) => tile.z);
    expect(Math.max(...near)).toBeLessThanOrEqual(14);
    expect(Math.min(...far)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...far)).toBeLessThan(Math.max(...near));
  } finally {
    requests.dispose();
    camera.dispose();
  }
});

it.each(['scalar', 'simd'] as const)(
  'covers the ground up to a pitched %s horizon without requesting neighbourhoods beyond the screen sides',
  async (variant) => {
    const core = await createCore(variant);
    const pose = { lng: 136.8815, lat: 35.167, z: 4200, bearing: 0, pitch: 74 };
    const camera = createCamera(core, pose, 800, 600, 45);
    const requests = createTerrainRequests(core, 'surface');
    try {
      for (const [view, outside] of [
        [pose, { lng: 136.8347168, lat: 35.2007443 }],
        [
          { ...pose, lng: 179.998, lat: 76, bearing: 90 },
          { lng: -179.7802734, lat: 75.9415602 },
        ],
      ] as const) {
        camera.update(view, 800, 600);
        expect(camera.unproject({ x: 400, y: 0 })).toBeNull();
        const { tiles } = requests.select(
          camera,
          0,
          {
            tilingScheme: 'web-mercator',
            tileSize: 512,
            minZoom: 0,
            maxZoom: 22,
          },
          1,
          defaultQuality
        );
        const covered = (point: { lng: number; lat: number }) => {
          const lng = ((point.lng + 540) % 360) - 180;
          return tiles.some(
            ({ bounds: b }) =>
              b.west <= lng &&
              lng < b.east &&
              b.south < point.lat &&
              point.lat <= b.north
          );
        };
        for (let x = 0; x <= 800; x += 40)
          for (let y = 0; y <= 600; y += 20) {
            const p = camera.unproject({ x, y });
            if (p) expect(covered(p)).toBe(true);
          }
        expect(covered(outside)).toBe(false);
      }
    } finally {
      requests.dispose();
      camera.dispose();
    }
  }
);

it.each(['scalar', 'simd'] as const)(
  'limits %s MVT demand to the local relief and includes visible ground below sea level',
  async (variant) => {
    const core = await createCore(variant);
    const pose = { lng: 136.8815, lat: 35.167, z: 420, bearing: 0, pitch: 48 };
    const camera = createCamera(core, pose, 800, 600, 45);
    const terrain = createTerrain(core, 'sphere');
    const depth = -3000;
    const options = {
      tilingScheme: 'web-mercator',
      tileSize: 512,
      minZoom: 0,
      maxZoom: 14,
    } as const;
    const select = (handle: number) => {
      const requests = createTerrainRequests(core, 'surface');
      try {
        return requests.select(camera, handle, options, 1, defaultQuality)
          .tiles;
      } finally {
        requests.dispose();
      }
    };
    try {
      for (const view of [
        pose,
        { ...pose, lng: 179.997, lat: 71, bearing: 75 },
      ]) {
        camera.update(view, 800, 600);
        const sphere = select(0);
        const grid = {
          sourceId: 'depths',
          id: 'trench',
          revision: 'distant',
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          sampleLocation: 'nodes',
          halo: 0,
          width: 2,
          height: 2,
          values: new Float32Array(4).fill(depth),
          validity: new Uint8Array(4).fill(1),
          bounds: { west: -40, east: -39, north: 1, south: 0 },
        } as const;
        terrain.set(grid);
        expect(select(terrain.native())).toEqual(sphere);
        terrain.set({
          ...grid,
          revision: 'local',
          bounds: {
            west: view.lng - 1,
            east: view.lng + 1,
            north: view.lat + 1,
            south: view.lat - 1,
          },
        });
        const basin = select(terrain.native());
        // Scaling the depressed sphere and eye together gives an independent screen-ray oracle.
        const radius = 6378137;
        camera.update(
          {
            ...view,
            z: ((radius + view.z) * radius) / (radius + depth) - radius,
          },
          800,
          600
        );
        for (let x = 0; x <= 800; x += 80)
          for (let y = 0; y <= 600; y += 60) {
            const p = camera.unproject({ x, y })!;
            const lng = ((p.lng + 540) % 360) - 180;
            expect(
              basin.some(
                ({ bounds: b }) =>
                  b.west <= lng &&
                  lng < b.east &&
                  b.south < p.lat &&
                  p.lat <= b.north
              )
            ).toBe(true);
          }
        expect(basin.length).toBeGreaterThan(sphere.length);
      }
    } finally {
      camera.dispose();
      terrain.dispose();
    }
  }
);
