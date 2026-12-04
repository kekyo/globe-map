// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { AddIconOptions, IconImage } from './types.ts';
import type { Meter } from './measurement.ts';
import type { CoordinateCore } from './core.ts';
import { createIconAtlas } from './icon-atlas.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';

interface ImageRecord {
  image: IconImage | undefined;
  readonly id: string;
  readonly token: object;
  readonly handle: number;
  readonly bytes: number;
  charged: boolean;
  removed: boolean;
}

interface GPUPage {
  readonly texture: WebGLTexture;
  // Native handles can be reused on a page while its texture remains live.
  readonly uploaded: WeakSet<ImageRecord>;
  readonly revision: number;
  reservedBytes: number;
  retired: boolean;
}

/** @param changed Requests a frame from attached views after registration.
 * @param meter Optional upload instrumentation. @param core Native references and placements.
 * @returns Immutable map-owned image registration, references and GPU lifetime. */
export const createIconCatalog = (
  changed: () => void,
  meter: Meter | undefined,
  core: CoordinateCore
) => {
  let owner: ReturnType<typeof createIconAtlas> | undefined;
  const atlas = () => (owner ??= createIconAtlas(core));
  const records = new Map<IconImage, ImageRecord>();
  const handles = new Map<number, IconImage>();
  const contexts = new Set<ReturnType<typeof createContext>>();
  const ids = new Map<string, object>();
  const pending = new Set<AbortController>();
  const deferred: (() => void)[] = [];
  let disposed = false,
    revision = 0,
    gpuDepth = 0;
  let idle: Promise<void> | undefined, finishIdle: (() => void) | undefined;
  const active = (): void => {
    if (disposed) throw new Error('Icon images have been disposed.');
  };
  const resolve = (image: IconImage): ImageRecord => {
    active();
    const record = records.get(image);
    if (!record || record.removed)
      throw new RangeError('Icon image must be live and belong to this map.');
    return record;
  };
  const release = (operation: () => void): void => {
    if (gpuDepth) deferred.push(operation);
    else operation();
  };
  const withGpu = (operation: (guard: () => void) => void): void => {
    active();
    if (gpuDepth) throw new Error('Icon GPU transfer is already active.');
    const expected = revision,
      buffer = core.memory.buffer;
    const guard = (): void => {
      active();
      if (revision !== expected || core.memory.buffer !== buffer)
        throw new Error('Icon GPU transfer was invalidated.');
    };
    gpuDepth++;
    try {
      operation(guard);
    } finally {
      // Public disposal commits immediately, but native/GPU borrows survive the
      // callback that requested it. Cleanup can append further independent work.
      try {
        completeDisposal(deferred);
      } finally {
        deferred.length = 0;
        gpuDepth--;
        const finish = finishIdle;
        idle = undefined;
        finishIdle = undefined;
        finish?.();
      }
    }
  };
  const drop = (record: ImageRecord): void => {
    const wasLive = !record.removed;
    if (wasLive && !disposed && !atlas().canRemove(record.handle))
      throw new RangeError(
        'Icon image is still referenced by a layer or feature.'
      );
    record.removed = true;
    // Identity checks also clean partial Map insertion without releasing a newer
    // registration that has reused this ID during deferred GPU cleanup.
    if (record.image && records.get(record.image) === record)
      records.delete(record.image);
    if (handles.get(record.handle) === record.image)
      handles.delete(record.handle);
    if (ids.get(record.id) === record.token) ids.delete(record.id);
    if (record.charged) {
      record.charged = false;
      meter?.imageBytes(-record.bytes, 0);
    }
    if (!wasLive || disposed) return;
    revision++;
    release(() => {
      if (disposed) return;
      const pageId = atlas().info(record.handle)![0];
      if (!atlas().remove(record.handle))
        throw new Error('Icon image removal failed.');
      if (!atlas().page(pageId)) {
        for (const context of contexts) context.removePage(pageId);
      }
    });
  };
  const createContext = (
    gl: WebGL2RenderingContext,
    meter: Meter | undefined
  ) => {
    const pages = new Map<number, GPUPage>();
    let limit = 0;
    const textureLimit = () =>
      (limit ||= gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    const retireTexture = (page: GPUPage): void => {
      if (page.retired) return;
      page.retired = true;
      release(() => {
        try {
          gl.deleteTexture(page.texture);
        } finally {
          meter?.resource(-1);
          meter?.imageBytes(0, -page.reservedBytes);
          page.reservedBytes = 0;
        }
      });
    };
    const upload = (
      record: ImageRecord,
      page: GPUPage,
      guard: () => void
    ): void => {
      if (page.uploaded.has(record)) return;
      const info = atlas().info(record.handle)!;
      const x = info[1],
        y = info[2],
        width = info[3],
        height = info[4];
      // Registration owns premultiplied RGBA bytes in top-to-bottom row order.
      // The vertex shader also treats v=0 as the image's top edge.
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      guard();
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      guard();
      const pixels = atlas().pixels(record.handle)!;
      const bytes = pixels.byteLength;
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        x,
        y,
        width,
        height,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels
      );
      guard();
      meter?.upload('texture', bytes);
      page.uploaded.add(record);
    };
    const checkError = (guard: () => void): void => {
      const error = gl.getError();
      guard();
      if (error !== gl.NO_ERROR)
        throw new Error(`Icon texture upload failed (${error}).`);
    };
    const ensurePage = (id: number, guard: () => void): GPUPage => {
      const info = atlas().page(id);
      if (!info) throw new RangeError('Unknown image page.');
      const width = info[0],
        height = info[1],
        storageRevision = info[2],
        bytes = info[3];
      if (width > textureLimit() || height > textureLimit())
        throw new RangeError('Icon dimensions exceed the texture limit.');
      let previous = pages.get(id);
      if (previous && previous.revision !== storageRevision) {
        pages.delete(id);
        retireTexture(previous);
        previous = undefined;
      }
      gl.activeTexture(gl.TEXTURE0);
      guard();
      if (previous) {
        gl.bindTexture(gl.TEXTURE_2D, previous.texture);
        guard();
        return previous;
      }
      const texture = gl.createTexture();
      if (!texture) throw new Error('Icon texture allocation failed.');
      meter?.resource(1);
      const page: GPUPage = {
        texture,
        uploaded: new WeakSet(),
        revision: storageRevision,
        reservedBytes: 0,
        retired: false,
      };
      let accepted = false;
      try {
        guard();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        guard();
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
        guard();
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        guard();
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        guard();
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        guard();
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        guard();
        for (let index = 0; ; index++) {
          const members = atlas().pageImages(id)!;
          if (index === members.length) break;
          const image = handles.get(members[index]);
          if (!image) throw new Error('Icon image registration is incomplete.');
          upload(resolve(image), page, guard);
        }
        checkError(guard);
        pages.set(id, page);
        guard();
        meter?.imageBytes(0, bytes);
        page.reservedBytes = bytes;
        accepted = true;
        return page;
      } finally {
        if (!accepted) {
          if (pages.get(id) === page) pages.delete(id);
          retireTexture(page);
        }
      }
    };
    return {
      textureLimit,
      register: (record: ImageRecord) => {
        const lost = gl.isContextLost();
        active();
        if (!lost)
          withGpu((guard) => {
            const page = ensurePage(atlas().info(record.handle)![0], guard);
            upload(record, page, guard);
            checkError(guard);
          });
      },
      removePage: (id: number) => {
        const page = pages.get(id);
        pages.delete(id);
        if (page) retireTexture(page);
      },
      bindPage: (id: number, location: WebGLUniformLocation | null): void => {
        withGpu((guard) => {
          ensurePage(id, guard);
          gl.uniform2fv(location, atlas().texels(id)!);
          guard();
        });
      },
      lose: (): void => {
        revision++;
        const textures = [...pages.values()];
        pages.clear();
        completeDisposal(textures.map((page) => () => retireTexture(page)));
      },
    };
  };
  const catalog = {
    add: async (options: AddIconOptions): Promise<IconImage> => {
      active();
      if (
        !options ||
        typeof options.id !== 'string' ||
        !options.id.trim() ||
        ids.has(options.id)
      )
        throw new RangeError('Icon ID must be nonempty and unique.');
      const { id, image: input } = options;
      if (!(
        typeof input === 'string' ||
        input instanceof ImageBitmap ||
        input instanceof ImageData
      ))
        throw new TypeError('Expected an image URL, ImageBitmap or ImageData.');
      const token = {};
      let abort: AbortController | undefined;
      let decoded: ImageBitmap | undefined;
      let objectUrl: string | undefined;
      let record: ImageRecord | undefined;
      try {
        ids.set(id, token);
        active();
        abort = new AbortController();
        active();
        pending.add(abort);
        active();
        let pixels: Uint8ClampedArray, width: number, height: number;
        if (input instanceof ImageData) {
          width = input.width;
          height = input.height;
          pixels = input.data;
        } else {
          let source: HTMLImageElement | ImageBitmap = input as ImageBitmap;
          if (typeof input === 'string') {
            const response = await fetch(input, { signal: abort.signal });
            if (!response.ok)
              throw new Error(
                `Icon image request failed (${response.status}).`
              );
            objectUrl = URL.createObjectURL(await response.blob());
            const element = new Image();
            element.src = objectUrl;
            await element.decode();
            source = element;
          }
          // Clone borrowed bitmaps: the caller can close its own image immediately
          // after registration without affecting rendering or context restoration.
          decoded = await createImageBitmap(source, {
            imageOrientation: 'none',
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'default',
          });
          width = decoded.width;
          height = decoded.height;
          const canvas = new OffscreenCanvas(width, height);
          const context = canvas.getContext('2d');
          if (!context)
            throw new Error('Image decoding canvas is unavailable.');
          context.drawImage(decoded, 0, 0);
          pixels = context.getImageData(0, 0, width, height).data;
        }
        active();
        const textureLimit = contexts.size
          ? Math.min(
              ...Array.from(contexts, (context) => context.textureLimit())
            )
          : Math.max(1024, width, height);
        active();
        if (!width || !height || width > textureLimit || height > textureLimit)
          throw new RangeError('Icon dimensions exceed the texture limit.');
        // Nested async registration must not replace metadata borrowed by WebGL.
        if (gpuDepth) {
          idle ??= new Promise<void>((resolve) => {
            finishIdle = resolve;
          });
          await idle;
        }
        active();
        const handle = atlas().register(pixels, width, height, textureLimit);
        revision++;
        record = {
          image: undefined,
          id,
          token,
          handle,
          bytes: pixels.byteLength,
          charged: false,
          removed: false,
        };
        const current = record;
        const image: IconImage = Object.freeze({
          id,
          width,
          height,
          ...releaseMethods((): void => {
            drop(current);
          }),
        });
        record.image = image;
        active();
        records.set(image, record);
        active();
        meter?.imageBytes(record.bytes, 0);
        record.charged = true;
        handles.set(handle, image);
        active();
        for (const context of contexts) context.register(current);
        active();
        changed();
        active();
        return image;
      } catch (error) {
        if (record) drop(record);
        if (ids.get(id) === token) ids.delete(id);
        throw error;
      } finally {
        completeDisposal([
          () => {
            decoded?.close();
          },
          () => {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
          },
          () => {
            if (abort) pending.delete(abort);
          },
        ]);
      }
    },
    validate: (image: IconImage): void => {
      resolve(image);
    },
    retain: (image: IconImage): void => {
      if (!atlas().reference(resolve(image).handle, 1))
        throw new Error('Image retain failed.');
    },
    release: (image: IconImage): void => {
      if (!atlas().reference(resolve(image).handle, -1))
        throw new Error('Image release failed.');
    },
    nativeOwner: (): number => {
      active();
      return atlas().nativeOwner();
    },
    handle: (image: IconImage): number => resolve(image).handle,
    placement: (image: IconImage) => atlas().info(resolve(image).handle)!,
    fromHandle: (handle: number): IconImage => {
      active();
      const image = handles.get(handle);
      if (!image) throw new RangeError('Invalid image handle.');
      return image;
    },
  };
  return {
    ...catalog,
    attach: (gl: WebGL2RenderingContext, meter: Meter | undefined) => {
      active();
      const context = createContext(gl, meter);
      contexts.add(context);
      return {
        ...catalog,
        bindPage: context.bindPage,
        lose: context.lose,
        dispose: () => {
          if (contexts.delete(context)) context.lose();
        },
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      revision++;
      const aborts = [...pending],
        attached = [...contexts];
      pending.clear();
      contexts.clear();
      for (const record of records.values()) {
        record.removed = true;
        if (record.charged) meter?.imageBytes(-record.bytes, 0);
        record.charged = false;
      }
      records.clear();
      handles.clear();
      ids.clear();
      completeDisposal([
        ...aborts.map((abort) => () => abort.abort()),
        ...attached.map((context) => context.lose),
        () => release(() => owner?.dispose()),
      ]);
    },
  };
};

/** Creates an image registry owned by one rendering context.
 * @param gl Rendering context. @param changed Invalidation callback.
 * @param meter Optional instrumentation. @param core Native heap. @returns Registry and GPU binding. */
export const createIconImages = (
  gl: WebGL2RenderingContext,
  changed: () => void,
  meter: Meter | undefined,
  core: CoordinateCore
) => {
  const catalog = createIconCatalog(changed, meter, core);
  return { ...catalog.attach(gl, meter), dispose: catalog.dispose };
};

/** Internal map-owned image registry. */
export type IconImages = ReturnType<typeof createIconImages>;
