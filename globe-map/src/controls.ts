// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap, ScreenPoint } from './types.ts';
import { createTouchControls, resolveTouchOptions } from './touch-controls.ts';
import { getCanvasBox } from './canvas-box.ts';
import { openPointerInput } from './pointer-bindings.ts';
import { releaseMethods, completeDisposal } from './disposal.ts';

/** A keyboard modifier. Super denotes Command or the Windows/Meta key. */
export type PointerModifier = 'Shift' | 'Control' | 'Alt' | 'Super';

/** Optional per-view pointer gesture bindings. */
export interface PointerControlsOptions {
  /** Finger gestures on this canvas. */
  readonly touch?: {
    /** Direct gestures by default. Cooperative reserves one-finger drags for page scrolling. */
    readonly mode?: 'direct' | 'cooperative';
    /** Pinch to change altitude. Defaults to true. */
    readonly zoom?: boolean;
    /** Twist to change bearing. Defaults to true. */
    readonly rotate?: boolean;
    /** Nonnegative degrees consumed before rotating. Defaults to 15. */
    readonly rotationThreshold?: number;
    /** Tilt with two parallel vertical drags. Defaults to true only in direct mode. */
    readonly pitch?: boolean;
    /** Zoom about the second tap when taps are within 300 ms and 24 CSS pixels. Defaults to true. */
    readonly doubleTapZoom?: boolean;
    /** Receives confirmed single taps once, after the double-tap window when enabled.
     * @param point Position in CSS pixels within the canvas content area. */
    readonly onTap?: (point: ScreenPoint) => void;
  };
  /** The drag bindings must be distinct. Wheel may reuse either key. */
  readonly modifiers?: {
    /** Changes bearing during drag. Defaults to Shift. */
    readonly rotateDrag?: PointerModifier;
    /** Changes pitch during drag. Defaults to Control. */
    readonly pitchDrag?: PointerModifier;
    /** Changes altitude without moving the focus. Defaults to Control. */
    readonly altitudeWheel?: PointerModifier;
  };
}
const flags = {
  Shift: 'shiftKey',
  Control: 'ctrlKey',
  Alt: 'altKey',
  Super: 'metaKey',
} as const;
const keyName = (event: KeyboardEvent) =>
  event.key === 'Meta' ? 'Super' : event.key;

/** A detachable pointer controller for an existing globe. */
export interface PointerControls extends Disposable {
  /** Detaches listeners, releases pointer capture and restores inline styles. */
  readonly release: () => void;
}

/**
 * Connects touch, drag, Shift-drag, Ctrl-drag and wheel gestures to an existing globe.
 * @param map - Globe receiving pan, bearing, pitch and altitude updates.
 * @param canvas - Surface on which to capture pointer and wheel input.
 * @param options Per-view modifier and touch settings.
 * @returns The controller. Release it before releasing the globe.
 * @remarks Touch uses up to two captured contacts. Pinch, translate and twist
 * together, or start with a parallel vertical gesture to tilt. Rotation tracks
 * only spans of at least 48 CSS pixels and never coasts. An enabled double tap
 * halves the altitude at the tapped position and suppresses single taps.
 * Mouse and pen drag use a single primary pointer. The pitch modifier at drag start selects pitch
 * control, with upward movement increasing pitch at 0.25 degrees per CSS pixel.
 * Horizontal movement is ignored. The picked surface point follows the vertical
 * line through the starting pointer, using the same boundary handling as panBy.
 * Pitch uses the starting angle
 * and vertical distance from the drag origin; returning to that Y restores the
 * starting angle, even after reaching a pitch limit. Pitch stops on release.
 * Pan and rotation may coast on release when recent device samples show sustained movement.
 * The pointer's angle about the canvas center controls bearing. The ground under the
 * center stays fixed during a rotation drag and its coast, including in tilted views.
 * Radial motion is ignored.
 * Rotation cannot start within 8 CSS pixels of the center. Crossing that area
 * pauses rotation and rebases its angle, without jumping when it resumes.
 * The first held modifier wins, and the operation stays fixed until the drag ends.
 * The cursor stays an arrow until the pointer travels more than 4 CSS pixels
 * from the press. This visual threshold does not delay camera movement.
 * If both keys were already held before this window could observe their order,
 * pitch takes precedence. Losing window focus cancels the drag and key history.
 * Wheel zooms about the pointer's
 * current position through zoomBy; the altitude modifier with the wheel changes only altitude through
 * scaleAltitude. Altitude and latitude limits are handled by the map.
 */
export const attachPointerControls = (
  map: GlobeMap,
  canvas: HTMLCanvasElement,
  options: PointerControlsOptions = {}
): PointerControls => {
  const rotate = options.modifiers?.rotateDrag ?? 'Shift';
  const pitch = options.modifiers?.pitchDrag ?? 'Control';
  const altitude = options.modifiers?.altitudeWheel ?? 'Control';
  if (
    ![rotate, pitch, altitude].every((key) => Object.hasOwn(flags, key)) ||
    rotate === pitch
  )
    throw new RangeError(
      'Expected supported modifiers and distinct rotation and pitch keys.'
    );
  const settings = resolveTouchOptions(options.touch);
  const events = new AbortController();
  const input = openPointerInput(map);
  const touch = createTouchControls(canvas, input, map, settings);
  const previousTouchAction = canvas.style.touchAction;
  const previousCursor = canvas.style.cursor;
  const previousTabIndex = canvas.tabIndex;
  let pointer: number | undefined;
  let dragOrigin: { x: number; y: number } | undefined;
  let modifiers: PointerModifier[] = [];
  // Some keyboards send a literal Super key independently of the DOM Meta flag.
  const superKeys = new Set<string>();
  const held = (event: MouseEvent | KeyboardEvent, key: PointerModifier) =>
    event[flags[key]] ||
    (key === 'Super' &&
      (superKeys.size > 0 || event.getModifierState?.('Super')));
  const keyTarget = canvas.ownerDocument?.defaultView ?? canvas;
  let disposed = false;
  const write = (event: MouseEvent): void => {
    input.write(
      event.clientX,
      event.clientY,
      getCanvasBox(canvas),
      canvas.getBoundingClientRect()
    );
  };
  const release = (): void => {
    const current = pointer;
    pointer = undefined;
    dragOrigin = undefined;
    touch.cancel();
    input.cancel();
    if (current !== undefined && canvas.hasPointerCapture(current))
      canvas.releasePointerCapture(current);
    canvas.style.cursor = 'default';
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    completeDisposal([
      () => events.abort(),
      () => {
        if (input.inertia) input.stop(input.now());
      },
      release,
      input.dispose,
      () => {
        canvas.style.touchAction = previousTouchAction;
      },
      () => {
        canvas.style.cursor = previousCursor;
      },
      () => {
        canvas.tabIndex = previousTabIndex;
      },
    ]);
  };
  try {
    if (!(canvas.tabIndex >= 0)) canvas.tabIndex = 0;
    canvas.style.touchAction =
      settings.mode === 'cooperative' ? 'pan-y' : 'none';
    canvas.style.cursor = 'default';
    keyTarget.addEventListener(
      'keydown',
      (event: Event) => {
        const keyboard = event as KeyboardEvent;
        const key = keyName(keyboard);
        if (keyboard.key === 'Super') superKeys.add(keyboard.code);
        if ((key !== rotate && key !== pitch) || keyboard.repeat) return;
        // A modifier already held on this keydown predates the new press.
        const other = key === pitch ? rotate : pitch;
        if (held(keyboard, other) && !modifiers.includes(other))
          modifiers.push(other);
        if (!modifiers.includes(key)) modifiers.push(key);
      },
      { capture: true, signal: events.signal }
    );
    keyTarget.addEventListener(
      'keyup',
      (event: Event) => {
        const keyboard = event as KeyboardEvent;
        const key = keyName(keyboard);
        if (keyboard.key === 'Super') superKeys.delete(keyboard.code);
        if ((key !== rotate && key !== pitch) || held(keyboard, key)) return;
        modifiers = modifiers.filter((modifier) => modifier !== key);
      },
      { capture: true, signal: events.signal }
    );
    keyTarget.addEventListener(
      'blur',
      () => {
        modifiers = [];
        superKeys.clear();
        if (input.inertia) input.stop(input.now());
        if (!disposed) release();
      },
      { signal: events.signal }
    );
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (pointer !== undefined || event.button !== 0) return;
        if (event.pointerType === 'touch') return touch.down(event);
        if (touch.active() || !event.isPrimary) return;
        canvas.focus({ preventScroll: true });
        // Pointer flags reconcile keys pressed before the window gained focus.
        modifiers = modifiers.filter((key) => held(event, key));
        for (const key of [pitch, rotate])
          if (held(event, key) && !modifiers.includes(key)) modifiers.push(key);
        if (input.inertia) input.stop(input.now());
        if (disposed) return;
        write(event);
        input.begin(
          modifiers[0] === pitch ? 1 : modifiers[0] === rotate ? 2 : 0,
          event.timeStamp
        );
        pointer = event.pointerId;
        dragOrigin = { x: event.clientX, y: event.clientY };
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch (error) {
          release();
          throw error;
        }
      },
      { signal: events.signal }
    );
    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (touch.active()) return touch.move(event);
        if (pointer === undefined || pointer !== event.pointerId) return;
        const samples =
          input.inertia || dragOrigin
            ? event.getCoalescedEvents?.()
            : undefined;
        if (dragOrigin) {
          const { x, y } = dragOrigin;
          const moved = (sample: PointerEvent) =>
            Math.hypot(sample.clientX - x, sample.clientY - y) > 4;
          if (moved(event) || samples?.some(moved)) {
            canvas.style.cursor = 'grabbing';
            dragOrigin = undefined;
          }
        }
        const box = getCanvasBox(canvas),
          rect = canvas.getBoundingClientRect();
        for (const sample of input.inertia && samples?.length
          ? samples
          : [event]) {
          if (pointer !== event.pointerId || disposed) break;
          input.write(sample.clientX, sample.clientY, box, rect);
          input.move(input.now(), sample.timeStamp);
        }
      },
      { signal: events.signal }
    );
    for (const type of [
      'pointerup',
      'pointercancel',
      'lostpointercapture',
    ] as const) {
      canvas.addEventListener(
        type,
        (event) => {
          if (touch.active()) return touch.end(event);
          if (event.pointerId !== pointer) return;
          try {
            if (type === 'pointerup' && input.inertia) {
              write(event);
              input.end(event.timeStamp, input.now());
            }
          } finally {
            if (!disposed) release();
          }
        },
        { signal: events.signal }
      );
    }
    canvas.addEventListener(
      'wheel',
      (event) => {
        if (!Number.isFinite(event.deltaY)) return;
        event.preventDefault();
        const box = getCanvasBox(canvas);
        const altitudeOnly = !!held(event, altitude);
        if (!altitudeOnly)
          input.write(
            event.clientX,
            event.clientY,
            box,
            canvas.getBoundingClientRect()
          );
        input.wheel(
          event.deltaY,
          event.deltaMode,
          altitudeOnly,
          box.height,
          input.now()
        );
      },
      { passive: false, signal: events.signal }
    );
    return releaseMethods(dispose);
  } catch (error) {
    // Registration may have installed earlier listeners or changed inline styles.
    try {
      dispose();
    } finally {
      throw error;
    }
  }
};
