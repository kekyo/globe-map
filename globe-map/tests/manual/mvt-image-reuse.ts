// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Observations from a single image store, on the trial's clock in milliseconds. */
export type MvtImageEvent = { t: number } & (
  | { kind: 'admit'; id: number; tile: string; bytes: number }
  | { kind: 'release'; id: number; reason: 'planner' | 'dispose' }
  | { kind: 'frame'; ids: number[] }
  | { kind: 'paint'; tile: string }
);

/** Relates a repaint to the earlier bitmap, keeping its last presentation and release separate.
 * @param events Image-store and submitted-frame observations in chronological order.
 * @returns Raw RGBA cache size and distinct other tile addresses drawn between uses. */
export const analyzeMvtImageReuse = (events: readonly MvtImageEvent[]) => {
  interface Image {
    readonly tile: string;
    readonly bytes: number;
    readonly admitted: number;
    lastDrawn: number | null;
    lastFrame: number;
    released: number | null;
    reason: 'planner' | 'dispose' | null;
  }
  const images = new Map<number, Image>();
  const latest = new Map<string, Image>();
  const lastFrameByTile = new Map<string, number>();
  const repaints = [];
  let bytes = 0,
    peakBytes = 0,
    frame = 0;
  for (const event of events) {
    if (event.kind === 'admit') {
      const image: Image = {
        tile: event.tile,
        bytes: event.bytes,
        admitted: event.t,
        lastDrawn: null,
        lastFrame: frame,
        released: null,
        reason: null,
      };
      images.set(event.id, image);
      latest.set(image.tile, image);
      bytes += image.bytes;
      peakBytes = Math.max(peakBytes, bytes);
    } else if (event.kind === 'release') {
      const image = images.get(event.id);
      if (image && image.released === null) {
        image.released = event.t;
        image.reason = event.reason;
        bytes -= image.bytes;
      }
    } else if (event.kind === 'frame') {
      frame++;
      for (const id of event.ids) {
        const image = images.get(id);
        if (image) {
          image.lastDrawn = event.t;
          image.lastFrame = frame;
          lastFrameByTile.set(image.tile, frame);
        }
      }
    } else {
      const image = latest.get(event.tile);
      if (!image) continue;
      let interveningTiles = 0;
      for (const [tile, last] of lastFrameByTile)
        if (tile !== event.tile && last > image.lastFrame) interveningTiles++;
      repaints.push({
        tile: event.tile,
        at: event.t,
        admitted: image.admitted,
        lastDrawn: image.lastDrawn,
        released: image.released,
        reason: image.reason,
        interveningTiles,
      });
    }
  }
  return { repaints, peakBytes, finalBytes: bytes };
};
