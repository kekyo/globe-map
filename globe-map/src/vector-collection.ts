// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';
import type { MvtBuildingReservation } from './mvt-buildings.ts';
import { createVectorStore } from './vector-store.ts';
import { packVectorFeatures } from './vector-features.ts';
import type {
  VectorFeaturePart,
  VectorGeometryPart,
  VectorId,
} from './vector-types.ts';

type Store = ReturnType<typeof createVectorStore>;
type Part = VectorGeometryPart | VectorFeaturePart;
interface SharedPart {
  readonly memory: WebAssembly.Memory;
  readonly part: VectorGeometryPart;
  readonly building:
    { reservation: MvtBuildingReservation; inputBytes: number } | undefined;
  spatialBytes: number;
  store: Store | undefined;
  users: number;
}
const registered = new WeakMap<Part, SharedPart>();
const borrowed = new WeakMap<Store, SharedPart>();

/** Allows views consuming this decoded immutable tile part to borrow one spatial index.
 * @param core Tile owner's heap. @param part Immutable internal tile geometry.
 * @param building Optional reservation and existing input bytes for adaptive building detail. */
export const shareVectorPart = (
  core: CoordinateCore,
  part: VectorGeometryPart,
  building: SharedPart['building'] = undefined
): void => {
  if (!registered.has(part))
    registered.set(part, {
      memory: core.memory,
      building,
      spatialBytes: 0,
      part,
      store: undefined,
      users: 0,
    });
};

/** @param store Live spatial index. @returns Its immutable tile part while borrowed. */
export const sharedVectorPart = (store: Store) => borrowed.get(store)?.part;

/** Checks the combined input, index and triangle bytes before allocating optional detail.
 * @param store Resident spatial index. @param bytes Size of the extrusion buffers. */
export const checkExtrusionBytes = (store: Store, bytes: number): void => {
  const shared = borrowed.get(store);
  if (shared?.building)
    shared.building.reservation.require(
      shared.building.inputBytes + shared.spatialBytes + bytes
    );
};

const acquirePart = (core: CoordinateCore, part: Part): Store => {
  const shared = registered.get(part);
  if (shared && shared.memory !== core.memory)
    throw new Error('Foreign vector tile heap.');
  if (shared?.store) {
    shared.users++;
    return shared.store;
  }
  const store = createVectorStore(core);
  const used = () => core.doubles(core.api.gm_vector_observe(0), 1)[0];
  const before = shared?.building ? used() : 0;
  try {
    const data = 'data' in part ? part.data : packVectorFeatures(part.features);
    // Derived building blocks already own immutable, heap-backed attributes
    // for the full lifetime of their shared spatial index.
    store.commit(store.prepare(data, shared?.building !== undefined));
    if (shared?.building) {
      shared.spatialBytes = used() - before;
      shared.building.reservation.require(
        shared.building.inputBytes + shared.spatialBytes
      );
    }
  } catch (error) {
    store.dispose();
    throw error;
  }
  if (shared) {
    shared.store = store;
    shared.users = 1;
    borrowed.set(store, shared);
  }
  return store;
};
const releasePart = (store: Store): void => {
  const shared = borrowed.get(store);
  if (shared) {
    if (--shared.users) return;
    shared.store = undefined;
    borrowed.delete(store);
  }
  store.dispose();
};
/** Owns independently projected vector stores and presents one feature list.
 * @param core Map heap. @returns Atomic replacement, original feature lookup and ordered draw parts. */
export const createVectorCollection = (core: CoordinateCore) => {
  let entries = new Map<Store, string>();
  let reused = new WeakMap<Part, Store>();
  const owners = new Map<VectorId, Store>();
  let state = { revision: 0, featureCount: 0, pathCount: 0, vertexCount: 0 };
  const listeners = new Set<() => void>();
  let disposed = false;
  const active = () => {
    if (disposed) throw new Error('Vector source has been disposed.');
  };
  const owner = (id: VectorId) =>
    entries.size === 1 ? entries.keys().next().value : owners.get(id);
  return {
    /** Candidate store for a source ID; a single store performs its own membership lookup. */
    owner,
    /** Subscribes to accepted geometry replacements, after all membership indexes commit. */
    onReplace: (listener: () => void) => {
      active();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries: () => entries,
    state: () => {
      active();
      return state;
    },
    replace: (parts: readonly Part[], beforeCommit: () => void) => {
      active();
      const next = new Map<Store, string>(),
        additions = new Map<VectorId, Store>();
      const nextReuse = new WeakMap<Part, Store>();
      const created: Store[] = [];
      const total = {
        revision: state.revision + 1,
        featureCount: 0,
        pathCount: 0,
        vertexCount: 0,
      };
      try {
        for (const part of parts) {
          if (nextReuse.has(part))
            throw new RangeError('Duplicate vector part.');
          let store = reused.get(part);
          if (!store) {
            store = acquirePart(core, part);
            created.push(store);
          }
          nextReuse.set(part, store);
          next.set(store, part.group);
          const counts = store.state();
          total.featureCount += counts.featureCount;
          total.pathCount += counts.pathCount;
          total.vertexCount += counts.vertexCount;
        }
        if (next.size > 1) {
          // A lone store answers lookups directly and has no owner index yet.
          for (const store of next.keys()) {
            if (entries.size > 1 && entries.has(store)) continue;
            for (const id of store.featureIds()) {
              const previous = owners.get(id);
              if (additions.has(id) || (previous && next.has(previous)))
                throw new RangeError('Duplicate vector feature across parts.');
              additions.set(id, store);
            }
          }
        }
        beforeCommit();
      } catch (error) {
        for (const store of created) releasePart(store);
        throw error;
      }
      // Only commit the delta once geometry and companion point data are accepted.
      if (next.size <= 1) owners.clear();
      for (const store of entries.keys()) {
        if (next.has(store)) continue;
        if (next.size > 1 && entries.size > 1)
          for (const id of store.featureIds()) owners.delete(id);
        releasePart(store);
      }
      for (const [id, store] of additions) owners.set(id, store);
      reused = nextReuse;
      entries = next;
      state = Object.freeze(total);
      for (const listener of listeners) listener();
    },
    ids: (offset: number, limit: number): readonly VectorId[] => {
      active();
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        limit > 1000
      )
        throw new RangeError('Invalid vector feature page.');
      const ids: VectorId[] = [];
      for (const store of entries.keys()) {
        const count = store.state().featureCount;
        if (offset >= count) {
          offset -= count;
          continue;
        }
        ids.push(...store.ids(offset, limit - ids.length));
        if (ids.length === limit) break;
        offset = 0;
      }
      return ids;
    },
    properties: (id: VectorId) => {
      active();
      return owner(id)?.properties(id);
    },
    feature: (id: VectorId) => {
      active();
      return owner(id)?.feature(id);
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
      for (const store of entries.keys()) releasePart(store);
      entries.clear();
      owners.clear();
    },
  };
};
