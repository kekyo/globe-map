// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { BinaryWriter } from '@bufbuild/protobuf/wire';

/** Three disjoint station buildings in one feature, one courtyard and a named POI.
 * @param centerX Station centre in tile coordinates.
 * @param centerY Station centre in tile coordinates.
 * @param heightMeters Optional measured roof height. Omit for fallback height tests.
 * @returns Encoded buildings and point of interest. */
export const stationTile = (
  centerX: number,
  centerY: number,
  heightMeters?: number
) => {
  const cx = Math.round(centerX),
    cy = Math.round(centerY);
  const geometry = new BinaryWriter();
  let lastX = 0,
    lastY = 0;
  const ring = (coordinates: number[][]) => {
    for (const [i, [x, y]] of coordinates.entries()) {
      if (i === 0) geometry.uint32(9);
      if (i === 1) geometry.uint32((coordinates.length - 1) * 8 + 2);
      geometry.sint32(cx + x - lastX).sint32(cy + y - lastY);
      lastX = cx + x;
      lastY = cy + y;
    }
    geometry.uint32(15);
  };
  ring([
    [-55, -110],
    [55, -110],
    [55, 110],
    [-55, 110],
  ]);
  ring([
    [-30, 50],
    [-30, 90],
    [30, 90],
    [30, 50],
  ]);
  ring([
    [190, 170],
    [290, 170],
    [290, 270],
    [190, 270],
  ]);
  // This neighboring roof crosses the left side of the concourse caption.
  ring([
    [-260, -140],
    [-130, -140],
    [-130, 90],
    [-260, 90],
  ]);
  const tile = new BinaryWriter();
  const layer = (name: string, type: number, commands: Uint8Array) => {
    const measured = name === 'buildings' && heightMeters !== undefined;
    const feature = new BinaryWriter()
      .uint32(8)
      .uint64(9007199254740993n)
      .uint32(18)
      .bytes(measured ? Uint8Array.of(0, 0, 1, 1) : Uint8Array.of(0, 0))
      .uint32(24)
      .uint32(type)
      .uint32(34)
      .bytes(commands)
      .finish();
    const value = new BinaryWriter()
      .uint32(10)
      .string('Station Platform Concourse')
      .finish();
    const layer = new BinaryWriter()
      .uint32(120)
      .uint32(2)
      .uint32(10)
      .string(name)
      .uint32(18)
      .bytes(feature)
      .uint32(26)
      .string('name')
      .uint32(34)
      .bytes(value);
    if (measured) {
      const height = new BinaryWriter()
        .uint32(10)
        .string(String(heightMeters))
        .finish();
      layer.uint32(26).string('height').uint32(34).bytes(height);
    }
    layer.uint32(40).uint32(4096);
    tile.uint32(26).bytes(layer.finish());
  };
  layer('buildings', 3, geometry.finish());
  layer('pois', 1, new BinaryWriter().uint32(9).sint32(cx).sint32(cy).finish());
  return tile.finish();
};
