// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtBuildingHit, MvtFallbackHeightMode } from './mvt-types.ts';
import { mvtBuildingEstimates } from './mvt-building-estimates.ts';
import type { MvtAddress, MvtTileData } from './mvt-decoding.ts';
import type {
  VectorFeature,
  VectorGeometryPart,
  VectorId,
  VectorPath,
} from './vector-types.ts';

/** Signals that a block's measured size changed before its new buffers were published. */
export const buildingReservationChanged = Symbol(
  'building reservation changed'
);

/** Remembers the largest native footprint observed for this resident building group.
 * @param estimate Initial bytes for the input, index, triangles and temporary storage.
 * @returns The current reservation and a check performed before committing larger allocations. */
export const createMvtBuildingReservation = (estimate: number) => {
  let bytes = estimate;
  return {
    get bytes() {
      return bytes;
    },
    require: (measured: number) => {
      if (measured <= bytes) return;
      bytes = Math.ceil(measured * 1.25);
      throw new RangeError('Building detail requires a larger reservation.', {
        cause: buildingReservationChanged,
      });
    },
  };
};
/** Current and measured native bytes for one building block. */
export type MvtBuildingReservation = ReturnType<
  typeof createMvtBuildingReservation
>;

/** Whole footprints sharing a small geographic region and a comparable roof height. */
export interface MvtBuildingBlock {
  /** Stable across overzoomed children. */
  readonly key: string;
  /** Geographic extent of the footprints, in degrees. */
  readonly bounds: {
    readonly west: number;
    readonly east: number;
    readonly south: number;
    readonly north: number;
  };
  /** Lowest base offset from the placement surface, in metres. */
  readonly bottom: number;
  /** Highest roof offset in metres. */
  readonly top: number;
  /** Highest roof for detail selection, using the configured fallback before density variation. */
  readonly detailTop: number;
  /** Reservation for the spatial index, triangles and construction scratch, in bytes. */
  readonly bytes: number;
  /** Lazily materialized input to the native spatial index. */
  readonly part: VectorGeometryPart;
  /** Original footprint identities for picking. */
  readonly sources: ReadonlyMap<VectorId, MvtBuildingHit>;
}

const metres = (value: unknown) => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** Recognizes the Shortbread and OpenMapTiles building layers. @param name Physical layer name. */
export const isMvtBuilding = (name: string) =>
  name === 'building' || name === 'buildings';

/** Identifies a ring segment along the producer's tile cut, including its buffer.
 * @param x First easting. @param y First southing. @param u Second easting.
 * @param v Second southing. @param extent Width of the unbuffered source tile. */
export const isMvtTileCut = (
  x: number,
  y: number,
  u: number,
  v: number,
  extent: number
) =>
  (x === u && (x <= 0 || x >= extent)) || (y === v && (y <= 0 || y >= extent));

/** Identifies an exterior ring before overzoom, mesh partitioning or raster painting.
 * @param sourceLayer Physical layer. @param id Tile-qualified source feature ID.
 * @param outer Original exterior ring. @returns The same identity for all faces of the footprint. */
export const mvtBuildingHit = (
  sourceLayer: string,
  id: VectorId,
  outer: VectorPath
): MvtBuildingHit => ({
  sourceLayer,
  id,
  footprintId: `${sourceLayer}/${id}/${outer.start}`,
});

/** Returns roof and base above the placement surface, a flat footprint, or a hidden 3D outline.
 * @param properties Unmodified source attributes. @param fallback Roof height for a missing value only. */
export const mvtBuildingHeight = (
  properties: VectorFeature['properties'],
  fallback: number
) => {
  const hidden = properties.hide_3d;
  if (hidden === true || hidden === 1 || hidden === 'true' || hidden === '1')
    return 'hidden';
  const roof = properties.render_height ?? properties.height;
  if (roof == null && !fallback) return 'flat';
  const top = metres(roof ?? fallback);
  const base = metres(
    properties.render_min_height ?? properties.min_height ?? 0
  );
  return top !== undefined && base !== undefined && top > base
    ? { top, base }
    : 'flat';
};

type Level = ReturnType<typeof mvtBuildingHeight>;
interface Footprints {
  readonly paths: readonly VectorPath[];
  readonly features: readonly VectorFeature[];
  readonly hidden: readonly boolean[];
  readonly tints: Uint8Array | undefined;
  readonly level: (index: number) => Level;
  readonly hit: (index: number, source: MvtBuildingHit) => MvtBuildingHit;
}
const resolved = new WeakMap<
  MvtTileData,
  {
    fallback: number;
    mode: MvtFallbackHeightMode;
    footprints: Footprints;
  }
>();

/** Shares source-ordered paint and height data between flat and extruded tiles.
 * @param tile Physical building layer. @param fallback Base missing roof height in metres.
 * @param mode Fixed height or density estimates. @returns Roof and pick access for the original paths. */
export const mvtBuildingFootprints = (
  tile: MvtTileData,
  fallback: number,
  mode: MvtFallbackHeightMode
): Footprints => {
  const previous = resolved.get(tile);
  if (previous?.fallback === fallback && previous.mode === mode)
    return previous.footprints;
  const { features, paths } = tile.part.data;
  const missing = features.map(
    ({ properties }) =>
      properties.render_height == null && properties.height == null
  );
  const fixed = features.map(({ properties }) =>
    mvtBuildingHeight(properties, fallback)
  );
  const hidden = fixed.map((level) => level === 'hidden');
  const estimates =
    mode === 'density' &&
    fallback > 0 &&
    missing.some((value, i) => value && !hidden[i])
      ? mvtBuildingEstimates(
          tile,
          missing.map((v, i) => v && !hidden[i])
        )
      : undefined;
  // An overview can paint thousands of buildings without ever picking or extruding them.
  // Retain compact columns; create metre-valued objects only for the requested roof.
  const tints = estimates?.tints;
  const level = (index: number): Level => {
    const feature = paths[index].feature;
    if (
      !estimates ||
      !missing[feature] ||
      hidden[feature] ||
      !estimates.factors[index]
    )
      return fixed[feature];
    return mvtBuildingHeight(
      features[feature].properties,
      fallback * estimates.factors[index]
    );
  };
  const footprints: Footprints = {
    paths,
    features,
    hidden,
    tints,
    level,
    hit: (index, source) => {
      const height = level(index);
      return typeof height === 'object'
        ? {
            ...source,
            height: {
              roofMeters: height.top,
              baseMeters: height.base,
              estimated: missing[paths[index].feature],
            },
          }
        : source;
    },
  };
  resolved.set(tile, { fallback, mode, footprints });
  return footprints;
};

/** Indexes whole footprints so that overzoomed children share meshes without cutting walls at child edges.
 * @param tile One physical building layer. @param fallback Height in metres for buildings without a roof attribute.
 * @param preparePart Stores a completed footprint block for its resident lifetime.
 * @param mode Fixed fallback height or coverage-based individual roofs.
 * @returns A lookup for just the building parts intersecting a display tile. */
export const indexMvtBuildings = (
  tile: MvtTileData,
  fallback: number,
  preparePart: (
    part: VectorGeometryPart,
    reservation: MvtBuildingReservation
  ) => VectorGeometryPart = (part) => part,
  mode: MvtFallbackHeightMode = 'fixed',
  accepts: (properties: Readonly<Record<string, unknown>>) => boolean = () =>
    true,
  highlighted: string | undefined = undefined
) => {
  const { data, group } = tile.part;
  const space = data.space!;
  const { coordinates } = data;
  const footprints = mvtBuildingFootprints(tile, fallback, mode);
  type Block = {
    key: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
    paths: number[];
    sources?: ReadonlyMap<VectorId, MvtBuildingHit>;
    vertexCount: number;
    minHeight: number;
    maxHeight: number;
    detailTop: number;
    descriptor?: MvtBuildingBlock;
    part?: VectorGeometryPart;
  };
  const blocks = new Map<number, Block>();
  let block: Block | undefined;
  // The height lookup already holds these immutable descriptors. Reopening
  // the tile after its weak metadata cache expires would decode every ring.
  const { paths: inputPaths, features: original } = footprints;
  for (const [index, path] of inputPaths.entries()) {
    if (path.kind === 'line') continue;
    if (path.kind === 'outer') {
      const height = footprints.level(index);
      if (
        typeof height !== 'object' ||
        !accepts(original[path.feature].properties)
      ) {
        block = undefined;
        continue;
      }
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (let p = path.start * 3; p < (path.start + path.count) * 3; p += 3) {
        left = Math.min(left, coordinates[p]);
        right = Math.max(right, coordinates[p]);
        top = Math.min(top, coordinates[p + 1]);
        bottom = Math.max(bottom, coordinates[p + 1]);
      }
      // Shortbread can encode thousands of unrelated footprints in a single feature.
      const bin = (sum: number) =>
        Math.max(0, Math.min(7, Math.floor((sum * 4) / space.extent)));
      // A tower must not keep all the small buildings in its street in 3D.
      // Keep variations around one inferred height in a single spatial batch.
      // Use that same reference for detail selection so a denser tile or a
      // randomly taller roof cannot displace nearer groups across a tile edge.
      // The measured block bounds below still use the actual lowest base and highest roof.
      const bandHeight = footprints.tints?.[index] ? fallback : height.top;
      const band = Math.floor(
        Math.log2(Math.max(1, Math.abs(height.base), Math.abs(bandHeight)))
      );
      const key = bin(left + right) + 8 * bin(top + bottom) + 64 * band;
      block = blocks.get(key);
      if (!block) {
        block = {
          key: [space.z, space.x, space.y, group, key].join('/'),
          left,
          top,
          right,
          bottom,
          paths: [],
          vertexCount: 0,
          minHeight: height.base,
          maxHeight: height.top,
          detailTop: bandHeight,
        };
        blocks.set(key, block);
      }
      block.left = Math.min(block.left, left);
      block.right = Math.max(block.right, right);
      block.top = Math.min(block.top, top);
      block.bottom = Math.max(block.bottom, bottom);
      block.minHeight = Math.min(block.minHeight, height.base);
      block.maxHeight = Math.max(block.maxHeight, height.top);
      block.detailTop = Math.max(block.detailTop, bandHeight);
    }
    if (!block) continue;
    block.paths.push(index);
    block.vertexCount += path.count;
  }
  const materialize = (block: Block, reservation: MvtBuildingReservation) => {
    if (!block.part) {
      // Preparing another block can grow the Wasm heap. Reacquire the view
      // before copying this child's complete footprints, including their holes.
      const input = data.coordinates;
      const coordinates = new Float64Array(block.vertexCount * 3);
      const inputFlags = data.edgeFlags;
      const mayTouchCut =
        block.left <= 0 ||
        block.top <= 0 ||
        block.right >= space.extent ||
        block.bottom >= space.extent;
      let edgeFlags: Uint8Array | undefined;
      const features: VectorFeature[] = [];
      const sources = new Map<string, MvtBuildingHit>();
      let start = 0;
      const paths = block.paths.map((index) => {
        const path = inputPaths[index];
        if (path.kind === 'outer') {
          const hit = footprints.hit(
            index,
            mvtBuildingHit(group, original[path.feature].id, path)
          );
          const tint =
            hit.footprintId === highlighted
              ? 10
              : (footprints.tints?.[index] ?? 0);
          const { roofMeters: top, baseMeters: base } = hit.height!;
          sources.set(hit.footprintId, hit);
          features.push({
            id: hit.footprintId,
            properties: { top, base, tint },
          });
        }
        coordinates.set(
          input.subarray(path.start * 3, (path.start + path.count) * 3),
          start * 3
        );
        if (mayTouchCut || inputFlags) {
          for (let i = 0; i < path.count - 1; i++) {
            const p = 3 * (path.start + i);
            const flags = isMvtTileCut(
              input[p],
              input[p + 1],
              input[p + 3],
              input[p + 4],
              space.extent
            )
              ? 0
              : (inputFlags?.[path.start + i] ?? 1);
            if (flags !== 1)
              (edgeFlags ??= new Uint8Array(block.vertexCount).fill(1))[
                start + i
              ] = flags;
          }
        }
        const local: VectorPath = {
          kind: path.kind,
          feature: features.length - 1,
          count: path.count,
          start,
        };
        start += path.count;
        return local;
      });
      block.part = preparePart(
        {
          group,
          data: {
            features,
            paths,
            coordinates,
            space,
            clipToTile: true,
            edgeFlags,
          },
        },
        reservation
      );
      block.paths = [];
      block.sources = sources;
    }
    return block.part;
  };
  const scale = 2 ** space.z;
  const longitude = (x: number) =>
    ((space.x + x / space.extent) / scale) * 360 - 180;
  const latitude = (y: number) =>
    (Math.atan(
      Math.sinh(Math.PI * (1 - (2 * (space.y + y / space.extent)) / scale))
    ) *
      180) /
    Math.PI;
  const describe = (block: Block): MvtBuildingBlock => {
    if (block.descriptor) return block.descriptor;
    // Reserve input columns, spatial primitives, roof/wall triangles and scratch
    // before triangulation. Complex clipping can increase the measured size.
    const reservation = createMvtBuildingReservation(
      4096 + block.vertexCount * 1024 + block.paths.length * 256
    );
    return (block.descriptor = {
      key: block.key,
      bounds: {
        west: longitude(block.left),
        east: longitude(block.right),
        south: latitude(block.bottom),
        north: latitude(block.top),
      },
      bottom: block.minHeight,
      top: block.maxHeight,
      detailTop: block.detailTop,
      get bytes() {
        return reservation.bytes;
      },
      get sources() {
        materialize(block, reservation);
        return block.sources!;
      },
      get part() {
        return materialize(block, reservation);
      },
    });
  };
  const parts = [...blocks.values()];
  return (view: MvtAddress) => {
    const factor = 2 ** (view.z - space.z),
      size = space.extent / factor;
    const x = (view.x - space.x * factor) * size,
      y = (view.y - space.y * factor) * size;
    return parts
      .filter(
        (b) =>
          b.left <= x + size &&
          b.right >= x &&
          b.top <= y + size &&
          b.bottom >= y
      )
      .map(describe);
  };
};

/** Validates how an automatic basemap displays building footprints. */
export const mvtBuildingMode = (
  value: import('./mvt-types.ts').MvtBuildingMode
) => {
  if (value !== 'flat' && value !== 'extruded')
    throw new RangeError('Unknown building mode.');
  return value;
};
