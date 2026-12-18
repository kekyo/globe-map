// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { TerrainTileRequest } from 'globe-map';

/** Attribution for the Terrain Tiles dataset used by the local and remote Terrarium tiles. */
export const terrariumCredits = {
  /** Dataset description and original attribution notices. */
  links: [
    {
      text: 'Terrain Tiles on AWS',
      url: 'https://registry.opendata.aws/terrain-tiles/',
    },
    {
      text: 'Source attributions',
      url: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    },
  ],
  /** Provider notices by coverage area. */
  providers: [
    'Global GMTED2010 and SRTM, US 3DEP · U.S. Geological Survey',
    'Global ETOPO1 · U.S. National Oceanic and Atmospheric Administration',
    'Europe · EU-DEM, produced using Copernicus data and information funded by the European Union',
    'ArcticDEM · DigitalGlobe, Inc. imagery, funded by National Science Foundation awards 1043681, 1559691 and 1542736',
    'Australia · © Commonwealth of Australia (Geoscience Australia) 2017',
    'Austria · © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich',
    'Canada · Contains information licensed under the Open Government Licence – Canada',
    'Mexico · INEGI, Continental relief, 2016',
    'New Zealand · Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved)',
    'Norway · © Kartverket',
    'United Kingdom · © Environment Agency copyright and/or database right 2015. All rights reserved',
  ],
} as const;

/** Locates an XYZ tile on the Web Mercator grid used by Terrain Tiles.
 * @param z Source zoom. @param x Column from the west. @param y Row from the north.
 * @returns The tile address and its geographic bounds. */
export const terrariumTile = (
  z: number,
  x: number,
  y: number
): TerrainTileRequest => {
  const n = 2 ** z;
  const latitude = (row: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI;
  return {
    z,
    x,
    y,
    bounds: {
      west: (x / n) * 360 - 180,
      east: ((x + 1) / n) * 360 - 180,
      north: latitude(y),
      south: latitude(y + 1),
    },
  };
};
