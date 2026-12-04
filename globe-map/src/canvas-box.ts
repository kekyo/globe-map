// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Canvas content and border-box dimensions, before CSS transforms. */
export interface CanvasBox {
  /** Drawable content width in CSS pixels. */
  readonly width: number;
  /** Drawable content height in CSS pixels. */
  readonly height: number;
  /** Content offset from the left border edge in CSS pixels. */
  readonly left: number;
  /** Content offset from the top border edge in CSS pixels. */
  readonly top: number;
  /** Width including padding and borders in CSS pixels. */
  readonly outerWidth: number;
  /** Height including padding and borders in CSS pixels. */
  readonly outerHeight: number;
}

/**
 * Measures the CSS content area used to display the canvas bitmap.
 * @param canvas - Drawing surface.
 * @returns Content dimensions and insets, excluding CSS transforms.
 */
export const getCanvasBox = (canvas: HTMLCanvasElement): CanvasBox => {
  const style = getComputedStyle(canvas);
  const left =
    parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const right =
    parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
  const top = parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
  const bottom =
    parseFloat(style.borderBottomWidth) + parseFloat(style.paddingBottom);
  const borderBox = style.boxSizing === 'border-box';
  // Resolved CSS dimensions retain fractional pixels. clientWidth/clientHeight
  // include padding and round to integers; the bitmap occupies only the content.
  const width =
    canvas.clientWidth === 0
      ? 0
      : Math.max(0, parseFloat(style.width) - (borderBox ? left + right : 0));
  const height =
    canvas.clientHeight === 0
      ? 0
      : Math.max(0, parseFloat(style.height) - (borderBox ? top + bottom : 0));
  return {
    width,
    height,
    left,
    top,
    outerWidth: width + left + right,
    outerHeight: height + top + bottom,
  };
};
