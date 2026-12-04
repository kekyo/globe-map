// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { VectorId } from './vector-types.ts';

interface Deadline {
  readonly id: VectorId;
  readonly time: number;
}

/** Tracks the first pending start per building without walking dormant tracks on animation frames.
 * @returns The earliest start and indexed insertion, replacement, or removal. */
export const createExtrusionDeadlines = () => {
  const heap: Deadline[] = [],
    positions = new Map<VectorId, number>();
  const move = (position: number, deadline: Deadline) => {
    heap[position] = deadline;
    positions.set(deadline.id, position);
  };
  return {
    first: (): Deadline | undefined => heap[0],
    set: (id: VectorId, time: number | undefined) => {
      const previous = positions.get(id);
      let index = previous ?? heap.length;
      let entry: Deadline;
      if (time === undefined) {
        if (previous === undefined) return;
        entry = heap.pop()!;
        positions.delete(id);
        if (index === heap.length) return;
      } else {
        if (previous !== undefined && heap[index].time === time) return;
        entry = { id, time };
      }
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2);
        if (heap[parent].time <= entry.time) break;
        move(index, heap[parent]);
        index = parent;
      }
      while (2 * index + 1 < heap.length) {
        let child = 2 * index + 1;
        if (child + 1 < heap.length && heap[child + 1].time < heap[child].time)
          child++;
        if (heap[child].time >= entry.time) break;
        move(index, heap[child]);
        index = child;
      }
      move(index, entry);
    },
  };
};
