// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { DrawFrame } from './draw-frame.ts';
import { iconKeys } from './icon-appearance.ts';
import { createIconFeatures } from './icon-features.ts';
import { createIconGeometry, type IconFrame } from './icon-geometry.ts';
import type { IconImages } from './icon-images.ts';
import {
  createIconRenderer,
  createIconGroupRenderer,
} from './icon-renderer.ts';
import { createIconGroupOrder } from './icon-group-order.ts';
import type {
  IconStyle,
  LinkedIconImage,
  LinkedIconUpdate,
} from './icon-types.ts';
import type { createPointStore } from './points.ts';
import { createValueStore } from './value-store.ts';
import { completeDisposal } from './disposal.ts';

type Geometry = ReturnType<typeof createIconGeometry>;
const white = [1, 1, 1, 1] as const;
const unitRange = [0, 1] as const;
const positive = [0, Number.MAX_VALUE] as const;
const angle = [-Number.MAX_VALUE, Number.MAX_VALUE] as const;

/** Resolve references separately from painting order, including forward references. */
const resolveImages = (definitions: readonly LinkedIconImage[]) => {
  if (!Array.isArray(definitions))
    throw new RangeError('Expected linked images.');
  const indices = new Map<string, number>();
  definitions.forEach((def: LinkedIconImage, i) => {
    iconKeys(def, [
      'id',
      'image',
      'featureImages',
      'width',
      'height',
      'mode',
      'anchor',
      'origin',
      'distance',
      'bearing',
      'rotation',
      'opacity',
      'order',
      'leaderLine',
    ]);
    if (Object.values(def).includes(null))
      throw new RangeError('Invalid linked image option.');
    if (typeof def.id !== 'string' || !def.id.trim() || indices.has(def.id))
      throw new RangeError('Invalid or duplicate linked image ID.');
    if (def.origin !== undefined) {
      iconKeys(def.origin, ['image', 'at']);
      if (
        ('image' in def.origin && typeof def.origin.image !== 'string') ||
        ('at' in def.origin && !['center', 'anchor'].includes(def.origin.at!))
      )
        throw new RangeError('Invalid image origin.');
    }
    const anchor = def.anchor ?? [0.5, 0.5];
    if (
      !Array.isArray(anchor) ||
      anchor.length !== 2 ||
      !anchor.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
      (def.mode !== undefined &&
        ![
          'surface',
          'billboard',
          'billboard-perspective',
          'parent-image',
        ].includes(def.mode)) ||
      !Number.isFinite(def.width) ||
      def.width <= 0 ||
      !Number.isFinite(def.height) ||
      def.height <= 0 ||
      !Number.isSafeInteger(def.order ?? 1)
    )
      throw new RangeError('Invalid linked image placement.');
    if (def.leaderLine !== undefined) {
      iconKeys(def.leaderLine, ['width', 'color']);
      const { width, color } = def.leaderLine;
      if (
        !Number.isFinite(width) ||
        width <= 0 ||
        !Array.isArray(color) ||
        color.length !== 4 ||
        !color.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
      )
        throw new RangeError('Invalid leader line.');
    }
    if (def.featureImages !== undefined) {
      if (!Array.isArray(def.featureImages))
        throw new RangeError('Expected feature images.');
      for (const feature of def.featureImages) {
        iconKeys(feature, ['id', 'image']);
        if (!('image' in feature))
          throw new RangeError('Missing feature image.');
      }
    }
    indices.set(def.id, i);
  });
  const children = definitions.map(() => [] as number[]);
  const sequence: number[] = [];
  definitions.forEach((def: LinkedIconImage, i) => {
    if (def.origin?.image === undefined) sequence.push(i);
    else {
      const parent = indices.get(def.origin.image);
      if (parent === undefined) throw new RangeError('Unknown origin image.');
      children[parent].push(i);
    }
  });
  for (let i = 0; i < sequence.length; i++)
    for (const child of children[sequence[i]]) sequence.push(child);
  if (sequence.length !== definitions.length)
    throw new RangeError('Cyclic image origin.');
  return sequence;
};

/** Owns one template graph for a layer. Per-point projection and draw ordering stay in Wasm.
 * @param core Shared coordinate heap. @param clock Scene interpolation clock.
 * @param points Borrowed point source. @param gl View context. @param images View atlas.
 * @returns Live image graph with independent interpolation channels. */
export const createLinkedIcons = (
  core: CoordinateCore,
  clock: number,
  points: ReturnType<typeof createPointStore>,
  gl: WebGL2RenderingContext,
  images: IconImages
) => {
  const part = (def: LinkedIconImage, index: number) => {
    const values = createValueStore(
      core,
      clock,
      [
        def.opacity ?? 1,
        def.width,
        def.height,
        def.rotation ?? 0,
        1,
        1,
        1,
        1,
        1,
        1,
        def.distance ?? 0,
        def.bearing ?? 0,
      ],
      [
        unitRange,
        positive,
        positive,
        angle,
        positive,
        positive,
        unitRange,
        unitRange,
        unitRange,
        unitRange,
        positive,
        angle,
      ],
      [0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2],
      [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1]
    );
    const cleanup = [values.dispose];
    try {
      const features = createIconFeatures(
        core,
        clock,
        points,
        values.nativeOwner(),
        images,
        def.image
      );
      cleanup.unshift(features.dispose);
      features.rebind();
      if (def.featureImages?.length) {
        const replacements = def.featureImages;
        // Limit the shared point source's ID-decoding workspace when replacing
        // large label sets. This graph stays private until every batch succeeds.
        const capacity = Math.min(1024, replacements.length);
        const pointer = core.allocate(capacity * Uint32Array.BYTES_PER_ELEMENT);
        try {
          for (let first = 0; first < replacements.length; first += capacity) {
            const batch = replacements.slice(first, first + capacity);
            const handles = core.integers(pointer, batch.length);
            const ids = batch.map((replacement, i) => {
              handles[i] = images.handle(replacement.image);
              return replacement.id;
            });
            if (
              !core.api.gm_icon_styles_assign_images(
                features.nativeOwner(),
                points.encodeIds(ids),
                batch.length,
                pointer
              )
            )
              throw new RangeError(
                'Invalid linked feature image or source ID.'
              );
          }
        } finally {
          core.api.free(pointer);
        }
      }
      const makeOutput = () => {
        const geometry = createIconGeometry(
          core,
          points.nativePoints(),
          values.nativeOwner(),
          features.nativeOwner()
        );
        cleanup.unshift(geometry.dispose);
        return geometry;
      };
      const body = makeOutput();
      const line = def.leaderLine ? makeOutput() : undefined;
      const color = def.leaderLine
        ? ([...def.leaderLine.color] as [number, number, number, number])
        : null;
      let lineWidth = def.leaderLine?.width ?? 0;
      const anchor = [...(def.anchor ?? [0.5, 0.5])] as [number, number];
      const center = def.origin?.at === 'center',
        mode = def.mode;
      let opacity = 1;
      return {
        id: def.id,
        index,
        order: def.order ?? 1,
        parent: def.origin?.image,
        geometry: body,
        line,
        color,
        inParentImage: mode === 'parent-image',
        opacity: () => opacity,
        update: (patch: LinkedIconUpdate, time: number) => {
          iconKeys(patch, [
            'rotation',
            'opacity',
            'distance',
            'bearing',
            'width',
            'height',
            'leaderLineWidth',
          ]);
          if (
            'leaderLineWidth' in patch &&
            (!line ||
              !Number.isFinite(patch.leaderLineWidth) ||
              !(patch.leaderLineWidth! > 0))
          )
            throw new RangeError(
              'Expected a positive width for an existing leader line.'
            );
          values.apply(
            [
              'opacity' in patch ? patch.opacity! : {},
              'width' in patch ? patch.width! : {},
              'height' in patch ? patch.height! : {},
              'rotation' in patch ? patch.rotation! : {},
              {},
              {},
              {},
              {},
              {},
              {},
              'distance' in patch ? patch.distance! : {},
              'bearing' in patch ? patch.bearing! : {},
            ],
            time,
            undefined
          );
          if (patch.leaderLineWidth !== undefined)
            lineWidth = patch.leaderLineWidth;
        },
        prepare: (
          camera: Camera,
          style: IconStyle,
          parent: Geometry,
          terrain: boolean
        ) => {
          const v = values.current();
          opacity = v[0];
          body.link(parent, center, v[10], v[11], 0, opacity);
          body.prepare(
            camera,
            mode ?? style.mode,
            style.sizeUnit,
            anchor,
            terrain
          );
          if (line) {
            line.link(parent, center, v[10], v[11], lineWidth, opacity);
            line.prepare(
              camera,
              mode ?? style.mode,
              style.sizeUnit,
              anchor,
              terrain
            );
          }
        },
        moving: values.moving,
        advance: values.advance,
        rebind: features.rebind,
        dispose: () => completeDisposal(cleanup),
      };
    } catch (error) {
      completeDisposal(cleanup);
      throw error;
    }
  };
  type Part = ReturnType<typeof part>;
  type Piece = {
    part: Part | undefined;
    line: boolean;
    order: number;
    index: number;
  };
  const compare = (a: Piece, b: Piece) =>
    a.order - b.order || Number(b.line) - Number(a.line) || a.index - b.index;
  const geometryOf = (piece: Piece, root: Geometry) =>
    piece.line ? piece.part!.line! : (piece.part?.geometry ?? root);

  // A parent-image offset places a decoration in the same painted image.
  // Only the outer image competes with other images for global draw order.
  const plan = (parts: ReadonlyMap<string, Part>) => {
    const primary: Piece = {
      part: undefined,
      line: false,
      order: 0,
      index: -1,
    };
    const base = { anchor: primary, members: [primary] };
    const groups = [base];
    const owners = new Map<Part | undefined, typeof base>([[undefined, base]]);
    for (const part of parts.values()) {
      const parent =
        part.parent === undefined ? undefined : parts.get(part.parent);
      const parentGroup = owners.get(parent)!;
      const image: Piece = {
        part,
        line: false,
        order: part.order,
        index: part.index,
      };
      const group = part.inParentImage
        ? parentGroup
        : { anchor: image, members: [] as Piece[] };
      if (!part.inParentImage) groups.push(group);
      owners.set(part, group);
      group.members.push(image);
      if (part.line) {
        const line = {
          ...image,
          line: true,
          order: Math.min(image.order, parent?.order ?? 0),
        };
        if (group === parentGroup) group.members.push(line);
        else {
          // An external leader is behind both endpoint groups.
          line.order = Math.min(group.anchor.order, parentGroup.anchor.order);
          groups.push({ anchor: line, members: [line] });
        }
      }
    }
    return groups.sort((a, b) => compare(a.anchor, b.anchor));
  };

  const createPass = (anchor: Piece, members: Piece[]) => {
    members.sort(compare);
    const order =
      members.length > 1
        ? createIconGroupOrder(core, members.length)
        : undefined;
    let single: ReturnType<typeof createIconRenderer> | undefined;
    let grouped: ReturnType<typeof createIconGroupRenderer> | undefined;
    const lose = () => {
      single?.dispose();
      grouped?.dispose();
      single = grouped = undefined;
    };
    return {
      prepare: (root: Geometry) => {
        order?.prepare(
          geometryOf(anchor, root),
          members.map((piece) => geometryOf(piece, root))
        );
      },
      render: (
        draw: DrawFrame,
        style: IconStyle,
        opacity: number,
        terrain: boolean,
        root: Geometry,
        primaryFrame: IconFrame,
        halo: IconStyle['color'] | null,
        primary: () => void
      ) => {
        if (order) {
          const sorted = order.frame();
          if (!sorted.indexCount) return;
          grouped ??= createIconGroupRenderer(
            gl,
            images,
            core.meter,
            members.length
          );
          const frames = members.map((piece) => {
            const item = piece.part,
              geometry = geometryOf(piece, root);
            return {
              geometry,
              frame: item ? geometry.frame() : primaryFrame,
              tint: item ? white : style.color,
              opacity: item && !piece.line ? item.opacity() : 1,
              halo: item ? null : halo,
              solid: piece.line ? item!.color : null,
            };
          });
          grouped.render(draw, frames, sorted, opacity, terrain);
        } else if (anchor.part) {
          const frame = geometryOf(anchor, root).frame();
          if (!frame.indexCount) return;
          single ??= createIconRenderer(gl, images, core.meter);
          single.render(
            draw,
            frame,
            { ...style, color: white },
            opacity * (anchor.line ? 1 : anchor.part.opacity()),
            terrain,
            null,
            anchor.line ? anchor.part.color : null
          );
        } else primary();
      },
      lose,
      dispose: () => {
        lose();
        order?.dispose();
      },
    };
  };

  let parts = new Map<string, Part>();
  let passes: ReturnType<typeof createPass>[] = [];
  const release = (graph: Map<string, Part>, draws: typeof passes) =>
    completeDisposal([
      ...draws.map((pass) => pass.dispose),
      ...Array.from(graph.values(), (item) => item.dispose),
    ]);
  return {
    set: (defs: readonly LinkedIconImage[]) => {
      const sorted = resolveImages(defs);
      const next = new Map<string, Part>(),
        nextPasses: typeof passes = [];
      try {
        for (const i of sorted) {
          const item = part(defs[i], i);
          next.set(item.id, item);
        }
        if (next.size)
          for (const group of plan(next))
            nextPasses.push(createPass(group.anchor, group.members));
      } catch (error) {
        release(next, nextPasses);
        throw error;
      }
      const previous = parts,
        previousPasses = passes;
      parts = next;
      passes = nextPasses;
      release(previous, previousPasses);
    },
    update: (id: string, patch: LinkedIconUpdate, time: number) => {
      const item = parts.get(id);
      if (!item) throw new RangeError('Unknown linked image.');
      item.update(patch, time);
    },
    prepare: (
      camera: Camera,
      style: IconStyle,
      root: Geometry,
      terrain: boolean
    ) => {
      for (const item of parts.values())
        item.prepare(
          camera,
          style,
          item.parent === undefined ? root : parts.get(item.parent)!.geometry,
          terrain
        );
      for (const pass of passes) pass.prepare(root);
    },
    render: (
      draw: DrawFrame,
      style: IconStyle,
      opacity: number,
      terrain: boolean,
      root: Geometry,
      primaryFrame: IconFrame,
      halo: IconStyle['color'] | null,
      primary: () => void
    ) => {
      if (!passes.length) primary();
      else
        for (const pass of passes)
          pass.render(
            draw,
            style,
            opacity,
            terrain,
            root,
            primaryFrame,
            halo,
            primary
          );
    },
    advance: (time: number) => {
      for (const item of parts.values()) item.advance(time);
    },
    moving: () => {
      for (const item of parts.values()) if (item.moving()) return true;
      return false;
    },
    rebind: () => {
      for (const item of parts.values()) item.rebind();
    },
    lose: () => {
      for (const pass of passes) pass.lose();
    },
    dispose: () => {
      release(parts, passes);
      parts.clear();
      passes = [];
    },
  };
};
