// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createCore } from '../src/core.ts';
import { TILING_EQUIRECTANGULAR } from '../src/layout.ts';
import { createTerrain } from '../src/terrain.ts';
import type { HeightGrid, TerrainGridSet } from '../src/terrain-types.ts';
import { RASTER_PLANES } from '../src/layout.ts';
import { createCamera } from './camera-fixture.ts';
import { buildMeshEdges, createTileMesh, tileKey } from './mesh-fixture.ts';
import { selectTiles } from './selection-fixture.ts';
import { createMeshQualityOracle } from './terrain-mesh-quality-oracle.ts';

const scenarios = [
  'flat',
  'remote-spike',
  'remote-missing',
  'local-tent',
  'local-ridge',
  'parent',
  'parent-boundary',
  'previous',
  'dateline',
  'north-pole',
  'south-pole',
  'local-missing',
] as const;
const target = 0.075;
const radius = 6378137;
const source = {
  tilingScheme: 'equirectangular' as const,
  urlTemplate: '/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 14,
};
const view = {
  lng: 0.125,
  lat: 0.875,
  z: 20000,
  width: 1000,
  height: 800,
  fov: 45,
  dpr: 1,
};
const hash = (values: ArrayBufferView) =>
  createHash('sha256')
    .update(new Uint8Array(values.buffer, values.byteOffset, values.byteLength))
    .digest('hex');

// A small independent interpolation of this driver's node/no-halo fixtures.
// It neither queries native heights nor reproduces region bounds or gradients.
const referenceHeight = (
  grid: HeightGrid,
  longitude: number,
  latitude: number
): number => {
  const { west, east, north, south } = grid.bounds;
  let lng = longitude;
  if (lng < west) lng += 360;
  if (lng > east) lng -= 360;
  if (lng < west || lng > east || latitude < south || latitude > north)
    return 0;
  const x = ((lng - west) / (east - west)) * (grid.width - 1);
  const y = ((north - latitude) / (north - south)) * (grid.height - 1);
  const left = Math.min(grid.width - 2, Math.max(0, Math.floor(x)));
  const top = Math.min(grid.height - 2, Math.max(0, Math.floor(y)));
  let result = 0;
  for (let dy = 0; dy < 2; ++dy)
    for (let dx = 0; dx < 2; ++dx) {
      const weight =
        (dx ? x - left : 1 - (x - left)) * (dy ? y - top : 1 - (y - top));
      if (weight === 0) continue;
      const index = (top + dy) * grid.width + left + dx;
      if (!grid.validity[index]) return 0;
      result += weight * grid.values[index];
    }
  return result;
};

it('detects an intentionally displaced triangle with the independent quality oracle', () => {
  const camera = { ...view, lng: 0, lat: 0 };
  const world = (
    lng: number,
    lat: number,
    height: number
  ): readonly [number, number, number] => {
    const l = (lng * Math.PI) / 180,
      p = (lat * Math.PI) / 180;
    return [
      (radius + height) * Math.cos(p) * Math.cos(l),
      (radius + height) * Math.cos(p) * Math.sin(l),
      (radius + height) * Math.sin(p),
    ];
  };
  for (const offset of [0, 100]) {
    const oracle = createMeshQualityOracle(camera, () => 0);
    oracle.add(
      [
        world(0.03, 0, offset),
        world(0.04, 0, offset),
        world(0.03, 0.01, offset),
      ],
      ['a', 'b', 'c']
    );
    oracle.dense(8);
    oracle.probe(0.033, 0.003);
    expect(oracle.statistics.uncoveredProbes).toBe(0);
    expect(oracle.statistics.referenceProbes).toBe(1);
    expect(oracle.statistics.triangleProbes).toBe(45);
    if (offset === 0)
      expect(oracle.statistics.maximumPixels).toBeLessThan(target);
    else expect(oracle.statistics.maximumPixels).toBeGreaterThan(target);
    console.info(
      JSON.stringify({
        scenario: 'mesh-quality-oracle-control',
        offset,
        ...oracle.statistics,
      })
    );
  }
  const uncovered = createMeshQualityOracle(camera, () => 0);
  uncovered.probe(0, 0);
  expect(uncovered.statistics.uncoveredProbes).toBe(1);
  expect(uncovered.statistics.referenceProbes).toBe(0);
});

it('detects an unmatched split edge even when the shared endpoints agree', () => {
  const points = {
    a: [-0.2, -0.2],
    b: [0.02, -0.2],
    c: [0.02, 0.2],
    d: [-0.2, 0.2],
    e: [0.2, -0.2],
    f: [0.2, 0.2],
    m: [0.02, 0],
  } as const;
  const world = (
    key: keyof typeof points
  ): readonly [number, number, number] => {
    const [lng, lat] = points[key],
      l = (lng * Math.PI) / 180,
      p = (lat * Math.PI) / 180;
    return [
      radius * Math.cos(p) * Math.cos(l),
      radius * Math.cos(p) * Math.sin(l),
      radius * Math.sin(p),
    ];
  };
  for (const stitched of [false, true]) {
    const oracle = createMeshQualityOracle(
      { ...view, lng: 0, lat: 0 },
      () => 0
    );
    const triangles: (readonly [
      keyof typeof points,
      keyof typeof points,
      keyof typeof points,
    ])[] = [
      ...(stitched
        ? ([
            ['a', 'b', 'm'],
            ['a', 'm', 'd'],
            ['m', 'c', 'd'],
          ] as const)
        : ([
            ['a', 'b', 'c'],
            ['a', 'c', 'd'],
          ] as const)),
      ['b', 'e', 'm'],
      ['e', 'f', 'm'],
      ['f', 'c', 'm'],
    ];
    for (const keys of triangles)
      oracle.add([world(keys[0]), world(keys[1]), world(keys[2])], keys);
    const topology = oracle.topology();
    expect(topology.unpairedVisibleEdges).toBe(stitched ? 0 : 3);
    expect(topology.nonManifoldVisibleEdges).toBe(0);
    console.info(
      JSON.stringify({
        scenario: 'mesh-quality-topology-control',
        stitched,
        ...topology,
      })
    );
  }
});

for (const variant of ['scalar', 'simd'] as const)
  it.each(scenarios)(
    `measures independent dense terrain/triangle error for %s in ${variant}`,
    async (scenario) => {
      const core = await createCore(variant),
        terrain = createTerrain(core, 'sphere');
      const pole = scenario === 'north-pole' || scenario === 'south-pole';
      const bounds = pole
        ? { west: -180, east: 180, north: 90, south: -90 }
        : {
            west: scenario === 'dateline' ? 179.5 : 0,
            east: scenario === 'dateline' ? 180.5 : 1,
            north: 1,
            south: 0,
          };
      const size = pole ? 2 : 513;
      const values = new Float32Array(size * size),
        validity = new Uint8Array(values.length).fill(1);
      if (pole || scenario === 'parent' || scenario === 'previous')
        values.fill(37);
      if (scenario === 'parent-boundary') values.fill(-100);
      if (scenario === 'remote-spike' || scenario === 'dateline')
        values[values.length - 1] = 1000;
      if (scenario === 'remote-missing') validity[validity.length - 1] = 0;
      if (scenario === 'local-tent')
        for (let y = 0; y < size; ++y)
          for (let x = 0; x < size; ++x)
            values[y * size + x] =
              24 *
              Math.max(0, 1 - Math.abs(x - 64) / 16) *
              Math.max(0, 1 - Math.abs(y - 64) / 16);
      if (scenario === 'local-ridge')
        for (let y = 0; y < size; ++y)
          for (let x = 0; x < size; ++x)
            values[y * size + x] =
              1000 *
              Math.max(
                0,
                1 - Math.max(Math.abs(x - 64), Math.abs(y - 64)) / 32
              );
      if (scenario === 'local-missing') {
        values.fill(100);
        validity[64 * size + 96] = 0;
      }
      const grid: HeightGrid = {
        sourceId: 'quality',
        id: 'grid',
        revision: '1',
        verticalReference: 'sphere',
        unit: 'meters',
        tilingScheme: 'equirectangular',
        width: size,
        height: size,
        sampleLocation: 'nodes',
        halo: 0,
        bounds,
        values,
        validity,
      };
      const input: TerrainGridSet = {
        sourceId: 'quality',
        revision: '1',
        verticalReference: 'sphere',
        minimumMeters:
          scenario === 'parent-boundary'
            ? -100
            : scenario === 'local-ridge'
              ? -200
              : 0,
        maximumMeters:
          scenario === 'remote-missing' || scenario === 'local-ridge'
            ? 3000
            : 1000,
        retainPrevious: false,
        grids: [{ id: 'grid', parentId: null, level: 0, bounds, grid }],
      };
      const cameraView = {
        ...view,
        lng: scenario === 'dateline' ? 179.999 : view.lng,
        lat: pole ? (scenario === 'north-pole' ? 90 : -90) : view.lat,
      };
      const camera = createCamera(
        core,
        { ...cameraView, bearing: 0, pitch: 0 },
        view.width,
        view.height,
        view.fov
      );
      const childBounds = { ...bounds, west: 0.125 };
      const child = {
        ...grid,
        id: 'child',
        bounds: childBounds,
        width: 2,
        height: 2,
        values: new Float32Array(4).fill(100),
        validity: new Uint8Array(4).fill(1),
      };
      const reference = (lng: number, lat: number) =>
        scenario === 'parent-boundary' &&
        lng >= childBounds.west &&
        lng <= childBounds.east &&
        lat >= childBounds.south &&
        lat <= childBounds.north
          ? 100
          : referenceHeight(grid, lng, lat);
      const oracle = createMeshQualityOracle(cameraView, reference);
      const shared = new Map<
        string,
        { position: number[]; normal: number[]; pair: number[] }
      >();
      let sharedVertices = 0,
        maximumSharedPosition = 0,
        maximumSharedWorldPair = 0,
        maximumSharedNormal = 0,
        maximumVertexHeight = 0;
      let vertices = 0,
        triangles = 0;
      try {
        terrain.set(input);
        if (scenario === 'parent')
          terrain.set({
            ...input,
            revision: '2',
            grids: [
              ...input.grids,
              { id: 'child', parentId: 'grid', level: 1, bounds, grid: null },
            ],
          });
        if (scenario === 'parent-boundary')
          terrain.set({
            ...input,
            revision: '2',
            grids: [
              ...input.grids,
              {
                id: 'child',
                parentId: 'grid',
                level: 1,
                bounds: childBounds,
                grid: child,
              },
            ],
          });
        if (scenario === 'previous')
          terrain.set({
            ...input,
            revision: '2',
            retainPrevious: true,
            grids: [{ ...input.grids[0], grid: null }],
          });
        const sample = terrain.sample(
          new Float64Array([cameraView.lng, cameraView.lat])
        );
        expect(sample.heights[0]).toBeCloseTo(
          reference(cameraView.lng, cameraView.lat),
          9
        );
        expect(sample.statuses[0]).toBe(
          scenario === 'parent' ? 5 : scenario === 'previous' ? 4 : 1
        );
        if (scenario === 'local-missing') {
          const missing = terrain.sample(
            new Float64Array([96 / 512, 1 - 64 / 512])
          );
          expect([...missing.heights]).toEqual([0]);
          expect([...missing.statuses]).toEqual([2]);
        }
        const selected = selectTiles(
          camera,
          source,
          view.dpr,
          new Set(),
          { geometryErrorPixels: target, tileResolutionScale: 1 },
          0,
          terrain.native(),
          true
        );
        const edges = buildMeshEdges(
          selected.tiles,
          selected.gridZooms,
          'equirectangular',
          core
        );
        try {
          for (const [index, tile] of selected.tiles.entries()) {
            const mesh = createTileMesh(
              tile,
              selected.gridZooms[index],
              edges.get(tileKey(tile)),
              'equirectangular',
              core,
              0,
              terrain.native()
            );
            try {
              const attributes = mesh.vertices,
                count = attributes.length / RASTER_PLANES;
              const positions: (readonly [number, number, number])[] = [];
              const keys: string[] = [];
              vertices += count;
              triangles += mesh.indices.length / 3;
              for (let i = 0; i < count; ++i) {
                const position: readonly [number, number, number] = [
                  0, 1, 2,
                ].map(
                  (axis) =>
                    attributes[(8 + axis) * count + i] +
                    attributes[(11 + axis) * count + i]
                ) as [number, number, number];
                positions.push(position);
                const u = (tile.x + attributes[3 * count + i]) / 2 ** tile.z;
                const v = (tile.y + attributes[4 * count + i]) / 2 ** tile.z;
                const longitude = (u % 2) * 180 - 180,
                  latitude = 90 - v * 180;
                maximumVertexHeight = Math.max(
                  maximumVertexHeight,
                  Math.abs(
                    Math.hypot(...position) -
                      radius -
                      reference(longitude, latitude)
                  )
                );
                const key = v === 0 || v === 1 ? `pole:${v}` : `${u % 2}:${v}`;
                keys.push(key);
                const normal = [5, 6, 7].map(
                  (axis) => attributes[axis * count + i]
                );
                const pair = [8, 9, 10, 11, 12, 13].map(
                  (axis) => attributes[axis * count + i]
                );
                const previous = shared.get(key);
                if (previous) {
                  ++sharedVertices;
                  maximumSharedPosition = Math.max(
                    maximumSharedPosition,
                    ...position.map((value, axis) =>
                      Math.abs(value - previous.position[axis])
                    )
                  );
                  maximumSharedNormal = Math.max(
                    maximumSharedNormal,
                    ...normal.map((value, axis) =>
                      Math.abs(value - previous.normal[axis])
                    )
                  );
                  maximumSharedWorldPair = Math.max(
                    maximumSharedWorldPair,
                    ...pair.map((value, axis) =>
                      Math.abs(value - previous.pair[axis])
                    )
                  );
                } else
                  shared.set(key, { position: [...position], normal, pair });
              }
              const indices = mesh.indices;
              for (let i = 0; i < indices.length; i += 3)
                oracle.add(
                  [
                    positions[indices[i]],
                    positions[indices[i + 1]],
                    positions[indices[i + 2]],
                  ],
                  [keys[indices[i]], keys[indices[i + 1]], keys[indices[i + 2]]]
                );
            } finally {
              mesh.dispose();
            }
          }
        } finally {
          edges.dispose();
        }
        oracle.dense(4);
        for (const [lng, lat] of oracle.uniformDirections(128))
          oracle.probe(lng, lat);
        // Probe source knots and half-cell points independently of selected triangle locations.
        for (let y = 0; y <= 2 * (size - 1); ++y)
          for (let x = 0; x <= 2 * (size - 1); ++x)
            oracle.probe(
              bounds.west +
                ((bounds.east - bounds.west) * x) / (2 * (size - 1)),
              bounds.north -
                ((bounds.north - bounds.south) * y) / (2 * (size - 1))
            );
        const topology = oracle.topology();
        const report = {
          scenario: 'terrain-mesh-quality',
          variant,
          terrain: scenario,
          camera: cameraView,
          targetPixels: target,
          vertices,
          triangles,
          tiles: selected.tiles.length,
          gridLevels: [...new Set(selected.gridZooms)],
          geometryLimited: selected.geometryLimited,
          sharedVertices,
          maximumSharedPosition,
          maximumSharedWorldPair,
          maximumSharedNormal,
          maximumVertexHeight,
          heightsSha256: hash(values),
          maskSha256: hash(validity),
          topology,
          ...oracle.statistics,
        };
        console.info(JSON.stringify(report));
        expect.soft(vertices).toBeLessThanOrEqual(262144);
        expect.soft(triangles).toBeLessThanOrEqual(1048576);
        expect.soft(sharedVertices).toBeGreaterThan(0);
        expect.soft(maximumSharedPosition).toBe(0);
        expect.soft(maximumSharedWorldPair).toBe(0);
        expect.soft(maximumSharedNormal).toBe(0);
        // Splitting each world coordinate into two floats leaves well below a micrometre of radial error.
        expect.soft(maximumVertexHeight).toBeLessThan(1e-6);
        expect.soft(oracle.statistics.triangleProbes).toBeGreaterThan(0);
        expect.soft(oracle.statistics.referenceProbes).toBeGreaterThan(1000);
        expect.soft(oracle.statistics.uncoveredProbes).toBe(0);
        expect.soft(topology.unpairedVisibleEdges).toBe(0);
        expect.soft(topology.nonManifoldVisibleEdges).toBe(0);
        if (scenario === 'local-tent')
          expect.soft(oracle.statistics.maximumReferenceHeight).toBe(24);
        if (scenario === 'local-ridge')
          expect.soft(oracle.statistics.maximumReferenceHeight).toBe(1000);
        if (scenario === 'parent-boundary') {
          // Four weighted additions may differ from the constant by a few double ulps.
          expect
            .soft(Math.abs(oracle.statistics.minimumReferenceHeight + 100))
            .toBeLessThanOrEqual(8 * Number.EPSILON * 100);
          expect
            .soft(Math.abs(oracle.statistics.maximumReferenceHeight - 100))
            .toBeLessThanOrEqual(8 * Number.EPSILON * 100);
        }
        if (scenario === 'local-missing') {
          expect.soft(oracle.statistics.minimumReferenceHeight).toBe(0);
          expect
            .soft(Math.abs(oracle.statistics.maximumReferenceHeight - 100))
            .toBeLessThanOrEqual(8 * Number.EPSILON * 100);
        }
        if (!selected.geometryLimited)
          expect
            .soft(oracle.statistics.maximumPixels)
            .toBeLessThanOrEqual(target);
        if (scenario === 'flat')
          expect.soft(selected.geometryLimited).toBe(false);
        if (
          scenario === 'local-missing' ||
          scenario === 'local-ridge' ||
          scenario === 'parent-boundary' ||
          pole
        )
          expect.soft(selected.geometryLimited).toBe(true);
      } finally {
        camera.dispose();
        terrain.dispose();
      }
      expect(core.getMeshMemory()).toEqual({ meshes: 0, exclusiveBytes: 0 });
      expect(core.getHeightGridMemory()).toEqual({
        descriptors: 0,
        descriptorBytes: 0,
        ownedPayloadBytes: 0,
        sharedPayloadReferenceBytes: 0,
      });
      expect(core.getElevationMemory().currentBytes).toBe(0);
    }
  );

it.each(['scalar', 'simd'] as const)(
  'reuses the four DEM node slopes throughout a dense %s mesh within one input cell',
  async (variant) => {
    const core = await createCore(variant);
    const terrain = createTerrain(core, 'sphere');
    let mesh = 0;
    try {
      terrain.set({
        sourceId: 'dem',
        id: 'hill',
        revision: '1',
        unit: 'meters',
        verticalReference: 'sphere',
        tilingScheme: 'web-mercator',
        sampleLocation: 'nodes',
        halo: 0,
        width: 3,
        height: 3,
        bounds: { west: -2, east: 2, north: 2, south: -2 },
        values: new Float32Array([5, 12, 17, 6, 14, 26, 8, 18, 64]),
        validity: new Uint8Array(9).fill(1),
      });
      core.setHeightObservation(true);
      const before = core.getHeightStatistics();
      mesh = core.api.gm_mesh_create(
        TILING_EQUIRECTANGULAR,
        10,
        1025,
        513,
        15,
        0,
        0,
        0,
        terrain.native()
      );
      expect(mesh).toBeGreaterThan(0);
      const after = core.getHeightStatistics();
      expect(
        after.terrainFullSamples - before.terrainFullSamples
      ).toBeGreaterThan(2000);
      expect(after.gradientNodes - before.gradientNodes).toBe(8);
    } finally {
      core.api.gm_mesh_destroy(mesh);
      terrain.dispose();
    }
  }
);
