// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { Meter } from './measurement.ts';
import type { GlobeQuality } from './types.ts';

interface TextureEntry {
  texture: WebGLTexture | undefined;
  mipmapped: boolean;
  retained: boolean;
  references: number;
}

/** Owns GPU imagery shared by every display of one raster source.
 * @param gl Shared WebGL context. @param meter Optional transfer recorder.
 * @returns A cache that borrows decoded images and never closes them. */
export const createRasterTextures = (
  gl: WebGL2RenderingContext,
  meter: Meter | undefined
) => {
  const images = new Map<number, TextureEntry>();
  const anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
  const maximumAnisotropy = anisotropy
    ? (gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number)
    : 1;
  let disposed = false;
  const active = (): void => {
    if (disposed) throw new Error('Raster textures have been disposed.');
  };
  const evict = (id: number, entry: TextureEntry): void => {
    if (entry.retained || entry.references) return;
    images.delete(id);
    if (entry.texture) gl.deleteTexture(entry.texture);
  };
  return {
    /** Retains one cache resource independently of source visibility.
     * @param id Native image ID in this cache's source.
     * @returns An idempotent release, harmless after explicit cache disposal.
     * @remarks Retaining does not upload or keep a decoded bitmap alive. */
    retain: (id: number): (() => void) => {
      active();
      const previous = images.get(id);
      const entry = previous ?? {
        texture: undefined,
        mipmapped: false,
        retained: false,
        references: 0,
      };
      if (entry.references === Number.MAX_SAFE_INTEGER)
        throw new Error('Raster texture reference capacity exhausted.');
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        if (disposed || images.get(id) !== entry) return;
        --entry.references;
        evict(id, entry);
      };
      if (!previous) images.set(id, entry);
      ++entry.references;
      return release;
    },
    /** Retains the union of images used by all visible displays.
     * @param used Native-selected resource IDs for this frame. */
    prepare: (used: readonly number[]): void => {
      active();
      for (const entry of images.values()) entry.retained = false;
      for (const id of used) {
        const entry = images.get(id);
        if (entry) entry.retained = true;
      }
      for (const [id, entry] of images) evict(id, entry);
    },
    /** Binds one shared image to the requested texture unit, uploading it at most once.
     * @param id Source-local image ID. @param image Bitmap resolver receiving that ID only for a new upload.
     * @param quality Validated filtering settings. @param unit Texture unit, default zero. */
    bind: (
      id: number,
      image: (id: number) => ImageBitmap,
      quality: GlobeQuality,
      unit = 0
    ): void => {
      active();
      gl.activeTexture(gl.TEXTURE0 + unit);
      const previous = images.get(id);
      const entry = previous ?? {
        texture: undefined,
        mipmapped: false,
        retained: true,
        references: 0,
      };
      if (!entry.texture) {
        const bitmap = image(id);
        const texture = gl.createTexture();
        if (!texture) throw new Error('Raster texture allocation failed.');
        try {
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            bitmap
          );
          meter?.upload('texture', bitmap.width * bitmap.height * 4);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          if (!previous) images.set(id, entry);
          entry.texture = texture;
        } catch (error) {
          gl.deleteTexture(texture);
          throw error;
        }
      } else gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      if (quality.textureFiltering === 'trilinear' && !entry.mipmapped) {
        // Ancestor images and duplicate displays share the same mip chain.
        gl.generateMipmap(gl.TEXTURE_2D);
        entry.mipmapped = true;
      }
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        quality.textureFiltering === 'trilinear'
          ? gl.LINEAR_MIPMAP_LINEAR
          : gl.LINEAR
      );
      if (anisotropy)
        gl.texParameterf(
          gl.TEXTURE_2D,
          anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(quality.anisotropy, maximumAnisotropy)
        );
    },
    /** Releases only GPU objects; decoded source images remain reusable. */
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      for (const entry of images.values())
        if (entry.texture) gl.deleteTexture(entry.texture);
      images.clear();
    },
  };
};

/** Source-owned GPU tile cache, borrowed by raster displays. */
export type RasterTextures = ReturnType<typeof createRasterTextures>;
