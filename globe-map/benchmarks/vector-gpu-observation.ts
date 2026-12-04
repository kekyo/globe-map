// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Measures the display's shape packets and reference imagery on a dedicated
 * benchmark context. Depth, framebuffer and driver allocations are excluded.
 * @param gl Context owned exclusively by the driver.
 * @returns Logical texture capacity and indexed draw command observations. */
export const observeVectorGpu = (gl: WebGL2RenderingContext) => {
  const entries = new Map<
    WebGLTexture,
    { width: number; height: number; bytes: number }
  >();
  const bindings = new Map<number, WebGLTexture | null>();
  const programs = new Set<WebGLProgram>();
  let programCreations = 0,
    uniformLookups = 0,
    instancedDraws = 0,
    arrayDraws = 0;
  let unit: number = gl.TEXTURE0,
    bytes = 0,
    peakBytes = 0,
    draws = 0,
    drawMs = 0;
  const allocate = (width: number, height: number, size: number) => {
    const texture = bindings.get(unit);
    if (!texture) return;
    bytes += size - (entries.get(texture)?.bytes ?? 0);
    entries.set(texture, { width, height, bytes: size });
    peakBytes = Math.max(peakBytes, bytes);
  };
  const active = gl.activeTexture.bind(gl),
    bind = gl.bindTexture.bind(gl),
    storage = gl.texStorage2D.bind(gl),
    image = gl.texImage2D.bind(gl),
    mipmap = gl.generateMipmap.bind(gl),
    remove = gl.deleteTexture.bind(gl),
    draw = gl.drawElements.bind(gl);
  gl.activeTexture = (next) => {
    active(next);
    unit = next;
  };
  gl.bindTexture = (target, texture) => {
    bind(target, texture);
    if (target === gl.TEXTURE_2D) bindings.set(unit, texture);
  };
  gl.texStorage2D = (target, levels, format, width, height) => {
    storage(target, levels, format, width, height);
    if (target === gl.TEXTURE_2D && format === gl.RGBA32F)
      allocate(width, height, width * height * 16);
  };
  gl.texImage2D = (...args: unknown[]) => {
    Reflect.apply(image, gl, args);
    const bitmap = args[5];
    if (
      args.length === 6 &&
      args[0] === gl.TEXTURE_2D &&
      bitmap instanceof ImageBitmap
    )
      allocate(bitmap.width, bitmap.height, bitmap.width * bitmap.height * 4);
  };
  gl.generateMipmap = (target) => {
    mipmap(target);
    const texture = bindings.get(unit),
      entry = texture && entries.get(texture);
    if (target !== gl.TEXTURE_2D || !entry) return;
    let { width, height } = entry,
      size = width * height * 4;
    while (width > 1 || height > 1) {
      width = Math.max(1, Math.floor(width / 2));
      height = Math.max(1, Math.floor(height / 2));
      size += width * height * 4;
    }
    allocate(entry.width, entry.height, size);
  };
  gl.deleteTexture = (texture) => {
    remove(texture);
    if (texture) {
      bytes -= entries.get(texture)?.bytes ?? 0;
      entries.delete(texture);
    }
  };
  gl.drawElements = (mode, count, type, offset) => {
    const start = performance.now();
    draw(mode, count, type, offset);
    drawMs += performance.now() - start;
    draws++;
  };
  const create = gl.createProgram.bind(gl),
    releaseProgram = gl.deleteProgram.bind(gl),
    location = gl.getUniformLocation.bind(gl);
  gl.createProgram = () => {
    const program = create();
    if (program) {
      programs.add(program);
      programCreations++;
    }
    return program;
  };
  gl.deleteProgram = (program) => {
    if (program) programs.delete(program);
    releaseProgram(program);
  };
  gl.getUniformLocation = (program, name) => {
    uniformLookups++;
    return location(program, name);
  };
  const arrays = gl.drawArrays.bind(gl),
    instances = gl.drawArraysInstanced.bind(gl),
    indexedInstances = gl.drawElementsInstanced.bind(gl);
  gl.drawArrays = (...args) => {
    arrayDraws++;
    arrays(...args);
  };
  gl.drawArraysInstanced = (...args) => {
    instancedDraws++;
    instances(...args);
  };
  gl.drawElementsInstanced = (...args) => {
    instancedDraws++;
    indexedInstances(...args);
  };
  gl.canvas.addEventListener('webglcontextlost', () => {
    entries.clear();
    bindings.clear();
    programs.clear();
    bytes = 0;
    unit = gl.TEXTURE0;
  });
  return () => ({
    bytes,
    peakBytes,
    draws,
    drawMs,
    arrayDraws,
    instancedDraws,
    programs: programs.size,
    programCreations,
    uniformLookups,
  });
};
