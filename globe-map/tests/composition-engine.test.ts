// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createCoreFacade } from '../src/core.ts';
import { createMeter } from '../src/measurement.ts';
import { createLayerEngine } from '../src/layer-engine.ts';
import { createCamera, RADIUS } from './camera-fixture.ts';
import { defaultQuality } from '../src/quality.ts';
import type { RasterSource } from '../src/types.ts';

const gl = {
  getParameter: () => 4096,
  isContextLost: () => true,
} as unknown as WebGL2RenderingContext;
const tiles = {
  id: 'tiles',
  type: 'raster-xyz' as const,
  tilingScheme: 'web-mercator' as const,
  urlTemplate: '/tiles/{z}/{x}/{y}',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 0,
};

beforeEach(() => {
  vi.stubGlobal('ImageBitmap', { [Symbol.hasInstance]: () => false });
  vi.stubGlobal('ImageData', {
    [Symbol.hasInstance]: (value: unknown) =>
      !!value && typeof value === 'object' && 'data' in value,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(['scalar', 'simd'] as const)(
  '%s engine composition ownership',
  (variant) => {
    it('releases earlier owners when composition construction is refused', async () => {
      const raw = await createCore(variant);
      const clockCreate = vi.fn(raw.api.gm_clock_create),
        clockDestroy = vi.fn(raw.api.gm_clock_destroy);
      const terrainCreate = vi.fn(raw.api.gm_terrain_create),
        terrainDestroy = vi.fn(raw.api.gm_terrain_destroy);
      const contextCreate = vi.fn(raw.api.gm_height_context_create),
        contextDestroy = vi.fn(raw.api.gm_height_context_destroy);
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_composition_create: () => 0,
          gm_clock_create: clockCreate,
          gm_clock_destroy: clockDestroy,
          gm_terrain_create: terrainCreate,
          gm_terrain_destroy: terrainDestroy,
          gm_height_context_create: contextCreate,
          gm_height_context_destroy: contextDestroy,
        },
      });
      let engine: ReturnType<typeof createLayerEngine> | undefined;
      try {
        expect(() => {
          engine = createLayerEngine(
            core,
            gl,
            () => {},
            () => {},
            () => {}
          );
        }).toThrow(/allocation/i);
        expect(clockDestroy).toHaveBeenCalledTimes(
          clockCreate.mock.calls.length
        );
        expect(terrainDestroy).toHaveBeenCalledTimes(
          terrainCreate.mock.calls.length
        );
        expect(contextDestroy).toHaveBeenCalledTimes(
          contextCreate.mock.calls.length
        );
        expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
        expect(Object.values(core.getCompositionMemory())).toEqual([
          0, 0, 0, 0,
        ]);
      } finally {
        // Also release the unconnected old engine when the expected rejection is RED.
        engine?.dispose();
      }
    });

    it.each(['points', 'raster'] as const)(
      'retries the same public %s source name after native registration rejection',
      async (kind) => {
        const raw = await createCore(variant),
          states = new Set<number>();
        let reject = true;
        const core = Object.assign(createCoreFacade(raw, undefined), {
          api: {
            ...raw.api,
            gm_composition_source_add: (
              ...args: Parameters<typeof raw.api.gm_composition_source_add>
            ) => (reject ? -2 : raw.api.gm_composition_source_add(...args)),
            gm_state_create: () => {
              const p = raw.api.gm_state_create();
              if (p) states.add(p);
              return p;
            },
            gm_state_destroy: (p: number) => {
              states.delete(p);
              raw.api.gm_state_destroy(p);
            },
          },
        });
        const engine = createLayerEngine(
          core,
          gl,
          () => {},
          () => {},
          () => {}
        );
        const requests = core.getRequestMemory(),
          images = core.getImageMemory();
        const add = () =>
          kind === 'points'
            ? engine.addSource({ id: 'retry', type: 'points' })
            : engine.addSource({ ...tiles, id: 'retry' });
        try {
          expect(add).toThrow(/failed/i);
          expect(engine.getSource('retry')).toBeUndefined();
          expect(engine.getSources()).toEqual([]);
          expect(states.size).toBe(0);
          expect(core.getRequestMemory()).toEqual(requests);
          expect(core.getImageMemory()).toEqual(images);
          expect(core.getCompositionMemory()).toMatchObject({
            owners: 1,
            sources: 0,
            layers: 0,
          });
          reject = false;
          const source = add();
          expect(engine.getSource('retry')).toBe(source);
          expect(core.getCompositionMemory()).toMatchObject({
            sources: 1,
            layers: 0,
          });
          source.release();
          expect(engine.getSources()).toEqual([]);
          expect(states.size).toBe(0);
        } finally {
          reject = false;
          engine.dispose();
        }
        expect(Object.values(core.getCompositionMemory())).toEqual([
          0, 0, 0, 0,
        ]);
        expect(core.getRequestMemory().owners).toBe(0);
        expect(core.getImageMemory().owners).toBe(0);
      }
    );

    it('releases rejected layer appearance and styles and permits same-name retry', async () => {
      const raw = await createCore(variant),
        values = new Set<number>(),
        styles = new Set<number>();
      let reject = true;
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_composition_layer_add: (
            ...args: Parameters<typeof raw.api.gm_composition_layer_add>
          ) => (reject ? -2 : raw.api.gm_composition_layer_add(...args)),
          gm_values_create: (
            ...args: Parameters<typeof raw.api.gm_values_create>
          ) => {
            const p = raw.api.gm_values_create(...args);
            if (p) values.add(p);
            return p;
          },
          gm_values_destroy: (p: number) => {
            values.delete(p);
            raw.api.gm_values_destroy(p);
          },
          gm_icon_styles_create: (
            ...args: Parameters<typeof raw.api.gm_icon_styles_create>
          ) => {
            const p = raw.api.gm_icon_styles_create(...args);
            if (p) styles.add(p);
            return p;
          },
          gm_icon_styles_destroy: (p: number) => {
            styles.delete(p);
            raw.api.gm_icon_styles_destroy(p);
          },
        },
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const image = await engine.addIcon({
        id: 'dot',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray([255, 0, 0, 255]),
        } as ImageData,
      });
      const source = engine.addSource({ id: 'points', type: 'points' });
      const add = () =>
        engine.addLayer({
          id: 'retry',
          type: 'icons',
          source,
          style: { image, width: 8, height: 8 },
        });
      try {
        expect(add).toThrow(/failed/i);
        expect(engine.getLayer('retry')).toBeUndefined();
        expect(engine.getLayers()).toEqual([]);
        expect([values.size, styles.size]).toEqual([0, 0]);
        expect(core.getCompositionMemory()).toMatchObject({
          sources: 1,
          layers: 0,
        });
        reject = false;
        const layer = add();
        expect(engine.getLayer('retry')).toBe(layer);
        expect([values.size, styles.size]).toEqual([1, 1]);
        expect(core.getCompositionMemory().layers).toBe(1);
        layer.release();
        source.release();
        expect([values.size, styles.size]).toEqual([0, 0]);
      } finally {
        reject = false;
        engine.dispose();
      }
      expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
    });

    it.each(['sources', 'layerResources', 'layers'] as const)(
      'rolls native registration back when JavaScript %s acceptance is refused',
      async (collection) => {
        const raw = await createCore(variant);
        const points = new Set<number>(),
          values = new Set<number>(),
          styles = new Set<number>(),
          requestOwners = new Set<number>();
        let registered = false,
          injected = 0,
          checking = false;
        const detached: boolean[] = [];
        const core = Object.assign(createCoreFacade(raw, undefined), {
          api: {
            ...raw.api,
            gm_requests_create: () => {
              const pointer = raw.api.gm_requests_create();
              if (pointer) requestOwners.add(pointer);
              return pointer;
            },
            gm_requests_destroy: (pointer: number) => {
              requestOwners.delete(pointer);
              raw.api.gm_requests_destroy(pointer);
            },
            gm_state_create: () => {
              const pointer = raw.api.gm_state_create();
              if (pointer) points.add(pointer);
              return pointer;
            },
            gm_state_destroy: (pointer: number) => {
              if (checking)
                detached.push(core.getCompositionMemory().sources === 0);
              points.delete(pointer);
              raw.api.gm_state_destroy(pointer);
            },
            gm_values_create: (
              ...args: Parameters<typeof raw.api.gm_values_create>
            ) => {
              const pointer = raw.api.gm_values_create(...args);
              if (pointer) values.add(pointer);
              return pointer;
            },
            gm_values_destroy: (pointer: number) => {
              if (checking)
                detached.push(core.getCompositionMemory().layers === 0);
              values.delete(pointer);
              raw.api.gm_values_destroy(pointer);
            },
            gm_icon_styles_create: (
              ...args: Parameters<typeof raw.api.gm_icon_styles_create>
            ) => {
              const pointer = raw.api.gm_icon_styles_create(...args);
              if (pointer) styles.add(pointer);
              return pointer;
            },
            gm_icon_styles_destroy: (pointer: number) => {
              if (checking)
                detached.push(core.getCompositionMemory().layers === 0);
              styles.delete(pointer);
              raw.api.gm_icon_styles_destroy(pointer);
            },
            gm_composition_source_add: (
              ...args: Parameters<typeof raw.api.gm_composition_source_add>
            ) => {
              const status = raw.api.gm_composition_source_add(...args);
              if (collection === 'sources' && status === 0) registered = true;
              return status;
            },
            gm_composition_layer_add: (
              ...args: Parameters<typeof raw.api.gm_composition_layer_add>
            ) => {
              const status = raw.api.gm_composition_layer_add(...args);
              if (collection !== 'sources' && status === 0) registered = true;
              return status;
            },
          },
        });
        const notices = vi.fn();
        const engine = createLayerEngine(
          core,
          gl,
          () => {},
          notices,
          () => {}
        );
        const image = await engine.addIcon({
          id: 'dot',
          image: {
            width: 1,
            height: 1,
            data: new Uint8ClampedArray(4).fill(255),
          } as ImageData,
        });
        const source =
          collection === 'sources'
            ? undefined
            : collection === 'layers'
              ? engine.addSource(tiles)
              : engine.addSource({ id: 'points', type: 'points' });
        const add = () =>
          collection === 'sources'
            ? engine.addSource({ id: 'retry', type: 'points' })
            : source!.type === 'points'
              ? engine.addLayer({
                  id: 'retry',
                  type: 'icons',
                  source: source!,
                  style: { image, width: 8, height: 8 },
                })
              : engine.addLayer({
                  id: 'retry',
                  type: 'raster',
                  source: source!,
                });
        const counts = [points.size, values.size, styles.size];
        const requests = core.getRequestMemory(),
          images = core.getImageMemory();
        const slotCount = () =>
          [...requestOwners].reduce(
            (count, pointer) =>
              count + raw.doubles(raw.api.gm_requests_info(pointer), 1)[0],
            0
          );
        const previousSlots = slotCount();
        const originalSet = Map.prototype.set,
          originalSplice = Array.prototype.splice;
        const failure = new Error('JavaScript registration acceptance refused');
        let thrown: unknown;
        notices.mockClear();
        try {
          // Refuse only the resource acceptance after native registration has
          // succeeded; all unrelated maps, arrays and rollback remain usable.
          checking = true;
          try {
            Map.prototype.set = function (key: unknown, value: unknown) {
              const item = value as {
                generation?: number;
                source?: { id?: string };
                layer?: { id?: string };
              } | null;
              const matches =
                registered &&
                item &&
                item.generation === key &&
                (collection === 'sources'
                  ? item.source?.id === 'retry' && !item.layer
                  : collection === 'layerResources' &&
                    item.layer?.id === 'retry');
              if (matches && injected === 0) {
                injected++;
                throw failure;
              }
              return originalSet.call(this, key, value);
            };
            Array.prototype.splice = function (
              _start: number,
              deleteCount?: number,
              ...items: unknown[]
            ) {
              const item = items[0] as { layer?: { id?: string } } | undefined;
              if (
                collection === 'layers' &&
                registered &&
                deleteCount === 0 &&
                item?.layer?.id === 'retry' &&
                injected === 0
              ) {
                injected++;
                throw failure;
              }
              return Reflect.apply(originalSplice, this, arguments);
            };
            try {
              add();
            } catch (error) {
              thrown = error;
            }
          } finally {
            Map.prototype.set = originalSet;
            Array.prototype.splice = originalSplice;
            checking = false;
          }
          expect(injected).toBe(1);
          expect(thrown).toBe(failure);
          expect(notices).not.toHaveBeenCalled();
          expect(engine.getSource('retry')).toBeUndefined();
          expect(engine.getLayer('retry')).toBeUndefined();
          expect(engine.getLayers()).toEqual([]);
          expect(engine.getSources()).toEqual(source ? [source] : []);
          expect([points.size, values.size, styles.size]).toEqual(counts);
          expect(detached).toHaveLength(
            collection === 'layerResources' ? 2 : 1
          );
          expect(detached.every(Boolean)).toBe(true);
          expect(core.getCompositionMemory()).toMatchObject({
            owners: 1,
            sources: source ? 1 : 0,
            layers: 0,
          });
          expect(core.getRequestMemory().owners).toBe(requests.owners);
          expect(slotCount()).toBe(previousSlots);
          expect(core.getImageMemory().owners).toBe(images.owners);
          const accepted = add();
          expect(
            collection === 'sources'
              ? engine.getSource('retry')
              : engine.getLayer('retry')
          ).toBe(accepted);
          expect(core.getCompositionMemory()).toMatchObject({
            sources: 1,
            layers: collection === 'sources' ? 0 : 1,
          });
          accepted.release();
          expect([points.size, values.size, styles.size]).toEqual(counts);
        } finally {
          engine.dispose();
        }
        expect([points.size, values.size, styles.size]).toEqual([0, 0, 0]);
        expect(Object.values(core.getCompositionMemory())).toEqual([
          0, 0, 0, 0,
        ]);
        expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
        expect(Object.values(core.getImageMemory())).toEqual([
          0, 0, 0, 0, 0, 0,
        ]);
      }
    );

    it('publishes native visibility, shape and placement before observers reenter', async () => {
      const raw = await createCore(variant),
        ids: number[] = [];
      let owner = 0;
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_composition_create: () =>
            (owner = raw.api.gm_composition_create()),
          gm_composition_layer_add: (
            ...args: Parameters<typeof raw.api.gm_composition_layer_add>
          ) => {
            const result = raw.api.gm_composition_layer_add(...args);
            if (result === 0) ids.push(args[1]);
            return result;
          },
        },
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 12000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
      const image = await engine.addIcon({
        id: 'dot',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray(4).fill(255),
        } as ImageData,
      });
      const source = engine.addSource({ id: 'points', type: 'points' });
      const first = engine.addLayer({
        id: 'first',
        type: 'icons',
        source,
        style: { image, width: 8, height: 8 },
      });
      const second = engine.addLayer({
        id: 'second',
        type: 'icons',
        source,
        style: { image, width: 8, height: 8 },
      });
      const raster = engine.addLayer({
        id: 'raster',
        type: 'raster',
        source: engine.addSource(tiles),
      });
      const groups = (): number[] => {
        expect(owner).toBeGreaterThan(0);
        expect(raw.api.gm_composition_icon_groups(owner)).toBe(0);
        return Array.from(
          new Uint32Array(
            raw.memory.buffer,
            raw.api.gm_composition_icon_groups_data(owner),
            raw.api.gm_composition_icon_groups_count(owner) * 3
          )
        );
      };
      let phase = '',
        notices = 0;
      const offFirst = first.observeState().subscribe(() => {
        if (phase === 'visible') {
          notices++;
          expect(raw.api.gm_composition_displayed(owner, ids[0])).toBe(0);
          expect(groups()).toEqual([ids[0], 0, 0, ids[1], ids[1], 1]);
          second.setStyle({ anchor: [0, 0] });
          expect(groups()).toEqual([ids[0], 0, 0, ids[1], ids[1], 1]);
        }
      });
      const offSecond = second.observeState().subscribe(() => {
        if (phase === 'shape') {
          notices++;
          expect(groups()).toEqual([ids[0], ids[0], 1, ids[1], ids[1], 1]);
          first.setState({ visible: false });
        }
      });
      const offRaster = raster.observeState().subscribe(() => {
        if (phase === 'placement') {
          notices++;
          expect(raw.api.gm_composition_clip(owner, camera.pointer, 0)).toBe(0);
          expect(camera.near).toBe(0.1);
          expect(camera.far).toBe(12000 + 2 * (RADIUS + 5000));
          expect(raster.getState().placement).toEqual({
            mode: 'constant',
            heightMeters: 5000,
          });
        }
      });
      try {
        expect(groups()).toEqual([ids[0], ids[0], 1, ids[1], ids[0], 1]);
        phase = 'visible';
        first.setState({ visible: false });
        phase = '';
        first.setState({ visible: true });
        phase = 'shape';
        second.setStyle({ anchor: [1, 1] });
        phase = 'placement';
        raster.setPlacement({ mode: 'constant', heightMeters: 5000 });
        expect(notices).toBe(3);
        expect(groups()).toEqual([ids[0], 0, 0, ids[1], ids[1], 1]);
      } finally {
        phase = '';
        offFirst();
        offSecond();
        offRaster();
        engine.dispose();
        camera.dispose();
      }
      expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
    });

    it('stops a borrowed source enumeration when a notification removes and replaces its next source', async () => {
      const raw = await createCore(variant),
        queried = vi.fn(raw.api.gm_composition_referenced);
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: { ...raw.api, gm_composition_referenced: queried },
      });
      vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
      const a = engine.addSource({ ...tiles, id: 'a' }),
        b = engine.addSource({ ...tiles, id: 'b' });
      engine.addLayer({ id: 'a', type: 'raster', source: a });
      const layer = engine.addLayer({ id: 'b', type: 'raster', source: b });
      let replacement: RasterSource | undefined;
      const off = a.observeState().subscribe(() => {
        if (!a.getState().loading || replacement) return;
        layer.release();
        b.release();
        replacement = engine.addSource({ ...tiles, id: 'b' });
        engine.addLayer({ id: 'b', type: 'raster', source: replacement });
      });
      try {
        queried.mockClear();
        engine.select(camera, 1, defaultQuality, () => true);
        expect(b.getState().disposed).toBe(true);
        expect(replacement?.getState().loading).toBe(false);
        expect(engine.getSource('b')).toBe(replacement);
        expect(queried).toHaveBeenCalled();
        engine.select(camera, 1, defaultQuality, () => true);
        expect(replacement?.getState().loading).toBe(true);
      } finally {
        off();
        engine.dispose();
        camera.dispose();
      }
      expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
      expect(core.getImageMemory().owners).toBe(0);
    });

    it('detaches native borrowers before individual or engine-wide destruction', async () => {
      const raw = await createCore(variant),
        values = new Map<number, number>(),
        styles = new Map<number, number>(),
        points = new Map<number, number>();
      const releases: {
        kind: string;
        id: number;
        registered: boolean;
        ownerAlive: boolean;
      }[] = [];
      let owner = 0;
      const registered = (kind: string, id: number): boolean => {
        if (!owner) return false;
        if (kind === 'points') {
          raw.api.gm_composition_point_sources(owner);
          return new Uint32Array(
            raw.memory.buffer,
            raw.api.gm_composition_point_sources_data(owner),
            raw.api.gm_composition_point_sources_count(owner)
          ).includes(id);
        }
        raw.api.gm_composition_icon_groups(owner);
        const rows = new Uint32Array(
          raw.memory.buffer,
          raw.api.gm_composition_icon_groups_data(owner),
          raw.api.gm_composition_icon_groups_count(owner) * 3
        );
        return rows.some((value, index) => index % 3 === 0 && value === id);
      };
      const record = (
        kind: string,
        owners: Map<number, number>,
        pointer: number
      ): void => {
        const id = owners.get(pointer);
        if (id !== undefined)
          releases.push({
            kind,
            id,
            registered: registered(kind, id),
            ownerAlive: owner !== 0,
          });
      };
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_composition_create: () =>
            (owner = raw.api.gm_composition_create()),
          gm_composition_destroy: (pointer: number) => {
            raw.api.gm_composition_destroy(pointer);
            owner = 0;
          },
          gm_composition_source_add: (
            ...args: Parameters<typeof raw.api.gm_composition_source_add>
          ) => {
            const result = raw.api.gm_composition_source_add(...args);
            if (result === 0 && args[3]) points.set(args[3], args[1]);
            return result;
          },
          gm_composition_layer_add: (
            ...args: Parameters<typeof raw.api.gm_composition_layer_add>
          ) => {
            const result = raw.api.gm_composition_layer_add(...args);
            if (result === 0) {
              values.set(args[4], args[1]);
              styles.set(args[5], args[1]);
            }
            return result;
          },
          gm_values_destroy: (pointer: number) => {
            record('values', values, pointer);
            raw.api.gm_values_destroy(pointer);
          },
          gm_icon_styles_destroy: (pointer: number) => {
            record('styles', styles, pointer);
            raw.api.gm_icon_styles_destroy(pointer);
          },
          gm_state_destroy: (pointer: number) => {
            record('points', points, raw.api.gm_state_points(pointer));
            raw.api.gm_state_destroy(pointer);
          },
        },
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const image = await engine.addIcon({
        id: 'dot',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray(4).fill(255),
        } as ImageData,
      });
      try {
        const a = engine.addSource({ id: 'a', type: 'points' }),
          b = engine.addSource({ id: 'b', type: 'points' });
        const first = engine.addLayer({
          id: 'first',
          type: 'icons',
          source: a,
          style: { image, width: 8, height: 8 },
        });
        engine.addLayer({
          id: 'second',
          type: 'icons',
          source: b,
          style: { image, width: 8, height: 8 },
        });
        expect(core.getCompositionMemory()).toMatchObject({
          owners: 1,
          sources: 2,
          layers: 2,
        });
        first.release();
        a.release();
        expect(releases).toHaveLength(3);
        expect(
          releases.every((item) => !item.registered && item.ownerAlive)
        ).toBe(true);
        expect(core.getCompositionMemory()).toMatchObject({
          owners: 1,
          sources: 1,
          layers: 1,
        });
        engine.dispose();
        expect(releases).toHaveLength(6);
        expect(releases.every((item) => !item.registered)).toBe(true);
        expect(Object.values(core.getCompositionMemory())).toEqual([
          0, 0, 0, 0,
        ]);
      } finally {
        engine.dispose();
      }
    });

    it.each(['feature', 'appearance'] as const)(
      'releases every removed-layer borrower before its %s terminal observer disposes the engine',
      async (trigger) => {
        const raw = await createCore(variant),
          values = new Set<number>(),
          styles = new Set<number>();
        const retainedAtClock: number[][] = [];
        let deferredClock = 0;
        const core = Object.assign(createCoreFacade(raw, undefined), {
          api: {
            ...raw.api,
            gm_values_create: (
              ...args: Parameters<typeof raw.api.gm_values_create>
            ) => {
              const pointer = raw.api.gm_values_create(...args);
              if (pointer) values.add(pointer);
              return pointer;
            },
            gm_values_destroy: (pointer: number) => {
              values.delete(pointer);
              raw.api.gm_values_destroy(pointer);
            },
            gm_icon_styles_create: (
              ...args: Parameters<typeof raw.api.gm_icon_styles_create>
            ) => {
              const pointer = raw.api.gm_icon_styles_create(...args);
              if (pointer) styles.add(pointer);
              return pointer;
            },
            gm_icon_styles_destroy: (pointer: number) => {
              styles.delete(pointer);
              raw.api.gm_icon_styles_destroy(pointer);
            },
            gm_clock_destroy: (pointer: number) => {
              retainedAtClock.push([values.size, styles.size]);
              // Observe the invalid release order without making the RED fixture
              // unregister its remaining member through already-freed memory.
              if (values.size || styles.size) deferredClock = pointer;
              else raw.api.gm_clock_destroy(pointer);
            },
          },
        });
        const engine = createLayerEngine(
          core,
          gl,
          () => {},
          () => {},
          () => {}
        );
        const image = await engine.addIcon({
          id: 'dot',
          image: {
            width: 1,
            height: 1,
            data: new Uint8ClampedArray(4).fill(255),
          } as ImageData,
        });
        const source = engine.addSource({ id: 'points', type: 'points' });
        source.add([{ id: 'a', lng: 0, lat: 0, z: 0 }]);
        const layer = engine.addLayer({
          id: 'icons',
          type: 'icons',
          source,
          style: { image, width: 8, height: 8 },
        });
        let calls = 0,
          thrown: unknown;
        const terminal = (): void => {
          calls++;
          engine.dispose();
        };
        const observer = layer.observeFeatureStyle('a');
        const off =
          trigger === 'feature'
            ? observer.subscribe(() => {
                if (observer.getSnapshot() === undefined) terminal();
              })
            : layer.observeState().subscribe(() => {
                if (layer.getState().disposed) terminal();
              });
        try {
          try {
            layer.release();
          } catch (error) {
            thrown = error;
          }
          expect(calls).toBe(1);
          expect(retainedAtClock).toEqual([[0, 0]]);
          expect(thrown).toBeUndefined();
          expect(engine.isDisposed()).toBe(true);
          expect(layer.getState().disposed).toBe(true);
          expect(source.getState().disposed).toBe(true);
          expect([values.size, styles.size]).toEqual([0, 0]);
          expect(Object.values(core.getCompositionMemory())).toEqual([
            0, 0, 0, 0,
          ]);
        } finally {
          off();
          engine.dispose();
          if (deferredClock) raw.api.gm_clock_destroy(deferredClock);
        }
      }
    );

    it('finishes all feature terminal states and appearance cleanup after an observer throws', async () => {
      const raw = await createCore(variant),
        values = new Set<number>(),
        styles = new Set<number>();
      const retainedAtClock: number[][] = [];
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_values_create: (
            ...args: Parameters<typeof raw.api.gm_values_create>
          ) => {
            const pointer = raw.api.gm_values_create(...args);
            if (pointer) values.add(pointer);
            return pointer;
          },
          gm_values_destroy: (pointer: number) => {
            values.delete(pointer);
            raw.api.gm_values_destroy(pointer);
          },
          gm_icon_styles_create: (
            ...args: Parameters<typeof raw.api.gm_icon_styles_create>
          ) => {
            const pointer = raw.api.gm_icon_styles_create(...args);
            if (pointer) styles.add(pointer);
            return pointer;
          },
          gm_icon_styles_destroy: (pointer: number) => {
            styles.delete(pointer);
            raw.api.gm_icon_styles_destroy(pointer);
          },
          gm_clock_destroy: (pointer: number) => {
            retainedAtClock.push([values.size, styles.size]);
            raw.api.gm_clock_destroy(pointer);
          },
        },
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const image = await engine.addIcon({
        id: 'dot',
        image: {
          width: 1,
          height: 1,
          data: new Uint8ClampedArray(4).fill(255),
        } as ImageData,
      });
      const source = engine.addSource({ id: 'points', type: 'points' });
      source.add([
        { id: 'a', lng: 0, lat: 0, z: 0 },
        { id: 'b', lng: 1, lat: 1, z: 0 },
      ]);
      const layer = engine.addLayer({
        id: 'icons',
        type: 'icons',
        source,
        style: { image, width: 8, height: 8 },
      });
      const a = layer.observeFeatureStyle('a'),
        b = layer.observeFeatureStyle('b');
      const firstFailure = new Error('first feature terminal observer'),
        secondFailure = new Error('second feature terminal observer');
      const notices: string[] = [];
      const offA = a.subscribe(() => {
        notices.push('a');
        throw firstFailure;
      });
      const offB = b.subscribe(() => {
        notices.push('b');
        throw secondFailure;
      });
      const offLayer = layer.observeState().subscribe(() => {
        if (layer.getState().disposed) notices.push('layer');
      });
      let thrown: unknown;
      try {
        try {
          layer.release();
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBe(firstFailure);
        expect(notices).toEqual(['a', 'b', 'layer']);
        expect(a.getSnapshot()).toBeUndefined();
        expect(b.getSnapshot()).toBeUndefined();
        expect(layer.getState().disposed).toBe(true);
        expect([values.size, styles.size]).toEqual([0, 0]);
        expect(core.getCompositionMemory()).toMatchObject({
          owners: 1,
          sources: 1,
          layers: 0,
        });
        expect(engine.isDisposed()).toBe(false);
        expect(source.getPointCount()).toBe(2);
        expect(() => layer.release()).not.toThrow();
        expect(notices).toEqual(['a', 'b', 'layer']);
        engine.dispose();
        expect(retainedAtClock).toEqual([[0, 0]]);
        expect(Object.values(core.getCompositionMemory())).toEqual([
          0, 0, 0, 0,
        ]);
      } finally {
        offA();
        offB();
        offLayer();
        // A RED removed-layer leak is no longer reachable from engine cleanup.
        // Release its clock members before disposing that clock in this fixture.
        for (const pointer of styles) raw.api.gm_icon_styles_destroy(pointer);
        for (const pointer of values) raw.api.gm_values_destroy(pointer);
        styles.clear();
        values.clear();
        engine.dispose();
      }
    });

    it.each(['layer', 'source'] as const)(
      'allows a terminal %s observer to dispose its sibling during engine teardown',
      async (kind) => {
        const core = await createCore(variant);
        const engine = createLayerEngine(
          core,
          gl,
          () => {},
          () => {},
          () => {}
        );
        const source = kind === 'layer' ? engine.addSource(tiles) : undefined;
        const a = source
          ? engine.addLayer({ id: 'a', type: 'raster', source })
          : engine.addSource({ id: 'a', type: 'points' });
        const b = source
          ? engine.addLayer({ id: 'b', type: 'raster', source })
          : engine.addSource({ id: 'b', type: 'points' });
        const notices: string[] = [];
        const offA = a.observeState().subscribe(() => {
          if (a.getState().disposed) {
            notices.push('a');
            b.release();
          }
        });
        const offB = b.observeState().subscribe(() => {
          if (b.getState().disposed) notices.push('b');
        });
        try {
          expect(() => engine.dispose()).not.toThrow();
          expect(notices).toEqual(['a', 'b']);
          expect(engine.isDisposed()).toBe(true);
          expect(a.getState().disposed).toBe(true);
          expect(b.getState().disposed).toBe(true);
          expect(() => {
            a.release();
            b.release();
            engine.dispose();
          }).not.toThrow();
          expect(notices).toEqual(['a', 'b']);
          expect(Object.values(core.getCompositionMemory())).toEqual([
            0, 0, 0, 0,
          ]);
          expect(Object.values(core.getRequestMemory())).toEqual([0, 0, 0, 0]);
          expect(Object.values(core.getImageMemory())).toEqual([
            0, 0, 0, 0, 0, 0,
          ]);
        } finally {
          offA();
          offB();
          engine.dispose();
        }
      }
    );

    it('retains composition and live results when transactional close fails, then disposes on retry', async () => {
      const raw = await createCore(variant);
      let reject = true;
      const clear = vi.fn(raw.api.gm_composition_clear),
        destroy = vi.fn(raw.api.gm_composition_destroy);
      const meter = createMeter(() => 0),
        call = meter.call;
      meter.call = <T>(name: string, operation: () => T): T =>
        name === 'gm_live_history_close' && reject
          ? (1 as T)
          : call(name, operation);
      const core = createCoreFacade(raw, meter);
      Object.assign(core.api, {
        gm_composition_clear: clear,
        gm_composition_destroy: destroy,
      });
      const engine = createLayerEngine(
        core,
        gl,
        () => {},
        () => {},
        () => {}
      );
      const source = engine.addSource(tiles);
      const layer = engine.addLayer({ id: 'surface', type: 'raster', source });
      const budget = engine.createPointLiveHistoryBudget(100000),
        history = engine.createPointLiveHistory({}, budget);
      history.accept({
        receivedUtcTimeMs: 10,
        eventUtcTimeMs: 10,
        points: [
          {
            id: 'a',
            lng: 1,
            lat: 2,
            z: 3,
            attributes: {},
            observedUtcTimeMs: null,
          },
        ],
      });
      const result = history.selectAt(10, null);
      try {
        const before = core.getCompositionMemory();
        expect(before).toMatchObject({ owners: 1, sources: 1, layers: 1 });
        expect(() => engine.dispose()).toThrow(/allocation/);
        expect(engine.isDisposed()).toBe(false);
        expect(history.isDisposed()).toBe(false);
        expect(core.getCompositionMemory()).toEqual(before);
        expect(clear).not.toHaveBeenCalled();
        expect(destroy).not.toHaveBeenCalled();
        expect(engine.getLayer('surface')).toBe(layer);
        expect(result.read()[0].point).toMatchObject({
          id: 'a',
          lng: 1,
          lat: 2,
        });
        layer.setState({ visible: false });
        reject = false;
        engine.dispose();
        expect(engine.isDisposed()).toBe(true);
        expect(destroy).toHaveBeenCalledTimes(1);
        expect(() => result.read()).toThrow(/disposed/);
      } finally {
        reject = false;
        engine.dispose();
      }
      expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
      expect(Object.values(core.getLiveMemory().history)).toEqual(
        Array(6).fill(0)
      );
    });

    it('changes effective visibility at opacity crossings before selecting or suspending requests', async () => {
      const raw = await createCore(variant),
        changed = vi.fn();
      let owner = 0,
        sourceId = 0,
        layerId = 0;
      const core = Object.assign(createCoreFacade(raw, undefined), {
        api: {
          ...raw.api,
          gm_composition_create: () =>
            (owner = raw.api.gm_composition_create()),
          gm_composition_source_add: (
            ...args: Parameters<typeof raw.api.gm_composition_source_add>
          ) => {
            sourceId = args[1];
            return raw.api.gm_composition_source_add(...args);
          },
          gm_composition_layer_add: (
            ...args: Parameters<typeof raw.api.gm_composition_layer_add>
          ) => {
            layerId = args[1];
            return raw.api.gm_composition_layer_add(...args);
          },
        },
      });
      const signals: AbortSignal[] = [];
      vi.stubGlobal(
        'fetch',
        (_url: string, options: { signal: AbortSignal }) => {
          signals.push(options.signal);
          return new Promise<Response>(() => {});
        }
      );
      const engine = createLayerEngine(
        core,
        gl,
        changed,
        () => {},
        () => {}
      );
      const camera = createCamera(
        core,
        { lng: 0, lat: 0, z: 12000000, bearing: 0, pitch: 0 },
        800,
        600,
        45
      );
      const source = engine.addSource(tiles);
      const layer = engine.addLayer({
        id: 'surface',
        type: 'raster',
        source,
        opacity: 0,
      });
      const referenced = (): number[] => {
        expect(owner).toBeGreaterThan(0);
        expect(raw.api.gm_composition_referenced(owner)).toBe(0);
        return Array.from(
          new Uint32Array(
            raw.memory.buffer,
            raw.api.gm_composition_referenced_data(owner),
            raw.api.gm_composition_referenced_count(owner)
          )
        );
      };
      const interpolation = { mode: 'feedback' as const, durationMs: 1000 };
      try {
        engine.advance(0);
        engine.select(camera, 1, defaultQuality, () => true);
        expect(source.getState().loading).toBe(false);
        layer.setState({ opacity: { value: 1, interpolation } }, 0);
        changed.mockClear();
        engine.advance(500);
        expect(layer.getState().opacity).toBe(0.5);
        expect(changed).toHaveBeenCalledWith(true);
        expect(raw.api.gm_composition_displayed(owner, layerId)).toBe(1);
        expect(referenced()).toEqual([sourceId]);
        engine.select(camera, 1, defaultQuality, () => true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(signals).toHaveLength(1);
        expect(source.getState().loading).toBe(true);
        engine.advance(1000);
        layer.setState({ opacity: { value: 0, interpolation } }, 1000);
        changed.mockClear();
        engine.advance(1500);
        expect(layer.getState().opacity).toBe(0.5);
        expect(changed).not.toHaveBeenCalledWith(true);
        expect(signals[0].aborted).toBe(false);
        changed.mockClear();
        engine.advance(2000);
        expect(layer.getState().opacity).toBe(0);
        expect(changed).toHaveBeenCalledWith(true);
        expect(raw.api.gm_composition_displayed(owner, layerId)).toBe(0);
        expect(referenced()).toEqual([]);
        expect(source.getState().loading).toBe(false);
        expect(signals[0].aborted).toBe(true);
      } finally {
        engine.dispose();
        camera.dispose();
      }
      expect(Object.values(core.getCompositionMemory())).toEqual([0, 0, 0, 0]);
    });
  }
);
