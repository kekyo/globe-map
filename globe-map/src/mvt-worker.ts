// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  indexMvtTile,
  decodeMvtLayer,
  type MvtTileData,
} from './mvt-decoding.ts';
import type { MvtRequest, MvtResult } from './mvt-pool.ts';
import { drawMvtTile } from './mvt-cartography.ts';
import { isMvtBuilding } from './mvt-buildings.ts';
import { mvtTheme } from './mvt-theme.ts';

type Command =
  ({ id: number; preferReadback: boolean } & MvtRequest) | { cancel: number };
const host = globalThis as unknown as {
  onmessage: (event: MessageEvent<Command>) => void;
  postMessage: (
    response: { id: number; result?: MvtResult },
    transfer: Transferable[]
  ) => void;
};
let running: { id: number; cancelled: boolean } | undefined;
host.onmessage = async ({ data }) => {
  if ('cancel' in data) {
    if (running?.id === data.cancel) running.cancelled = true;
    return;
  }
  const { id, wire, names, address, style } = data;
  const job = { id, cancelled: false };
  running = job;
  let deadline = performance.now() + 8;
  let paused = 0;
  const pause = async () => {
    const start = performance.now();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    paused += performance.now() - start;
    if (job.cancelled) throw new DOMException('Obsolete tile', 'AbortError');
    deadline = performance.now() + 8;
  };
  const checkpoint = () =>
    performance.now() >= deadline ? pause() : undefined;
  let image: ImageBitmap | undefined;
  try {
    const index = indexMvtTile(wire);
    const layers = new Map<string, MvtTileData>();
    const transfer: Transferable[] = [];
    let decodeMs = 0;
    for (const name of names) {
      const wait = checkpoint();
      if (wait) await wait;
      const start = performance.now();
      const layer = decodeMvtLayer(index.get(name), address, name);
      decodeMs += performance.now() - start;
      layers.set(name, layer);
      transfer.push(
        layer.part.data.coordinates.buffer,
        layer.tilePoints.buffer
      );
    }
    // Only the worker assembles the response in place before dispatch.
    const result: { -readonly [K in keyof MvtResult]: MvtResult[K] } = {
      layers: new Map(layers),
      decodeMs,
    };
    if (style) {
      paused = 0;
      const start = performance.now();
      const painted = await drawMvtTile(
        layers,
        mvtTheme(style.theme),
        style.view,
        style.size,
        style.fallback,
        style.mode,
        style.heightMode,
        undefined,
        checkpoint,
        data.preferReadback
      );
      result.image = image = painted.image;
      transfer.push(image);
      result.captions = painted.captions;
      // Do not clone Path2D, callable label paths or the per-feature object graph.
      const indices = new Map<string, number[]>();
      for (const item of painted.painted) {
        if (item.kind !== 'fill' || !('footprintId' in item.source)) continue;
        const name = item.source.sourceLayer;
        let list = indices.get(name);
        if (!list) indices.set(name, (list = []));
        list.push(item.pathIndex);
      }
      result.footprints = new Map();
      for (const [name, list] of indices) {
        const selected = Uint32Array.from(list);
        result.footprints.set(name, selected);
        transfer.push(selected.buffer);
      }
      for (const [name, layer] of layers) {
        // Only the extrusion index needs descriptors eagerly on the main thread.
        if (style.mode === 'extruded' && isMvtBuilding(name)) continue;
        const { coordinates, space } = layer.part.data;
        result.layers.set(name, {
          part: {
            group: name,
            data: { coordinates, space: space!, clipToTile: true },
          },
          tilePoints: layer.tilePoints,
          featureCount: layer.featureCount,
        });
      }
      result.paintMs = performance.now() - start - paused;
    }
    result.sent = performance.timeOrigin + performance.now();
    host.postMessage({ id, result }, transfer);
  } catch {
    image?.close();
    // Re-run failed work locally so malformed data follows normal source error handling.
    host.postMessage({ id }, []);
  } finally {
    running = undefined;
  }
};
