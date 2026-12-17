// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Linear sRGB ↔ OKLab. Scaling a and b by the same factor scales OKLCH
// chroma at constant hue, including the zero-chroma case.
const linear = (byte: number) => {
  const x = byte / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const byte = (x: number) =>
  Math.round(
    255 *
      Math.max(
        0,
        Math.min(1, x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
      )
  );

/** Builds the neutral and eight subtly tinted sRGB paints for a theme's building colour.
 * @param color Six-digit sRGB colour. @param edge Eight-digit sRGB outline with alpha. @param selection Optional footprint accent.
 * @returns Canvas fills and the matching WebGL palette with a final roof outline colour. */
export const mvtBuildingPalette = (
  color: string,
  edge: string,
  selection: string | undefined = undefined
) => {
  const n = parseInt(color.slice(1), 16);
  const r = linear(n >> 16),
    g = linear((n >> 8) & 255),
    b = linear(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const light = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const blue = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const css = [color];
  for (let i = 0; i < 8; i++) {
    const t = i / 7 - 0.5,
      L = light + t * 0.065,
      C = 1 + t * 0.22;
    const p = (L + C * (0.3963377774 * a + 0.2158037573 * blue)) ** 3;
    const q = (L - C * (0.1055613458 * a + 0.0638541728 * blue)) ** 3;
    const w = (L - C * (0.0894841775 * a + 1.291485548 * blue)) ** 3;
    const red = byte(4.0767416621 * p - 3.3077115913 * q + 0.2309699292 * w);
    const green = byte(-1.2684380046 * p + 2.6097574011 * q - 0.3413193965 * w);
    const blueByte = byte(
      -0.0041960863 * p - 0.7034186147 * q + 1.707614701 * w
    );
    css.push(
      '#' +
        ((red << 16) | (green << 8) | blueByte).toString(16).padStart(6, '0')
    );
  }
  const channels = css.flatMap((value) => {
    const v = parseInt(value.slice(1), 16);
    return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
  });
  const alpha = parseInt(edge.slice(7), 16) / 255;
  for (let i = 0; i < 3; i++) {
    const ink = parseInt(edge.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    channels.push(channels[i] + alpha * (ink - channels[i]));
  }
  if (selection) {
    const n = Number.parseInt(selection.slice(1), 16);
    channels.push((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  const rgb = Float32Array.from(channels);
  return { css, rgb };
};
