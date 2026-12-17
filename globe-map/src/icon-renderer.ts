// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createProgram } from './renderer';
import type { IconFrame } from './icon-geometry.ts';
import type { createIconGroupOrder } from './icon-group-order.ts';
import type { IconStyle } from './types';
import type { IconImages } from './icon-images';
import type { Meter } from './measurement';
import type { DrawFrame } from './draw-frame.ts';

const vertex = (grouped: boolean) => `#version 300 es
${grouped ? '#define GROUPED' : ''}
precision highp float;
layout(location=0) in vec4 corner;
layout(location=1) in vec4 placement;
layout(location=2) in vec4 overrideColor;
layout(location=3) in vec2 featureFlags;
out vec2 uv;
flat out float sphereTest;
flat out vec4 imagePlacement;
flat out vec4 featureColor;
flat out float opacity;
#ifdef GROUPED
uniform highp sampler2D materials;
uniform int memberCapacity;
uniform int tableColumns;
flat out vec4 memberEffect;
flat out int memberMode;
#endif
void main() {
  const vec2 coords[4]=vec2[4](vec2(0,0),vec2(1,0),vec2(0,1),vec2(1,1));
  uv=coords[gl_VertexID%4];
  sphereTest=featureFlags.x;
  imagePlacement=placement;
  featureColor=overrideColor;
  opacity=featureFlags.y;
#ifdef GROUPED
  int member=(gl_VertexID/4)/memberCapacity;
  ivec2 texel=ivec2(3*(member%tableColumns),member/tableColumns);
  vec4 memberTint=texelFetch(materials,texel,0);
  featureColor=mix(memberTint,overrideColor,greaterThanEqual(overrideColor,vec4(0)));
  memberEffect=texelFetch(materials,texel+ivec2(1,0),0);
  vec2 flags=texelFetch(materials,texel+ivec2(2,0),0).rg;
  memberMode=int(flags.x);
  opacity*=flags.y;
#endif
  gl_Position=corner;
}`;
const fragment = (grouped: boolean) => `#version 300 es
${grouped ? '#define GROUPED' : ''}
precision highp float;
precision highp sampler2D;
in vec2 uv;
flat in float sphereTest;
flat in vec4 imagePlacement;
flat in vec4 featureColor;
flat in float opacity;
uniform sampler2D picture;
#ifdef GROUPED
flat in vec4 memberEffect;
flat in int memberMode;
#else
uniform vec4 tint;
uniform vec4 maskHalo;
uniform vec4 solidColor;
#endif
uniform float layerOpacity;
uniform vec2 texelSize;
uniform vec2 bufferSize;
uniform vec2 tangent;
uniform float altitude;
uniform vec3 sphereCenter;
uniform bool terrainDepth;
uniform float nearPlane;
out vec4 color;
void main() {
  if(!terrainDepth && sphereTest>0.5) {
    // Pitch moves the sphere center away from the optical axis. Use a
    // rationalized root to preserve ground-level precision.
    const float radius=6378137.0;
    vec2 ray=(gl_FragCoord.xy/bufferSize*2.0-1.0)*tangent;
    float a=1.0+dot(ray,ray),b=dot(sphereCenter,vec3(ray,-1.0)),c=altitude*(2.0*radius+altitude);
    float discriminant=b*b-a*c;
    if(b>0.0 && discriminant>=0.0) {
      float nearDepth=c/(b+sqrt(discriminant));
      if(1.0/gl_FragCoord.w>nearDepth+max(0.001,nearDepth*0.000001)) discard;
    }
  }
  vec2 coordinates=(imagePlacement.xy+clamp(uv*imagePlacement.zw,vec2(0.5),imagePlacement.zw-vec2(0.5)))*texelSize;
  vec4 sampleColor=texture(picture,coordinates);
#ifdef GROUPED
  vec4 effective=featureColor;
  vec4 maskHalo=memberMode==1 ? memberEffect : vec4(-1);
  vec4 solidColor=memberMode==2 ? memberEffect : vec4(-1);
#else
  vec4 effective=mix(tint,featureColor,greaterThanEqual(featureColor,vec4(0)));
#endif
  float alpha=effective.a*opacity*layerOpacity;
  if(solidColor.a>=0.0){
    float coverage=solidColor.a*opacity*layerOpacity;
    color=vec4(solidColor.rgb*coverage,coverage);
  }else if(maskHalo.a>=0.0){
    // Atlas texels are premultiplied. Red holds foreground coverage; the
    // rest of the alpha is the antialiased outline, including texture filtering.
    float body=sampleColor.r*effective.a, halo=(sampleColor.a-sampleColor.r)*maskHalo.a;
    color=vec4(effective.rgb*body+maskHalo.rgb*halo,body+halo)*opacity*layerOpacity;
  }else color=sampleColor*vec4(effective.rgb*alpha,alpha);
  // Two float32 relative ULPs tolerate independent corner/depth rounding at
  // contact. This scales with representable depth, not a fixed world height.
  gl_FragDepth=nearPlane*gl_FragCoord.w*(1.0+2.0/8388608.0);
}`;

type Color = IconStyle['color'];
const disabled = [0, 0, 0, -1] as const;
type GroupOrder = ReturnType<ReturnType<typeof createIconGroupOrder>['frame']>;

/** Material and stable-slot geometry for one part of a composite image. */
export interface IconGroupMember {
  /** Identity of the prepared geometry, which may be shared between layers. */
  readonly geometry: object;
  /** Corners and attributes prepared for the current frame. */
  readonly frame: IconFrame;
  /** Fallback color for features without overrides. */
  readonly tint: Color;
  /** Additional opacity of this image. */
  readonly opacity: number;
  /** Foreground/halo interpretation of this member's texture, when enabled. */
  readonly halo: Color | null;
  /** Color for a solid leader segment, when present. */
  readonly solid: Color | null;
}

const createIconPipeline = (
  gl: WebGL2RenderingContext,
  images: IconImages,
  meter: Meter | undefined,
  grouped: boolean
) => {
  const program = createProgram(gl, vertex(grouped), fragment(grouped));
  const vao = gl.createVertexArray(),
    corners = gl.createBuffer(),
    paint = gl.createBuffer(),
    indices = gl.createBuffer();
  const release = () => {
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(corners);
    gl.deleteBuffer(paint);
    gl.deleteBuffer(indices);
    gl.deleteProgram(program);
  };
  if (!vao || !corners || !paint || !indices) {
    release();
    throw new Error('Icon GPU allocation failed.');
  }
  meter?.resource(5);
  const picture = gl.getUniformLocation(program, 'picture'),
    layerOpacity = gl.getUniformLocation(program, 'layerOpacity'),
    texelSize = gl.getUniformLocation(program, 'texelSize'),
    bufferSize = gl.getUniformLocation(program, 'bufferSize'),
    tangent = gl.getUniformLocation(program, 'tangent'),
    altitude = gl.getUniformLocation(program, 'altitude'),
    sphereCenter = gl.getUniformLocation(program, 'sphereCenter'),
    terrainDepth = gl.getUniformLocation(program, 'terrainDepth'),
    nearPlane = gl.getUniformLocation(program, 'nearPlane');
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, paint);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 40, 0);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 16);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 40, 32);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bindVertexArray(null);

  const upload = (
    channel: 'corners' | 'paint' | 'order',
    data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
    stride: number,
    ranges: Uint32Array<ArrayBuffer>,
    rangeCount: number,
    offset: number,
    snapshot: IconFrame | undefined
  ) => {
    if (!snapshot && !rangeCount) return;
    const target =
      channel === 'order' ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    gl.bindBuffer(
      target,
      channel === 'corners' ? corners : channel === 'paint' ? paint : indices
    );
    const write = (firstSlot: number, slots: number) => {
      gl.bufferSubData(
        target,
        (offset + firstSlot) * stride * 4,
        data,
        firstSlot * stride,
        slots * stride
      );
      meter?.upload('partial', slots * stride * 4);
      meter?.iconTransfer(channel, slots * stride * 4);
    };
    if (!snapshot) {
      for (let i = 0; i < rangeCount; ++i)
        write(ranges[i * 2], ranges[i * 2 + 1]);
    } else if (!snapshot.transparentCount) {
      if (grouped) gl.bufferSubData(target, offset * stride * 4, data);
      else gl.bufferData(target, data, gl.DYNAMIC_DRAW);
      meter?.upload('full', data.byteLength);
      meter?.iconTransfer(channel, data.byteLength);
    } else {
      // Reserve stable GPU addresses. A cold or restored buffer needs only
      // drawable data. Native preparation republishes deferred slots on reveal.
      if (!grouped) {
        gl.bufferData(target, data.byteLength, gl.DYNAMIC_DRAW);
        meter?.upload('full', 0);
      }
      if (channel === 'order') {
        if (snapshot.indexCount) write(0, snapshot.indexCount / 6);
        return;
      }
      // Coalesce short gaps as in native dirty_range; this scan happens only
      // when allocating a buffer or catching up on missed preparations.
      let start = -1,
        end = 0;
      for (let slot = 0; slot < snapshot.capacity; ++slot) {
        if (snapshot.paint[slot * 40 + 9] === 0) continue;
        if (start >= 0 && (slot - end) * stride * 4 > 256) {
          write(start, end - start);
          start = -1;
        }
        if (start < 0) start = slot;
        end = slot + 1;
      }
      if (start >= 0) write(start, end - start);
    }
  };
  const attributes = (frame: IconFrame, offset: number, first: boolean) => {
    // A complete replacement of a single geometry can discard its old store.
    // Cover retired slots too, since identical corners may later be reused.
    if (
      !grouped &&
      !first &&
      frame.cornerRangeCount === 1 &&
      frame.cornerRanges[0] === 0 &&
      frame.cornerRanges[1] >= frame.cornerExtent &&
      frame.cornerRanges[1] > frame.capacity / 2
    ) {
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.bufferData(gl.ARRAY_BUFFER, frame.corners.byteLength, gl.DYNAMIC_DRAW);
      meter?.upload('full', 0);
    }
    upload(
      'corners',
      frame.corners,
      16,
      frame.cornerRanges,
      frame.cornerRangeCount,
      offset,
      first ? frame : undefined
    );
    upload(
      'paint',
      frame.paint,
      40,
      frame.paintRanges,
      frame.paintRangeCount,
      offset,
      first ? frame : undefined
    );
  };
  const drawBatches = (
    draw: DrawFrame,
    frame: Pick<IconFrame, 'batches' | 'batchCount'>,
    opacity: number,
    terrain: boolean
  ) => {
    if (terrain) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GEQUAL);
    } else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(picture, 0);
    gl.uniform2f(bufferSize, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform2fv(tangent, draw.values(18, 2));
    gl.uniform1f(altitude, draw.values(23, 1)[0]);
    gl.uniform1i(terrainDepth, terrain ? 1 : 0);
    gl.uniform1f(nearPlane, draw.values(22, 1)[0]);
    gl.uniform3fv(sphereCenter, draw.values(24, 3));
    gl.uniform1f(layerOpacity, opacity);
    for (let i = 0; i < frame.batchCount; i++) {
      const at = i * 3;
      images.bindPage(frame.batches[at], texelSize);
      gl.drawElements(
        gl.TRIANGLES,
        frame.batches[at + 2],
        gl.UNSIGNED_INT,
        frame.batches[at + 1] * 4
      );
      meter?.iconDraw();
    }
    gl.bindVertexArray(null);
  };
  return {
    program,
    vao,
    corners,
    paint,
    indices,
    upload,
    attributes,
    drawBatches,
    dispose: () => {
      release();
      meter?.resource(-5);
    },
  };
};

/** @param gl Shared context. @param images Map-owned decoded images. @param meter Opt-in recorder.
 * @returns Renderer for a single image geometry, including shared layer output. */
export const createIconRenderer = (
  gl: WebGL2RenderingContext,
  images: IconImages,
  meter: Meter | undefined
) => {
  const pipeline = createIconPipeline(gl, images, meter, false);
  const tint = gl.getUniformLocation(pipeline.program, 'tint'),
    maskHalo = gl.getUniformLocation(pipeline.program, 'maskHalo'),
    solidColor = gl.getUniformLocation(pipeline.program, 'solidColor');
  let generation = -1,
    uploaded: IconFrame | undefined;
  return {
    render: (
      draw: DrawFrame,
      frame: IconFrame,
      style: IconStyle,
      opacity: number,
      terrain: boolean,
      halo: Color | null = null,
      solid: Color | null = null,
      hidden: ReadonlySet<number> | undefined = undefined
    ) => {
      gl.bindVertexArray(pipeline.vao);
      if (uploaded !== frame) {
        // A shared output can spend several frames in a composite. Its current
        // dirty ranges describe only the most recent preparation.
        const first =
          generation !== frame.generation ||
          !uploaded ||
          frame.preparation > uploaded.preparation + 1;
        pipeline.attributes(frame, 0, first);
        pipeline.upload(
          'order',
          frame.indices,
          6,
          frame.orderRanges,
          frame.orderRangeCount,
          0,
          first ? frame : undefined
        );
        generation = frame.generation;
        uploaded = frame;
      }
      gl.useProgram(pipeline.program);
      gl.uniform4f(tint, ...style.color);
      gl.uniform4f(maskHalo, ...(halo ?? disabled));
      gl.uniform4f(solidColor, ...(solid ?? disabled));
      if (hidden?.size) {
        // Skip complete quads in the uploaded order without changing a sibling's shared index buffer.
        const ranges: number[] = [];
        for (let i = 0; i < frame.batchCount * 3; i += 3) {
          const end = frame.batches[i + 1] + frame.batches[i + 2];
          let start = frame.batches[i + 1];
          for (let j = start; j < end; j += 6) {
            if (!hidden.has(frame.indices[j] >>> 2)) continue;
            if (j > start) ranges.push(frame.batches[i], start, j - start);
            start = j + 6;
          }
          if (start < end) ranges.push(frame.batches[i], start, end - start);
        }
        pipeline.drawBatches(
          draw,
          { batches: Uint32Array.from(ranges), batchCount: ranges.length / 3 },
          opacity,
          terrain
        );
      } else pipeline.drawBatches(draw, frame, opacity, terrain);
    },
    dispose: pipeline.dispose,
  };
};

/** @param gl Shared context. @param images View atlas. @param meter Opt-in recorder.
 * @param count Fixed number of image/line geometries in the group.
 * @returns A single indexed renderer. Members retain their own material and sparse attribute uploads. */
export const createIconGroupRenderer = (
  gl: WebGL2RenderingContext,
  images: IconImages,
  meter: Meter | undefined,
  count: number
) => {
  // Three RGBA texels per member hold the tint, optional effect color, and mode/opacity.
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const columns = Math.min(count, Math.floor(limit / 3)),
    rows = Math.ceil(count / columns);
  if (rows > limit) throw new RangeError('Too many linked image materials.');
  const table = new Float32Array(12 * columns * rows).fill(NaN);
  const pipeline = createIconPipeline(gl, images, meter, true);
  const texture = gl.createTexture();
  if (!texture) {
    pipeline.dispose();
    throw new Error('Icon material texture allocation failed.');
  }
  const materials = gl.getUniformLocation(pipeline.program, 'materials'),
    tableColumns = gl.getUniformLocation(pipeline.program, 'tableColumns'),
    memberCapacity = gl.getUniformLocation(pipeline.program, 'memberCapacity');
  meter?.resource(1);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, columns * 3, rows);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.activeTexture(gl.TEXTURE0);
  const owners: object[] = [];
  const preparations: number[] = [];
  let capacity = -1,
    revision = -1;
  return {
    render: (
      draw: DrawFrame,
      members: readonly IconGroupMember[],
      order: GroupOrder,
      opacity: number,
      terrain: boolean
    ) => {
      const slots = members[0].frame.capacity;
      const resized = slots !== capacity;
      gl.bindVertexArray(pipeline.vao);
      if (resized) {
        gl.bindBuffer(gl.ARRAY_BUFFER, pipeline.corners);
        gl.bufferData(gl.ARRAY_BUFFER, slots * count * 16 * 4, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, pipeline.paint);
        gl.bufferData(gl.ARRAY_BUFFER, slots * count * 40 * 4, gl.DYNAMIC_DRAW);
        capacity = slots;
      }
      let dirty = false;
      const set = (at: number, value: number) => {
        const f = Math.fround(value);
        if (table[at] !== f) {
          table[at] = f;
          dirty = true;
        }
      };
      members.forEach((member, i) => {
        pipeline.attributes(
          member.frame,
          i * slots,
          resized ||
            owners[i] !== member.geometry ||
            member.frame.preparation > preparations[i] + 1
        );
        owners[i] = member.geometry;
        preparations[i] = member.frame.preparation;
        const effect = member.solid ?? member.halo ?? disabled;
        for (let k = 0; k < 4; ++k) {
          set(i * 12 + k, member.tint[k]);
          set(i * 12 + 4 + k, effect[k]);
        }
        set(i * 12 + 8, member.solid ? 2 : member.halo ? 1 : 0);
        set(i * 12 + 9, member.opacity);
      });
      if (resized || revision !== order.revision) {
        const data = order.indices.subarray(0, order.indexCount);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, pipeline.indices);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        meter?.upload('full', data.byteLength);
        meter?.iconTransfer('order', data.byteLength);
        revision = order.revision;
      }
      gl.useProgram(pipeline.program);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (dirty) {
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          columns * 3,
          rows,
          gl.RGBA,
          gl.FLOAT,
          table
        );
        meter?.upload('texture', table.byteLength);
      }
      gl.uniform1i(materials, 1);
      gl.uniform1i(tableColumns, columns);
      gl.uniform1i(memberCapacity, slots);
      pipeline.drawBatches(draw, order, opacity, terrain);
    },
    dispose: () => {
      gl.deleteTexture(texture);
      meter?.resource(-1);
      pipeline.dispose();
    },
  };
};
