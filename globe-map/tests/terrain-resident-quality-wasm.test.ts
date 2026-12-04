// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { collectResidentQualityCase } from './terrain-resident-quality-wasm-driver.ts';

// Fresh production owners at each quality: no0.075 result is an expected truth.
for (const variant of ['scalar', 'simd'] as const)
  it.each([0.075, 0.25, 0.5])(
    `connects ${variant} resident geometry to independent references at quality%s`,
    async (quality) => {
      const result = await collectResidentQualityCase(variant, quality);
      // Preserve observations before an assertion; failed/limited cases stay visible.
      console.info(
        JSON.stringify({
          scenario: 'resident-quality-native-bridge',
          ...result,
        })
      );
      expect(result.variant).toBe(variant);
      expect(result.quality).toBe(quality);
      expect(result.effective).toEqual(result.requested);
      expect(result.requested).toEqual({
        lng: 0.125,
        lat: 0.875,
        z: 20000,
        bearing: 0,
        pitch: 0,
        width: 1000,
        height: 800,
        fov: 45,
        radius: 6378137,
        near: 0.1,
        far: 2 * 6378137 + 20000 + 2 * 500,
      });
      const inputHashes = [
        new Uint8Array(new Float32Array(4).fill(500).buffer),
        new Uint8Array(4).fill(1),
      ].map((bytes) => createHash('sha256').update(bytes).digest('hex'));
      expect(result.input.before).toEqual(inputHashes);
      expect(result.input.after).toEqual(inputHashes);
      expect(result.metadata.patches).toBeGreaterThan(0);
      expect(result.metadata.patches).toBeLessThanOrEqual(256);
      expect(result.metadata.selected).toBe(result.metadata.patches);
      expect(result.metadata.vertices).toBeLessThanOrEqual(262144);
      expect(result.metadata.triangles).toBeGreaterThan(0);
      expect(result.metadata.triangles).toBeLessThanOrEqual(1048576);
      expect(result.metadata.indices).toBe(3 * result.metadata.triangles);
      expect(typeof result.metadata.limited).toBe('boolean');
      expect(result.patches).toHaveLength(result.metadata.patches);
      expect(new Set(result.patches.map((p) => p.identity)).size).toBe(
        result.metadata.patches
      );
      expect(result.patches.reduce((sum, p) => sum + p.vertices, 0)).toBe(
        result.metadata.vertices
      );
      expect(result.patches.reduce((sum, p) => sum + p.indices, 0)).toBe(
        result.metadata.indices
      );
      expect(
        result.patches.every(
          (p) => p.tuple.length === 4 && p.tuple[0] >= 0 && p.tuple[0] <= 22
        )
      ).toBe(true);
      expect(result.surfaceInfo[1]).toBe(result.metadata.patches);
      expect(result.surfaceInfo[2]).toBe(result.metadata.triangles);
      expect(result.releasedGeometry).toEqual([0, 0, 0, 0]);
      expect(result.points.rawAfter).toEqual(result.points.rawBefore);
      expect(result.points.rawBefore.map((p) => p.id)).toEqual([
        'clamp',
        'relative',
        'absolute',
      ]);
      for (const p of result.points.rawBefore) {
        expect(p.current).toEqual({ lng: 0.125, lat: 0.875, z: 100 });
        expect(p.target).toEqual(p.current);
        expect(p.timestampMs).toBe(0);
      }
      expect(result.points.unchangedResolution).toBe(0);
      const [clamp, relative, absolute] = result.points.heights;
      expect(result.points.heights.map((p) => p.placement.mode)).toEqual([
        'clamp-to-terrain',
        'relative-to-terrain',
        'absolute',
      ]);
      for (const p of result.points.heights) {
        expect(p.status).toBe('resolved');
        expect(p.position).not.toBeNull();
        if (!p.position) throw new Error('A fixture height did not resolve.');
        expect(p.position.lng).toBe(0.125);
        expect(p.position.lat).toBe(0.875);
        expect(Number.isFinite(p.position.z)).toBe(true);
      }
      if (!clamp.position || !relative.position || !absolute.position)
        throw new Error('Missing fixture positions.');
      expect(relative.position.z).toBe(clamp.position.z + 100);
      expect(absolute.position.z).toBe(100);
      expect(result.points.heightErrors).toEqual({
        clampMinus500Meters: clamp.position.z - 500,
        relativeMinus600Meters: relative.position.z - 600,
        absoluteMinus100Meters: 0,
      });
      // The base runs all native preparation and public state checks above, but
      // does not publish independent geometry/reference observations yet.
      expect(
        result.reference,
        'independent resident reference observation is missing'
      ).not.toBeNull();
      if (!result.reference)
        throw new Error(
          'Independent resident reference observation is missing.'
        );
      const reference = result.reference;
      expect(reference.sharedVertices).toBeGreaterThan(0);
      expect(reference.maximumSharedPosition).toBe(0);
      expect(reference.maximumSharedHighLow).toBe(0);
      expect(reference.maximumSharedNormal).toBe(0);
      expect(Number.isFinite(reference.maximumSharedGroundDistance)).toBe(true);
      // Retain the existing canonical high/low vertex check, not a picking epsilon.
      expect(reference.maximumVertexHeight).toBeLessThan(1e-6);
      expect(reference.topology.unpairedVisibleEdges).toBe(0);
      expect(reference.topology.nonManifoldVisibleEdges).toBe(0);
      expect(reference.latticeDirections).toBe(129 * 129);
      expect(reference.drawing.referenceProbes).toBeGreaterThan(1000);
      expect(reference.drawing.triangleProbes).toBeGreaterThan(0);
      expect(reference.drawing.uncoveredProbes).toBe(0);
      expect(Number.isFinite(reference.drawing.maximumPixels)).toBe(true);
      expect(Number.isFinite(reference.drawing.maximumRadialMeters)).toBe(true);
      if (!result.metadata.limited)
        expect(reference.drawing.maximumPixels).toBeLessThanOrEqual(quality);
      expect(reference.rays.map((r) => r.pixel)).toEqual([
        [500, 400],
        [370, 344],
        [630, 456],
        [-1, 400],
        [1001, 400],
      ]);
      let interiorProbes = 0;
      for (const [index, sample] of reference.rays.entries()) {
        if (index >= 3) {
          expect(sample.ray).toBeNull();
          expect(sample.publicPick).toBeNull();
          expect(sample.nativeHit).toBeNull();
          expect(sample.testedTriangles).toBe(0);
          expect(sample.candidates).toEqual([]);
          continue;
        }
        expect(sample.ray).not.toBeNull();
        expect(sample.sphere).not.toBeNull();
        expect(sample.publicPick).not.toBeNull();
        expect(sample.publicWorld).not.toBeNull();
        expect(sample.nativeHit).not.toBeNull();
        expect(sample.testedTriangles).toBe(result.metadata.triangles);
        expect(
          Object.values(sample.classifications).reduce((sum, n) => sum + n, 0)
        ).toBe(result.metadata.triangles);
        expect(sample.candidates.length).toBe(sample.classifications.hit);
        expect(sample.candidates.length).toBeGreaterThan(0);
        expect(sample.nearestDistance).not.toBeNull();
        expect(sample.exactNearest.length).toBeGreaterThan(0);
        if (
          !sample.ray ||
          !sample.nativeHit ||
          !sample.sphere ||
          sample.nearestDistance === null
        )
          throw new Error('Incomplete in-viewport sample.');
        const nearest = Math.min(
          ...sample.candidates.map((c) => c.hit.distance)
        );
        expect(sample.nearestDistance).toBe(nearest);
        const competitors = sample.candidates
          .map((c) => c.hit.distance)
          .filter((d) => d > nearest);
        expect(sample.nextDistinctDistance).toBe(
          competitors.length ? Math.min(...competitors) : null
        );
        expect(sample.gap).toBe(
          sample.nextDistinctDistance === null
            ? null
            : sample.nextDistinctDistance - nearest
        );
        if (
          sample.candidates.some(
            (c) => c.hit.distance === nearest && c.hit.location === 'interior'
          )
        )
          interiorProbes++;
        for (const candidate of sample.candidates) {
          expect(Number.isFinite(candidate.hit.distance)).toBe(true);
          expect(candidate.hit.distance).toBeGreaterThanOrEqual(
            sample.ray.minimumDistance
          );
          expect(candidate.hit.distance).toBeLessThanOrEqual(
            sample.ray.maximumDistance
          );
        }
        expect(sample.errors).not.toBeNull();
        expect(sample.publicErrors).not.toBeNull();
        if (!sample.errors || !sample.publicErrors)
          throw new Error('Missing diagnostic position errors.');
        expect(
          [
            ...Object.values(sample.errors),
            ...Object.values(sample.publicErrors),
          ].every(Number.isFinite)
        ).toBe(true);
        expect(sample.nativeHit.every(Number.isFinite)).toBe(true);
      }
      expect(interiorProbes).toBeGreaterThan(0);
      expect(reference.pickingNumericalGuarantee).toBe(
        'NOT_CLAIMED_DIFFERENCES_RECORDED'
      );
    }
  );

// The nonconstant fixture is fixed before execution; no measured quality/counts
// choose its coordinates, probes or acceptance conditions.
for (const variant of ['scalar', 'simd'] as const)
  it.each([0.075, 0.25, 0.5])(
    `connects ${variant} local-tent resident geometry to independent references at quality%s`,
    async (quality) => {
      const result = await collectResidentQualityCase(
        variant,
        quality,
        'local-tent'
      );
      console.info(
        JSON.stringify({
          scenario: 'resident-quality-native-local-tent',
          ...result,
        })
      );
      const values = new Float32Array(513 * 513);
      for (let y = 0; y < 513; y++)
        for (let x = 0; x < 513; x++)
          values[y * 513 + x] =
            24 *
            Math.max(0, 1 - Math.abs(x - 64) / 16) *
            Math.max(0, 1 - Math.abs(y - 64) / 16);
      const expectedInput = [
        new Uint8Array(values.buffer),
        new Uint8Array(values.length).fill(1),
      ].map((bytes) => createHash('sha256').update(bytes).digest('hex'));
      // RED must reach successful native execution, then expose the unconnected input.
      expect(
        result.input.before,
        'local-tent513 input is not connected'
      ).toEqual(expectedInput);
      expect(result.input.after).toEqual(expectedInput);
      expect(result.input.terrainSet).toEqual({
        sourceId: 'summary-display',
        revision: '1',
        verticalReference: 'sphere',
        minimumMeters: 0,
        maximumMeters: 1000,
        retainPrevious: false,
        grids: [
          {
            id: 'grid',
            parentId: null,
            level: 0,
            bounds: { west: 0, north: 1, east: 1, south: 0 },
            grid: {
              sourceId: 'summary-display',
              id: 'grid',
              revision: '1',
              verticalReference: 'sphere',
              unit: 'meters',
              tilingScheme: 'equirectangular',
              width: 513,
              height: 513,
              sampleLocation: 'nodes',
              halo: 0,
              bounds: { west: 0, north: 1, east: 1, south: 0 },
            },
          },
        ],
      });
      expect(result.variant).toBe(variant);
      expect(result.quality).toBe(quality);
      expect(result.effective).toEqual(result.requested);
      expect(result.requested).toEqual({
        lng: 0.125,
        lat: 0.875,
        z: 20000,
        bearing: 0,
        pitch: 0,
        width: 1000,
        height: 800,
        fov: 45,
        radius: 6378137,
        near: 0.1,
        far: 2 * 6378137 + 20000 + 2 * 500,
      });
      expect(result.metadata.patches).toBeGreaterThan(0);
      expect(result.metadata.patches).toBeLessThanOrEqual(256);
      expect(result.metadata.selected).toBe(result.metadata.patches);
      expect(result.metadata.vertices).toBeLessThanOrEqual(262144);
      expect(result.metadata.triangles).toBeGreaterThan(0);
      expect(result.metadata.triangles).toBeLessThanOrEqual(1048576);
      expect(result.metadata.indices).toBe(result.metadata.triangles * 3);
      expect(typeof result.metadata.limited).toBe('boolean');
      expect(result.patches).toHaveLength(result.metadata.patches);
      expect(new Set(result.patches.map((p) => p.identity)).size).toBe(
        result.metadata.patches
      );
      expect(result.patches.reduce((s, p) => s + p.vertices, 0)).toBe(
        result.metadata.vertices
      );
      expect(result.patches.reduce((s, p) => s + p.indices, 0)).toBe(
        result.metadata.indices
      );
      expect(
        result.patches.every(
          (p) => p.tuple.length === 4 && p.tuple[0] >= 0 && p.tuple[0] <= 22
        )
      ).toBe(true);
      expect(result.surfaceInfo[1]).toBe(result.metadata.patches);
      expect(result.surfaceInfo[2]).toBe(result.metadata.triangles);
      expect(result.releasedGeometry).toEqual([0, 0, 0, 0]);
      expect(result.points.rawAfter).toEqual(result.points.rawBefore);
      expect(result.points.rawBefore.map((p) => p.id)).toEqual([
        'clamp',
        'relative',
        'absolute',
      ]);
      for (const raw of result.points.rawBefore) {
        expect(raw.current).toEqual({ lng: 0.125, lat: 0.875, z: 100 });
        expect(raw.target).toEqual(raw.current);
        expect(raw.timestampMs).toBe(0);
      }
      expect(result.points.unchangedResolution).toBe(0);
      expect(result.points.heights.map((p) => p.placement.mode)).toEqual([
        'clamp-to-terrain',
        'relative-to-terrain',
        'absolute',
      ]);
      for (const height of result.points.heights) {
        expect(height.status).toBe('resolved');
        expect(height.position).not.toBeNull();
        if (!height.position)
          throw new Error('Missing local-tent fixture height.');
        expect(height.position.lng).toBe(0.125);
        expect(height.position.lat).toBe(0.875);
        expect(Number.isFinite(height.position.z)).toBe(true);
      }
      const [clamp, relative, absolute] = result.points.heights;
      if (!clamp.position || !relative.position || !absolute.position)
        throw new Error('Missing local-tent positions.');
      expect(relative.position.z).toBe(clamp.position.z + 100);
      expect(absolute.position.z).toBe(100);
      expect(result.points.heightErrors).toEqual({
        clampMinus24Meters: clamp.position.z - 24,
        relativeMinus124Meters: relative.position.z - 124,
        absoluteMinus100Meters: 0,
      });
      const reference = result.reference;
      expect(reference).not.toBeNull();
      if (!reference)
        throw new Error('Missing independent local-tent reference.');
      expect(reference.sharedVertices).toBeGreaterThan(0);
      expect(reference.maximumSharedPosition).toBe(0);
      expect(reference.maximumSharedHighLow).toBe(0);
      expect(reference.maximumSharedNormal).toBe(0);
      expect(Number.isFinite(reference.maximumSharedGroundDistance)).toBe(true);
      // Existing canonical drawing vertex criterion; not a new picking epsilon.
      expect(reference.maximumVertexHeight).toBeLessThan(1e-6);
      expect(reference.topology.unpairedVisibleEdges).toBe(0);
      expect(reference.topology.nonManifoldVisibleEdges).toBe(0);
      expect(reference.latticeDirections).toBe(129 * 129);
      expect(reference.drawing.referenceProbes).toBeGreaterThan(1000);
      expect(reference.drawing.triangleProbes).toBeGreaterThan(0);
      expect(reference.drawing.uncoveredProbes).toBe(0);
      expect(Number.isFinite(reference.drawing.maximumPixels)).toBe(true);
      expect(Number.isFinite(reference.drawing.maximumRadialMeters)).toBe(true);
      if (!result.metadata.limited)
        expect(reference.drawing.maximumPixels).toBeLessThanOrEqual(quality);
      expect(reference.rays.map((r) => r.pixel)).toEqual([
        [500, 400],
        [370, 344],
        [630, 456],
        [-1, 400],
        [1001, 400],
      ]);
      let interiors = 0;
      for (const [index, sample] of reference.rays.entries()) {
        // The analytic constant-radius sphere is deliberately absent for all tent rays.
        expect(sample.sphere).toBeNull();
        if (index >= 3) {
          expect(sample.ray).toBeNull();
          expect(sample.publicPick).toBeNull();
          expect(sample.publicWorld).toBeNull();
          expect(sample.nativeHit).toBeNull();
          expect(sample.testedTriangles).toBe(0);
          expect(sample.candidates).toEqual([]);
          continue;
        }
        expect(sample.ray).not.toBeNull();
        expect(sample.nativeHit).not.toBeNull();
        expect(sample.publicPick).not.toBeNull();
        expect(sample.publicWorld).not.toBeNull();
        if (
          !sample.ray ||
          !sample.nativeHit ||
          !sample.publicPick ||
          !sample.publicWorld
        )
          throw new Error('Incomplete local-tent ray.');
        expect(sample.testedTriangles).toBe(result.metadata.triangles);
        expect(
          Object.values(sample.classifications).reduce((s, n) => s + n, 0)
        ).toBe(result.metadata.triangles);
        expect(sample.candidates.length).toBe(sample.classifications.hit);
        expect(sample.candidates.length).toBeGreaterThan(0);
        const nearest = Math.min(
          ...sample.candidates.map((c) => c.hit.distance)
        );
        expect(sample.nearestDistance).toBe(nearest);
        expect(sample.exactNearest).toEqual(
          sample.candidates
            .filter((c) => c.hit.distance === nearest)
            .map((c) => ({ identity: c.identity, triangle: c.triangle }))
        );
        const competitors = sample.candidates
          .map((c) => c.hit.distance)
          .filter((d) => d > nearest);
        expect(sample.nextDistinctDistance).toBe(
          competitors.length ? Math.min(...competitors) : null
        );
        expect(sample.gap).toBe(
          sample.nextDistinctDistance === null
            ? null
            : sample.nextDistinctDistance - nearest
        );
        if (
          sample.candidates.some(
            (c) => c.hit.distance === nearest && c.hit.location === 'interior'
          )
        )
          interiors++;
        for (const candidate of sample.candidates) {
          expect(Number.isFinite(candidate.hit.distance)).toBe(true);
          expect(candidate.hit.distance).toBeGreaterThanOrEqual(
            sample.ray.minimumDistance
          );
          expect(candidate.hit.distance).toBeLessThanOrEqual(
            sample.ray.maximumDistance
          );
        }
        const { lng, lat, z } = sample.publicPick;
        // Compare public height at its own returned lng/lat, not at the input camera centre.
        expect(lng > 0 && lng < 1 && lat > 0 && lat < 1).toBe(true);
        const expectedHeight =
          24 *
          Math.max(0, 1 - Math.abs(lng * 512 - 64) / 16) *
          Math.max(0, 1 - Math.abs((1 - lat) * 512 - 64) / 16);
        expect(sample.publicErrors).toMatchObject({
          tentHeightMeters: expectedHeight,
          heightMinusTentMeters: z - expectedHeight,
        });
        expect(sample.publicErrors).not.toHaveProperty('worldToSphereMeters');
        expect(sample.errors).not.toHaveProperty('nativeToSphereWorldMeters');
        expect(sample.errors).not.toHaveProperty(
          'referenceToSphereWorldMeters'
        );
        expect(sample.errors).not.toBeNull();
        expect(sample.publicErrors).not.toBeNull();
        if (!sample.errors || !sample.publicErrors)
          throw new Error('Missing local-tent diagnostic differences.');
        expect(
          [
            ...Object.values(sample.errors),
            ...Object.values(sample.publicErrors),
          ].every(Number.isFinite)
        ).toBe(true);
        expect(sample.nativeHit.every(Number.isFinite)).toBe(true);
      }
      expect(interiors).toBeGreaterThan(0);
      expect(reference.pickingNumericalGuarantee).toBe(
        'NOT_CLAIMED_DIFFERENCES_RECORDED'
      );
    }
  );

// One predeclared table, shared assertions, and separate names for six-case execution.
// No previous maxZoom14 counts/limited flags are requirements for these0..22 owners.
const adverseFixtures = [
  {
    fixture: 'local-ridge',
    minimum: -200,
    maximum: 3000,
    centre: 1000,
    sourceStatus: 1,
    surfaceStatus: 'valid',
    probes: [
      [64, 64, 1000, 1],
      [64.5, 64.5, 976.5625, 1],
    ],
  },
  {
    fixture: 'local-missing',
    minimum: 0,
    maximum: 1000,
    centre: 100,
    sourceStatus: 1,
    surfaceStatus: 'valid',
    probes: [
      [64, 64, 100, 1],
      [96, 64, 0, 2],
      [95, 64, 100, 1],
      [96, 63, 100, 1],
      [95.5, 64, 0, 2],
      [96.5, 64, 0, 2],
      [96, 64.5, 0, 2],
    ],
  },
  {
    fixture: 'parent',
    minimum: 0,
    maximum: 1000,
    centre: 37,
    sourceStatus: 5,
    surfaceStatus: 'parent',
    probes: [[64, 64, 37, 5]],
  },
  {
    fixture: 'previous',
    minimum: 0,
    maximum: 1000,
    centre: 37,
    sourceStatus: 4,
    surfaceStatus: 'previous',
    probes: [[64, 64, 37, 4]],
  },
] as const;
for (const definition of adverseFixtures)
  for (const variant of ['scalar', 'simd'] as const)
    it.each([0.075, 0.25, 0.5])(
      `connects ${variant} ${definition.fixture} adverse resident reference at quality%s`,
      async (quality) => {
        const result = await collectResidentQualityCase(
          variant,
          quality,
          definition.fixture
        );
        console.info(
          JSON.stringify({
            scenario: 'resident-quality-native-adverse',
            fixture: definition.fixture,
            ...result,
          })
        );
        const values = new Float32Array(513 * 513),
          mask = new Uint8Array(values.length).fill(1);
        if (definition.fixture === 'local-ridge') {
          for (let y = 0; y < 513; y++)
            for (let x = 0; x < 513; x++)
              values[y * 513 + x] =
                1000 *
                Math.max(
                  0,
                  1 - Math.max(Math.abs(x - 64), Math.abs(y - 64)) / 32
                );
        } else values.fill(definition.centre);
        if (definition.fixture === 'local-missing') mask[64 * 513 + 96] = 0;
        const hashes = [new Uint8Array(values.buffer), mask].map((bytes) =>
          createHash('sha256').update(bytes).digest('hex')
        );
        expect(
          result.input.before,
          'adverse fixture input is not connected'
        ).toEqual(hashes);
        expect(result.input.after).toEqual(hashes);
        expect(result.variant).toBe(variant);
        expect(result.quality).toBe(quality);
        expect(result.requested).toEqual({
          lng: 0.125,
          lat: 0.875,
          z: 20000,
          bearing: 0,
          pitch: 0,
          width: 1000,
          height: 800,
          fov: 45,
          radius: 6378137,
          near: 0.1,
          far: 2 * 6378137 + 20000 + 2 * 500,
        });
        expect(result.effective).toEqual(result.requested);
        const history = result.input.terrainHistory;
        expect(history).toBeDefined();
        if (!history) throw new Error('Missing submitted terrain history.');
        const header = {
          sourceId: 'summary-display',
          id: 'grid',
          revision: '1',
          verticalReference: 'sphere',
          unit: 'meters',
          tilingScheme: 'equirectangular',
          width: 513,
          height: 513,
          sampleLocation: 'nodes',
          halo: 0,
          bounds: { west: 0, north: 1, east: 1, south: 0 },
        };
        const initial = {
          sourceId: 'summary-display',
          revision: '1',
          verticalReference: 'sphere',
          minimumMeters: definition.minimum,
          maximumMeters: definition.maximum,
          retainPrevious: false,
          grids: [
            {
              id: 'grid',
              parentId: null,
              level: 0,
              bounds: header.bounds,
              grid: header,
            },
          ],
        };
        const expectedHistory =
          definition.fixture === 'parent'
            ? [
                initial,
                {
                  ...initial,
                  revision: '2',
                  grids: [
                    ...initial.grids,
                    {
                      id: 'child',
                      parentId: 'grid',
                      level: 1,
                      bounds: header.bounds,
                      grid: null,
                    },
                  ],
                },
              ]
            : definition.fixture === 'previous'
              ? [
                  initial,
                  {
                    ...initial,
                    revision: '2',
                    retainPrevious: true,
                    grids: [{ ...initial.grids[0], grid: null }],
                  },
                ]
              : [initial];
        expect(history).toEqual(expectedHistory);
        expect(result.terrainProbes).toEqual(
          definition.probes.map(([x, y, height, status]) => ({
            position: [x / 512, 1 - y / 512],
            referenceHeight: height,
            nativeHeight: height,
            status,
          }))
        );
        // Explicit ridge diagonal value distinguishes the sampled bilinear surface
        // from the tempting but different continuous max formula(984.375m here).
        if (definition.fixture === 'local-ridge')
          expect(result.terrainProbes?.[1].referenceHeight).toBe(976.5625);
        expect(result.metadata.patches).toBeGreaterThan(0);
        expect(result.metadata.patches).toBeLessThanOrEqual(256);
        expect(result.metadata.selected).toBe(result.metadata.patches);
        expect(result.metadata.vertices).toBeLessThanOrEqual(262144);
        expect(result.metadata.triangles).toBeGreaterThan(0);
        expect(result.metadata.triangles).toBeLessThanOrEqual(1048576);
        expect(result.metadata.indices).toBe(result.metadata.triangles * 3);
        expect(typeof result.metadata.limited).toBe('boolean');
        expect(result.patches).toHaveLength(result.metadata.patches);
        expect(new Set(result.patches.map((p) => p.identity)).size).toBe(
          result.metadata.patches
        );
        expect(result.patches.reduce((s, p) => s + p.vertices, 0)).toBe(
          result.metadata.vertices
        );
        expect(result.patches.reduce((s, p) => s + p.indices, 0)).toBe(
          result.metadata.indices
        );
        expect(
          result.patches.every(
            (p) => p.tuple.length === 4 && p.tuple[0] >= 0 && p.tuple[0] <= 22
          )
        ).toBe(true);
        expect(result.surfaceInfo[1]).toBe(result.metadata.patches);
        expect(result.surfaceInfo[2]).toBe(result.metadata.triangles);
        expect(result.releasedGeometry).toEqual([0, 0, 0, 0]);
        expect(result.points.rawBefore.map((p) => p.id)).toEqual([
          'clamp',
          'relative',
          'absolute',
        ]);
        expect(result.points.rawAfter).toEqual(result.points.rawBefore);
        for (const raw of result.points.rawBefore) {
          expect(raw.current).toEqual({ lng: 0.125, lat: 0.875, z: 100 });
          expect(raw.target).toEqual(raw.current);
          expect(raw.timestampMs).toBe(0);
        }
        expect(result.points.unchangedResolution).toBe(0);
        expect(result.points.heights.map((p) => p.placement.mode)).toEqual([
          'clamp-to-terrain',
          'relative-to-terrain',
          'absolute',
        ]);
        for (const height of result.points.heights) {
          expect(height.status).toBe('resolved');
          expect(height.position).not.toBeNull();
          if (!height.position) throw new Error('Missing fixture placement.');
          expect(height.position.lng).toBe(0.125);
          expect(height.position.lat).toBe(0.875);
          expect(Number.isFinite(height.position.z)).toBe(true);
        }
        const [clamp, relative, absolute] = result.points.heights;
        if (!clamp.position || !relative.position || !absolute.position)
          throw new Error('Missing fixed positions.');
        expect(clamp.surfaceStatus).toBe(definition.surfaceStatus);
        expect(relative.surfaceStatus).toBe(definition.surfaceStatus);
        expect(absolute.surfaceStatus).toBeNull();
        expect(relative.position.z).toBe(clamp.position.z + 100);
        expect(absolute.position.z).toBe(100);
        expect(result.points.heightErrors).toEqual({
          referenceHeightMeters: definition.centre,
          clampMinusReferenceMeters: clamp.position.z - definition.centre,
          relativeMinusReferencePlus100Meters:
            relative.position.z - (definition.centre + 100),
          absoluteMinus100Meters: 0,
        });
        const reference = result.reference;
        expect(reference).not.toBeNull();
        if (!reference) throw new Error('Missing independent reference.');
        expect(reference.sharedVertices).toBeGreaterThan(0);
        expect(reference.maximumSharedPosition).toBe(0);
        expect(reference.maximumSharedHighLow).toBe(0);
        expect(reference.maximumSharedNormal).toBe(0);
        expect(Number.isFinite(reference.maximumSharedGroundDistance)).toBe(
          true
        );
        // Preserve the existing drawing-only bound; no new picking tolerance.
        expect(reference.maximumVertexHeight).toBeLessThan(1e-6);
        expect(reference.topology.unpairedVisibleEdges).toBe(0);
        expect(reference.topology.nonManifoldVisibleEdges).toBe(0);
        expect(reference.latticeDirections).toBe(129 * 129);
        expect(reference.drawing.referenceProbes).toBeGreaterThan(1000);
        expect(reference.drawing.triangleProbes).toBeGreaterThan(0);
        expect(reference.drawing.uncoveredProbes).toBe(0);
        expect(Number.isFinite(reference.drawing.maximumPixels)).toBe(true);
        expect(Number.isFinite(reference.drawing.maximumRadialMeters)).toBe(
          true
        );
        if (!result.metadata.limited)
          expect(reference.drawing.maximumPixels).toBeLessThanOrEqual(quality);
        // Independent expected input interpolation at arbitrary public lng/lat.
        const expectedHeight = (lng: number, lat: number) => {
          if (lng < 0 || lng > 1 || lat < 0 || lat > 1) return 0;
          const x = lng * 512,
            y = (1 - lat) * 512,
            ix = Math.min(511, Math.floor(x)),
            iy = Math.min(511, Math.floor(y)),
            fx = x - ix,
            fy = y - iy;
          const taps = [
            [iy * 513 + ix, (1 - fx) * (1 - fy)],
            [iy * 513 + ix + 1, fx * (1 - fy)],
            [(iy + 1) * 513 + ix, (1 - fx) * fy],
            [(iy + 1) * 513 + ix + 1, fx * fy],
          ];
          if (taps.some(([index, weight]) => weight !== 0 && !mask[index]))
            return 0;
          return taps.reduce(
            (sum, [index, weight]) => sum + weight * values[index],
            0
          );
        };
        expect(reference.rays.map((r) => r.pixel)).toEqual([
          [500, 400],
          [370, 344],
          [630, 456],
          [-1, 400],
          [1001, 400],
        ]);
        let interiors = 0;
        for (const [index, sample] of reference.rays.entries()) {
          expect(sample.sphere).toBeNull();
          if (index >= 3) {
            expect(sample.ray).toBeNull();
            expect(sample.publicPick).toBeNull();
            expect(sample.publicWorld).toBeNull();
            expect(sample.nativeHit).toBeNull();
            expect(sample.testedTriangles).toBe(0);
            expect(sample.candidates).toEqual([]);
            continue;
          }
          expect(sample.ray).not.toBeNull();
          expect(sample.nativeHit).not.toBeNull();
          expect(sample.publicPick).not.toBeNull();
          expect(sample.publicWorld).not.toBeNull();
          if (
            !sample.ray ||
            !sample.nativeHit ||
            !sample.publicPick ||
            !sample.publicWorld
          )
            throw new Error('Incomplete fixed ray.');
          expect(sample.testedTriangles).toBe(result.metadata.triangles);
          expect(
            Object.values(sample.classifications).reduce((s, n) => s + n, 0)
          ).toBe(result.metadata.triangles);
          expect(sample.candidates.length).toBe(sample.classifications.hit);
          expect(sample.candidates.length).toBeGreaterThan(0);
          const nearest = Math.min(
            ...sample.candidates.map((c) => c.hit.distance)
          );
          expect(sample.nearestDistance).toBe(nearest);
          expect(sample.exactNearest).toEqual(
            sample.candidates
              .filter((c) => c.hit.distance === nearest)
              .map((c) => ({ identity: c.identity, triangle: c.triangle }))
          );
          const competitors = sample.candidates
            .map((c) => c.hit.distance)
            .filter((d) => d > nearest);
          expect(sample.nextDistinctDistance).toBe(
            competitors.length ? Math.min(...competitors) : null
          );
          expect(sample.gap).toBe(
            sample.nextDistinctDistance === null
              ? null
              : sample.nextDistinctDistance - nearest
          );
          if (
            sample.candidates.some(
              (c) => c.hit.distance === nearest && c.hit.location === 'interior'
            )
          )
            interiors++;
          for (const candidate of sample.candidates) {
            expect(Number.isFinite(candidate.hit.distance)).toBe(true);
            expect(candidate.hit.distance).toBeGreaterThanOrEqual(
              sample.ray.minimumDistance
            );
            expect(candidate.hit.distance).toBeLessThanOrEqual(
              sample.ray.maximumDistance
            );
          }
          expect(sample.errors).not.toBeNull();
          expect(sample.publicErrors).not.toBeNull();
          if (!sample.errors || !sample.publicErrors)
            throw new Error('Missing diagnostic errors.');
          const { lng, lat, z } = sample.publicPick;
          expect(lng > 0 && lng < 1 && lat > 0 && lat < 1).toBe(true);
          const height = expectedHeight(lng, lat);
          expect(sample.publicErrors).toMatchObject({
            referenceHeightMeters: height,
            heightMinusReferenceMeters: z - height,
          });
          expect(sample.errors).toMatchObject({
            nativeRadialMinusReferenceMeters:
              sample.nativeHit[4] -
              expectedHeight(sample.nativeHit[5], sample.nativeHit[6]),
          });
          expect(sample.publicErrors).not.toHaveProperty('worldToSphereMeters');
          expect(sample.errors).not.toHaveProperty('nativeToSphereWorldMeters');
          expect(sample.errors).not.toHaveProperty(
            'referenceToSphereWorldMeters'
          );
          expect(
            [
              ...Object.values(sample.errors),
              ...Object.values(sample.publicErrors),
            ].every(Number.isFinite)
          ).toBe(true);
          expect(sample.nativeHit.every(Number.isFinite)).toBe(true);
        }
        expect(interiors).toBeGreaterThan(0);
        expect(reference.pickingNumericalGuarantee).toBe(
          'NOT_CLAIMED_DIFFERENCES_RECORDED'
        );
      }
    );
