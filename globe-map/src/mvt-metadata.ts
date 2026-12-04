// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { MvtSourceOptions } from './mvt-types.ts';
import { fetchMvtBytes } from './mvt-transfer.ts';
import type { Attribution } from './types.ts';

/** Inclusive source zoom range. */
export interface MvtZoomRange {
  /** First available resolution. */
  readonly minZoom: number;
  /** Last available resolution. */
  readonly maxZoom: number;
}
/** Effective service metadata, with physical layer zoom limits when advertised. */
export interface MvtMetadata extends MvtZoomRange {
  /** Effective XYZ template. */
  readonly urlTemplate: string;
  /** Displayable credits supplied by TileJSON, if any. */
  readonly attributions?: readonly Attribution[];
  /** Absent when the service has no layer inventory. */
  readonly layers?: ReadonlyMap<string, MvtZoomRange>;
}
const baseUrl = () =>
  typeof document === 'undefined' ? 'http://localhost/' : document.baseURI;
const url = (value: unknown, template: boolean, base: string) => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    (template && !['{z}', '{x}', '{y}'].every((k) => value.includes(k))) ||
    /[{}]/.test(template ? value.replace(/\{[zxy]\}/g, '') : value)
  )
    throw new TypeError(
      template ? 'Expected an XYZ URL template.' : 'Expected a TileJSON URL.'
    );
  const resolved = new URL(value, base);
  if (!['http:', 'https:'].includes(resolved.protocol))
    throw new TypeError('Expected an HTTP(S) tile service.');
  return resolved.href.replace(/%7B([zxy])%7D/gi, '{$1}');
};
const zoomRange = (minZoom: number, maxZoom: number) => {
  if (
    !Number.isInteger(minZoom) ||
    !Number.isInteger(maxZoom) ||
    minZoom < 0 ||
    maxZoom > 22 ||
    minZoom > maxZoom
  )
    throw new RangeError('Invalid MVT zoom range.');
  return { minZoom, maxZoom };
};
/** Validates user settings before registration. Direct templates require no discovery request.
 * @param options Construction settings. @returns A direct source or the explicit metadata address. */
export const mvtConfiguration = (
  options: MvtSourceOptions
): MvtMetadata | string => {
  if ('tileJsonUrl' in options) {
    if (
      'urlTemplate' in options ||
      'minZoom' in options ||
      'maxZoom' in options
    )
      throw new TypeError('TileJSON supplies its own XYZ configuration.');
    url(options.tileJsonUrl, false, baseUrl());
    return options.tileJsonUrl!;
  }
  url(options.urlTemplate, true, baseUrl());
  return {
    urlTemplate: options.urlTemplate,
    ...zoomRange(options.minZoom ?? 0, options.maxZoom ?? 22),
  };
};
/** Reads a TileJSON document and resolves templates against the final response URL.
 * @param address Explicit document address. @param signal Visible demand lifetime. @returns Validated XYZ metadata. */
export const readMvtMetadata = async (
  address: string,
  signal: AbortSignal
): Promise<MvtMetadata> => {
  const response = await fetchMvtBytes(address, signal, 'TileJSON');
  signal.throwIfAborted();
  const json = JSON.parse(new TextDecoder().decode(response.bytes));
  if (
    !json ||
    typeof json.tilejson !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(json.tilejson) ||
    !Array.isArray(json.tiles) ||
    !json.tiles.length ||
    (json.scheme !== undefined && json.scheme !== 'xyz')
  )
    throw new RangeError('Expected XYZ TileJSON metadata.');
  const range = zoomRange(json.minzoom ?? 0, json.maxzoom ?? 22);
  const base = new URL(response.url, baseUrl()).href;
  const urlTemplate = url(json.tiles[0], true, base);
  let attributions: readonly Attribution[] | undefined;
  if (typeof json.attribution === 'string' && json.attribution.trim()) {
    const { readMvtAttributions } = await import('./mvt-attribution.ts');
    signal.throwIfAborted();
    attributions = readMvtAttributions(json.attribution, base);
  }
  const metadata = { urlTemplate, ...range, attributions };
  if (json.vector_layers === undefined) return metadata;
  if (!Array.isArray(json.vector_layers))
    throw new TypeError('Invalid TileJSON layer list.');
  const layers = new Map<string, MvtZoomRange>();
  for (const layer of json.vector_layers) {
    if (
      typeof layer?.id !== 'string' ||
      !layer.id.length ||
      layers.has(layer.id)
    )
      throw new TypeError('Invalid TileJSON layer ID.');
    layers.set(
      layer.id,
      zoomRange(layer.minzoom ?? range.minZoom, layer.maxzoom ?? range.maxZoom)
    );
  }
  return { ...metadata, layers };
};
