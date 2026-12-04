// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/**
 * Independent legacy JavaScript normalization oracle.
 * Source: chronical-decade/src/elevation-datum.ts at commit c7df8e5.
 * Only public names, independent structural types, imports and the two
 * observation statements differ. Existing comments and numeric operation order
 * remain unchanged. Runtime helpers come only from the frozen JSON fixture.
 */
import {
  elevationFloat,
  elevationSampleCount,
  type LegacyElevationGrid,
} from './elevation-json-legacy-fixture.ts';

/** Source metadata used by the preserved normalization algorithm.
 * @remarks Acquisition settings and credits are not read by this oracle. */
export interface LegacyElevationNormalizerInput {
  /** Declared source datum; unknown remains unresolved. */
  readonly verticalReference: string;
  /** Conservative raw source lower bound. */
  readonly minimumMeters: number;
  /** Conservative raw source upper bound. */
  readonly maximumMeters: number;
  /** Explicit source-to-scene interpretation. */
  readonly interpretation:
    | {
        /** Use the same reference. */
        readonly mode: 'direct';
      }
    | {
        /** Explicitly approximate another reference. */
        readonly mode: 'approximate';
        /** Named destination reference. */
        readonly targetReference: string;
      }
    | {
        /** Add a location-dependent correction. */
        readonly mode: 'grid';
        /** Referenced offset model. */
        readonly modelId: string;
      };
}

/** Location-dependent metre offsets: target height = source height + grid value.
 * @remarks A geoid model's sign and actual datum/epoch must match this direction;
 * the caller must not infer a conversion merely from the word "geoid". */
export interface LegacyElevationCorrection {
  /** Referenced model identity. */
  readonly id: string;
  /** Version of the correction samples. */
  readonly revision: string;
  /** Actual source vertical reference. */
  readonly fromReference: string;
  /** Actual destination vertical reference. */
  readonly toReference: string;
  /** Offset grid, tagged with the destination reference. */
  readonly grid: LegacyElevationGrid;
}

const axis = (latitude: number, mercator: boolean): number =>
  mercator ? Math.asinh(Math.tan((latitude * Math.PI) / 180)) : latitude;
const latitude = (value: number, mercator: boolean): number =>
  mercator ? (Math.atan(Math.sinh(value)) * 180) / Math.PI : value;

const copyGrid = (grid: LegacyElevationGrid): LegacyElevationGrid => {
  if (
    !grid ||
    grid.unit !== 'meters' ||
    typeof grid.verticalReference !== 'string' ||
    !grid.verticalReference.trim() ||
    !['web-mercator', 'equirectangular'].includes(grid.tilingScheme) ||
    !['nodes', 'cell-centers'].includes(grid.sampleLocation) ||
    ![0, 1].includes(grid.halo)
  )
    throw new RangeError('Invalid elevation grid metadata.');
  const count = elevationSampleCount(
    grid.width + 2 * grid.halo,
    grid.height + 2 * grid.halo
  );
  elevationSampleCount(grid.width, grid.height);
  if (grid.sampleLocation === 'nodes' && (grid.width < 2 || grid.height < 2))
    throw new RangeError('Node grids need two samples per axis.');
  const { bounds } = grid,
    limit = grid.tilingScheme === 'web-mercator' ? 85.0511287798066 : 90;
  if (
    !bounds ||
    ![bounds.west, bounds.north, bounds.east, bounds.south].every(
      Number.isFinite
    ) ||
    bounds.west < -180 ||
    bounds.west >= 180 ||
    bounds.east <= bounds.west ||
    bounds.east > bounds.west + 360 ||
    bounds.north <= bounds.south ||
    bounds.north > limit ||
    bounds.south < -limit ||
    !(grid.values instanceof Float32Array) ||
    !(grid.validity instanceof Uint8Array) ||
    grid.values.length !== count ||
    grid.validity.length !== count
  )
    throw new RangeError('Invalid elevation grid bounds or arrays.');
  for (let i = 0; i < count; i++)
    if (
      grid.validity[i] > 1 ||
      (grid.validity[i] && !Number.isFinite(grid.values[i]))
    )
      throw new RangeError('Invalid valid elevation sample.');
  return {
    ...grid,
    bounds: { ...bounds },
    values: grid.values.slice(),
    validity: grid.validity.slice(),
  };
};

const sample = (
  grid: LegacyElevationGrid,
  lng: number,
  lat: number
): number => {
  const b = grid.bounds,
    center = (b.west + b.east) / 2;
  if (lng < b.west || lng > b.east)
    lng = center + ((((lng - center + 180) % 360) + 360) % 360) - 180;
  if (lng < b.west || lng > b.east || lat < b.south || lat > b.north)
    throw new RangeError(
      'No vertical correction covers this elevation sample.'
    );
  const nodes = grid.sampleLocation === 'nodes',
    mercator = grid.tilingScheme === 'web-mercator';
  const columns = grid.width - Number(nodes),
    rows = grid.height - Number(nodes),
    shift = grid.halo - (nodes ? 0 : 0.5),
    stride = grid.width + 2 * grid.halo;
  const rawX =
    (lng === b.west
      ? 0
      : lng === b.east
        ? columns
        : ((lng - b.west) / (b.east - b.west)) * columns) + shift;
  const rawY =
    (lat === b.north
      ? 0
      : lat === b.south
        ? rows
        : ((axis(b.north, mercator) - axis(lat, mercator)) /
            (axis(b.north, mercator) - axis(b.south, mercator))) *
          rows) + shift;
  const x = Math.max(0, Math.min(stride - 1, rawX)),
    y = Math.max(0, Math.min(grid.height + 2 * grid.halo - 1, rawY));
  const x0 = Math.floor(x),
    x1 = Math.min(stride - 1, x0 + 1),
    y0 = Math.floor(y),
    y1 = Math.min(grid.height + 2 * grid.halo - 1, y0 + 1),
    tx = x - x0,
    ty = y - y0;
  const ids = [
      y0 * stride + x0,
      y0 * stride + x1,
      y1 * stride + x0,
      y1 * stride + x1,
    ],
    weights = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
  let value = 0;
  for (let i = 0; i < 4; i++)
    if (weights[i]) {
      if (!grid.validity[ids[i]])
        throw new RangeError(
          'A required vertical correction sample is missing.'
        );
      value += grid.values[ids[i]] * weights[i];
    }
  return value;
};

/** Prepares a bounded conversion without modifying scene or source data.
 * @param input Validated elevation input. @param targetReference Current scene datum.
 * @param correction Explicit offset model, when requested by the input.
 * @returns Conservative converted bounds and conversion of one decoded grid.
 * @remarks Missing correction coverage rejects a whole tile; it is not measured
 * zero or elevation NoData. The old tile can remain visible while the error is shown.
 * This per-tile normalization runs once after decoding. Moving point conversions
 * are evaluated separately in Wasm after interpolating the original positions. */
export const createLegacyElevationNormalizer = (
  input: LegacyElevationNormalizerInput,
  targetReference: string,
  correction: LegacyElevationCorrection | undefined
) => {
  if (!targetReference.trim() || targetReference === 'unknown')
    throw new RangeError('A resolved scene reference is required.');
  const meaning = input.interpretation;
  let model: LegacyElevationGrid | undefined;
  let minimumOffset = 0,
    maximumOffset = 0;
  if (meaning.mode === 'direct') {
    if (
      input.verticalReference === 'unknown' ||
      input.verticalReference !== targetReference
    )
      throw new RangeError(
        'Elevation and scene vertical references differ; select a correction or explicit approximation.'
      );
  } else if (meaning.mode === 'approximate') {
    if (meaning.targetReference !== targetReference)
      throw new RangeError(
        'The approximate target reference differs from the scene.'
      );
  } else {
    if (
      !correction ||
      correction.id !== meaning.modelId ||
      !correction.revision.trim() ||
      input.verticalReference === 'unknown' ||
      correction.fromReference !== input.verticalReference ||
      correction.toReference !== targetReference ||
      correction.grid.verticalReference !== targetReference
    )
      throw new RangeError(
        'No matching vertical correction model is available.'
      );
    model = copyGrid(correction.grid);
    minimumOffset = Infinity;
    maximumOffset = -Infinity;
    for (let i = 0; i < model.values.length; i++)
      if (model.validity[i]) {
        minimumOffset = Math.min(minimumOffset, model.values[i]);
        maximumOffset = Math.max(maximumOffset, model.values[i]);
      }
    if (!Number.isFinite(minimumOffset))
      throw new RangeError('The vertical correction has no valid samples.');
  }
  // Cover the final Float32 rounding as well as every raw sample's correction.
  const minimumMeters = Math.min(
    input.minimumMeters + minimumOffset,
    Math.fround(input.minimumMeters + minimumOffset)
  );
  const maximumMeters = Math.max(
    input.maximumMeters + maximumOffset,
    Math.fround(input.maximumMeters + maximumOffset)
  );
  if (!Number.isFinite(maximumMeters) || minimumMeters <= -6378137)
    throw new RangeError('Corrected terrain bounds exceed the drawing range.');
  return {
    minimumMeters,
    maximumMeters,
    normalize: (raw: LegacyElevationGrid): LegacyElevationGrid => {
      if (raw.verticalReference !== input.verticalReference)
        throw new RangeError(
          'Local elevation metadata differs from the declared source reference.'
        );
      const result = copyGrid(raw),
        stride = result.width + 2 * result.halo,
        nodes = result.sampleLocation === 'nodes',
        mercator = result.tilingScheme === 'web-mercator';
      const north = axis(result.bounds.north, mercator),
        south = axis(result.bounds.south, mercator);
      for (let i = 0; i < result.values.length; i++)
        if (result.validity[i]) {
          const value = result.values[i];
          if (value < input.minimumMeters || value > input.maximumMeters)
            throw new RangeError(
              'Elevation exceeds the declared source height bounds.'
            );
          let offset = 0;
          if (model) {
            const x =
              ((i % stride) - result.halo + (nodes ? 0 : 0.5)) /
              (result.width - Number(nodes));
            const y =
              (Math.floor(i / stride) - result.halo + (nodes ? 0 : 0.5)) /
              (result.height - Number(nodes));
            const lng =
                result.bounds.west +
                x * (result.bounds.east - result.bounds.west),
              lat = latitude(north + y * (south - north), mercator);
            offset = sample(model, lng, lat);
          }
          result.values[i] = elevationFloat(value + offset, 0.01);
        }
      return { ...result, verticalReference: targetReference };
    },
  };
};
