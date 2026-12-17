// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { getCanvasBox } from './canvas-box.ts';
import type { PointerInput } from './pointer-input.ts';

/** Tracks the contacts belonging to a single canvas.
 * @param canvas Surface receiving pointer capture.
 * @param input Camera input shared with mouse and pen controls.
 * @returns Event handlers and cancellation for the controller's lifetime. */
export const createTouchControls = (
  canvas: HTMLCanvasElement,
  input: PointerInput
) => {
  let first: PointerEvent | undefined;
  let second: PointerEvent | undefined;
  let frame: number | undefined;
  const write = (a: PointerEvent, b: PointerEvent | undefined) => {
    input.write(
      a.clientX,
      a.clientY,
      getCanvasBox(canvas),
      canvas.getBoundingClientRect()
    );
    if (b) input.writeSecond(b.clientX, b.clientY);
  };
  const drop = (pointer: PointerEvent | undefined) => {
    if (pointer && canvas.hasPointerCapture(pointer.pointerId))
      canvas.releasePointerCapture(pointer.pointerId);
  };
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    const a = first,
      b = second;
    first = second = undefined;
    drop(a);
    drop(b);
  };
  const applyPair = () => {
    frame = undefined;
    if (!first || !second) return;
    if (!input.alive()) return cancel();
    write(first, second);
    input.move(input.now());
    if (!input.alive()) cancel();
  };
  const down = (event: PointerEvent) => {
    if (second || first?.pointerId === event.pointerId) return;
    if (!first) {
      canvas.focus({ preventScroll: true });
      if (input.inertia) input.stop(input.now());
      if (!input.alive()) return;
    }
    try {
      if (first) {
        second = event;
        write(first, second);
        input.beginPair();
      } else {
        first = event;
        write(first, undefined);
        input.begin(0, event.timeStamp);
      }
      canvas.setPointerCapture(event.pointerId);
    } catch (error) {
      cancel();
      input.cancel();
      throw error;
    }
  };
  const move = (event: PointerEvent) => {
    if (first?.pointerId === event.pointerId) first = event;
    else if (second?.pointerId === event.pointerId) second = event;
    else return;
    if (!input.alive()) return cancel();
    if (second) {
      // The browser sends one event per pointer even for a parallel translation.
      if (frame === undefined) frame = requestAnimationFrame(applyPair);
      return;
    }
    const samples = input.inertia ? event.getCoalescedEvents?.() : undefined;
    const box = getCanvasBox(canvas),
      rect = canvas.getBoundingClientRect();
    for (const sample of samples?.length ? samples : [event]) {
      if (first !== event || second || !input.alive()) break;
      input.write(sample.clientX, sample.clientY, box, rect);
      input.move(input.now(), sample.timeStamp);
    }
  };
  const end = (event: PointerEvent) => {
    const id = event.pointerId;
    if (first?.pointerId !== id && second?.pointerId !== id) return;
    if (event.type !== 'pointerup' || !input.alive()) {
      cancel();
      input.cancel();
      return;
    }
    if (first && second) {
      // Commit the last pair before changing its baseline, even between frames.
      const remaining = id === first.pointerId ? second : first;
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        applyPair();
        if (!first || !second) return;
      }
      first = remaining;
      second = undefined;
      drop(event);
      write(remaining, undefined);
      input.begin(0, event.timeStamp);
    } else {
      first = undefined;
      drop(event);
      if (input.inertia) {
        write(event, undefined);
        input.end(event.timeStamp, input.now());
      }
      input.cancel();
    }
  };
  return { active: () => first !== undefined, down, move, end, cancel };
};
