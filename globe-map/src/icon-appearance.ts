// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createState } from './state';
import { createValueStore } from './value-store';
import { completeDisposal } from './disposal.ts';
import type { CoordinateCore } from './core';
import type { IconImages } from './icon-images';
import { iconRotationAlignments } from './icon-types.ts';
import type {
  IconLayerOptions,
  IconStyle,
  IconStyleUpdate,
  IconLayerState,
  IconLayerInterpolation,
  InitialValue,
  ValueUpdate,
  LayerUpdate,
  StateObserver,
} from './types';

/** @param value Input object. @param allowed Permitted keys. Rejects malformed patches. */
export const iconKeys = (value: object, allowed: readonly string[]): void => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([key, entry]) => !allowed.includes(key) || entry === undefined
    )
  )
    throw new RangeError('Invalid icon display settings.');
};
const numericKeys = [
  'width',
  'height',
  'rotation',
  'scaleX',
  'scaleY',
] as const;
const styleKeys = [
  'image',
  'mode',
  'sizeUnit',
  'rotationAlignment',
  'anchor',
  ...numericKeys,
  'color',
];
/** @param color Common or per-channel update. @returns Four numeric commands. */
export const iconColorItems = (
  color: NonNullable<IconStyleUpdate['color']>
): readonly ValueUpdate<number>[] => {
  if (Array.isArray(color)) {
    if (color.length !== 4)
      throw new RangeError('Color requires four components.');
    return color;
  }
  iconKeys(color, ['value', 'interpolation']);
  const wrapper = color as Exclude<
    IconStyleUpdate['color'],
    readonly unknown[] | undefined
  >;
  if (
    'value' in wrapper &&
    (!Array.isArray(wrapper.value) || wrapper.value.length !== 4)
  )
    throw new RangeError('Color requires four components.');
  return [0, 1, 2, 3].map((i) => ({
    ...('value' in wrapper ? { value: wrapper.value![i] } : {}),
    ...('interpolation' in wrapper
      ? { interpolation: wrapper.interpolation }
      : {}),
  }));
};

/** @param core Shared heap. @param clock Scene timeline. @param options Initial display.
 * @param images Map image references. @returns Native numeric appearance and immutable publications. */
export const createIconAppearance = (
  core: CoordinateCore,
  clock: number,
  options: IconLayerOptions,
  images: IconImages
) => {
  const title = 'title' in options ? options.title : options.id,
    visible = 'visible' in options ? options.visible : true;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    typeof visible !== 'boolean' ||
    ('opacity' in options && options.opacity === undefined)
  )
    throw new RangeError('Invalid layer settings.');
  iconKeys(options.style, styleKeys);
  const discrete = (
    patch: IconStyleUpdate,
    old: Pick<
      IconStyle,
      'image' | 'mode' | 'sizeUnit' | 'anchor' | 'rotationAlignment'
    >
  ) => {
    const image = 'image' in patch ? patch.image! : old.image,
      mode = 'mode' in patch ? patch.mode! : old.mode,
      rotationAlignment =
        'rotationAlignment' in patch
          ? patch.rotationAlignment!
          : old.rotationAlignment,
      sizeUnit = 'sizeUnit' in patch ? patch.sizeUnit! : old.sizeUnit,
      anchor = 'anchor' in patch ? patch.anchor! : old.anchor;
    images.validate(image);
    if (
      !['billboard', 'surface', 'billboard-perspective'].includes(mode) ||
      !iconRotationAlignments.includes(rotationAlignment) ||
      !['pixels', 'meters'].includes(sizeUnit) ||
      !Array.isArray(anchor) ||
      anchor.length !== 2 ||
      anchor.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
    )
      throw new RangeError(
        'Invalid icon mode, rotation alignment, unit or anchor.'
      );
    return {
      image,
      mode,
      rotationAlignment,
      sizeUnit,
      anchor: Object.freeze([anchor[0], anchor[1]]) as readonly [
        number,
        number,
      ],
    };
  };
  let settings = discrete(options.style, {
    image: options.style.image,
    mode: 'billboard',
    sizeUnit: 'pixels',
    rotationAlignment: 'image',
    anchor: [0.5, 0.5],
  });
  if (!('width' in options.style) || !('height' in options.style))
    throw new RangeError('Icon width and height are required.');
  const initial = [
    'opacity' in options ? options.opacity! : 1,
    options.style.width,
    options.style.height,
    'rotation' in options.style ? options.style.rotation! : 0,
    'scaleX' in options.style ? options.style.scaleX! : 1,
    'scaleY' in options.style ? options.style.scaleY! : 1,
    ...iconColorItems(
      'color' in options.style ? options.style.color! : [1, 1, 1, 1]
    ),
  ] as InitialValue<number>[];
  const values = createValueStore(
    core,
    clock,
    initial,
    [
      [0, 1],
      [0, Number.MAX_VALUE],
      [0, Number.MAX_VALUE],
      [-Number.MAX_VALUE, Number.MAX_VALUE],
      [0, Number.MAX_VALUE],
      [0, Number.MAX_VALUE],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
    ],
    [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
  );
  images.retain(settings.image);
  const display = (
    metadata: Pick<IconLayerState, 'title' | 'visible' | 'disposed'>
  ): IconLayerState => {
    const current = values.current();
    return Object.freeze({
      ...metadata,
      opacity: current[0],
      style: Object.freeze({
        ...settings,
        width: current[1],
        height: current[2],
        rotation: current[3],
        scaleX: current[4],
        scaleY: current[5],
        color: Object.freeze(current.slice(6)) as IconStyle['color'],
      }),
    });
  };
  const state = createState(display({ title, visible, disposed: false }));
  const read = (time: number | undefined): IconLayerInterpolation => {
    const current = values.read(time);
    return Object.freeze({
      opacity: current[0],
      width: current[1],
      height: current[2],
      rotation: current[3],
      scaleX: current[4],
      scaleY: current[5],
      color: Object.freeze(current.slice(6)) as IconLayerInterpolation['color'],
    });
  };
  let observation:
    ReturnType<typeof createState<IconLayerInterpolation>> | undefined;
  let observer: StateObserver<IconLayerInterpolation> | undefined;
  const capture = (metadata: IconLayerState): void => {
    const next = display(metadata);
    if (JSON.stringify(next) !== JSON.stringify(state.observer.getSnapshot()))
      state.stage(next);
    if (observation?.observed()) {
      const snapshot = read(undefined);
      if (
        JSON.stringify(snapshot) !==
        JSON.stringify(observation.observer.getSnapshot())
      )
        observation.stage(snapshot);
    }
  };
  let disposed = false;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    completeDisposal([() => images.release(settings.image), values.dispose]);
  };
  return {
    /** Releases borrowed native/image memberships before any layer terminal notification. */
    release,
    state,
    read,
    nativeOwner: values.nativeOwner,
    observe: (): StateObserver<IconLayerInterpolation> => {
      if (observer) return observer;
      observation = createState(read(undefined));
      const target = observation;
      const refresh = (): void => {
        if (target.observed() || disposed) return;
        const next = read(undefined);
        if (
          JSON.stringify(next) !== JSON.stringify(target.observer.getSnapshot())
        )
          target.stage(next);
        target.notify(() => true);
      };
      observer = Object.freeze({
        getSnapshot: () => {
          refresh();
          return target.observer.getSnapshot();
        },
        subscribe: (listener: () => void) => {
          refresh();
          return target.observer.subscribe(listener);
        },
      });
      return observer;
    },
    setState: (patch: LayerUpdate, time: number): void => {
      iconKeys(patch, ['title', 'visible', 'opacity']);
      const previous = state.observer.getSnapshot(),
        title = 'title' in patch ? patch.title! : previous.title,
        visible = 'visible' in patch ? patch.visible! : previous.visible;
      if (
        typeof title !== 'string' ||
        !title.trim() ||
        typeof visible !== 'boolean'
      )
        throw new RangeError('Invalid layer settings.');
      values.apply(
        [
          'opacity' in patch ? patch.opacity! : {},
          ...initial.slice(1).map(() => ({})),
        ],
        time,
        undefined
      );
      capture({ ...previous, title, visible });
    },
    setStyle: (patch: IconStyleUpdate, time: number): void => {
      iconKeys(patch, styleKeys);
      const next = discrete(patch, settings);
      values.apply(
        [
          {},
          ...numericKeys.map((key) => (key in patch ? patch[key]! : {})),
          ...(patch.color === undefined
            ? [{}, {}, {}, {}]
            : iconColorItems(patch.color)),
        ],
        time,
        undefined
      );
      if (next.image !== settings.image) {
        images.retain(next.image);
        images.release(settings.image);
      }
      settings = next;
      capture(state.observer.getSnapshot());
    },
    advance: (time: number): void => {
      if (values.advance(time)) capture(state.observer.getSnapshot());
    },
    notify: (current: () => boolean): void => {
      state.notify(current);
      observation?.notify(current);
    },
    moving: values.moving,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      // A terminal observer may destroy the map's image registry and clock.
      // Release both borrowed memberships before publishing that snapshot.
      completeDisposal([
        release,
        () =>
          state.set(
            Object.freeze({ ...state.observer.getSnapshot(), disposed: true })
          ),
        state.dispose,
        () => observation?.dispose(),
      ]);
    },
  };
};
