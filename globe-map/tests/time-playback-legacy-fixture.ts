// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Original playback expressions, independent of the native implementation.
 * @param start Inclusive start. @param end Inclusive end.
 * @param current Fixed selection, or undefined for latest.
 * @returns Selected time and whether playback continues. */
export const legacyPlaybackStart = (
  start: number,
  end: number,
  current: number | undefined
): readonly [number, number] => {
  const time =
    current !== undefined && current >= start && current < end
      ? current
      : start;
  return [time, time < end ? 1 : 0];
};

/** Original elapsed-clock expression before the T2 migration.
 * @param anchorUtc Initial UTC. @param anchorClock Initial monotonic clock.
 * @param now Current monotonic clock. @param speed UTC milliseconds per clock millisecond.
 * @param end Inclusive end. @returns Display time and whether playback continues. */
export const legacyPlaybackAdvance = (
  anchorUtc: number,
  anchorClock: number,
  now: number,
  speed: number,
  end: number
): readonly [number, number] => {
  const time = Math.min(
    end,
    Math.floor(anchorUtc + Math.max(0, now - anchorClock) * speed)
  );
  return [time, time < end ? 1 : 0];
};
