// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { compileMvtFilter, mvtWidth } from './mvt-filter.ts';
import type { MvtLayerFilter, MvtLayerStyle, MvtTheme } from './mvt-types.ts';
import { mvtBuildingPalette } from './mvt-building-palette.ts';

// Style roles are shared by the Shortbread and OpenMapTiles naming schemes.
// Geometry still comes from the wire, including mixed/unknown physical layers.
const palettes = {
  light: {
    background: '#f2efe9',
    area: '#dad6ca',
    green: '#add19e',
    residential: '#e4e2e0',
    commercial: '#efdcd7',
    park: '#b9d8af',
    forest: '#a3c49a',
    grass: '#cde1b7',
    land: '#dfdfbd',
    water: '#aad3df',
    building: '#d5c5bb',
    buildingEdge: '#8d786bb8',
    areaEdge: '#52665b63',
    road: '#ffffff',
    casing: '#b3a59b',
    bridgeCasing: '#796f69',
    major: '#f7cd87',
    highway: '#e995a1',
    primary: '#efad91',
    tertiary: '#f3e4b4',
    transit: '#557e98',
    healthcare: '#b5575b',
    rail: '#77726e',
    railStripe: '#f4f1ed',
    footway: '#b77d71',
    boundary: '#ae88a5',
    line: '#908378',
    point: '#846585',
    text: '#3e3d3b',
    halo: '#ffffff',
  },
  dark: {
    background: '#24292d',
    area: '#363c42',
    green: '#354e42',
    residential: '#33383d',
    commercial: '#493c41',
    park: '#3b5947',
    forest: '#304d3b',
    grass: '#4a624a',
    land: '#39433c',
    water: '#263f51',
    building: '#515055',
    buildingEdge: '#ad9fa9aa',
    areaEdge: '#a3b7b36b',
    road: '#69696b',
    casing: '#403e43',
    bridgeCasing: '#a59d94',
    major: '#ab906c',
    highway: '#c18785',
    primary: '#bc9176',
    tertiary: '#93866d',
    transit: '#80a4c7',
    healthcare: '#d68d8d',
    rail: '#828992',
    railStripe: '#e0e2dc',
    footway: '#c79b89',
    boundary: '#877895',
    line: '#7a7f85',
    point: '#d6a2c3',
    text: '#ede8dc',
    halo: '#20242a',
  },
};

const object = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const names = (input: unknown): string[] => {
  if (
    !Array.isArray(input) ||
    !input.every((v) => typeof v === 'string' && v.length)
  )
    throw new TypeError(
      'Expected a list of nonempty MVT layer or field names.'
    );
  return [...input];
};

/** Compiles a detached layer selection. @param filter Public filter, or all layers. @returns Exact-name predicate. */
export const mvtLayerFilter = (filter: MvtLayerFilter | null) => {
  if (
    filter !== null &&
    (!object(filter) ||
      Object.keys(filter).some((key) => key !== 'include' && key !== 'exclude'))
  )
    throw new TypeError('Invalid MVT layer filter.');
  const include =
    filter?.include === undefined ? undefined : new Set(names(filter.include));
  const exclude = new Set(
    filter?.exclude === undefined ? [] : names(filter.exclude)
  );
  return (name: string) =>
    (!include || include.has(name)) && !exclude.has(name);
};

const color = (value: unknown): string => {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value))
    throw new RangeError('Expected a six-digit MVT theme color.');
  return value;
};

const numbers = new Set(['lineWidth', 'pointRadius', 'textSize']);
/** Maximum pixel size accepted for a layer's line, marker or text override. */
export const maxMvtStylePixels = 128;
const colors = new Set(['fillColor', 'lineColor', 'pointColor', 'textColor']);
const water = new Set([
  'ocean',
  'water',
  'waterway',
  'water_polygons',
  'water_lines',
  'water_name',
  'water_lines_labels',
  'water_polygons_labels',
  'ferries',
]);
const land = new Set(['land', 'landuse', 'landcover', 'park', 'sites']);
const landColors = new Map<string, keyof typeof palettes.light>([
  ['residential', 'residential'],
  ['commercial', 'commercial'],
  ['retail', 'commercial'],
  ['park', 'park'],
  ['garden', 'park'],
  ['recreation_ground', 'park'],
  ['wood', 'forest'],
  ['forest', 'forest'],
  ['grass', 'grass'],
  ['grassland', 'grass'],
  ['meadow', 'grass'],
  ['scrub', 'green'],
  ['farmland', 'green'],
]);
const roads = new Set([
  'streets',
  'street_polygons',
  'street_labels',
  'streets_polygons_labels',
  'street_labels_points',
  'transportation',
  'transportation_name',
  'highway',
  'roads',
  'road',
  'bridges',
]);
const roadsByKind = new Map<
  string,
  {
    color: 'highway' | 'primary' | 'major' | 'tertiary' | 'rail' | 'road';
    width: number;
  }
>();
for (const [color, width, kinds] of [
  ['highway', 6, ['motorway', 'trunk', 'motorway_link', 'trunk_link']],
  ['primary', 5, ['primary', 'primary_link']],
  ['major', 4, ['secondary', 'secondary_link']],
  ['tertiary', 3.5, ['tertiary', 'tertiary_link']],
  ['rail', 1.3, ['rail', 'railway', 'light_rail', 'tram', 'subway']],
  ['road', 1.1, ['footway', 'path', 'steps', 'track', 'cycleway', 'service']],
] as const)
  for (const kind of kinds) roadsByKind.set(kind, { color, width });
const minorRoad = { color: 'road', width: 2.4 } as const;
const mainRails = new Set(['rail', 'railway', 'light_rail', 'narrow_gauge']);
const serviceTracks = new Set([
  'siding',
  'yard',
  'crossover',
  'spur',
  'service',
]);
const footways = new Set(['footway', 'path', 'steps']);
const pointLabels = new Set([
  'place',
  'place_labels',
  'boundary_labels',
  'addresses',
  'housenumber',
  'water_name',
  'water_polygons_labels',
  'streets_polygons_labels',
  'street_labels_points',
]);
const facilities = new Set(['poi', 'pois', 'public_transport']);
const placeRanks = new Map<string, { size: number; priority: number }>();
for (const [size, priority, kinds] of [
  [17, -3, ['city']],
  [14, -2, ['town']],
  [12, 0, ['suburb', 'village']],
  [11, 2, ['quarter', 'neighbourhood', 'hamlet', 'locality']],
] as const)
  for (const kind of kinds) placeRanks.set(kind, { size, priority });
const stations = new Set(['station', 'halt']);
const defaultLabelFields = [
  'name',
  'name_en',
  'ref',
  'housenumber',
  'housename',
];
const labels = new Set([
  'water_name',
  'transportation_name',
  'street_labels',
  'water_lines_labels',
]);
const order = (name: string) => {
  if (land.has(name)) return 0;
  if (water.has(name)) return 1;
  if (name === 'building' || name === 'buildings') return 4;
  if (roads.has(name)) return 3;
  return 2;
};

/** Identifies physical layers that paint road geometry.
 * @param name Physical layer name from the tileset.
 * @returns Whether its lines participate in road casing and bridge ordering. */
export const isMvtRoadLayer = (name: string) =>
  roads.has(name) && !labels.has(name);

/** Validates and detaches the selection for one display, independent of its shared tile style.
 * @param footprintId Exterior ring ID from picking. @param value Six-digit RGB colour.
 * @returns The selected ring and its validated colour. */
export const mvtBuildingHighlight = (footprintId: string, value: string) => {
  if (!footprintId || typeof footprintId !== 'string')
    throw new TypeError('Invalid footprint ID.');
  return { footprintId, color: color(value) };
};

/** Resolves a serializable style against a built-in palette. @param input Preset or theme data. @returns Detached styles and draw ordering. */
export const mvtTheme = (input: MvtTheme) => {
  const spec = typeof input === 'string' ? { base: input } : input;
  if (!object(spec) || !Object.hasOwn(palettes, spec.base ?? 'light'))
    throw new RangeError('Unknown MVT theme.');
  const palette = palettes[spec.base ?? 'light'];
  const background = color(spec.background ?? palette.background);
  const bridges = new Map<string, ReturnType<typeof compileMvtFilter>>(),
    tunnels = new Map<string, ReturnType<typeof compileMvtFilter>>();
  const filters = new Map<string, ReturnType<typeof compileMvtFilter>>(),
    widths = new Map<string, ReturnType<typeof mvtWidth>>();
  const overrides = new Map<string, MvtLayerStyle>();
  if (spec.layers !== undefined && !object(spec.layers))
    throw new TypeError('Invalid MVT theme layers.');
  for (const [name, style] of Object.entries(spec.layers ?? {})) {
    if (!name || !object(style))
      throw new TypeError('Invalid MVT layer style.');
    for (const [key, value] of Object.entries(style)) {
      if (colors.has(key)) color(value);
      else if (key === 'bridgeFilter')
        bridges.set(name, compileMvtFilter(value));
      else if (key === 'tunnelFilter')
        tunnels.set(name, compileMvtFilter(value));
      else if (key === 'filter') filters.set(name, compileMvtFilter(value));
      else if (key === 'lineWidth' && Array.isArray(value))
        widths.set(name, mvtWidth(value, maxMvtStylePixels));
      else if (numbers.has(key)) {
        if (!Number.isFinite(value) || value <= 0 || value > maxMvtStylePixels)
          throw new RangeError('Invalid MVT style size.');
      } else if (key !== 'labelFields')
        throw new RangeError('Unknown MVT style property: ' + key);
    }
    overrides.set(name, {
      ...structuredClone(style),
      ...(style.labelFields !== undefined && {
        labelFields: names(style.labelFields),
      }),
    });
  }
  const byName = <T>([a]: [string, T], [b]: [string, T]) =>
    a < b ? -1 : a > b ? 1 : 0;
  const highlight = spec.buildingHighlight;
  const key = JSON.stringify([
    spec.base ?? 'light',
    background.toLowerCase(),
    [...overrides]
      .sort(byName)
      .map(([name, style]) => [name, Object.entries(style).sort(byName)]),
  ]);
  const buildingPalettes = new Map<
    string,
    ReturnType<typeof mvtBuildingPalette>
  >();
  return {
    key,
    buildingHighlight: highlight
      ? mvtBuildingHighlight(highlight.footprintId, highlight.color)
      : undefined,
    graded: (name: string) => bridges.has(name) || tunnels.has(name),
    structure: (
      name: string,
      p: Readonly<Record<string, unknown>>,
      z: number
    ) =>
      tunnels.get(name)?.(p, 'line', z)
        ? -1
        : bridges.get(name)?.(p, 'line', z)
          ? 1
          : 0,
    accepts: (
      name: string,
      p: Readonly<Record<string, unknown>>,
      kind: 'point' | 'line' | 'polygon',
      z: number
    ) => filters.get(name)?.(p, kind, z) ?? true,
    // Detach the structured-clone input from the caller's mutable options.
    source: {
      base: spec.base ?? 'light',
      background,
      layers: Object.fromEntries(overrides),
    },
    background,
    halo: palette.halo,
    railStripe: palette.railStripe,
    casing: palette.casing,
    bridgeCasing: palette.bridgeCasing,
    buildingEdge: palette.buildingEdge,
    areaEdge: palette.areaEdge,
    buildingPalette: (group: string) => {
      const color = overrides.get(group)?.fillColor ?? palette.building;
      let entry = buildingPalettes.get(color);
      if (!entry)
        buildingPalettes.set(
          color,
          (entry = mvtBuildingPalette(color, palette.buildingEdge))
        );
      return entry;
    },
    order,
    style: (
      name: string,
      properties: Readonly<Record<string, unknown>>,
      zoom = 15
    ) => {
      const kind = String(properties.kind ?? properties.class ?? '');
      const road = roadsByKind.get(kind) ?? minorRoad;
      const place = name === 'place' || name === 'place_labels';
      const poi = facilities.has(name);
      let fillColor = palette.area,
        lineColor = palette.line,
        lineWidth = 1.5;
      let linePattern: 'solid' | 'rail' | 'footway' = 'solid';
      let casingWidth = 0;
      if (water.has(name)) fillColor = lineColor = palette.water;
      else if (roads.has(name)) {
        fillColor = lineColor = palette[road.color];
        const zoomScale = Math.max(0.45, Math.min(3, 2 ** ((zoom - 15) / 2)));
        lineWidth = road.width * zoomScale;
        // OpenMapTiles can put the specific railway or path type in subclass.
        const subtype = String(properties.subclass ?? kind);
        if (
          mainRails.has(subtype) ||
          (mainRails.has(kind) && subtype === 'service')
        ) {
          lineColor = palette.rail;
          if (serviceTracks.has(String(properties.service ?? subtype))) {
            lineWidth = Math.min(2, 1.1 * zoomScale);
          } else if (zoom >= 14) {
            linePattern = 'rail';
            lineWidth = Math.max(2.1, Math.min(3.6, 2.2 * zoomScale));
          }
        } else if (footways.has(subtype)) {
          lineColor = palette.footway;
          if (zoom >= 14) {
            linePattern = 'footway';
            lineWidth = Math.max(1.2, Math.min(2.1, 1.2 * zoomScale));
          }
        }
        const value = overrides.get(name)?.lineWidth;
        const width =
          (typeof value === 'number' ? value : widths.get(name)?.(zoom)) ??
          lineWidth;
        if (
          zoom >= 14 &&
          width >= 2.3 &&
          linePattern === 'solid' &&
          road.color !== 'rail' &&
          (road.width > 1.1 || kind === 'service')
        )
          casingWidth = Math.min(1.25, 0.2 + width * 0.15);
      } else if (land.has(name))
        fillColor =
          palette[landColors.get(kind) ?? (name === 'park' ? 'park' : 'land')];
      else if (name === 'buildings' || name === 'building')
        fillColor = palette.building;
      else if (name === 'boundary' || name === 'boundaries')
        lineColor = palette.boundary;
      let pointColor = palette.point,
        priority = 3,
        textSize = poi ? 10 : 11;
      if (place) {
        const rank = placeRanks.get(kind);
        textSize = rank ? rank.size + (zoom >= 14 ? 1 : 0) : 14;
        priority = rank?.priority ?? 0;
      } else if (
        poi &&
        stations.has(String(properties.railway ?? properties.subclass ?? kind))
      ) {
        pointColor = palette.transit;
        priority = -1;
        textSize = 12;
      } else if (name === 'public_transport' || kind === 'railway') {
        pointColor = palette.transit;
        priority = 2;
      } else if (properties.healthcare || properties.amenity === 'hospital') {
        pointColor = palette.healthcare;
        priority = 1;
      } else if (name === 'addresses' || name === 'housenumber') priority = 5;
      const override = overrides.get(name);
      const width =
        typeof override?.lineWidth === 'number'
          ? override.lineWidth
          : (widths.get(name)?.(zoom) ?? lineWidth);
      return {
        fillColor,
        lineColor,
        linePattern,
        pointColor,
        pointRadius: poi ? 1.8 : 2.6,
        textColor: palette.text,
        textSize,
        labelFields: defaultLabelFields,
        labelLine: labels.has(name),
        labelPoint: pointLabels.has(name),
        poi,
        priority,
        ...override,
        lineWidth: width,
        casingWidth,
      };
    },
  };
};
