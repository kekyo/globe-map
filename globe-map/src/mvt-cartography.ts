// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtTileData, MvtAddress } from './mvt-decoding.ts';
import {
  isMvtRoadLayer,
  maxMvtStylePixels,
  type mvtTheme,
} from './mvt-theme.ts';
import { createFootprintPaintBatch } from './mvt-footprint-paint.ts';
import type { VectorPath } from './vector-types.ts';
import type { LngLat, ScreenPoint } from './types.ts';
import type { LabelLayout, LineLabelPath } from './icon-types.ts';
import { visibleLineRuns, lineStation } from './line-label-layout.ts';
import {
  isMvtBuilding,
  isMvtTileCut,
  mvtBuildingFootprints,
  mvtBuildingHit,
} from './mvt-buildings.ts';
import type {
  MvtBuildingHit,
  MvtFeatureReference,
  MvtFallbackHeightMode,
} from './mvt-types.ts';

/** Geometry in paint order, clipped to the display tile. Paths use original tile coordinates. */
export type MvtPaintedFeature = {
  readonly source: MvtFeatureReference | MvtBuildingHit;
} & (
  | ({
      readonly path:
        Path2D | { readonly shape: Shape; readonly xy: Float64Array };
      readonly scale: number;
      readonly left: number;
      readonly top: number;
      readonly width: number;
    } & (
      | { readonly kind: 'line' }
      | {
          readonly kind: 'fill';
          readonly pathIndex: number;
          readonly building:
            ReturnType<typeof mvtBuildingFootprints> | undefined;
        }
    ))
  | {
      readonly kind: 'point';
      readonly x: number;
      readonly y: number;
      readonly radius: number;
    }
);
type Theme = ReturnType<typeof mvtTheme>;
type Style = ReturnType<Theme['style']>;
type Attributes = Readonly<Record<string, unknown>>;
interface Shape {
  readonly feature: number;
  readonly pathIndex: number;
  readonly source: MvtFeatureReference | MvtBuildingHit;
  readonly attributes: Attributes;
  path?: Path2D;
  outline?: Path2D;
  readonly parts: VectorPath[];
  left: number;
  top: number;
  right: number;
  bottom: number;
}
type CaptionPath = Pick<LineLabelPath, 'length' | 'at'>;
/** A label's geographic anchor and local path direction, independent of camera bearing. */
export interface MvtCaption {
  /** Original source feature for the label and its optional marker. */
  readonly source: MvtFeatureReference;
  /** Unique building exterior containing this facility or address anchor. */
  readonly footprintId?: string;
  /** Anchor in the source geometry. */
  readonly at: LngLat;
  /** One tile pixel along a line, for projecting its tangent and available length. */
  readonly along?: LngLat;
  /** @returns Connected road parts clipped to this display tile, on first use.
   * @remarks Restored on the main thread after the worker transfers the line. */
  paths?: () => readonly CaptionPath[];
  /** Physical road part sent in place of the lazy path closure by a worker. */
  readonly line?: VectorPath;
  /** Label text or an empty string for a standalone POI. */
  readonly text: string;
  /** Available path length in tile pixels. */
  readonly length: number;
  /** Paint for the label and optional POI. */
  readonly style: Style;
  /** Lower priorities are placed first. */
  readonly priority: number;
  /** Whether to draw the associated POI when the label fits. */
  readonly marker: boolean;
}
const paths = {
  fill: new WeakMap<MvtTileData, Shape[]>(),
  line: new WeakMap<MvtTileData, Shape[]>(),
};

// Keep source coordinates. Group a building's holes with its exterior so even-odd
// filling and picking agree, also when a child display tile lies inside a ring.
const shapes = (tile: MvtTileData, pass: 'fill' | 'line') => {
  const cache = paths[pass];
  const cached = cache.get(tile);
  if (cached) return cached;
  const group = tile.part.group;
  const buildings = pass === 'fill' && isMvtBuilding(group);
  const { paths: parts, features, coordinates } = tile.part.data;
  const result: Shape[] = [];
  let shape: Shape | undefined;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if ((part.kind === 'line') !== (pass === 'line')) continue;
    if (
      shape?.feature !== part.feature ||
      (buildings && part.kind === 'outer')
    ) {
      const feature = features[part.feature];
      shape = {
        feature: part.feature,
        pathIndex: index,
        source: buildings
          ? mvtBuildingHit(group, feature.id, part)
          : { sourceLayer: group, id: feature.id },
        attributes: feature.properties,
        parts: [],
        left: Infinity,
        top: Infinity,
        right: -Infinity,
        bottom: -Infinity,
      };
      result.push(shape);
    }
    const end = part.start + part.count;
    for (let p = part.start; p < end; p++) {
      const x = coordinates[3 * p],
        y = coordinates[3 * p + 1];
      shape.left = Math.min(shape.left, x);
      shape.right = Math.max(shape.right, x);
      shape.top = Math.min(shape.top, y);
      shape.bottom = Math.max(shape.bottom, y);
    }
    shape.parts.push(part);
  }
  cache.set(tile, result);
  return result;
};

const appendShape = (path: Path2D, shape: Shape, xy: Float64Array) => {
  for (const part of shape.parts) {
    if (!part.count) continue;
    const start = part.start * 3,
      end = (part.start + part.count) * 3;
    path.moveTo(xy[start], xy[start + 1]);
    for (let p = start + 3; p < end; p += 3) path.lineTo(xy[p], xy[p + 1]);
    if (part.kind !== 'line') path.closePath();
  }
};

// A detailed child often needs only a few of the source tile's thousands of
// paths. Keep bounds for culling and build the reusable Canvas path on first use.
const shapePath = (shape: Shape, xy: Float64Array) => {
  if (!shape.path) {
    const path = new Path2D();
    appendShape(path, shape, xy);
    shape.path = path;
  }
  return shape.path;
};

// A fading image may be picked after its source reader has released Wasm storage.
// Keep a single owned coordinate column across views of a dense building layer.
const pickCoordinates = new WeakMap<MvtTileData, Float64Array>();
const snapshot = (tile: MvtTileData) => {
  let copy = pickCoordinates.get(tile);
  if (!copy)
    pickCoordinates.set(tile, (copy = tile.part.data.coordinates.slice()));
  return copy;
};

/** Pick the topmost visible footprint, materializing paths only for candidates at the pointer.
 * @param painted Features in drawing order. @param ctx Hit-test context with the identity transform.
 * @param x Tile pixel column. @param y Tile pixel row. @returns Source and height of the selected building. */
export const pickMvtFootprint = (
  painted: readonly MvtPaintedFeature[],
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number
) => {
  for (let i = painted.length - 1; i >= 0; i--) {
    const item = painted[i];
    if (item.kind !== 'fill' || !('footprintId' in item.source)) continue;
    const u = (x + item.left) / item.scale,
      v = (y + item.top) / item.scale;
    let path = item.path;
    if ('shape' in path) {
      const { shape, xy } = path;
      if (
        u < shape.left ||
        u > shape.right ||
        v < shape.top ||
        v > shape.bottom
      )
        continue;
      path = shapePath(shape, xy);
    }
    if (ctx.isPointInPath(path, u, v, 'evenodd'))
      return item.building?.hit(item.pathIndex, item.source) ?? item.source;
  }
};

// Most footprints fit inside the source tile and can share their fill path.
// At a producer cut, keep genuine segments and leave the cut subpath open.
const outlinePath = (
  shape: Shape,
  path: Path2D,
  xy: Float64Array,
  extent: number
) => {
  if (
    shape.left > 0 &&
    shape.top > 0 &&
    shape.right < extent &&
    shape.bottom < extent
  )
    return path;
  if (shape.outline) return shape.outline;
  const outline = new Path2D();
  for (const ring of shape.parts) {
    const end = ring.start + ring.count;
    let connected = false;
    for (let i = ring.start; i < end; i++) {
      const a = 3 * i,
        b = 3 * (i + 1 < end ? i + 1 : ring.start);
      const x = xy[a],
        y = xy[a + 1],
        u = xy[b],
        v = xy[b + 1];
      if (x === u && y === v) continue;
      if (isMvtTileCut(x, y, u, v, extent)) connected = false;
      else {
        if (!connected) outline.moveTo(x, y);
        outline.lineTo(u, v);
        connected = true;
      }
    }
  }
  return (shape.outline = outline);
};

interface RoadBand {
  readonly level: number;
  readonly structure: number;
  readonly members: Shape[];
}
const roadBands = new WeakMap<MvtTileData, RoadBand[]>();
const enabled = (value: unknown) =>
  value === true || value === 1 || value === 'yes' || value === '1';

// Shortbread provides bridge/tunnel flags. Other tilesets can also specify a
// numeric layer. Preserve the provider's feature order within each band.
const roadsByLevel = (
  name: string,
  tile: MvtTileData,
  theme: Theme,
  zoom: number
) => {
  const custom = theme.graded(name);
  const cached = !custom && roadBands.get(tile);
  if (cached) return cached;
  const bands = new Map<string, RoadBand>();
  for (const shape of shapes(tile, 'line')) {
    const { bridge, tunnel, layer, brunnel } = shape.attributes;
    const structure = custom
      ? theme.structure(name, shape.attributes, zoom)
      : enabled(tunnel) || brunnel === 'tunnel'
        ? -1
        : enabled(bridge) || brunnel === 'bridge' || name === 'bridges'
          ? 1
          : 0;
    const explicit =
      typeof layer === 'number' || (typeof layer === 'string' && layer.trim())
        ? Number(layer)
        : NaN;
    const level = !custom && Number.isFinite(explicit) ? explicit : structure;
    const key = level + '/' + structure;
    let band = bands.get(key);
    if (!band) bands.set(key, (band = { level, structure, members: [] }));
    band.members.push(shape);
  }
  const result = [...bands.values()];
  if (!custom) roadBands.set(tile, result);
  return result;
};

interface PaintPass {
  readonly name: string;
  readonly tile: MvtTileData;
  readonly pass: 'fill' | 'casing' | 'line' | 'point';
  readonly members?: Shape[];
  readonly structure?: number;
}
const tilePaintPasses = (
  layers: ReadonlyMap<string, MvtTileData>,
  theme: Theme,
  zoom: number
): PaintPass[] => {
  const ordered = [...layers].sort(
    ([a], [b]) => theme.order(a) - theme.order(b)
  );
  const strokes: (PaintPass & {
    order: number;
    level: number;
    structure: number;
  })[] = [];
  for (const [name, tile] of ordered) {
    if (!tile.part.data.coordinates.length) continue;
    const order = theme.order(name);
    if (isMvtRoadLayer(name) || theme.graded(name)) {
      for (const band of roadsByLevel(name, tile, theme, zoom)) {
        if (zoom >= 14)
          strokes.push({ name, tile, order, ...band, pass: 'casing' });
        strokes.push({ name, tile, order, ...band, pass: 'line' });
      }
    } else
      strokes.push({ name, tile, order, level: 0, structure: 0, pass: 'line' });
  }
  // Stroke every outer edge at one height before filling any road at that height.
  strokes.sort(
    (a, b) =>
      a.order - b.order ||
      a.level - b.level ||
      a.structure - b.structure ||
      Number(a.pass === 'line') - Number(b.pass === 'line')
  );
  return [
    ...ordered.map(([name, tile]) => ({ name, tile, pass: 'fill' as const })),
    ...strokes,
    ...ordered.map(([name, tile]) => ({ name, tile, pass: 'point' as const })),
  ];
};

// Each display tile has its own coordinate transform. Bin the painted exteriors
// once so a dense city tile does not visit every building for every POI.
const buildingAnchors = (size: number) => {
  type Footprint = {
    shape: Shape;
    tile: MvtTileData;
    scale: number;
    left: number;
    top: number;
    id: string;
  };
  const cells = new Map<number, Footprint[]>();
  const cell = (pixel: number) =>
    Math.max(0, Math.min(15, Math.floor((pixel * 16) / size)));
  return {
    add: (fp: Footprint) => {
      const { shape, scale, left, top } = fp;
      const right = cell(shape.right * scale - left);
      const bottom = cell(shape.bottom * scale - top);
      for (let y = cell(shape.top * scale - top); y <= bottom; y++)
        for (let x = cell(shape.left * scale - left); x <= right; x++) {
          const key = y * 16 + x;
          const bucket = cells.get(key);
          if (bucket) bucket.push(fp);
          else cells.set(key, [fp]);
        }
    },
    at: (px: number, py: number): string | undefined => {
      let owner: string | undefined;
      for (const fp of cells.get(cell(py) * 16 + cell(px)) ?? []) {
        const x = (px + fp.left) / fp.scale,
          y = (py + fp.top) / fp.scale;
        const { shape } = fp;
        if (
          x < shape.left ||
          x > shape.right ||
          y < shape.top ||
          y > shape.bottom
        )
          continue;
        // MVT rings repeat their first vertex. Even-odd containment excludes
        // courtyards; an anchor on any boundary has no unambiguous owner.
        const { coordinates } = fp.tile.part.data;
        let inside = false;
        for (const ring of shape.parts) {
          const end = (ring.start + ring.count - 1) * 3;
          for (let i = ring.start * 3; i < end; i += 3) {
            const ax = coordinates[i],
              ay = coordinates[i + 1];
            const bx = coordinates[i + 3],
              by = coordinates[i + 4];
            const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
            if (
              cross === 0 &&
              x >= Math.min(ax, bx) &&
              x <= Math.max(ax, bx) &&
              y >= Math.min(ay, by) &&
              y <= Math.max(ay, by)
            )
              return;
            if (ay > y !== by > y && cross > 0 === by > ay) inside = !inside;
          }
        }
        if (inside) {
          if (owner !== undefined) return;
          owner = fp.id;
        }
      }
      return owner;
    },
  };
};

const caption = (style: Style, attrs: Attributes) => {
  for (const field of style.labelFields) {
    const value = attrs[field];
    if (
      (typeof value === 'string' && value.trim()) ||
      typeof value === 'number'
    )
      return String(value);
  }
};

const clippedLine = (
  part: VectorPath,
  coordinates: Float64Array,
  scale: number,
  left: number,
  top: number,
  size: number
) => {
  const segments: {
    x: number;
    y: number;
    dx: number;
    dy: number;
    length: number;
  }[] = [];
  let total = 0;
  for (let i = part.start + 1; i < part.start + part.count; i++) {
    const p = i * 3;
    const x = coordinates[p - 3] * scale - left,
      y = coordinates[p - 2] * scale - top;
    const dx = (coordinates[p] - coordinates[p - 3]) * scale,
      dy = (coordinates[p + 1] - coordinates[p - 2]) * scale;
    // Intersect the segment's parameter interval with both tile axes.
    let lo = 0,
      hi = 1;
    for (const [origin, delta] of [
      [x, dx],
      [y, dy],
    ]) {
      if (!delta) {
        if (origin < 0 || origin > size) hi = -1;
        continue;
      }
      const a = -origin / delta,
        b = (size - origin) / delta;
      lo = Math.max(lo, Math.min(a, b));
      hi = Math.min(hi, Math.max(a, b));
    }
    if (hi <= lo) continue;
    const length = Math.hypot(dx, dy) * (hi - lo);
    if (!length) continue;
    total += length;
    segments.push({
      x: x + lo * dx,
      y: y + lo * dy,
      dx: dx * (hi - lo),
      dy: dy * (hi - lo),
      length,
    });
  }
  return { segments, total };
};

// Choose the middle of the part of the line passing through this tile. At
// overzoom its original midpoint can be many screen widths outside the view.
const lineAnchor = ({ segments, total }: ReturnType<typeof clippedLine>) => {
  let offset = total / 2;
  for (const segment of segments) {
    if (offset > segment.length) {
      offset -= segment.length;
      continue;
    }
    const fraction = offset / segment.length;
    const angle = Math.atan2(segment.dy, segment.dx);
    return {
      x: segment.x + fraction * segment.dx,
      y: segment.y + fraction * segment.dy,
      angle:
        angle > Math.PI / 2
          ? angle - Math.PI
          : angle < -Math.PI / 2
            ? angle + Math.PI
            : angle,
      length: total,
    };
  }
};

// Fixed labels need only their midpoint and tangent. Keep the path descriptor
// and reopen the resident column after any heap growth if a view requests the
// full line. The painted tile holds the source lease for this entire lifetime.
const captionPaths = (
  tile: MvtTileData,
  path: VectorPath,
  scale: number,
  left: number,
  top: number,
  size: number,
  location: (x: number, y: number) => LngLat,
  store: (vertices: readonly LngLat[]) => CaptionPath
) => {
  let saved: readonly CaptionPath[] | undefined;
  return () => {
    if (saved) return saved;
    const { segments } = clippedLine(
      path,
      tile.part.data.coordinates,
      scale,
      left,
      top,
      size
    );
    const paths: LngLat[][] = [];
    let lastX = NaN,
      lastY = NaN;
    for (const segment of segments) {
      if (
        Math.abs(segment.x - lastX) > 1e-7 ||
        Math.abs(segment.y - lastY) > 1e-7 ||
        !paths.length
      )
        paths.push([location(segment.x, segment.y)]);
      lastX = segment.x + segment.dx;
      lastY = segment.y + segment.dy;
      paths.at(-1)!.push(location(lastX, lastY));
    }
    return (saved = paths.map(store));
  };
};

const tileLocation =
  (view: MvtAddress, size: number) =>
  (x: number, y: number): LngLat => {
    const n = 2 ** view.z;
    return {
      lng: ((view.x + x / size) / n) * 360 - 180,
      lat:
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (view.y + y / size)) / n))) *
          180) /
        Math.PI,
    };
  };

type TileContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const drawMarker = (ctx: TileContext, x: number, y: number, style: Style) => {
  ctx.beginPath();
  ctx.arc(x, y, style.pointRadius, 0, 2 * Math.PI);
  ctx.fillStyle = style.pointColor;
  ctx.fill();
};

/** One accepted marker or text image, in the order drawn by this view. */
export interface MvtLabelPlacement {
  readonly source: MvtFeatureReference;
  readonly footprintId?: string;
  readonly kind: 'marker' | 'text';
  readonly text: string;
  readonly style: Style;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly width: number;
  readonly height: number;
  readonly inverseDepth: number;
  readonly corners: readonly ScreenPoint[];
}
const place = (
  item: MvtCaption,
  inverseDepth: number,
  kind: MvtLabelPlacement['kind'],
  x: number,
  y: number,
  angle: number,
  width: number,
  height: number
): MvtLabelPlacement => {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const corners = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ].map(([u, v]) => ({
    x: x + (u * width * c) / 2 - (v * height * s) / 2,
    y: y + (u * width * s) / 2 + (v * height * c) / 2,
  }));
  return {
    source: item.source,
    footprintId: item.footprintId,
    kind,
    text: item.text,
    style: item.style,
    inverseDepth,
    x,
    y,
    angle,
    width,
    height,
    corners,
  };
};

/** Paints one accepted image around the local origin. */
export const paintMvtLabel = (
  ctx: CanvasRenderingContext2D,
  label: MvtLabelPlacement,
  halo: string
) => {
  if (label.kind === 'marker') {
    drawMarker(ctx, 0, 0, label.style);
    return;
  }
  ctx.font = label.style.textSize + 'px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.strokeText(label.text, 0, 0);
  ctx.fillStyle = label.style.textColor;
  ctx.fillText(label.text, 0, 0);
};

// A painted tile owns its immutable captions. Measurements expire with the
// caption or its view, while projection and collision bounds change each frame.
const measuredWidths = new WeakMap<
  CanvasRenderingContext2D,
  WeakMap<MvtCaption, number>
>();

type CaptionTiles = readonly { captions: readonly MvtCaption[] }[];
const tilePriorities = new WeakMap<
  readonly MvtCaption[],
  Map<number, MvtCaption[]>
>();
const placementOrder = new WeakMap<
  CaptionTiles,
  {
    groups: readonly MvtCaption[][];
    ordered: readonly MvtCaption[];
  }
>();

/** Sorts immutable captions once per resident tile selection, preserving ties across tiles.
 * @param tiles Resident batches in display order. @returns Tile groups and their flattened collision order. */
export const orderedMvtCaptions = (tiles: CaptionTiles) => {
  const cached = placementOrder.get(tiles);
  if (cached) return cached;
  // A camera move can change tile order every frame. Only merge the few
  // priority groups on each tile, keeping both tile order and source order for ties.
  const priorities = new Map<number, MvtCaption[][]>();
  for (const { captions } of tiles) {
    let buckets = tilePriorities.get(captions);
    if (!buckets) {
      buckets = new Map();
      for (const caption of captions) {
        const priority = caption.priority;
        const bucket = buckets.get(priority);
        if (bucket) bucket.push(caption);
        else buckets.set(priority, [caption]);
      }
      tilePriorities.set(captions, buckets);
    }
    for (const [priority, bucket] of buckets) {
      const group = priorities.get(priority);
      if (group) group.push(bucket);
      else priorities.set(priority, [bucket]);
    }
  }
  const groups = [...priorities]
    .sort(([a], [b]) => a - b)
    .flatMap(([, buckets]) => buckets);
  const ordered = ([] as MvtCaption[]).concat(...groups);
  const result = { groups, ordered };
  placementOrder.set(tiles, result);
  return result;
};

/** Places labels in this viewport, keeping place names upright and road names readable along their projected paths.
 * @param ctx Screen canvas in CSS pixel units. @param tiles Visible batches of geographic labels.
 * @param project Projects an anchor on the display surface. @param width Viewport width. @param height Viewport height.
 * @param layout Rotation and placement rules. @param focus Geographic location under the viewport center.
 * @param work Optional placement counters for observed views.
 * @param projection Visible fixed anchors and their line directions in placement priority order. */
export const layoutMvtCaptions = (
  ctx: CanvasRenderingContext2D,
  tiles: CaptionTiles,
  project: (
    location: LngLat
  ) => (ScreenPoint & { inverseDepth: number }) | null,
  width: number,
  height: number,
  layout: Required<LabelLayout>,
  focus: LngLat | null,
  work?: { candidates: number; comparisons: number },
  projection?: { points: Float64Array; directions: Float64Array | undefined }
) => {
  const points = projection?.points,
    directions = projection?.directions;
  const placements: MvtLabelPlacement[] = [];
  const { ordered } = orderedMvtCaptions(tiles);
  let widths = measuredWidths.get(ctx);
  if (!widths) measuredWidths.set(ctx, (widths = new WeakMap()));
  // Newly visible tiles often repeat a name. Share measurements within this
  // layout without keeping strings alive once the captions leave the view.
  const newWidths = new Map<number, Map<string, number>>();
  type Box = { x: number; y: number; w: number; h: number };
  const occupied = new Map<number, Box[]>();
  const columns = Math.max(1, Math.ceil(width / 64));
  const rows = Math.max(1, Math.ceil(height / 64));
  const cell = (pixel: number, count: number) =>
    Math.min(count - 1, Math.max(0, Math.floor(pixel / 64)));
  const lineNames = new Map<string, ScreenPoint[]>();
  const count = points ? points.length / 4 : ordered.length;
  if (work) work.candidates += count;
  for (let i = 0; i < count; i++) {
    const row = i * 4;
    const item = ordered[points ? points[row] : i];
    let at = points
      ? {
          x: points[row + 1],
          y: points[row + 2],
          inverseDepth: points[row + 3],
        }
      : project(item.at);
    let visible:
      | {
          x: number;
          y: number;
          angle: number;
          length: number;
          inverseDepth: number;
        }
      | undefined;
    if (layout.placement === 'visible' && item.paths) {
      for (const path of item.paths())
        for (const run of visibleLineRuns(
          project,
          width,
          height,
          path,
          focus
        )) {
          const length = run.at(-1)!.distance;
          if (!visible || length > visible.length)
            visible = { ...lineStation(run, length / 2), length };
        }
      if (!visible) continue;
      at = visible;
    }
    if (!at || at.x < 0 || at.x >= width || at.y < 0 || at.y >= height)
      continue;
    let angle = 0,
      length = Infinity,
      y = at.y;
    if (visible) {
      angle = visible.angle;
      length = visible.length;
    } else if (item.along) {
      let dx: number, dy: number;
      if (directions) {
        if (Number.isNaN(directions[i * 2])) continue;
        dx = directions[i * 2] - at.x;
        dy = directions[i * 2 + 1] - at.y;
      } else {
        const along = project(item.along);
        if (!along) continue;
        dx = along.x - at.x;
        dy = along.y - at.y;
      }
      angle = Math.atan2(dy, dx);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle < -Math.PI / 2) angle += Math.PI;
      length = Math.hypot(dx, dy) * item.length;
    } else if (item.text)
      y -= item.style.pointRadius + item.style.textSize * 0.6 + 2;
    if (!item.along && layout.rotation === 'map') {
      const east = project({ lng: item.at.lng + 0.000001, lat: item.at.lat });
      if (east) angle = Math.atan2(east.y - at.y, east.x - at.x);
    }
    if (layout.rotation === 'viewport') angle = 0;
    if (angle > Math.PI / 2) angle -= Math.PI;
    else if (angle < -Math.PI / 2) angle += Math.PI;
    const { text, style } = item;
    const x = at.x;
    const labelHeight = text ? style.textSize + 6 : 14;
    const cosine = Math.abs(Math.cos(angle)),
      sine = Math.abs(Math.sin(angle));
    let labelWidth = widths.get(item);
    if (labelWidth === undefined) {
      labelWidth = 14;
      if (item.text) {
        const size = item.style.textSize;
        let names = newWidths.get(size);
        if (!names) newWidths.set(size, (names = new Map()));
        labelWidth = names.get(item.text);
        if (labelWidth === undefined) {
          // Even a zero-width string has six pixels of padding and the full
          // text height. Its rotated bounds fit inside every possible box,
          // including labels with a marker extending below the text. Probe
          // the center cell cheaply and leave other cells to the exact test.
          const minW = (cosine * 6 + sine * labelHeight) / 2;
          const minH = (sine * 6 + cosine * labelHeight) / 2;
          const near = occupied.get(cell(y, rows) * columns + cell(x, columns));
          if (
            near?.some((other) => {
              if (work) work.comparisons++;
              return (
                Math.abs(other.x - x) < other.w + minW &&
                Math.abs(other.y - y) < other.h + minH
              );
            })
          )
            continue;
          ctx.font = item.style.textSize + 'px sans-serif';
          labelWidth = ctx.measureText(item.text).width + 6;
          names.set(item.text, labelWidth);
        }
      }
      widths.set(item, labelWidth);
    }
    if (labelWidth > length) continue;
    const w = (cosine * labelWidth + sine * labelHeight) / 2;
    const h = (sine * labelWidth + cosine * labelHeight) / 2;
    // A long named path can contribute an anchor from each neighbouring tile.
    // Leave room for an entire label between successive readings of the same name.
    const repeats = Number.isFinite(length) ? lineNames.get(text) : undefined;
    if (
      repeats?.some(
        (p) => Math.hypot(p.x - x, p.y - y) < Math.max(180, labelWidth * 2.5)
      )
    )
      continue;
    let bottom = y + h;
    if (item.marker) bottom = Math.max(bottom, at.y + style.pointRadius + 2);
    const box = { x, y: (y - h + bottom) / 2, w, h: (bottom - y + h) / 2 };
    // Every overlapping pair shares a cell. Keep offscreen extents in the
    // outermost cells so text, markers and rotated corners retain their bounds.
    const left = cell(box.x - box.w, columns),
      right = cell(box.x + box.w, columns);
    const top = cell(box.y - box.h, rows),
      bottomRow = cell(box.y + box.h, rows);
    let blocked = false;
    for (let row = top; row <= bottomRow && !blocked; row++)
      for (let col = left; col <= right && !blocked; col++) {
        const near = occupied.get(row * columns + col);
        if (near)
          for (const other of near) {
            if (work) work.comparisons++;
            if (
              Math.abs(other.x - box.x) < other.w + box.w &&
              Math.abs(other.y - box.y) < other.h + box.h
            ) {
              blocked = true;
              break;
            }
          }
      }
    if (blocked) continue;
    for (let row = top; row <= bottomRow; row++)
      for (let col = left; col <= right; col++) {
        const key = row * columns + col;
        const near = occupied.get(key);
        if (near) near.push(box);
        else occupied.set(key, [box]);
      }
    if (Number.isFinite(length)) {
      if (repeats) repeats.push({ x, y });
      else lineNames.set(text, [{ x, y }]);
    }
    if (item.marker) {
      const diameter = 2 * style.pointRadius + 2;
      placements.push(
        place(
          item,
          at.inverseDepth,
          'marker',
          at.x,
          at.y,
          0,
          diameter,
          diameter
        )
      );
    }
    if (text)
      placements.push(
        place(
          item,
          at.inverseDepth,
          'text',
          x,
          y,
          angle,
          labelWidth,
          labelHeight
        )
      );
  }
  return placements;
};

// Keep Canvas state across strokes. Adjacent footways often have the same
// width and dash array, even when each path belongs to a different feature.
const tileStrokes = (ctx: TileContext) => {
  let previousColor = '',
    previousWidth = 0,
    dashWidth = 0;
  let previousPattern: Style['linePattern'] = 'solid';
  return (
    path: Path2D,
    color: string,
    width: number,
    pattern: Style['linePattern']
  ) => {
    if (color !== previousColor) ctx.strokeStyle = previousColor = color;
    const strokeWidth = pattern === 'rail' ? width * 0.52 : width;
    if (strokeWidth !== previousWidth)
      ctx.lineWidth = previousWidth = strokeWidth;
    if (
      pattern !== previousPattern ||
      (pattern !== 'solid' && width !== dashWidth)
    ) {
      if (pattern !== previousPattern)
        ctx.lineCap = pattern === 'solid' ? 'round' : 'butt';
      if (pattern === 'solid') ctx.setLineDash([]);
      else if (pattern === 'rail') ctx.setLineDash([width * 2.4, width * 2.1]);
      else ctx.setLineDash([width * 2.1, width * 1.5]);
      previousPattern = pattern;
      dashWidth = width;
    }
    ctx.stroke(path);
  };
};

/** Paints MVT geometry into a view tile for the globe's terrain-aware surface renderer.
 * @param layers Original source layers admitted at this zoom. @param theme Cartographic rules.
 * @param view Display tile, possibly finer than the original geometry. @param size Texture width and height.
 * @param fallback Base height in metres for unmeasured buildings. @param mode Ground or extruded presentation.
 * @param heightMode Fixed fallback or source-tile density estimates.
 * @param storePath Retains a road path for the lifetime of the painted tile when visible placement is requested.
 * @param checkpoint Optional pause before resuming a main-thread paint.
 * @param preferReadback Request a readback-oriented surface in larger worker pools.
 * @returns Surface bitmap and geographic labels. */
export const drawMvtTile = async (
  layers: ReadonlyMap<string, MvtTileData>,
  theme: Theme,
  view: MvtAddress,
  size: number,
  fallback: number,
  mode: import('./mvt-types.ts').MvtBuildingMode = 'extruded',
  heightMode: MvtFallbackHeightMode = 'fixed',
  storePath: (vertices: readonly LngLat[]) => CaptionPath = (vertices) =>
    vertices,
  checkpoint: (() => Promise<void> | undefined) | undefined = undefined,
  preferReadback = false
) => {
  const offscreen = typeof document === 'undefined';
  const canvas = offscreen
    ? new OffscreenCanvas(size, size)
    : document.createElement('canvas');
  canvas.width = canvas.height = size;
  // The theme covers every pixel with an opaque background. The bitmap can
  // keep the browser's native alpha representation when transferred to WebGL.
  const ctx = canvas.getContext(
    '2d',
    preferReadback
      ? { alpha: false, willReadFrequently: true }
      : { alpha: false }
  );
  if (!ctx || !('fillRect' in ctx))
    throw new Error('MVT cartography requires a 2D canvas.');
  let fillColor = theme.background;
  ctx.fillStyle = fillColor;
  ctx.fillRect(0, 0, size, size);
  ctx.lineCap = ctx.lineJoin = 'round';
  const stroke = tileStrokes(ctx);
  const fill = (path: Path2D, color: string) => {
    if (fillColor !== color) ctx.fillStyle = fillColor = color;
    ctx.fill(path, 'evenodd');
  };
  const painted: MvtPaintedFeature[] = [];
  const captions: MvtCaption[] = [];
  const anchors = buildingAnchors(size);
  const location = tileLocation(view, size);
  const layerStyles = new Map<MvtTileData, Style[]>();
  for (const { pass, name, tile, members, structure } of tilePaintPasses(
    layers,
    theme,
    view.z
  )) {
    const pause = checkpoint?.();
    if (pause) await pause;
    const { space } = tile.part.data;
    let { coordinates } = tile.part.data;
    const factor = 2 ** (view.z - space!.z),
      scale = (size * factor) / space!.extent;
    const left = (view.x - space!.x * factor) * size,
      top = (view.y - space!.y * factor) * size;
    ctx.setTransform(scale, 0, 0, scale, -left, -top);
    if (pass !== 'point' && !coordinates.length) continue;
    if (pass === 'point') {
      ctx.resetTransform();
      let p = tile.tilePoints;
      let features: typeof tile.part.data.features | undefined;
      for (let i = 0; i < p.length; i += 3) {
        if (checkpoint && i % 384 === 0) {
          const wait = checkpoint();
          if (wait) {
            await wait;
            p = tile.tilePoints;
          }
        }
        const x = p[i + 1] * scale - left,
          y = p[i + 2] * scale - top;
        if (
          x < -maxMvtStylePixels ||
          y < -maxMvtStylePixels ||
          x > size + maxMvtStylePixels ||
          y > size + maxMvtStylePixels
        )
          continue;
        const feature = tile.pointFeature
          ? tile.pointFeature(p[i])
          : (features ??= tile.part.data.features)[p[i]];
        if (!theme.accepts(name, feature.properties, 'point', view.z)) continue;
        const source = { sourceLayer: name, id: feature.id };
        const attrs = feature.properties,
          style = theme.style(name, attrs, view.z);
        const text = caption(style, attrs);
        // A named place is drawn as text. A POI and its name share one collision box.
        // Other point layers keep a marker independently of label placement.
        if (!style.poi && !(style.labelPoint && text)) {
          drawMarker(ctx, x, y, style);
          painted.push({
            kind: 'point',
            source,
            x,
            y,
            radius: style.pointRadius,
          });
        }
        if ((text || style.poi) && x >= 0 && x < size && y >= 0 && y < size) {
          captions.push({
            source,
            footprintId:
              style.poi || name === 'addresses' || name === 'housenumber'
                ? anchors.at(x, y)
                : undefined,
            text: text ?? '',
            at: location(x, y),
            length: Infinity,
            style,
            priority: text ? style.priority : 6,
            marker: style.poi,
          });
        }
      }
      continue;
    }
    // A Shortbread feature may contain thousands of footprints. Resolve its
    // style once. Keep a pickable ground footprint when optional 3D detail is dropped.
    const building = pass === 'fill' && isMvtBuilding(name);
    const footprints = building
      ? mvtBuildingFootprints(tile, fallback, heightMode)
      : undefined;
    const palette =
      building && heightMode === 'density'
        ? theme.buildingPalette(name).css
        : undefined;
    let styles = layerStyles.get(tile);
    if (!styles) layerStyles.set(tile, (styles = []));
    const minX = left / scale,
      maxX = (left + size) / scale;
    const minY = top / scale,
      maxY = (top + size) / scale;
    const maximumMargin = maxMvtStylePixels / (2 * scale);
    const outlineWidth =
      ((building ? 1 : 0.75) * Math.max(0.3, Math.min(1, (view.z - 10) / 6))) /
      scale;
    const layerShapes =
      members ?? shapes(tile, pass === 'fill' ? 'fill' : 'line');
    const outlineColor = building ? theme.buildingEdge : theme.areaEdge;
    const outline = (path: Path2D) =>
      stroke(path, outlineColor, outlineWidth, 'solid');
    const batch =
      building && factor <= 2 && layerShapes.length >= 256
        ? createFootprintPaintBatch<Shape>(
            size,
            scale,
            left,
            top,
            outlineWidth * scale,
            (path, shape) => {
              // A clipped outline or a previous hit test may have built the
              // contour already. Append other rings straight to the colour batch.
              if (shape.path) path.addPath(shape.path);
              else appendShape(path, shape, coordinates);
            },
            fill,
            outline
          )
        : undefined;
    const xy = batch ? (offscreen ? coordinates : snapshot(tile)) : undefined;
    let processed = 0;
    for (const shape of layerShapes) {
      if (checkpoint && (processed++ & 127) === 0) {
        const wait = checkpoint();
        if (wait) {
          await wait;
          // Other views may have grown the Wasm heap while this pass was paused.
          coordinates = tile.part.data.coordinates;
        }
      }
      // An overzoomed child covers only part of the source. Even the widest
      // supported stroke cannot enter from farther away than this margin.
      const gap = Math.max(
        minX - shape.right,
        shape.left - maxX,
        minY - shape.bottom,
        shape.top - maxY
      );
      if (
        gap > maximumMargin ||
        !theme.accepts(
          name,
          shape.attributes,
          pass === 'fill' ? 'polygon' : 'line',
          view.z
        )
      )
        continue;
      const style = (styles[shape.feature] ??= theme.style(
        name,
        shape.attributes,
        view.z
      ));
      if (gap * scale > style.lineWidth / 2) continue;
      if (mode === 'extruded' && footprints?.hidden[shape.feature]) continue;
      const { source } = shape;
      if (pass === 'casing') {
        if (style.casingWidth)
          stroke(
            shapePath(shape, coordinates),
            structure === 1 ? theme.bridgeCasing : theme.casing,
            style.lineWidth / scale,
            'solid'
          );
        continue;
      }
      if (pass === 'fill') {
        if (mode === 'extruded' && 'footprintId' in source)
          anchors.add({
            shape,
            tile,
            scale,
            left,
            top,
            id: source.footprintId,
          });
        const highlight = theme.source.buildingHighlight;
        const color =
          highlight &&
          'footprintId' in source &&
          source.footprintId === highlight.footprintId
            ? highlight.color
            : palette
              ? palette[footprints!.tints?.[shape.pathIndex] ?? 0]
              : style.fillColor;
        if (
          batch &&
          shape.left > 0 &&
          shape.top > 0 &&
          shape.right < space!.extent &&
          shape.bottom < space!.extent
        ) {
          batch.add(shape, color, undefined);
        } else {
          const path = shapePath(shape, coordinates);
          const edge = outlinePath(shape, path, coordinates, space!.extent);
          if (batch) batch.add(shape, color, edge === path ? undefined : edge);
          else {
            fill(path, color);
            outline(edge);
          }
        }
        painted.push({
          kind: 'fill',
          pathIndex: shape.pathIndex,
          building: footprints,
          source,
          path: shape.path ?? { shape, xy: xy! },
          scale,
          left,
          top,
          width: 0,
        });
        continue;
      }
      const text = caption(style, shape.attributes);
      if (!style.labelLine) {
        const path = shapePath(shape, coordinates);
        const width = style.lineWidth / scale;
        stroke(
          path,
          style.lineColor,
          (style.lineWidth - 2 * style.casingWidth) / scale,
          (structure === -1 && view.z >= 14) || style.linePattern === 'footway'
            ? 'footway'
            : 'solid'
        );
        if (style.linePattern === 'rail')
          stroke(path, theme.railStripe, width, 'rail');
        painted.push({
          kind: 'line',
          source,
          path,
          scale,
          left,
          top,
          width,
        });
      }
      if (text)
        for (const path of shape.parts) {
          const anchor = lineAnchor(
            clippedLine(path, coordinates, scale, left, top, size)
          );
          if (anchor) {
            captions.push({
              source,
              line: offscreen ? path : undefined,
              paths: offscreen
                ? undefined
                : captionPaths(
                    tile,
                    path,
                    scale,
                    left,
                    top,
                    size,
                    location,
                    storePath
                  ),
              text,
              style,
              priority: 1,
              marker: false,
              length: anchor.length,
              at: location(anchor.x, anchor.y),
              along: location(
                anchor.x + Math.cos(anchor.angle),
                anchor.y + Math.sin(anchor.angle)
              ),
            });
          }
        }
    }
    batch?.flush();
  }
  if ('transferToImageBitmap' in canvas)
    return { image: canvas.transferToImageBitmap(), captions, painted };
  const image = await createImageBitmap(canvas);
  return { image, captions, painted };
};

/** Restore lazy label paths from the resident geometry without re-clipping fixed labels.
 * @param captions Candidates in their original order. @param layers Resident source layers.
 * @param view Display address. @param size Tile size. @param store Path owner for visible placement. */
export const restoreMvtCaptions = (
  captions: readonly MvtCaption[],
  layers: ReadonlyMap<string, MvtTileData>,
  view: MvtAddress,
  size: number,
  store: (vertices: readonly LngLat[]) => CaptionPath
) => {
  const location = tileLocation(view, size);
  for (const item of captions) {
    if (!item.line) continue;
    const tile = layers.get(item.source.sourceLayer)!;
    const space = tile.part.data.space!;
    const factor = 2 ** (view.z - space.z);
    item.paths = captionPaths(
      tile,
      item.line,
      (size * factor) / space.extent,
      (view.x - space.x * factor) * size,
      (view.y - space.y * factor) * size,
      size,
      location,
      store
    );
  }
};

/** Rebuild only the painted exteriors of a transferred layer, on the first pick.
 * @param layer Independent physical coordinates and metadata. @param indices Painted exterior paths.
 * @param view Display address. @param size Tile size. @param fallback Fallback roof height.
 * @param heightMode Source density or fixed height. @returns Visible contours in paint order. */
export const restoreMvtFootprints = (
  layer: MvtTileData,
  indices: Uint32Array,
  view: MvtAddress,
  size: number,
  fallback: number,
  heightMode: MvtFallbackHeightMode
) => {
  const { space, coordinates: xy } = layer.part.data;
  const factor = 2 ** (view.z - space!.z),
    scale = (size * factor) / space!.extent;
  const left = (view.x - space!.x * factor) * size,
    top = (view.y - space!.y * factor) * size;
  const building = mvtBuildingFootprints(layer, fallback, heightMode);
  const painted: MvtPaintedFeature[] = [];
  for (const shape of shapes(layer, 'fill')) {
    if (shape.pathIndex !== indices[painted.length]) continue;
    painted.push({
      kind: 'fill',
      pathIndex: shape.pathIndex,
      building,
      source: shape.source,
      path: { shape, xy },
      scale,
      left,
      top,
      width: 0,
    });
  }
  return painted;
};
