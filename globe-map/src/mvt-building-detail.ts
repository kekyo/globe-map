// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { RADIUS } from './camera.ts';
import { globePosition } from './extrusion-mesh.ts';
import type { MvtBuildingBlock } from './mvt-buildings.ts';
import type { Terrain } from './terrain.ts';

const heapReservations = new WeakMap<WebAssembly.Memory, number>();
const buildingBytes = 192 * 1024 * 1024;

/** Reserves active building detail across basemaps sharing one coordinate heap.
 * @param memory Dataset memory. @returns Available bytes including this view's current
 * reservation, and an operation to replace it (zero when suspended or disposed). */
export const createMvtBuildingBudget = (memory: WebAssembly.Memory) => {
  let owned = 0;
  return {
    available: () =>
      buildingBytes - (heapReservations.get(memory) ?? 0) + owned,
    reserve: (bytes: number) => {
      heapReservations.set(
        memory,
        (heapReservations.get(memory) ?? 0) - owned + bytes
      );
      owned = bytes;
    },
  };
};

/** Ranks visible detail before reading any native geometry.
 * @param blocks Unique resident footprint groups.
 * @param pixels Apparent size of their height or shadow at camera distance, in CSS pixels.
 * @returns Groups in descending visual priority. */
export const rankMvtBuildingBlocks = (
  blocks: Iterable<MvtBuildingBlock>,
  pixels: (block: MvtBuildingBlock) => number
) => {
  const candidates: { block: MvtBuildingBlock; pixels: number }[] = [];
  for (const block of blocks) {
    const size = pixels(block);
    if (size >= 2) candidates.push({ block, pixels: size });
  }
  candidates.sort(
    (a, b) => b.pixels - a.pixels || (a.block.key < b.block.key ? -1 : 1)
  );
  return candidates.map(({ block }) => block);
};

/** Fits the currently known block sizes in visual priority order at each detail height.
 * @param ranked Groups meeting the projected detail threshold. @param budget Available bytes.
 * @returns Affordable groups, including smaller neighbors of an oversized group. */
export const fitMvtBuildingBlocks = (
  ranked: readonly MvtBuildingBlock[],
  budget: number
) => {
  const result: MvtBuildingBlock[] = [];
  const exhausted = new Set<number>();
  let remaining = budget;
  for (const block of ranked) {
    if (exhausted.has(block.detailTop)) continue;
    const bytes = block.bytes;
    // A group too large even on its own must not hide the rest of the city.
    if (bytes > budget) continue;
    if (bytes > remaining) {
      // Filling the last few bytes with sparse, distant blocks leaves isolated
      // roofs beyond the detail boundary as the camera moves.
      exhausted.add(block.detailTop);
      continue;
    }
    result.push(block);
    remaining -= bytes;
  }
  return result;
};

const anchors = ({ west, east, north, south }: MvtBuildingBlock['bounds']) => {
  const coords = Float64Array.of(
    west,
    east,
    east,
    west,
    (west + east) / 2,
    north,
    north,
    south,
    south,
    (north + south) / 2
  );
  const normals = Array.from({ length: 5 }, (_, i) =>
    globePosition(coords[i], coords[5 + i], 0).map((n) => n / RADIUS)
  );
  return {
    coords,
    normals,
    heights: undefined as Float64Array | undefined,
    revision: -1,
  };
};

/** Estimates detail size from eye-to-ground distance over each block's corners and centre.
 * @returns A per-display projector producing a scorer for one frame. Its snapshot includes the CSS viewport,
 * view basis and world light direction. A supplied terrain is sampled at the anchors,
 * otherwise the constant shell height is used. No footprint geometry is materialized. */
export const createMvtBuildingProjection = () => {
  const cache = new WeakMap<MvtBuildingBlock, ReturnType<typeof anchors>>();
  return (
    frame: Float32Array,
    shadows: boolean,
    height: number,
    terrain: Terrain | undefined
  ) => {
    const focal = frame[28] / (2 * frame[19]);
    const eyeX = frame[35] + frame[38],
      eyeY = frame[36] + frame[39],
      eyeZ = frame[37] + frame[40];
    // Use the light elevation at the camera's ground position for all LOD estimates.
    // A directional light must not give equal-height blocks on one side of the view priority.
    const lx = frame[29],
      ly = frame[30],
      lz = frame[31];
    const sun = shadows
      ? Math.min(
          1,
          (eyeX * lx + eyeY * ly + eyeZ * lz) / Math.hypot(eyeX, eyeY, eyeZ)
        )
      : 0;
    const shadowScale = sun > 0 ? Math.sqrt(1 - sun * sun) / sun : 0;
    return (block: MvtBuildingBlock) => {
      let points = cache.get(block);
      if (!points) cache.set(block, (points = anchors(block.bounds)));
      if (terrain) {
        const revision = terrain.state.getSnapshot().revision;
        if (points.revision !== revision) {
          points.heights = terrain.sample(points.coords).heights;
          points.revision = revision;
        }
      }
      // A box crossing the near plane can still lie entirely outside a side plane.
      let outsideLeft = true,
        outsideRight = true,
        outsideTop = true,
        outsideBottom = true;
      let inFront = false,
        nearestSquared = Infinity;
      for (const [i, normal] of points.normals.entries()) {
        const [nx, ny, nz] = normal;
        const radius = RADIUS + (terrain ? points.heights![i] : height);
        const x = nx * radius - eyeX,
          y = ny * radius - eyeY,
          z = nz * radius - eyeZ;
        const u = x * frame[9] + y * frame[10] + z * frame[11];
        const v = x * frame[12] + y * frame[13] + z * frame[14];
        const depth = -(x * frame[15] + y * frame[16] + z * frame[17]);
        nearestSquared = Math.min(nearestSquared, x * x + y * y + z * z);
        const include = (dx: number, dy: number, dz: number) => {
          const d = depth - (dx * frame[15] + dy * frame[16] + dz * frame[17]);
          const horizontal =
            u + dx * frame[9] + dy * frame[10] + dz * frame[11];
          const vertical = v + dx * frame[12] + dy * frame[13] + dz * frame[14];
          outsideLeft &&= horizontal < -d * frame[18];
          outsideRight &&= horizontal > d * frame[18];
          outsideBottom &&= vertical < -d * frame[19];
          outsideTop &&= vertical > d * frame[19];
          inFront ||= d >= frame[22];
        };
        include(0, 0, 0);
        include(nx * block.top, ny * block.top, nz * block.top);
        if (block.bottom < 0)
          include(nx * block.bottom, ny * block.bottom, nz * block.bottom);
        if (shadows && block.top > 0) {
          const sun = nx * lx + ny * ly + nz * lz;
          if (sun > 0) {
            // Follow the light ray from the roof to the local ground shell.
            // At grazing incidence the finite horizon bounds the projected shadow.
            const along = (radius + block.top) * sun;
            const square = block.top * (2 * radius + block.top);
            const length =
              square / (along + Math.sqrt(Math.max(0, along * along - square)));
            const travel = Math.min(Math.sqrt(square), length);
            include(
              nx * block.top - lx * travel,
              ny * block.top - ly * travel,
              nz * block.top - lz * travel
            );
          }
        }
      }
      if (
        !inFront ||
        outsideLeft ||
        outsideRight ||
        outsideTop ||
        outsideBottom
      )
        return 0;
      // Cull against the real roofs and shadows above. Rank inferred roofs
      // and their shadows at the common height used to group them.
      const top = Math.max(0, block.detailTop);
      const shadow = Math.min(
        top * shadowScale,
        Math.sqrt(top * (2 * RADIUS + top))
      );
      const extent = Math.max(
        Math.abs(block.bottom),
        Math.abs(block.detailTop),
        shadow
      );
      return (focal * extent) / Math.max(Math.sqrt(nearestSquared), frame[22]);
    };
  };
};
