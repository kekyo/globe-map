// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createCamera, MAX_LATITUDE } from './camera';
import { createValueStore } from './value-store';
import { createState } from './state';
import { createPointerInput as createNativePointerInput } from './pointer-input.ts';
import type { PointerInput } from './pointer-input.ts';
import type { CoordinateCore } from './core';
import type {
  BearingUpdate,
  CameraMotionOptions,
  GlobeInitialView,
  GlobeView,
  GlobeViewInterpolation,
  GlobeViewUpdate,
  InitialValue,
  ScreenPoint,
  StateObserver,
  ValueUpdate,
  ViewLimits,
} from './types';

const bearing = (
  input: BearingUpdate
): { item: ValueUpdate<number>; path: number } => {
  if (typeof input === 'number') return { item: input, path: 0 };
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RangeError('Invalid camera bearing.');
  const { path, ...item } = input;
  if ('path' in input && path !== 'shortest' && path !== 'continuous')
    throw new RangeError('Invalid bearing path.');
  return {
    item,
    path: path === 'shortest' ? 1 : path === 'continuous' ? 2 : 0,
  };
};

/** Owns camera items and an in-place native projection on the map timeline.
 * @param core Shared heap. @param clock Shared timeline. @param initial Immediate values and retained settings.
 * @param limits Altitude bounds. @param width CSS width. @param height CSS height. @param fov Vertical degrees.
 * @param motion Map defaults for numeric camera commands. False selects direct gestures.
 * @returns Camera commands, snapshots, native frame collection and lifetime. */
export const createViewState = (
  core: CoordinateCore,
  clock: number,
  initial: GlobeInitialView,
  limits: ViewLimits,
  width: number,
  height: number,
  fov: number,
  motion: false | CameraMotionOptions = false
) => {
  if (motion !== false && (!motion || typeof motion !== 'object'))
    throw new RangeError('Invalid camera motion settings.');
  const duration = motion === false ? 0 : (motion.durationMs ?? 180);
  if (!Number.isFinite(duration) || duration < 0)
    throw new RangeError('Invalid camera motion duration.');
  const inertia = motion !== false && (motion.inertia ?? true);
  if (typeof inertia !== 'boolean')
    throw new RangeError('Invalid camera inertia option.');
  const initialValue = (input: InitialValue<number>): InitialValue<number> => {
    if (!duration || (typeof input === 'object' && 'interpolation' in input))
      return input;
    return {
      value: typeof input === 'number' ? input : input.value,
      interpolation: {
        mode: 'feedback',
        durationMs: duration,
        easing: { type: 'quadratic', mode: 'out' },
      },
    };
  };
  const heading = bearing(initial.bearing);
  const inputs = new Set<PointerInput>();
  let lastPointerTime = -Infinity;
  const values = createValueStore(
    core,
    clock,
    [
      initial.lng,
      initial.lat,
      initial.z,
      heading.item as InitialValue<number>,
      initial.pitch ?? 0,
    ].map(initialValue),
    [
      [-Number.MAX_VALUE, Number.MAX_VALUE],
      [-MAX_LATITUDE, MAX_LATITUDE],
      [limits.minAltitude, limits.maxAltitude],
      [-Number.MAX_VALUE, Number.MAX_VALUE],
      [0, 90],
    ],
    [0, 1, 1, 2, 1],
    [0, 0, 0, heading.path, 0]
  );
  const current = (): GlobeView => {
    const v = values.current();
    return Object.freeze({
      lng: v[0],
      lat: v[1],
      z: v[2],
      bearing: v[3],
      pitch: v[4],
    });
  };
  let camera: ReturnType<typeof createCamera>;
  try {
    camera = createCamera(core, current(), width, height, fov);
    values.attachCamera(camera.pointer);
    if (motion !== false)
      core.api.gm_values_camera_motion(values.nativeOwner(), duration);
  } catch (error) {
    values.dispose();
    throw error;
  }
  const state = createState(current());
  const read = (time: number | undefined): GlobeViewInterpolation => {
    const [lng, lat, z, heading, pitch] = values.read(time);
    return Object.freeze({
      lng,
      lat,
      z,
      pitch,
      bearing: Object.freeze({
        ...heading,
        path: values.path(3) === 2 ? 'continuous' : 'shortest',
      }),
    });
  };
  let interpolation:
    ReturnType<typeof createState<GlobeViewInterpolation>> | undefined;
  let observer: StateObserver<GlobeViewInterpolation> | undefined;
  let disposed = false;
  let boundSurface = 0,
    boundTerrain = 0,
    terrainRevision = -1,
    surfaceRevision = -1;
  const capture = (): boolean => {
    const next = current(),
      previous = state.observer.getSnapshot();
    const changed =
      next.lng !== previous.lng ||
      next.lat !== previous.lat ||
      next.z !== previous.z ||
      next.bearing !== previous.bearing ||
      next.pitch !== previous.pitch;
    if (changed) state.stage(next);
    if (interpolation?.observed()) {
      const next = read(undefined);
      if (
        JSON.stringify(next) !==
        JSON.stringify(interpolation.observer.getSnapshot())
      )
        interpolation.stage(next);
    }
    return changed;
  };
  const gesture = (
    operation: number,
    a: number,
    b: number,
    origin: ScreenPoint,
    time: number
  ): void => {
    values.gesture(
      motion !== false ? operation + 8 : operation,
      a,
      b,
      origin.x,
      origin.y,
      0,
      0,
      time
    );
    capture();
  };
  return {
    camera,
    /** Time of the last accepted pointer event on the browser's monotonic clock. */
    lastPointerInput: () => lastPointerTime,
    /** Creates an input owner whose accepted commands stage this view without notifying.
     * @returns Controller released independently or before this view's borrowed values.
     * @throws Error if disposed, native creation fails, or registration fails. */
    createPointerInput: (): PointerInput => {
      if (disposed) throw new Error('View state has been disposed.');
      const native = createNativePointerInput(
        core,
        values.nativeOwner(),
        inertia
      );
      const synchronize = (accepted: boolean): boolean => {
        if (accepted) {
          lastPointerTime = performance.now();
          values.syncMoving();
          capture();
        }
        return accepted;
      };
      let input: PointerInput | undefined;
      try {
        input = {
          ...native,
          begin: native.begin,
          move: (time, stamp) => synchronize(native.move(time, stamp)),
          end: (stamp, time) => synchronize(native.end(stamp, time)),
          stop: (time) => synchronize(native.stop(time)),
          wheel: (delta, deltaMode, altitudeOnly, height, time) =>
            synchronize(
              native.wheel(delta, deltaMode, altitudeOnly, height, time)
            ),
          cancel: native.cancel,
          dispose: () => {
            if (input) inputs.delete(input);
            native.dispose();
          },
        };
        inputs.add(input);
        return input;
      } catch (error) {
        // Registration may have inserted the owner before throwing.
        if (input) inputs.delete(input);
        native.dispose();
        throw error;
      }
    },
    /** Applies the active terrain generation without rewriting camera input targets. */
    bindSurface: (
      surface: number,
      terrain: number,
      revision: number
    ): boolean => {
      const meshRevision = surface
        ? core.doubles(core.api.gm_surface_info(surface), 5)[0]
        : 0;
      if (
        surface === boundSurface &&
        terrain === boundTerrain &&
        revision === terrainRevision &&
        meshRevision === surfaceRevision
      )
        return false;
      if (
        !core.api.gm_camera_bind_surface(
          camera.pointer,
          surface,
          terrain,
          limits.minAltitude
        )
      )
        throw new RangeError('Invalid terrain camera binding.');
      boundSurface = surface;
      boundTerrain = terrain;
      terrainRevision = revision;
      surfaceRevision = meshRevision;
      values.attachCamera(camera.pointer);
      return capture();
    },
    /** Largest terrain height compatible with camera limits and clearance. */
    maximumTerrainHeight: (): number => limits.maxAltitude - limits.minAltitude,
    getView: (): GlobeView => ({ ...state.observer.getSnapshot() }),
    observeView: () => state.observer,
    read,
    observeInterpolation: (): StateObserver<GlobeViewInterpolation> => {
      if (observer) return observer;
      interpolation = createState(read(undefined));
      const target = interpolation;
      const refresh = (): void => {
        if (disposed || target.observed()) return;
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
    setView: (patch: GlobeViewUpdate, time: number): void => {
      if (
        !patch ||
        typeof patch !== 'object' ||
        Array.isArray(patch) ||
        Object.entries(patch).some(
          ([key, value]) =>
            !['lng', 'lat', 'z', 'bearing', 'pitch'].includes(key) ||
            value === undefined
        )
      )
        throw new RangeError('Invalid camera update.');
      const heading =
        'bearing' in patch ? bearing(patch.bearing!) : { item: {}, path: 0 };
      values.apply(
        [
          'lng' in patch ? patch.lng! : {},
          'lat' in patch ? patch.lat! : {},
          'z' in patch ? patch.z! : {},
          heading.item,
          'pitch' in patch ? patch.pitch! : {},
        ],
        time,
        [0, 0, 0, heading.path, 0]
      );
      capture();
    },
    follow: (
      position: { lng: number; lat: number },
      heading: number | undefined,
      time: number
    ): void => {
      const previous = state.observer.getSnapshot();
      if (
        position.lng === previous.lng &&
        position.lat === previous.lat &&
        (heading === undefined || previous.bearing === heading)
      )
        return;
      const settings = values.read(undefined);
      const immediate = (value: number) => ({ value, interpolation: null });
      values.apply(
        [
          immediate(position.lng),
          immediate(position.lat),
          {},
          heading === undefined ? {} : immediate(heading),
          {},
        ],
        time,
        [0, 0, 0, 0, 0]
      );
      // Keep the user's gesture easing for later free navigation.
      const restore = (axis: number) =>
        settings[axis].configuration
          ? { interpolation: settings[axis].configuration }
          : {};
      values.apply(
        [
          restore(0),
          restore(1),
          {},
          heading === undefined ? {} : restore(3),
          {},
        ],
        time,
        [0, 0, 0, 0, 0]
      );
      capture();
    },
    pan: (dx: number, dy: number, origin: ScreenPoint, time: number): void =>
      gesture(0, dx, dy, origin, time),
    zoom: (altitude: number, anchor: ScreenPoint, time: number): void =>
      gesture(1, altitude, 0, anchor, time),
    zoomBy: (factor: number, anchor: ScreenPoint, time: number): void =>
      gesture(3, factor, 0, anchor, time),
    scaleAltitude: (factor: number, time: number): void =>
      gesture(4, factor, 0, { x: 0, y: 0 }, time),
    rotate: (degrees: number, time: number): void =>
      gesture(2, degrees, 0, { x: 0, y: 0 }, time),
    tilt: (degrees: number, time: number): void =>
      gesture(5, degrees, 0, { x: 0, y: 0 }, time),
    orient: (
      bearing: number,
      pitch: number,
      origin: ScreenPoint,
      destination: ScreenPoint,
      time: number
    ): void => {
      values.gesture(
        motion !== false ? 14 : 6,
        bearing,
        pitch,
        origin.x,
        origin.y,
        destination.x,
        destination.y,
        time
      );
      capture();
    },
    resize: (width: number, height: number): void => {
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      )
        throw new RangeError('Invalid camera dimensions.');
      camera.update(current(), width, height);
    },
    advance: (time: number): boolean =>
      values.advance(time) ? capture() : false,
    notify: (current: () => boolean): void => {
      state.notify(current);
      interpolation?.notify(current);
    },
    moving: values.moving,
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      // Controllers borrow both numeric values and the bound camera.
      for (const input of inputs) input.dispose();
      values.dispose();
      camera.dispose();
      state.dispose();
      interpolation?.dispose();
    },
  };
};
