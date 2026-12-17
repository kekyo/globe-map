# Camera controls and surface coordinates

Specify the camera position with longitude `lng`, latitude `lat`, and altitude `z`. Longitude and latitude are in degrees and altitude is in meters. These examples use `map` and `canvas` from the `main.ts` file you created in [Draw a square on the globe](./tutorial.md#draw-a-square-on-the-globe).

## Move the camera

Pass only the properties you want to change to `setView`. This example lowers the camera and sets its heading to 25° clockwise from north. The `pitch` angle tilts the camera toward the horizon, starting at 0° when looking straight down. The available tilt range depends on altitude.

```ts
map.setView({ z: 8_000_000, bearing: 25, pitch: 8 });
console.log(map.getView());
```

The first frame shows the initial view exactly as specified. By default, `setView`, `rotateBy`, `tiltBy`, and `scaleAltitude` take 180 ms to reach their targets. If you update a property while it's changing, the camera moves toward the new target from the value currently on screen. `getView()` returns the current values. To read a target value, use a property such as `getViewInterpolationState().bearing.target` for the target heading.

Set `cameraMotion: { durationMs: 250 }` when you create the map to change the duration. With `cameraMotion: false`, operations take effect immediately unless you explicitly request interpolation. You can also apply an individual property immediately with `map.setView({ bearing: { value: 90, interpolation: null } })`.

To zoom around a point on the surface, pass a scale factor and a screen position, as in `map.zoomBy(0.5, { x, y })`. A factor of 0.5 halves the altitude. If the result falls below the map's minimum altitude, the camera stops at that minimum. Use `map.scaleAltitude(0.5)` to change altitude while keeping the same longitude and latitude.

To set lower and upper limits on altitude, specify both in meters when you create the map, for example `limits: { minAltitude: 200, maxAltitude: 8_000_000 }`. For a button such as “Zoom to street level,” use `map.zoomTo(1200)` to go to a specific altitude. Use `map.rotateBy(15)` or `map.tiltBy(5)` to turn or tilt the camera in fixed increments.

`panBy` and `orientBy` move the point you grabbed on the surface to the specified screen position. `zoomTo` and `zoomBy` keep the same surface point under the pointer in each frame. Zooming interpolates altitude on a logarithmic scale. Each additional turn of the wheel multiplies the previous target altitude by the next scale factor. If the horizon or latitude limit prevents the camera from tracking the point exactly, it moves as far as it can.

## Pointer controls

The call to `attachPointerControls(map, canvas)` in the tutorial enables these gestures.

| Gesture | Effect |
| --- | --- |
| Drag the surface | The point you grab follows the pointer. |
| Scroll the wheel | Zoom in or out around the pointer. |
| Hold Shift and drag the surface | Rotate around the surface point at the center of the screen. |
| Hold Ctrl and drag vertically | Drag up to tilt toward the horizon or down to look straight down again. |
| Hold Ctrl and scroll the wheel | Change altitude while keeping the camera's longitude and latitude fixed. |

When you pan or Shift-drag to rotate, a quick drag and release lets the motion coast briefly before stopping. Even in a tilted view, the surface point at the center when you start rotating stays centered as the rotation coasts. globe-map calculates velocity from the timestamps and positions of mouse events. Motion stops on release if there are too few recent events, if you make a small adjustment, or if you pause before releasing. The distance you moved just before release limits how far the camera can coast. A new drag or a change of focus ends the motion. To turn off inertia and keep camera interpolation, specify `cameraMotion: { inertia: false }` when you create the map.

You can change the modifier keys for drag and wheel gestures in each view. Assign different keys to rotation and tilt. If you hold both while dragging, the first key you pressed determines the action until you release the pointer. If the order is unknown, tilt takes precedence. The available keys are `Shift`, `Control`, `Alt`, and `Super`. Use `Super` for the Command or Windows key.

```ts
const controls = attachPointerControls(map, canvas, {
  modifiers: { rotateDrag: "Alt", pitchDrag: "Super", altitudeWheel: "Control" },
});
```

In React, pass the same settings to the `controls` prop of `GlobeView`.

To pause pointer interaction, call `controls.release()` on the object returned by `attachPointerControls`. Other components can still call `setView` and `zoomTo`. To resume pointer interaction, call `attachPointerControls` again on the same canvas.

### Touch gestures

`attachPointerControls(map, canvas)` uses `direct` mode by default. Drag with one finger to pan. A quick swipe continues briefly after you lift your finger. With two fingers, you grab the ground under their midpoint.

- Spread your fingers to zoom in or pinch them together to zoom out. Move the midpoint to pan while zooming or rotating.
- Start by moving both fingers together vertically to tilt. Move up toward the horizon or down toward a top-down view. Lift your fingers before switching from tilt to another gesture.
- Rotation starts beyond 15° of twist. A 20° twist turns the map by 5°. Small reversals then turn it back. Rotation pauses when the fingers are less than 48 CSS pixels apart and stops on release.

Set `touch.rotationThreshold` to a nonnegative angle in degrees. Set `touch.rotate`, `touch.zoom` or `touch.pitch` to `false` to disable rotation, pinch zoom or tilt independently.

### Scrolling the page

For maps on a long page, choose `cooperative` per canvas. Swipe vertically with one finger to scroll the page. To move the map, put both fingers down before scrolling starts. [Once the browser starts scrolling](https://www.w3.org/TR/pointerevents3/#determining-supported-direct-manipulation-behavior), lift your fingers and try again. Tilt is off by default in this mode so you can pan vertically. Set `pitch: true` to enable tilt.

This example inspects the surface at a tap. `onTap` receives coordinates in CSS pixels from the top left of the canvas content area.

```ts
const controls = attachPointerControls(map, canvas, {
  touch: {
    mode: 'cooperative',
    onTap: point => console.log(map.pickSurface(point)),
  },
});
```

Two taps within 300 ms and 24 CSS pixels halve the altitude around the second tap. The same minimum altitude and camera interpolation settings apply as for `zoomBy`.

Your finger can move up to 4 CSS pixels during a tap without moving the map. A single tap calls `onTap` once after the double-tap window. Double taps, drags and two-finger gestures skip the callback. Set `doubleTapZoom: false` to disable double-tap zoom and receive single taps on release.

## Inspect a point on click

`pickSurface` takes a screen position and returns the longitude, latitude, and height of the rendered surface there. It returns `null` if the pointer is over space or outside the canvas. This example assumes a canvas with no border, padding, or CSS transforms.

```ts
canvas.addEventListener('click', (event) => {
  if (event.pointerType === 'touch') return; // Handle touch selection in onTap.
  const rect = canvas.getBoundingClientRect();
  const ground = map.pickSurface({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  if (ground) console.log(ground.lng, ground.lat, ground.z);
});
```

Screen coordinates are in CSS pixels, measured from the upper left corner of the canvas drawing area. Use `unproject` if you need only longitude and latitude. Use `project` to convert longitude and latitude to a screen position. `project` also returns `null` if the point isn't visible.

To keep another part of the UI in sync with the camera, subscribe to the updated view with `map.on('viewchange', listener)`. Call the returned function to unsubscribe.

Use `map.observeViewInterpolation()` to show both the current position and the target in your UI. Read `z.current` and `z.target` with `getSnapshot()` and track changes with `subscribe`. If you change the canvas display size, you can call `map.resize()` immediately afterward to update screen coordinates on the next render.
