// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { frameRay } from './camera-ray.ts';
import type { Camera } from './camera.ts';
import type { CoordinateCore } from './core.ts';
import type { DrawFrame } from './draw-frame.ts';
import {
  buildExtrusionMesh,
  extrusionLevels,
  globePosition,
  hitExtrusion,
  retainExtrusionMesh,
  type ExtrusionMeshStyle,
} from './extrusion-mesh.ts';
import {
  createExtrusionFeatureIndices,
  createExtrusionFeatureTexture,
} from './extrusion-feature-texture.ts';
import {
  createLightingUniforms,
  shadowSampling,
  surfaceLighting,
} from './lighting-shader.ts';
import { extrusionShadowBounds, type ShadowCaster } from './shadow-map.ts';
import type { RasterPlacement } from './height.ts';
import {
  createSurfaceUniforms,
  type RasterGeometry,
  type RasterGeometrySharing,
} from './raster-geometry.ts';
import { createProgram } from './renderer.ts';
import {
  createLabelOwnerMask,
  type LabelOwnerRect,
} from './label-owner-mask.ts';
import type {
  createSceneTarget,
  SceneTargetScratchLease,
} from './scene-target.ts';
import type { Terrain } from './terrain.ts';
import type { ScreenPoint } from './types.ts';
import type { createVectorCollection } from './vector-collection.ts';
import { createVectorDisplay } from './vector-display.ts';
import type { createVectorStore } from './vector-store.ts';
import type { VectorId, VectorPaint } from './vector-types.ts';

type ExtrusionPass = 'scene' | 'shadow' | 'label-owner';
const vertex = (
  individual: boolean,
  pass: ExtrusionPass,
  buildings: boolean
) => `#version 300 es
${individual ? '#define FEATURE_SCALES' : ''}
${pass === 'shadow' ? '#define SHADOW_PASS' : ''}
${pass === 'label-owner' ? '#define LABEL_OWNER' : ''}
${buildings && pass === 'scene' ? '#define BUILDING_PALETTE' : ''}
precision highp float;
#if defined(LABEL_OWNER) || defined(BUILDING_PALETTE)
layout(location=5) in highp uint ownerIndex;
flat out highp uint footprint;
#endif
#ifdef LABEL_OWNER
uniform highp uint ownerBase;
#endif
#ifdef FEATURE_SCALES
layout(location=4) in highp uint featureIndex;
uniform highp sampler2D scaleTable;
uniform highp int tableWidth;
uniform float layerScale;
#else
uniform float scaleDelta;
#endif
layout(location=0) in vec3 highPosition;
layout(location=1) in vec3 lowPosition;
layout(location=2) in float shade;
layout(location=3) in float relativeHeight;
uniform vec3 eyeHigh,eyeLow;
uniform mat4 shadowMatrix;
uniform mat3 rotation;
uniform vec2 tangent,depth;
flat out float brightness;
out vec3 relativePosition;
void main(){
#ifdef LABEL_OWNER
  footprint=ownerBase+ownerIndex;
#elif defined(BUILDING_PALETTE)
  footprint=ownerIndex;
#endif
#ifdef FEATURE_SCALES
  int slot=int(featureIndex);
  float featureScale=texelFetch(scaleTable,ivec2(slot%tableWidth,slot/tableWidth),0).r;
  float delta=layerScale*featureScale-1.0;
#else
  float delta=scaleDelta;
#endif
  relativePosition=(highPosition-eyeHigh)+(lowPosition-eyeLow)+highPosition*(relativeHeight*delta);
#ifdef SHADOW_PASS
  gl_Position=vec4((shadowMatrix*vec4(relativePosition,1.0)).xyz*2.0-1.0,1.0);
#else
  vec3 eye=rotation*relativePosition;
  gl_Position=vec4(eye.xy/tangent,depth.x*eye.z+depth.y,-eye.z);
  brightness=shade;
#endif
}`;
const shadowFragment = `#version 300 es
precision highp float;
void main(){}`;
const ownerFragment = `#version 300 es
precision highp float;
uniform highp usampler2D labelOwners;
uniform float nearPlane;
flat in highp uint footprint;
out vec4 color;
void main(){
  if(texelFetch(labelOwners,ivec2(gl_FragCoord.xy),0).r==footprint) discard;
  gl_FragDepth=nearPlane*gl_FragCoord.w;
  color=vec4(0.0);
}`;
const fragment = (cartography: boolean) => `#version 300 es
${cartography ? '#define BUILDING_PALETTE' : ''}
precision highp float;
uniform float nearPlane;
uniform vec4 paint;
flat in float brightness;
#ifdef BUILDING_PALETTE
flat in highp uint footprint;
uniform highp int selectedOwner;
uniform vec3 buildingColors[10];
uniform bool roofRim;
uniform float focalPixels;
#endif
in vec3 relativePosition;
uniform bool extrusionShading;
uniform float shadowTexelDiagonal;
uniform bool depthOnly;
uniform vec3 eyeHigh;
out vec4 color;
${surfaceLighting}
${shadowSampling}
void main(){
  gl_FragDepth=nearPlane*gl_FragCoord.w;
  if(depthOnly){color=vec4(0.0);return;}
  #ifdef BUILDING_PALETTE
  // Lines and triangles can round a shared roof's interpolated depth differently.
  if(roofRim) gl_FragDepth=min(1.0,gl_FragDepth*1.000002);
  int slot=int(brightness*0.5);
  vec3 material=int(footprint)==selectedOwner ? paint.rgb : buildingColors[slot];
  if(roofRim){
    float pixelsPerMeter=focalPixels*gl_FragCoord.w;
    material=mix(material,buildingColors[9],mix(0.25,1.0,smoothstep(0.15,0.8,pixelsPerMeter)));
  }
  float shade=roofRim ? 1.0 : brightness-2.0*float(slot);
  #else
  vec3 material=paint.rgb;
  float shade=brightness;
  #endif
  vec3 up=eyeHigh+relativePosition;
  vec3 normal=vec3(0.0);
  float mu=0.0;
  if(lightEnabled && (extrusionShading || shadowStrength>0.0)){
    // Differentiate camera-relative world positions to retain precision at street level.
    normal=normalize(cross(dFdx(relativePosition),dFdy(relativePosition)));
    #ifdef BUILDING_PALETTE
    if(roofRim) normal=normalize(up);
    #endif
    mu=clamp(dot(normal,lightDirection),-1.0,1.0);
  }
  // At grazing incidence the filtered lookup can cross the receiving wall
  // into its own solid. Move the lookup outward by its light-space footprint.
  float offset=shadowTexelDiagonal*(1.0-abs(mu));
  float visibility=shadowVisibility(relativePosition+normal*offset,up);
  vec3 rgb;
  if(lightEnabled && extrusionShading){
    float diffuse=diffuseLight(mu);
    // Wrap a fraction of the light around walls so two backlit facades still
    // describe their orientations. Roofs use the same diffuse model as the ground.
    if(shade<1.0) diffuse=mix(diffuse,0.5+0.5*mu,lightAmbient);
    rgb=attenuate(material,dot(up,lightDirection)>0.0 ? diffuse*visibility : 0.0);
  } else rgb=attenuate(material*shade,visibility);
  color=vec4(rgb,paint.a);
}`;

const uploadMesh = (
  gl: WebGL2RenderingContext,
  lease: ReturnType<typeof retainExtrusionMesh>,
  levels: ReturnType<typeof extrusionLevels>['levels'],
  meter: CoordinateCore['meter']
) => {
  const { mesh } = lease;
  const buffer = gl.createBuffer(),
    vao = gl.createVertexArray();
  let individual: ReturnType<typeof createExtrusionFeatureTexture> | undefined;
  let slots: Map<VectorId, number> | undefined;
  const featureSlots = () => {
    if (!slots) {
      slots = new Map();
      for (const level of levels) if (level) slots.set(level.id, slots.size);
    }
    return slots;
  };
  let ownerBuffer: WebGLBuffer | null = null;
  let ownerType: GLenum = gl.UNSIGNED_INT;
  let edgeBuffer: WebGLBuffer | null = null;
  let bounds: ReturnType<typeof extrusionShadowBounds> | undefined;
  const dispose = () => {
    individual?.dispose();
    gl.deleteBuffer(ownerBuffer);
    gl.deleteBuffer(edgeBuffer);
    gl.deleteBuffer(buffer);
    gl.deleteVertexArray(vao);
    lease.dispose();
  };
  try {
    if (!buffer || !vao) throw new Error('Extrusion buffer allocation failed.');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
    const edges = mesh.roofEdges;
    const edgeCount = edges.length;
    if (edgeCount) {
      edgeBuffer = gl.createBuffer();
      if (!edgeBuffer) throw new Error('Roof edge buffer allocation failed.');
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, edgeBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
    }
    const bindPositions = () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (edgeBuffer) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, edgeBuffer);
      for (const [location, size, offset] of [
        [0, 3, 0],
        [1, 3, 12],
        [2, 1, 24],
        [3, 1, 28],
      ]) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, 32, offset);
      }
    };
    bindPositions();
    const replace = (vertex: number, replacement: typeof mesh) => {
      const offset = vertex * 8;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        offset * Float32Array.BYTES_PER_ELEMENT,
        replacement.data
      );
      mesh.data.set(replacement.data, offset);
      bounds = undefined;
    };
    return {
      mesh,
      makeEditable: lease.makeEditable,
      vao,
      dispose,
      replace,
      edgeCount,
      shadowBounds: () => (bounds ??= extrusionShadowBounds(mesh.data)),
      featureTable: () => individual,
      featureSlots,
      bindOwnerIndices: () => {
        if (!ownerBuffer) {
          const faces = mesh.faceIndices,
            slots = featureSlots();
          const { indices, type } = createExtrusionFeatureIndices(
            gl,
            faces,
            mesh.featureId,
            slots
          );
          ownerType = type;
          ownerBuffer = gl.createBuffer();
          if (!ownerBuffer)
            throw new Error('Building label index allocation failed.');
          gl.bindBuffer(gl.ARRAY_BUFFER, ownerBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, indices, gl.STATIC_DRAW);
          meter?.upload('full', indices.byteLength);
        } else gl.bindBuffer(gl.ARRAY_BUFFER, ownerBuffer);
        gl.enableVertexAttribArray(5);
        gl.vertexAttribIPointer(5, 1, ownerType, 0, 0);
      },
      setFeatureScale: (id: VectorId, value: number | undefined) => {
        if (!individual && value !== undefined && value !== 1) {
          const slots = featureSlots();
          if (slots.has(id))
            individual = createExtrusionFeatureTexture(
              gl,
              mesh.faceIndices,
              mesh.featureId,
              slots,
              bindPositions,
              meter
            );
        }
        individual?.set(id, value);
      },
      flushScales: () => {
        if (individual && !individual.active()) {
          individual.dispose();
          individual = undefined;
        } else individual?.flush();
      },
    };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    gl.bindVertexArray(null);
  }
};

/** Owns per-part meshes and an isolated depth pass for a fill layer.
 * @param core Geometry heap. @param gl Map context. @param collection Source parts.
 * @param extrusion Feature attributes defining height. @param heightScale Evaluated layer multiplier. @param paint Group paint lookup.
 * @param placement Reference surface. @param terrain Current terrain. @param sharing Shell cache for draped fills.
 * @param featureScales Immutable per-feature multipliers evaluated on the map clock.
 * @param buildings Cartographic palette and view-local selection for automatic building layers.
 * @returns Draw, pick and lifecycle operations. */
export const createExtrusionDisplay = (
  core: CoordinateCore,
  gl: WebGL2RenderingContext,
  collection: ReturnType<typeof createVectorCollection>,
  extrusion: ExtrusionMeshStyle,
  heightScale: () => number,
  paint: (group: string) => VectorPaint,
  placement: () => RasterPlacement,
  terrain: Terrain,
  sharing: RasterGeometrySharing,
  featureScales: () => ReadonlyMap<VectorId, number>,
  buildings:
    | {
        readonly palette: (group: string) => Float32Array;
        readonly highlight: () =>
          { footprintId: string; color: string } | undefined;
      }
    | undefined = undefined
) => {
  if (
    typeof extrusion.heightProperty !== 'string' ||
    !extrusion.heightProperty ||
    (extrusion.baseProperty !== undefined &&
      (typeof extrusion.baseProperty !== 'string' || !extrusion.baseProperty))
  )
    throw new TypeError('Expected extrusion height attribute names.');
  const style = { ...extrusion };
  type Store = ReturnType<typeof createVectorStore>;
  const levels = new WeakMap<Store, ReturnType<typeof extrusionLevels>>();
  const classify = (store: Store) => {
    let result = levels.get(store);
    if (!result) {
      result = extrusionLevels(store, style);
      levels.set(store, result);
    }
    return result;
  };
  const flat = createVectorDisplay(
    core,
    gl,
    collection,
    'fill',
    paint,
    placement,
    terrain,
    sharing,
    (store) => classify(store).flat
  );
  const meshes = new Map<Store, ReturnType<typeof uploadMesh>>();
  let drawnScale = 1;
  let drawnFeatures: ReadonlyMap<VectorId, number> = new Map();
  let preparedFeatures = drawnFeatures;
  let minFeatureScale = 1,
    maxFeatureScale = 1;
  let meshChanged = false;
  let journal: ReturnType<Terrain['geometryJournal']> | undefined;
  let constantHeight: number | undefined;
  let boundsPointer = 0;
  let lastFrame: Float32Array | undefined, camera: Camera | undefined;
  let parts: ReturnType<typeof collection.entries> | undefined;
  const createShader = (individual: boolean, pass: ExtrusionPass) => {
    const program = createProgram(
      gl,
      vertex(individual, pass, !!buildings),
      pass === 'shadow'
        ? shadowFragment
        : pass === 'label-owner'
          ? ownerFragment
          : fragment(!!buildings)
    );
    return {
      program,
      ownerBase: gl.getUniformLocation(program, 'ownerBase'),
      selectedOwner: gl.getUniformLocation(program, 'selectedOwner'),
      labelOwners: gl.getUniformLocation(program, 'labelOwners'),
      uniforms: createSurfaceUniforms(gl, program),
      lighting: createLightingUniforms(gl, program),
      shading: gl.getUniformLocation(program, 'extrusionShading'),
      shadowTexelDiagonal: gl.getUniformLocation(
        program,
        'shadowTexelDiagonal'
      ),
      shadowMatrix: gl.getUniformLocation(program, 'shadowMatrix'),
      depthOnly: gl.getUniformLocation(program, 'depthOnly'),
      color: gl.getUniformLocation(program, 'paint'),
      palette: gl.getUniformLocation(program, 'buildingColors[0]'),
      rim: gl.getUniformLocation(program, 'roofRim'),
      focal: gl.getUniformLocation(program, 'focalPixels'),
      scale: gl.getUniformLocation(
        program,
        individual ? 'layerScale' : 'scaleDelta'
      ),
      tableWidth: individual
        ? gl.getUniformLocation(program, 'tableWidth')
        : null,
    };
  };
  const shaders = new Map<boolean, ReturnType<typeof createShader>>();
  const casterShaders = new Map<boolean, ReturnType<typeof createShader>>();
  const ownerShaders = new Map<boolean, ReturnType<typeof createShader>>();
  let ownerMask: ReturnType<typeof createLabelOwnerMask> | undefined;
  let scratch: SceneTargetScratchLease | undefined;
  const releaseDraw = () => {
    scratch?.release();
    scratch = undefined;
    for (const shader of shaders.values()) gl.deleteProgram(shader.program);
    shaders.clear();
    for (const shader of casterShaders.values())
      gl.deleteProgram(shader.program);
    casterShaders.clear();
    for (const shader of ownerShaders.values())
      gl.deleteProgram(shader.program);
    ownerShaders.clear();
    ownerMask?.dispose();
    ownerMask = undefined;
    lastFrame = undefined;
  };
  const reset = () => {
    for (const item of meshes.values()) item.dispose();
    meshes.clear();
    lastFrame = undefined;
    parts = undefined;
  };
  const build = (
    store: Store,
    reference: RasterPlacement,
    range: { first: number; end: number } | undefined
  ) => {
    const read = () =>
      buildExtrusionMesh(
        core,
        store,
        classify(store).levels,
        terrain,
        reference,
        range,
        !!buildings
      );
    return core.meter ? core.meter.stage('extrusion.build', read) : read();
  };
  const transfer = <T>(
    kind: 'full' | 'partial',
    bytes: number,
    send: () => T
  ): T => {
    const result = core.meter
      ? core.meter.stage('extrusion.upload', send)
      : send();
    core.meter?.work('extrusion.uploadBytes', bytes);
    core.meter?.upload(kind, bytes);
    return result;
  };
  const updateTerrain = (
    store: Store,
    item: ReturnType<typeof uploadMesh>,
    reference: RasterPlacement,
    changed: (bounds: number[]) => boolean
  ) => {
    const { mesh } = item;
    if (!changed(mesh.bounds)) return;
    const affected = new Set<number>();
    for (const [id, bounds] of mesh.regions)
      if (mesh.regions.size === 1 || changed(bounds)) affected.add(id);
    if (!affected.size) return;
    lastFrame = undefined;
    if (affected.size === mesh.regions.size || !item.makeEditable()) {
      item.dispose();
      meshes.delete(store);
      parts = undefined;
      return;
    }
    // Native primitives are spatially ordered. Coalesce adjacent affected runs
    // and preserve the exact triangle order used by depth tests and picking.
    for (let i = 0; i < mesh.runs.length; i++) {
      const first = mesh.runs[i];
      if (!affected.has(first.feature)) continue;
      let end = first.end;
      while (i + 1 < mesh.runs.length && affected.has(mesh.runs[i + 1].feature))
        end = mesh.runs[++i].end;
      const replacement = build(store, reference, { first: first.first, end });
      try {
        transfer('partial', replacement.data.byteLength, () =>
          item.replace(first.vertex, replacement)
        );
      } finally {
        replacement.dispose();
      }
    }
  };
  const drawMeshes = (
    frame: DrawFrame,
    matrix: Float32Array<ArrayBuffer> | undefined,
    depthOnly: boolean,
    opacity: number,
    owners:
      { bases: ReadonlyMap<Store, number>; texture: WebGLTexture } | undefined
  ) => {
    const scale = heightScale();
    const highlight = !depthOnly ? buildings?.highlight() : undefined;
    const owner = highlight && collection.owner(highlight.footprintId);
    // A mesh without a label or selection has no owner buffer. WebGL still
    // requires a matching unsigned integer for the disabled vertex attribute.
    if (buildings && !matrix) gl.vertexAttribI4ui(5, 0, 0, 0, 0);
    let bound: ReturnType<typeof createShader> | undefined;
    let boundPalette: Float32Array | undefined;
    for (const [store, group] of collection.entries()) {
      const item = meshes.get(store);
      if (!item) continue;
      const table = item.featureTable();
      const individual = !!table;
      const base = owners?.bases.get(store);
      const programs =
        base !== undefined ? ownerShaders : matrix ? casterShaders : shaders;
      let active = programs.get(individual);
      if (!active) {
        active = createShader(
          individual,
          base !== undefined ? 'label-owner' : matrix ? 'shadow' : 'scene'
        );
        programs.set(individual, active);
      }
      if (active !== bound) {
        gl.useProgram(active.program);
        active.uniforms.frame(frame);
        gl.uniform1f(active.scale, individual ? scale : scale - 1);
        if (matrix) gl.uniformMatrix4fv(active.shadowMatrix, false, matrix);
        else if (base !== undefined) {
          gl.uniform1i(active.labelOwners, 3);
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, owners!.texture);
          gl.activeTexture(gl.TEXTURE0);
        } else {
          gl.uniform1i(active.depthOnly, Number(depthOnly));
          if (buildings && !depthOnly) {
            const rgb = highlight
              ? Number.parseInt(highlight.color.slice(1), 16)
              : 0;
            gl.uniform1i(active.selectedOwner, -1);
            gl.uniform4f(
              active.color,
              (rgb >> 16) / 255,
              ((rgb >> 8) & 255) / 255,
              (rgb & 255) / 255,
              opacity
            );
            gl.uniform1f(
              active.focal,
              frame.values(28, 1)[0] / (2 * frame.values(19, 1)[0])
            );
          }
          gl.uniform1f(
            active.shadowTexelDiagonal,
            frame.shadows?.texelDiagonal ?? 0
          );
          active.lighting(frame);
          gl.uniform1i(
            active.shading,
            Number(frame.extrusionShading !== false)
          );
        }
        bound = active;
        boundPalette = undefined;
      }
      if (table) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, table.texture);
        gl.uniform1i(active.tableWidth, table.width);
      }
      if (!depthOnly) {
        if (buildings && active.palette) {
          const palette = buildings.palette(group);
          if (boundPalette !== palette) gl.uniform3fv(active.palette, palette);
          boundPalette = palette;
        } else {
          const rgb = Number.parseInt(paint(group).color.slice(1), 16);
          gl.uniform4f(
            active.color,
            (rgb >> 16) / 255,
            ((rgb >> 8) & 255) / 255,
            (rgb & 255) / 255,
            opacity
          );
        }
      }
      gl.bindVertexArray(table?.vao ?? item.vao);
      const selected =
        owner === store && highlight
          ? item.featureSlots().get(highlight.footprintId)
          : undefined;
      if (selected !== undefined) {
        gl.uniform1i(active.selectedOwner, selected);
        item.bindOwnerIndices();
      } else if (base !== undefined) {
        gl.uniform1ui(active.ownerBase, base);
        item.bindOwnerIndices();
      }
      gl.drawArrays(gl.TRIANGLES, 0, item.mesh.faceCount * 3);
      if (!depthOnly && item.edgeCount) {
        gl.uniform1i(active.rim, 1);
        gl.drawElements(gl.LINES, item.edgeCount, gl.UNSIGNED_INT, 0);
        gl.uniform1i(active.rim, 0);
      }
      if (selected !== undefined) gl.uniform1i(active.selectedOwner, -1);
    }
  };
  const visitShadowBounds: ShadowCaster['visitShadowBounds'] = (visit) => {
    const scale = heightScale();
    const delta = Math.max(
      Math.abs(minFeatureScale * scale - 1),
      Math.abs(maxFeatureScale * scale - 1)
    );
    for (const item of meshes.values()) visit(item.shadowBounds(), delta);
  };
  return {
    select: flat.select,
    visitShadowBounds,
    renderShadow: (frame: DrawFrame, matrix: Float32Array<ArrayBuffer>) =>
      drawMeshes(frame, matrix, true, 1, undefined),
    prepare: (view: Camera, ground: RasterGeometry) => {
      flat.prepare(view, ground);
      camera = view;
      const reference = placement();
      const current =
        reference.mode === 'terrain' ? terrain.geometryJournal() : undefined;
      const height =
        reference.mode === 'constant' ? reference.heightMeters : undefined;
      if (
        constantHeight !== height ||
        current?.generation !== journal?.generation
      ) {
        reset();
      } else if (current && journal && current !== journal) {
        const since = journal.revision;
        if (meshes.size) boundsPointer ||= core.allocate(32);
        const changed = (bounds: number[]) => {
          core.doubles(boundsPointer, 4).set(bounds);
          return !!core.api.gm_terrain_region_changed(
            current.pointer,
            since,
            boundsPointer
          );
        };
        for (const [store, item] of meshes)
          if (collection.entries().has(store))
            updateTerrain(store, item, reference, changed);
      }
      journal = current;
      constantHeight = height;
      const next = collection.entries();
      if (parts !== next) {
        for (const [store, item] of meshes)
          if (!next.has(store)) {
            item.dispose();
            meshes.delete(store);
          }
        for (const store of next.keys()) {
          if (meshes.has(store)) continue;
          if (classify(store).flat !== true) {
            const lease = retainExtrusionMesh(
              store,
              style,
              terrain,
              reference,
              () => build(store, reference, undefined)
            );
            try {
              if (lease.mesh.faceCount)
                meshes.set(
                  store,
                  transfer(
                    'full',
                    lease.mesh.data.byteLength +
                      lease.mesh.roofEdges.byteLength,
                    () =>
                      uploadMesh(gl, lease, classify(store).levels, core.meter)
                  )
                );
              else lease.dispose();
            } catch (error) {
              lease.dispose();
              throw error;
            }
          }
        }
        parts = next;
        meshChanged = true;
        if (!meshes.size) releaseDraw();
      }
      const features = featureScales();
      if (preparedFeatures !== features || meshChanged) {
        const set = (id: VectorId, value: number | undefined) => {
          const store = collection.owner(id);
          if (store) meshes.get(store)?.setFeatureScale(id, value);
        };
        for (const id of preparedFeatures.keys())
          if (!features.has(id)) set(id, undefined);
        minFeatureScale = maxFeatureScale = 1;
        for (const [id, value] of features) {
          minFeatureScale = Math.min(minFeatureScale, value);
          maxFeatureScale = Math.max(maxFeatureScale, value);
          if (meshChanged || preparedFeatures.get(id) !== value) set(id, value);
        }
        for (const item of meshes.values()) item.flushScales();
        preparedFeatures = features;
        meshChanged = false;
      }
    },
    render: (
      frame: DrawFrame,
      opacity: number,
      ground: RasterGeometry,
      scene: ReturnType<typeof createSceneTarget>
    ) => {
      flat.render(frame, opacity, ground, scene);
      if (!meshes.size) return;
      scratch ??= scene.retainScratch();
      scratch.render((copied) => {
        if (!copied) ground.renderDepth(frame);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.GEQUAL);
        gl.disable(gl.CULL_FACE);
        // Establish the nearest roof/wall before blending translucent parts.
        // Opaque faces replace the previous color and can write depth in the same pass.
        if (opacity < 1) {
          gl.colorMask(false, false, false, false);
          gl.depthMask(true);
          drawMeshes(frame, undefined, true, opacity, undefined);
        }
        gl.colorMask(true, true, true, true);
        gl.depthMask(opacity === 1);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(
          gl.SRC_ALPHA,
          gl.ONE_MINUS_SRC_ALPHA,
          gl.ONE,
          gl.ONE_MINUS_SRC_ALPHA
        );
        drawMeshes(frame, undefined, false, opacity, undefined);
        gl.bindVertexArray(null);
        return true;
      });
      drawnScale = heightScale();
      drawnFeatures = preparedFeatures;
      lastFrame = frame.values(0, 41).slice();
    },
    hasOccluders: () => meshes.size > 0 && heightScale() > 0,
    renderLabelDepth: (frame: DrawFrame) => {
      drawMeshes(frame, undefined, true, 1, undefined);
      gl.bindVertexArray(null);
    },
    // Only meshes hosting visible labels need an index buffer or a masked pass.
    // Codes are local to this pass and this display, including overzoomed parts.
    prepareOwnedLabelDepth: (
      frame: DrawFrame,
      boxes: readonly LabelOwnerRect[],
      bindScene: () => void
    ) => {
      const bases = new Map<Store, number>();
      const rects = [];
      let next = 1;
      for (const box of boxes) {
        const id = box.footprintId;
        if (id === undefined) continue;
        const store = collection.owner(id);
        const item = store && meshes.get(store);
        if (!store || !item) continue;
        const slots = item.featureSlots(),
          index = slots.get(id);
        if (index === undefined) continue;
        let base = bases.get(store);
        if (base === undefined) {
          base = next;
          next += slots.size;
          bases.set(store, base);
        }
        rects.push({ ...box, code: base + index });
      }
      if (!rects.length) return;
      const texture = (ownerMask ??= createLabelOwnerMask(gl)).write(
        rects,
        bindScene
      );
      return () => {
        drawMeshes(frame, undefined, true, 1, { bases, texture });
        gl.bindVertexArray(null);
      };
    },
    pickExtrusion: (point: ScreenPoint): VectorId | undefined => {
      const f = lastFrame;
      if (!f || !camera || parts !== collection.entries()) return;
      const sight = frameRay(f, point);
      if (!sight) return;
      const { eye, ray } = sight;
      const ground = camera.pickSurface(point);
      const target = ground && globePosition(ground.lng, ground.lat, ground.z);
      let distance = target
        ? Math.hypot(...target.map((v, i) => v - eye[i])) + 0.001
        : Infinity;
      let id: VectorId | undefined;
      for (const { mesh } of meshes.values()) {
        const hit = hitExtrusion(
          mesh,
          eye,
          ray,
          distance,
          drawnScale,
          drawnFeatures
        );
        if (hit) {
          id = hit.id;
          distance = hit.distance;
        }
      }
      return id;
    },
    dispose: () => {
      flat.dispose();
      if (boundsPointer) core.api.free(boundsPointer);
      boundsPointer = 0;
      reset();
      releaseDraw();
    },
  };
};
