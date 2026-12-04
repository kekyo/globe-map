// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// This oracle deliberately does not import terrain, camera, surface or raster code.
type Vector = readonly [number, number, number];
type Triangle = readonly [Vector, Vector, Vector];
const radius = 6378137;
const radians = Math.PI / 180;
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const direction = (lng: number, lat: number): Vector => [
  Math.cos(lat * radians) * Math.cos(lng * radians),
  Math.cos(lat * radians) * Math.sin(lng * radians),
  Math.sin(lat * radians),
];
const scale = (v: Vector, s: number): Vector => [v[0] * s, v[1] * s, v[2] * s];

/** Creates an independent, nadir-only geometric screen-error evaluator.
 * @param view Explicit camera inputs; no native camera metadata is read.
 * @param height Independent reference height in metres at a geographic point.
 * @returns A triangle accumulator, dense evaluator and independent direction probe.
 * @remarks World vertices must be the canonical high+low drawing coordinates.
 * Finite samples do not prove a continuous maximum or GPU arithmetic accuracy. */
export const createMeshQualityOracle = (
  view: {
    lng: number;
    lat: number;
    z: number;
    width: number;
    height: number;
    fov: number;
    dpr: number;
  },
  height: (lng: number, lat: number) => number
) => {
  const normal = direction(view.lng, view.lat);
  const east: Vector = [
    -Math.sin(view.lng * radians),
    Math.cos(view.lng * radians),
    0,
  ];
  const north: Vector = [
    -Math.sin(view.lat * radians) * Math.cos(view.lng * radians),
    -Math.sin(view.lat * radians) * Math.sin(view.lng * radians),
    Math.cos(view.lat * radians),
  ];
  const eye = scale(normal, radius + view.z);
  const focal = view.height / (2 * Math.tan((view.fov * radians) / 2));
  const extent =
    ((2 * view.z) / radius) *
    Math.tan((view.fov * radians) / 2) *
    Math.max(1, view.width / view.height);
  const bins = Array.from({ length: 64 * 64 }, () => [] as number[]);
  const triangles: {
    world: Triangle;
    uv: readonly (readonly [number, number])[];
    depth: number[];
    determinant: number;
  }[] = [];
  const edges = new Map<string, { count: number; a: Vector; b: Vector }>();
  const bin = (v: number) =>
    Math.max(0, Math.min(63, Math.floor(((v + extent) / (2 * extent)) * 64)));
  const project = (world: Vector) => {
    const relative: Vector = [
      world[0] - eye[0],
      world[1] - eye[1],
      world[2] - eye[2],
    ];
    const depth = -dot(relative, normal);
    return {
      x: view.width / 2 + (focal * dot(relative, east)) / depth,
      y: view.height / 2 - (focal * dot(relative, north)) / depth,
      depth,
    };
  };
  const visible = (p: ReturnType<typeof project>) =>
    p.depth > 0 &&
    p.x >= 0 &&
    p.x <= view.width &&
    p.y >= 0 &&
    p.y <= view.height;
  const statistics = {
    triangleProbes: 0,
    referenceProbes: 0,
    outsideProbes: 0,
    uncoveredProbes: 0,
    degenerateTriangles: 0,
    maximumPixels: 0,
    maximumRadialMeters: 0,
    minimumReferenceHeight: Infinity,
    maximumReferenceHeight: -Infinity,
    worst: {
      lng: 0,
      lat: 0,
      referenceHeight: 0,
      meshHeight: 0,
      pixels: 0,
      kind: '',
    },
    firstUncovered: null as { lng: number; lat: number } | null,
  };
  const compare = (world: Vector, lng: number, lat: number, kind: string) => {
    const h = height(lng, lat);
    const reference = scale(direction(lng, lat), radius + h);
    const expected = project(reference);
    if (!visible(expected)) {
      ++statistics.outsideProbes;
      return;
    }
    const actual = project(world);
    const error =
      view.dpr * Math.hypot(expected.x - actual.x, expected.y - actual.y);
    if (!Number.isFinite(error) || actual.depth <= 0)
      throw new Error('Invalid visible triangle projection.');
    if (kind === 'triangle') ++statistics.triangleProbes;
    else ++statistics.referenceProbes;
    const meshHeight = Math.hypot(...world) - radius;
    statistics.minimumReferenceHeight = Math.min(
      statistics.minimumReferenceHeight,
      h
    );
    statistics.maximumReferenceHeight = Math.max(
      statistics.maximumReferenceHeight,
      h
    );
    statistics.maximumRadialMeters = Math.max(
      statistics.maximumRadialMeters,
      Math.abs(h - meshHeight)
    );
    if (error > statistics.maximumPixels) {
      statistics.maximumPixels = error;
      statistics.worst = {
        lng,
        lat,
        referenceHeight: h,
        meshHeight,
        pixels: error,
        kind,
      };
    }
  };
  return {
    statistics,
    add: (world: Triangle, keys: readonly [string, string, string]): void => {
      const depth = world.map((p) => dot(p, normal));
      if (depth.some((value) => value <= 0))
        throw new Error('Nadir oracle only supports the near hemisphere.');
      const uv = world.map(
        (p, i) => [dot(p, east) / depth[i], dot(p, north) / depth[i]] as const
      );
      const [a, b, c] = uv;
      const determinant =
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (determinant === 0) {
        ++statistics.degenerateTriangles;
        return;
      }
      for (let i = 0; i < 3; ++i) {
        const next = (i + 1) % 3;
        const key =
          keys[i] < keys[next]
            ? `${keys[i]}|${keys[next]}`
            : `${keys[next]}|${keys[i]}`;
        const edge = edges.get(key);
        if (edge) ++edge.count;
        else edges.set(key, { count: 1, a: world[i], b: world[next] });
      }
      const index = triangles.length;
      triangles.push({ world, uv, depth, determinant });
      const minX = Math.min(...uv.map((p) => p[0])),
        maxX = Math.max(...uv.map((p) => p[0]));
      const minY = Math.min(...uv.map((p) => p[1])),
        maxY = Math.max(...uv.map((p) => p[1]));
      if (maxX < -extent || minX > extent || maxY < -extent || minY > extent)
        return;
      for (let y = bin(minY); y <= bin(maxY); ++y)
        for (let x = bin(minX); x <= bin(maxX); ++x)
          bins[y * 64 + x].push(index);
    },
    topology: () => {
      let unpairedVisibleEdges = 0,
        nonManifoldVisibleEdges = 0,
        outsideBoundaryEdges = 0;
      const examples: { key: string; uses: number }[] = [];
      for (const [key, edge] of edges) {
        if (edge.count === 2) continue;
        const a = project(edge.a),
          b = project(edge.b);
        if (a.depth <= 0 || b.depth <= 0)
          throw new Error('Nadir edge leaves the forward camera half-space.');
        let low = 0,
          high = 1;
        for (const [start, end, maximum] of [
          [a.x, b.x, view.width],
          [a.y, b.y, view.height],
        ]) {
          if (end === start) {
            if (start <= 0 || start >= maximum) high = -1;
          } else {
            const t0 = -start / (end - start),
              t1 = (maximum - start) / (end - start);
            low = Math.max(low, Math.min(t0, t1));
            high = Math.min(high, Math.max(t0, t1));
          }
        }
        // Outer selection boundaries are harmless only when they do not enter
        // the open viewport. No pixel tolerance is added to this clipping test.
        if (low >= high) {
          ++outsideBoundaryEdges;
          continue;
        }
        if (edge.count === 1) ++unpairedVisibleEdges;
        else ++nonManifoldVisibleEdges;
        if (examples.length < 8) examples.push({ key, uses: edge.count });
      }
      return {
        unpairedVisibleEdges,
        nonManifoldVisibleEdges,
        outsideBoundaryEdges,
        examples,
      };
    },
    dense: (subdivisions: number): void => {
      for (const {
        world: [a, b, c],
      } of triangles) {
        for (let row = 0; row <= subdivisions; ++row)
          for (let column = 0; column <= subdivisions - row; ++column) {
            const s = row / subdivisions,
              t = column / subdivisions;
            const world: Vector = [
              a[0] + s * (b[0] - a[0]) + t * (c[0] - a[0]),
              a[1] + s * (b[1] - a[1]) + t * (c[1] - a[1]),
              a[2] + s * (b[2] - a[2]) + t * (c[2] - a[2]),
            ];
            const length = Math.hypot(...world);
            compare(
              world,
              Math.atan2(world[1], world[0]) / radians,
              Math.asin(Math.max(-1, Math.min(1, world[2] / length))) / radians,
              'triangle'
            );
          }
      }
    },
    probe: (lng: number, lat: number): void => {
      const ray = direction(lng, lat);
      if (!visible(project(scale(ray, radius + height(lng, lat))))) return;
      const depth = dot(ray, normal),
        u = dot(ray, east) / depth,
        v = dot(ray, north) / depth;
      // Gnomonic coordinates turn radial triangle coverage into a planar test.
      // Reciprocal depth reconstructs the flat 3D triangle, not a curved height interpolator.
      for (const index of bins[bin(v) * 64 + bin(u)]) {
        const triangle = triangles[index],
          [a, b, c] = triangle.uv;
        const s =
          ((u - a[0]) * (c[1] - a[1]) - (v - a[1]) * (c[0] - a[0])) /
          triangle.determinant;
        const t =
          ((b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0])) /
          triangle.determinant;
        // Only lookup rounding at a shared edge is tolerated (one billionth of a triangle).
        if (s < -1e-9 || t < -1e-9 || s + t > 1 + 1e-9) continue;
        const w =
          1 /
          ((1 - s - t) / triangle.depth[0] +
            s / triangle.depth[1] +
            t / triangle.depth[2]);
        compare(scale(ray, w / depth), lng, lat, 'reference');
        return;
      }
      ++statistics.uncoveredProbes;
      statistics.firstUncovered ??= { lng, lat };
    },
    uniformDirections: (
      subdivisions: number
    ): readonly (readonly [number, number])[] => {
      // A mesh-independent angular lattice also samples constant/coarse input grids.
      const points: (readonly [number, number])[] = [];
      for (let y = 0; y <= subdivisions; ++y)
        for (let x = 0; x <= subdivisions; ++x) {
          const u = extent * (x / subdivisions - 0.5),
            v = extent * (y / subdivisions - 0.5);
          const ray: Vector = [
            normal[0] + u * east[0] + v * north[0],
            normal[1] + u * east[1] + v * north[1],
            normal[2] + u * east[2] + v * north[2],
          ];
          const length = Math.hypot(...ray);
          points.push([
            Math.atan2(ray[1], ray[0]) / radians,
            Math.asin(ray[2] / length) / radians,
          ]);
        }
      return points;
    },
  };
};
