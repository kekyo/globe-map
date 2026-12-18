// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createLinkedIcons } from './linked-icons.ts';
import { createIconGeometry } from './icon-geometry';
import { createLineLabelDisplay } from './line-label-display.ts';
import type { createLineLabelPaths } from './line-label-path.ts';
import type { IconFrame } from './icon-geometry';
import { createIconRenderer } from './icon-renderer';
import type { createIconAppearance } from './icon-appearance';
import type { CoordinateCore } from './core';
import type { Camera } from './camera';
import type { DrawFrame } from './draw-frame.ts';
import type { IconStyle } from './icon-types.ts';
import type { IconImages } from './icon-images';
import { createIconFeatures } from './icon-features';
import { completeDisposal } from './disposal.ts';
import type { createPointStore } from './points';

interface IconOutput {
  readonly geometry: ReturnType<typeof createIconGeometry>;
  renderer: ReturnType<typeof createIconRenderer> | undefined;
  frame: IconFrame | undefined;
}

/** @param core Shared heap. @param points Borrowed source. @param appearance Layer values.
 * @param gl Map context. @param images Map image references. @param clock Shared scene time.
 * @returns Separate prepare/transfer phases, ensuring later allocations cannot detach borrowed views. */
export const createIconDisplay = (
  core: CoordinateCore,
  points: ReturnType<typeof createPointStore>,
  appearance: ReturnType<typeof createIconAppearance>,
  gl: WebGL2RenderingContext,
  images: IconImages,
  paths: ReturnType<typeof createLineLabelPaths>,
  clock: number
) => {
  const features = createIconFeatures(
    core,
    clock,
    points,
    appearance.nativeOwner(),
    images,
    appearance.state.observer.getSnapshot().style.image
  );
  const linked = createLinkedIcons(core, clock, points, gl, images);
  let geometry: ReturnType<typeof createIconGeometry>;
  try {
    features.rebind();
    geometry = createIconGeometry(
      core,
      points.nativePoints(),
      appearance.nativeOwner(),
      features.nativeOwner()
    );
  } catch (error) {
    features.dispose();
    throw error;
  }
  const owned: IconOutput = { geometry, renderer: undefined, frame: undefined };
  let output = owned;
  let halo: IconStyle['color'] | null = null;
  const lineLabels = createLineLabelDisplay(gl, images, paths, core.meter);
  const release = (): void => {
    const renderer = owned.renderer;
    owned.renderer = undefined;
    owned.frame = undefined;
    output = owned;
    completeDisposal([
      linked.dispose,
      lineLabels.dispose,
      () => renderer?.dispose(),
      geometry.dispose,
      features.release,
    ]);
  };
  return {
    features,
    linked,
    setLineLabels: lineLabels.set,
    labelPlacements: lineLabels.placements,
    symbolFrame: () => {
      if (!output.frame || output.frame.indices.buffer !== core.memory.buffer)
        output.frame = output.geometry.frame();
      return output.frame;
    },
    setMaskHalo: (color: IconStyle['color'] | null) => {
      if (
        color !== null &&
        (!Array.isArray(color) ||
          color.length !== 4 ||
          !color.every((v) => Number.isFinite(v) && v >= 0 && v <= 1))
      )
        throw new RangeError('Invalid icon mask halo color.');
      halo = color ? [color[0], color[1], color[2], color[3]] : null;
    },
    /** Releases geometry/styles before any terminal observer may destroy their shared owners. */
    release,
    reset: (): void => {
      // Never reuse a borrowed native view across preparations or heap growth.
      owned.frame = undefined;
      output = owned;
    },
    /** Borrows the prepared resource bundle for a native-selected sharing follower. */
    preparedOutput: (): IconOutput => output,
    prepare: (
      camera: Camera,
      shared: IconOutput | undefined,
      terrain: boolean
    ): IconOutput => {
      output = shared ?? owned;
      lineLabels.prepare(camera);
      if (!shared) {
        const style = appearance.state.observer.getSnapshot().style;
        geometry.prepare(
          camera,
          style.mode,
          style.sizeUnit,
          style.anchor,
          terrain,
          style.rotationAlignment
        );
      }
      linked.prepare(
        camera,
        appearance.state.observer.getSnapshot().style,
        output.geometry,
        terrain
      );
      return output;
    },
    render: (
      draw: DrawFrame,
      terrain: boolean,
      hidden: ReadonlySet<number> | undefined
    ): void => {
      // All allocating preparations finish before any display borrows its frame.
      // The shared renderer uploads it once, then draws each layer's uniforms.
      const frame = (output.frame ??= output.geometry.frame());
      const state = appearance.state.observer.getSnapshot();
      linked.render(
        draw,
        state.style,
        state.opacity,
        terrain,
        output.geometry,
        frame,
        halo,
        () => {
          if (!frame.indexCount && frame.transparentCount) return;
          const renderer = (output.renderer ??= createIconRenderer(
            gl,
            images,
            core.meter
          ));
          renderer.render(
            draw,
            frame,
            state.style,
            state.opacity,
            terrain,
            halo,
            null,
            hidden
          );
        }
      );
    },
    renderLabels: (
      draw: DrawFrame,
      depthTest: boolean,
      hidden: ReadonlySet<object> | undefined
    ) => {
      const state = appearance.state.observer.getSnapshot();
      lineLabels.render(
        draw,
        state.style.color,
        state.opacity,
        halo,
        depthTest,
        hidden
      );
    },
    lose: (): void => {
      linked.lose();
      lineLabels.lose();
      owned.renderer?.dispose();
      owned.renderer = undefined;
      owned.frame = undefined;
      output = owned;
    },
    dispose: (): void => {
      completeDisposal([release, features.dispose]);
    },
  };
};
