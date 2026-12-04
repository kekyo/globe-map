// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { CoordinateCore } from './core.ts';

/** Native atlas ownership without a JavaScript copy of pixels or placements.
 * @remarks Returned views are read-only borrows of the native heap. Reacquire
 * them after heap growth or an owner mutation, and do not retain them across
 * callbacks. Creating a view does
 * not copy its contents. GPU textures and decoded source images remain external. */
export interface IconAtlas {
  /** @returns Borrowed native owner; consumers must release image references before disposal. */
  readonly nativeOwner: () => number;
  /** Copies straight-alpha RGBA once and publishes its premultiplied native image.
   * @param pixels Decoded top-to-bottom RGBA; remains unchanged.
   * @param width Positive integer source width. @param height Positive integer source height.
   * @param textureLimit Positive integer maximum page dimension.
   * @returns Image handle. @throws RangeError for invalid input or exhausted capacity.
   * @remarks Copy failure discards this preparation. No callback or asynchronous
   * operation may retain the borrowed admission buffer. Successful copies count
   * as atlasInputBytes even if a later publication fails. */
  readonly register: (
    pixels: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    textureLimit: number
  ) => number;
  /** @param handle Image handle. @param delta Retain +1 or release -1.
   * @returns Whether the reference change was accepted. */
  readonly reference: (handle: number, delta: 1 | -1) => boolean;
  /** @param handle Image handle. @returns Whether an unreferenced image was removed. */
  readonly remove: (handle: number) => boolean;
  /** @param handle Image handle. @returns Whether native removal is currently allowed.
   * @remarks Pure query. A deferred removal must prevent new references meanwhile. */
  readonly canRemove: (handle: number) => boolean;
  /** @param handle Image handle. @returns Borrowed page,x,y,width,height,RGBA-byte fields, or undefined.
   * @remarks This fixed scratch is also overwritten by the next info or pixels
   * call on this owner; page descriptors and ID arrays use separate storage. */
  readonly info: (handle: number) => Float64Array | undefined;
  /** @param handle Image handle. @returns Borrowed premultiplied RGBA, or undefined. */
  readonly pixels: (handle: number) => Uint8Array | undefined;
  /** @param id Page ID. @returns Borrowed width,height,storage-revision,texture-byte fields, or undefined. */
  readonly page: (id: number) => Float64Array | undefined;
  /** @param id Page ID. @returns Borrowed float width/height reciprocals, or undefined. */
  readonly texels: (id: number) => Float32Array | undefined;
  /** @returns Borrowed page IDs in creation order, excluding the native count prefix. */
  readonly pages: () => Uint32Array;
  /** @param id Page ID. @returns Borrowed image handles in registration order, or undefined. */
  readonly pageImages: (id: number) => Uint32Array | undefined;
  /** Makes this owner unavailable immediately; harmless when already disposed.
   * @remarks Native release is deferred until the registration's finally block
   * when disposal occurs inside its borrowed copy interval. Otherwise pending
   * and committed resources are released synchronously. */
  readonly dispose: () => void;
}

/** Creates an independent atlas in a shared native heap.
 * @param core Shared WASM instance. @returns Explicit image ownership and borrowed reads.
 * @throws Error if allocation fails. All operations except repeated dispose reject after disposal. */
export const createIconAtlas = (core: CoordinateCore): IconAtlas => {
  let owner = core.api.gm_icon_images_create();
  if (!owner) throw new Error('Icon atlas allocation failed.');
  let preparing = false;
  let deferredDestroy = 0;
  const active = (): number => {
    if (!owner) throw new Error('Icon atlas has been disposed.');
    return owner;
  };
  const identifier = (value: number): number => {
    active();
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
      throw new RangeError('Invalid icon atlas identifier.');
    return value;
  };
  const rejected = (): never => {
    const error = core.api.gm_icon_images_error(active());
    if (error === -1)
      throw new RangeError('Invalid or busy icon atlas admission.');
    if (error === -3) throw new RangeError('Icon atlas capacity is exhausted.');
    throw new Error(`Icon atlas admission failed (${error}).`);
  };
  const ids = (pointer: number): Uint32Array => {
    active();
    const count = new Uint32Array(core.memory.buffer, pointer, 1)[0];
    return new Uint32Array(core.memory.buffer, pointer + 4, count);
  };
  return {
    nativeOwner: active,
    register: (pixels, width, height, textureLimit) => {
      const current = active();
      if (preparing)
        throw new Error('Icon atlas admission is already pending.');
      if (
        ![width, height, textureLimit].every(
          (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff
        ) ||
        width > textureLimit ||
        height > textureLimit ||
        !(
          pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray
        ) ||
        !Number.isSafeInteger(width * height * 4) ||
        pixels.byteLength !== width * height * 4
      )
        throw new RangeError('Invalid icon atlas pixels or dimensions.');
      preparing = true;
      let pending = false;
      try {
        const pointer = core.api.gm_icon_images_reserve(
          current,
          width,
          height,
          textureLimit
        );
        if (active() !== current) throw new Error('Icon atlas owner changed.');
        if (!pointer) rejected();
        pending = true;
        // Reserve may grow the heap; construct the destination only afterwards.
        new Uint8Array(core.memory.buffer, pointer, pixels.byteLength).set(
          pixels
        );
        core.meter?.work('atlasInputBytes', pixels.byteLength);
        active();
        const handle = core.api.gm_icon_images_commit(current);
        active();
        if (!handle) rejected();
        pending = false;
        return handle;
      } finally {
        // Keep borrowed pixels alive through a reentrant copy, even though the
        // wrapper becomes inactive as soon as dispose is requested.
        if (pending && owner === current)
          core.api.gm_icon_images_discard(current);
        preparing = false;
        if (deferredDestroy) {
          const previous = deferredDestroy;
          deferredDestroy = 0;
          core.api.gm_icon_images_destroy(previous);
        }
      }
    },
    reference: (handle, delta) => {
      const id = identifier(handle);
      if (delta !== 1 && delta !== -1)
        throw new RangeError('Invalid image reference change.');
      return !!core.api.gm_icon_images_reference(owner, id, delta);
    },
    remove: (handle) =>
      !!core.api.gm_icon_images_remove(active(), identifier(handle)),
    canRemove: (handle) =>
      !!core.api.gm_icon_images_can_remove(active(), identifier(handle)),
    info: (handle) => {
      const pointer = core.api.gm_icon_images_info(
        active(),
        identifier(handle)
      );
      active();
      return pointer ? core.doubles(pointer, 6) : undefined;
    },
    pixels: (handle) => {
      const descriptor = core.api.gm_icon_images_info(
        active(),
        identifier(handle)
      );
      active();
      if (!descriptor) return undefined;
      const bytes = core.doubles(descriptor, 6)[5];
      const pointer = core.api.gm_icon_images_pixels(owner, handle);
      active();
      return pointer
        ? new Uint8Array(core.memory.buffer, pointer, bytes)
        : undefined;
    },
    page: (id) => {
      const pointer = core.api.gm_icon_images_page(active(), identifier(id));
      active();
      return pointer ? core.doubles(pointer, 4) : undefined;
    },
    texels: (id) => {
      const pointer = core.api.gm_icon_images_texels(active(), identifier(id));
      active();
      return pointer ? core.floats(pointer, 2) : undefined;
    },
    pages: () => ids(core.api.gm_icon_images_pages(active())),
    pageImages: (id) => {
      const pointer = core.api.gm_icon_images_page_images(
        active(),
        identifier(id)
      );
      active();
      return pointer ? ids(pointer) : undefined;
    },
    dispose: () => {
      const previous = owner;
      owner = 0;
      if (previous) {
        if (preparing) deferredDestroy = previous;
        else core.api.gm_icon_images_destroy(previous);
      }
    },
  };
};
