// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Batches disjoint footprints on dense overview tiles while retaining source paint order at overlaps.
 * @typeParam Shape Source geometry with a bounding box in tile coordinates.
 * @param size Tile bitmap width. @param scale Source units to bitmap pixels.
 * @param left Horizontal bitmap offset. @param top Vertical bitmap offset. @param width Stroke width in pixels.
 * @param append Adds a footprint's original rings to a combined path.
 * @param fill Paints one colour with the even-odd rule. @param stroke Paints true exterior and courtyard edges.
 * @returns Submit visible footprints and flush before changing the canvas transform. */
export const createFootprintPaintBatch = <
  Shape extends {
    left: number;
    top: number;
    right: number;
    bottom: number;
  },
>(
  size: number,
  scale: number,
  left: number,
  top: number,
  width: number,
  append: (path: Path2D, shape: Shape) => void,
  fill: (path: Path2D, color: string) => void,
  stroke: (path: Path2D) => void
) => {
  const side = Math.min(256, Math.ceil(size / 2)),
    cellSize = size / side;
  const cell = (value: number) =>
    Math.max(0, Math.min(side - 1, Math.floor(value / cellSize)));
  // Include the stroke and its antialias fringe. Any two footprints affecting the
  // same pixel must then visit a common cell and receive strictly increasing passes.
  const fringe = 1 + width / 2;
  const nextPass = new Uint16Array(side * side);
  const passes: Map<
    string,
    {
      fill: Path2D;
      count: number;
      joined?: Path2D;
      cuts?: { fill: Path2D; outline: Path2D };
    }
  >[] = [];
  let count = 0;
  const flush = () => {
    for (const pass of passes) {
      const edges = pass.size > 1 ? new Path2D() : undefined;
      for (const [color, group] of pass) {
        if (group.joined) {
          group.joined.addPath(group.fill);
          group.fill = group.joined;
        }
        const outline = edges ?? group.cuts?.outline;
        if (outline) outline.addPath(group.fill);
        if (group.cuts) {
          edges?.addPath(group.cuts.outline);
          group.fill.addPath(group.cuts.fill);
        }
        fill(group.fill, color);
        if (!edges) stroke(outline ?? group.fill);
      }
      if (edges) stroke(edges);
    }
    passes.length = 0;
    count = 0;
    nextPass.fill(0);
  };
  return {
    add: (shape: Shape, color: string, cutOutline: Path2D | undefined) => {
      if (count === 2048) flush();
      const x0 = cell(shape.left * scale - left - fringe),
        x1 = cell(shape.right * scale - left + fringe);
      const y0 = cell(shape.top * scale - top - fringe),
        y1 = cell(shape.bottom * scale - top + fringe);
      let order = 0;
      for (let y = y0; y <= y1; y++)
        for (let i = y * side + x0; i <= y * side + x1; i++)
          order = Math.max(order, nextPass[i]);
      for (let y = y0; y <= y1; y++)
        nextPass.fill(order + 1, y * side + x0, y * side + x1 + 1);
      const pass = (passes[order] ??= new Map());
      let group = pass.get(color);
      if (!group) pass.set(color, (group = { fill: new Path2D(), count: 0 }));
      // Only cut contours differ between fill and stroke. Each pass is disjoint,
      // so we can combine those at flush without replaying every later building.
      if (cutOutline) {
        const cuts = (group.cuts ??= {
          fill: new Path2D(),
          outline: new Path2D(),
        });
        cuts.outline.addPath(cutOutline);
        append(cuts.fill, shape);
      } else {
        // Extending a single large Canvas path is expensive on dense city tiles.
        // Join bounded chunks without extra fills or changing the overlap order.
        if (group.count === 32) {
          if (group.joined) group.joined.addPath(group.fill);
          else group.joined = group.fill;
          group.fill = new Path2D();
          group.count = 0;
        }
        append(group.fill, shape);
        group.count++;
      }
      count++;
    },
    flush,
  };
};
