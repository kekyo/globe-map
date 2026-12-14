# Interpolate point movements

When position updates arrive far apart, an icon jumps from one coordinate to the next. Set an interpolation duration to move the icon smoothly through intermediate positions. Choose `feedback` to move to the coordinates you supplied or `feedforward` to predict the next position from the change since the previous update.

## Move two arrows

Use `points` and `icons` from [Place a marker at a point](./points-and-icons.md#place-a-marker-at-a-point). Add this example to start two arrows at the same longitude, one above the other. They move at the same time. Use the button to replay the motion as often as you like.

```ts
const moveMarkers = () => {
  points.replace([
    { id: 'arrival', lng: -16, lat: 6, z: 0 },
    { id: 'prediction', lng: -16, lat: -6, z: 0 },
  ]);
  const startMs = performance.now();
  points.updateMany([
    { id: 'arrival', lng: { value: 0, interpolation: { mode: 'feedback', durationMs: 1600 } } },
    { id: 'prediction', lng: { value: 0, interpolation: { mode: 'feedforward', durationMs: 1600 } } },
  ], startMs);
};

const replay = document.createElement('button');
replay.textContent = 'Replay';
replay.onclick = moveMarkers;
canvas.after(replay);
moveMarkers();
```

The previous input was 16° W and the new input is 0°, a change of 16° to the east. The upper arrow stops at the new input. The lower arrow adds the same change once more and stops at 16° E. Both use linear interpolation over 1,600 ms.

![Two arrows move east from 16° W. The upper arrow stops at 0° and the lower arrow continues to 16° E.](../../images/interpolation.webp)

| Arrow | Start | After 800 ms | After 1,600 ms |
| --- | --- | --- | --- |
| Upper (`feedback`) | 16° W | 8° W | 0° |
| Lower (`feedforward`) | 16° W | 0° | 16° E |

## Set the update time and interpolation

The second argument to `updateMany` is a timestamp in milliseconds from the same clock as `performance.now()`. It defaults to the current time. If you supply new coordinates partway through a move, the point heads toward the new destination from its current position on screen.

Passing just a number for the same property of the same point keeps the previous interpolation settings. This example clears interpolation for the upper arrow and moves it immediately to 8° W. Read `current` in the result of `getPointState` to check the displayed coordinates.

```ts
points.update({ id: 'arrival', lng: { value: -8, interpolation: null } });
console.log(points.getPointState('arrival')?.current.lng);
```

You can use the same format for camera altitude and layer opacity. For example, `icons.setState({ opacity: { value: 0.5, interpolation: { mode: 'feedback', durationMs: 500 } } })` fades the arrows to half opacity over half a second. To display past positions by observation time, see [Work with the timeline](./timeline.md).

## Choose a path on the sphere

For long distances, you can interpolate longitude and latitude separately or move along a great circle through the two points. A great circle is the intersection of the sphere with a plane through the Earth's center. This example pairs the longitude and latitude of `arrival` in `horizontal` and moves the point along the shorter great-circle arc.

```ts
points.update({
  id: 'arrival',
  horizontal: {
    path: 'great-circle', value: { lng: 25, lat: 35 },
    interpolation: { mode: 'feedback', durationMs: 2400, easing: { type: 'sine', mode: 'in-out' } },
  },
});
```

`easing` controls how speed changes during the move. Here the point moves slowly near the start and end. When you use `horizontal`, omit `lng` and `lat` at the top level of that update. You can update height `z` independently. To add height partway through the move, set a value such as `path: { type: 'arc', height: 1000 }` in the interpolation settings for `z`. The height is the additional elevation in meters at the middle of the path.
