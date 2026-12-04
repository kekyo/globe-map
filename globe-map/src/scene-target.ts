// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createProgram } from './renderer.ts';

/** One display's reference to its main target's private, sequential scratch. */
export interface SceneTargetScratchLease {
  /** Performs one synchronous cleared pass and composites only a complete result.
   * @param draw Receives whether this frame's main ground depth was copied.
   * Draws shell depth and imagery, plus ground when false. Returning false discards the pass.
   * @throws Error for a released lease, disposed parent, concurrent borrow or stale main size.
   * @remarks No scratch content or asynchronous work may outlive this call. */
  readonly render: (draw: (depthCopied: boolean) => boolean) => void;
  /** Releases this display once; final release during a borrow waits for unwind. */
  readonly release: () => void;
}

const vertex = `#version 300 es
precision highp float;
out vec2 uv;
void main() {
  uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
uniform sampler2D scene;
in vec2 uv;
out vec4 color;
void main() { color = texture(scene, uv); }
`;

/** Selects the existing shared RGBA8/DEPTH_COMPONENT32F sample count without GL allocation.
 * @param gl This map's valid WebGL2 context in its current generation.
 * @returns The greatest common count at most four when context antialias is enabled, or zero.
 * @remarks Used before initial acquisition and restoration, and by the actual target.
 * Context antialias alone does not establish that these attachments support MSAA. */
export const getSceneSampleCount = (gl: WebGL2RenderingContext): number => {
  const colorSamples = Array.from(
    gl.getInternalformatParameter(
      gl.RENDERBUFFER,
      gl.RGBA8,
      gl.SAMPLES
    ) as Int32Array
  );
  const depthSamples = Array.from(
    gl.getInternalformatParameter(
      gl.RENDERBUFFER,
      gl.DEPTH_COMPONENT32F,
      gl.SAMPLES
    ) as Int32Array
  );
  return gl.getContextAttributes()?.antialias
    ? Math.max(
        0,
        ...colorSamples.filter(
          (value) => value <= 4 && depthSamples.includes(value)
        )
      )
    : 0;
};

/** Owns a floating-point depth attachment and resolves scene color to the canvas.
 * @param gl WebGL2 context owned by the globe.
 * @returns Frame operations and idempotent disposal; recreate after context loss.
 * @remarks Scene fragments write near / eyeDistance directly to gl_FragDepth.
 * Clear depth is zero and larger values are nearer. Computing this after clipping
 * avoids the precision loss of reversing a conventional NDC depth value. */
export const createSceneTarget = (gl: WebGL2RenderingContext) => {
  const program = createProgram(gl, vertex, fragment);
  const image = gl.getUniformLocation(program, 'scene');
  const samples = getSceneSampleCount(gl);
  let width = 0,
    height = 0,
    disposed = false;
  let scratch:
    | {
        readonly begin: () => void;
        readonly bind: () => void;
        readonly composite: (destination: () => void) => void;
        readonly dispose: () => void;
      }
    | undefined;
  let scratchUsers = 0,
    scratchBorrowed = false;
  const releaseScratch = (): void => {
    const previous = scratch;
    scratch = undefined;
    previous?.dispose();
  };
  let framebuffer: WebGLFramebuffer | null = null;
  let resolved: WebGLFramebuffer | null = null;
  let color: WebGLRenderbuffer | null = null;
  let depth: WebGLRenderbuffer | null = null;
  let texture: WebGLTexture | null = null;
  const release = (): void => {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteFramebuffer(resolved);
    gl.deleteRenderbuffer(color);
    gl.deleteRenderbuffer(depth);
    gl.deleteTexture(texture);
    framebuffer = resolved = color = depth = texture = null;
    width = height = 0;
  };
  const complete = (): void => {
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error('The floating-point scene framebuffer is incomplete.');
  };
  const active = (): void => {
    if (disposed) throw new Error('Scene target has been disposed.');
  };
  const bind = (): void => {
    active();
    if (!framebuffer) throw new Error('Begin a scene frame before binding it.');
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
  };
  const copy = (destination: (() => void) | undefined): void => {
    active();
    if (!framebuffer)
      throw new Error('Begin a scene frame before presenting it.');
    // Resolve to a single-sample attachment. A blit into a multisampled target
    // would be invalid, so color composition uses an ordinary fullscreen draw.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved);
    gl.blitFramebuffer(
      0,
      0,
      width,
      height,
      0,
      0,
      width,
      height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST
    );
    if (destination) destination();
    else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    if (destination) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA
      );
    } else gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.useProgram(program);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(image, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  return {
    begin: (): void => {
      active();
      if (scratchBorrowed)
        throw new Error('Scene scratch is already borrowed.');
      if (
        width !== gl.drawingBufferWidth ||
        height !== gl.drawingBufferHeight
      ) {
        release();
        width = gl.drawingBufferWidth;
        height = gl.drawingBufferHeight;
        try {
          framebuffer = gl.createFramebuffer();
          resolved = gl.createFramebuffer();
          color = gl.createRenderbuffer();
          depth = gl.createRenderbuffer();
          texture = gl.createTexture();
          if (!framebuffer || !resolved || !color || !depth || !texture)
            throw new Error('Scene framebuffer allocation failed.');
          gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
          gl.bindRenderbuffer(gl.RENDERBUFFER, color);
          gl.renderbufferStorageMultisample(
            gl.RENDERBUFFER,
            samples,
            gl.RGBA8,
            width,
            height
          );
          gl.framebufferRenderbuffer(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.RENDERBUFFER,
            color
          );
          gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
          gl.renderbufferStorageMultisample(
            gl.RENDERBUFFER,
            samples,
            gl.DEPTH_COMPONENT32F,
            width,
            height
          );
          gl.framebufferRenderbuffer(
            gl.FRAMEBUFFER,
            gl.DEPTH_ATTACHMENT,
            gl.RENDERBUFFER,
            depth
          );
          complete();
          gl.bindFramebuffer(gl.FRAMEBUFFER, resolved);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D,
            texture,
            0
          );
          complete();
        } catch (error) {
          release();
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          throw error;
        }
      }
      bind();
      // Scene passes own the full frame; both clears and blits obey scissor.
      gl.disable(gl.SCISSOR_TEST);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.clearDepth(0);
    },
    bind,
    present: (): void => copy(undefined),
    /** Composites premultiplied scene color while preserving the destination depth. */
    composite: (destination: () => void): void => copy(destination),
    /** Retains one display reference to scratch belonging only to this main target.
     * @returns A synchronous pass operation and idempotent display release.
     * @throws Error unless this main target has completed begin and is still active.
     * @remarks Main and scratch have separate attachments. The same context fixes
     * formats and sample selection. The caller must begin the current main frame
     * and render its ground depth before borrowing. Single-sample copies reject
     * stale main dimensions; multisampled targets retain ground redraw.
     * Zero active borrowers retains storage between frames. Zero display references
     * releases it, while parent disposal also invalidates every outstanding lease. */
    retainScratch: (): SceneTargetScratchLease => {
      active();
      if (!framebuffer)
        throw new Error('Begin a scene frame before retaining scratch.');
      ++scratchUsers;
      let released = false;
      return {
        render: (draw: (depthCopied: boolean) => boolean): void => {
          active();
          if (released)
            throw new Error('Scene scratch lease has been released.');
          if (scratchBorrowed)
            throw new Error('Scene scratch is already borrowed.');
          if (
            samples === 0 &&
            (width !== gl.drawingBufferWidth ||
              height !== gl.drawingBufferHeight)
          )
            throw new Error(
              'Begin the current scene frame before copying depth.'
            );
          scratchBorrowed = true;
          let composed = false;
          try {
            const current = (scratch ??= createSceneTarget(gl));
            current.begin();
            if (disposed || released) return;
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            if (disposed || released) return;
            let depthCopied = false;
            if (samples === 0) {
              // Main depth remains ground-only; scratch shell writes must never
              // modify it. Multisampled draw framebuffers cannot accept this blit.
              gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
              if (disposed || released) return;
              gl.blitFramebuffer(
                0,
                0,
                width,
                height,
                0,
                0,
                width,
                height,
                gl.DEPTH_BUFFER_BIT,
                gl.NEAREST
              );
              if (disposed || released) return;
              current.bind();
              depthCopied = true;
            }
            if (disposed || released) return;
            const complete = draw(depthCopied);
            if (complete && !disposed && !released) {
              current.composite(bind);
              composed = true;
            }
          } finally {
            scratchBorrowed = false;
            if (disposed || scratchUsers === 0) releaseScratch();
            // Disposal during a failed draw must not replace its original error
            // with an attempt to bind the disposed main framebuffer.
            if (!disposed && !composed) bind();
          }
        },
        release: (): void => {
          if (released) return;
          released = true;
          --scratchUsers;
          if (!scratchBorrowed && (disposed || scratchUsers === 0))
            releaseScratch();
        },
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      release();
      if (!scratchBorrowed) releaseScratch();
      gl.deleteProgram(program);
    },
  };
};
