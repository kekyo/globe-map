# Display icons and labels at points

Register point IDs and coordinates in a `points` source and draw images with an `icons` layer. You can use several layers with the same source to display images of different sizes or orientations at each point.

## Place a marker at a point

Add this example to the end of `main.ts` from [Draw a square on the globe](./tutorial.md#draw-a-square-on-the-globe), where you drew a square on the equator. A yellow arrow appears to the left of the square. This example draws the arrow in the browser. If you already have an image, pass its URL as `image` to `addIcon`.

```ts
const symbol = document.createElement('canvas');
symbol.width = symbol.height = 24;
const pen = symbol.getContext('2d')!;
pen.fillStyle = '#ffeb74';
pen.beginPath();
pen.moveTo(12, 1);
pen.lineTo(22, 22);
pen.lineTo(12, 17);
pen.lineTo(2, 22);
pen.closePath();
pen.fill();
const arrow = await data.addIcon({ id: 'arrow', image: pen.getImageData(0, 0, 24, 24) });

const points = data.addSource({ id: 'vehicles', type: 'points' });
points.add([{ id: 'vehicle', lng: -16, lat: 4, z: 0 }]);
const icons = map.addLayer({
  id: 'markers', type: 'icons', source: points,
  style: { image: arrow, width: 24, height: 24, mode: 'billboard' },
});
```

In the default `billboard` mode, the image faces the screen. In `surface` mode, it lies along the ground. The default units for `width` and `height` are CSS pixels. To draw at real-world scale, set `sizeUnit: 'meters'`. The `anchor` specifies the position within the image that lines up with the map coordinates. Use `[0.5, 0.5]` for the center or `[0.5, 1]` for the bottom center.

## Move a point

Update the position using the same ID to move the arrow to the right of the square. You can change the arrow's orientation on the layer. Each point's `rotation` is a clockwise angle in degrees.

To orient an arrow by its geographic heading, set `rotation` to the angle clockwise from north, with north at 0°. For example, use `rotation: 90` for an arrow traveling east. Choose how the billboard aligns with the heading using `rotationAlignment`.

- `icons.setStyle({ mode: 'billboard', rotationAlignment: 'bearing' })` subtracts the camera's bearing from the heading. If east is at the top of the screen, an eastbound arrow points up. Changing only the camera tilt leaves the angle unchanged.
- `icons.setStyle({ mode: 'billboard-perspective', rotationAlignment: 'map' })` projects each point's direction of travel onto the screen. Even when you tilt the map, the tip of the arrow points in the direction of travel as it appears on screen.

The default `rotationAlignment: 'image'` measures rotation from the top of the image.

```ts
points.update({ id: 'vehicle', lng: 16, lat: 4 });
icons.setFeatureStyles([{ id: 'vehicle', rotation: 90 }]);
```

Use `points.remove(['vehicle'])` to remove the point. To hide all the icons while keeping the points, use `icons.setState({ visible: false })`.

## List point names

Store feature information such as a name in the point's `attributes`. This example sets the name and subscribes to changes so you can also use it in a list alongside the map.

```ts
points.update({ id: 'vehicle', attributes: { name: 'Patrol car' } });
const point = points.observePoint('vehicle', ['attributes']);
const showName = () => console.log(point.getSnapshot()?.attributes?.name);
showName();
const stopName = point.subscribe(showName);
// Call stopName() when you close the list.
```

Include `current` in the subscription to receive changes to the displayed coordinates too. Use `getPointState(id)` to read a point once or `getPointStates(ids)` to read several IDs at once. If the map is playing back recorded history, use the same operations on `map.getPointView(points)`. See [Work with the timeline](./timeline.md).

Views share point names and coordinates. Each layer has its own colors and orientations. `icons.setStyle(...)` changes the layer defaults, while `setFeatureStyles(...)` applies settings only to the specified points. Read the active style with `getFeatureStyle(id)` or restore the defaults for a point with `clearFeatureStyles([id])`.

## Update coordinates in batches

To make different changes to several points, pass `points.updateMany(...)` a list of IDs and the fields to change for each one. This example updates the patrol car's longitude and latitude and the depot's height in one call.

```ts
points.add([{ id: 'depot', lng: 12, lat: 4, z: 0 }]);
points.updateMany([
  { id: 'vehicle', lng: 16, lat: 4 },
  { id: 'depot', z: 12 },
]);
```

If you repeatedly receive longitude and latitude columns for the same points, use `createCoordinateBatch(ids)` to register the order once. You can then send updates without repeating the IDs.

```ts
const batch = points.createCoordinateBatch(['vehicle']);
batch.update({ lng: Float64Array.of(16), lat: Float64Array.of(4) });
batch.release();
```

Passing only longitude preserves latitude and height. If you remove a point and create another with the same ID, an update using the old batch returns `false`. Create a new batch to update that point.

## Track a moving point with the camera

You can keep a point centered on the map while updating its longitude, latitude, and heading. In this example, the arrow moves and turns 90° over one second. The camera turns with it.

```ts
const t = performance.now();
const smooth = { mode: 'feedback', durationMs: 1000 } as const;
map.setCameraTracking({ source: points, id: 'vehicle', headingLayer: icons });
points.update({
  id: 'vehicle',
  lng: { value: 18, interpolation: smooth },
  lat: { value: 5, interpolation: smooth },
}, t);
icons.setFeatureStyles([{
  id: 'vehicle', rotation: { value: 180, interpolation: smooth },
}], t);
```

Omit `headingLayer` to track only the position. The map uses interpolated values in every frame to keep following the point between updates. Tracking uses the longitude and latitude on the Earth's reference sphere. You can adjust the camera altitude and tilt independently. With multiple maps, each view can track a different point. Call `map.setCameraTracking(null)` to stop tracking. If you remove the tracked point, reusing its ID later won't restart tracking.

## Attach a second image and a leader line to an arrow

The anchor is the position in an image that stays fixed to the map. This example places a small arrow 36 pixels to the right of the center of each main arrow and connects the two with a line. The main image is anchored at its bottom edge, so rotating it also moves the start of the line. The same settings work whether you reuse one image or register two different images.

```ts
icons.setStyle({ anchor: [0.5, 1] });
icons.setLinkedImages([{
  id: 'pointer', image: arrow, width: 12, height: 12,
  mode: 'billboard', origin: { at: 'center' },
  distance: 36, bearing: 90, order: 1,
  leaderLine: { width: 2, color: [1, 1, 1, 1] },
}]);
const smoothOrbit = { mode: 'feedback', durationMs: 1200 } as const;
icons.updateLinkedImage('pointer', {
  bearing: { value: 180, interpolation: smoothOrbit },
  rotation: { value: 90, interpolation: smoothOrbit },
});
```

`bearing` determines where to place the child relative to the parent. `rotation` turns the child around its own anchor. For a `billboard` or `billboard-perspective` child, the bearing runs clockwise from the top of the screen at 0°. At a constant distance, a full turn traces a circle on screen even if the map is tilted. A `surface` child moves in the plane of the parent image. When you tilt the map, its path along the ground appears foreshortened.

You can specify separate interpolation settings for distance (`distance`) and opacity (`opacity`). Use `origin: { at: 'anchor' }` to start at the parent's anchor or `origin: { image: 'pointer', at: 'center' }` to use another linked image as the parent. Distance and line width use the layer's `sizeUnit`.

Resize the child with `icons.updateLinkedImage('pointer', { width: 18, height: 18 })`. If the image has a leader line, you can also change its thickness with `leaderLineWidth`. Resizing the image or the line preserves the distance between parent and child and any rotation in progress.

Images with lower `order` values draw first. The main image has order 0, and the line appears behind the images at both ends. You can choose the display mode independently for the parent and child. A `surface` image follows the ground. Both `billboard` and `billboard-perspective` draw parallel to the screen. The latter also accounts for the direction from each point to the camera when orienting the image. To show different text or symbols at individual points, specify `featureImages: [{ id: 'vehicle', image: arrow }]` on the linked image. Call `icons.setLinkedImages([])` to remove all linked images and lines.

To place text on a rotating image, set `mode: 'parent-image'` on the text image. In this mode, both `bearing` and `rotation` are relative to the top of the parent image. For example, text placed on the right with `bearing: 90` stays on the right side of the parent as it rotates.

When you combine a background and text this way, globe-map groups them into a label for each point and draws the farthest labels first. Where two labels overlap, the closer background covers the text behind it. A translucent background lets some of that text show through. The text's `order` determines its position within the label. The background's `order` determines how the entire label stacks with other images.

## Fade icons with distance from the camera

Pass `icons.setDistanceFade` the distance where fading begins (`startMeters`) and the distance where the icon disappears (`endMeters`), both in meters. The start distance must be at least 0. The end distance must be finite and greater than the start distance.

```ts
icons.setDistanceFade({
  startMeters: 8500,
  endMeters: 10000,
  features: [{ id: 'vehicle', startMeters: 4250, endMeters: 5000 }],
});
```

In this example, points within 8,500 m of the camera retain their original opacity. At 9,250 m they have half that opacity, and at 10,000 m or beyond they're transparent. Only `vehicle` starts fading at 4,250 m and disappears at 5,000 m.

Distance includes the height difference between the camera and the point. As either moves, each view updates opacity based on the positions it is rendering. The same factor multiplies the individual opacities of linked images and leader lines at that point. Call `icons.setDistanceFade(null)` to disable distance fading.

## Draw text along a line

To display text along a road or shipping route, create an image of a horizontal text string and register it with `addIcon`. This example displays “Route” south of the square. The `width` and `height` are in CSS pixels on screen. The path must be long enough to fit the label's width.

```ts
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 64;
labelCanvas.height = 24;
const ink = labelCanvas.getContext('2d')!;
ink.font = '20px sans-serif';
ink.fillStyle = 'white';
ink.textAlign = 'center';
ink.textBaseline = 'middle';
ink.fillText('Route', 32, 12);
const caption = await data.addIcon({
  id: 'route-label', image: ink.getImageData(0, 0, 64, 24),
});
icons.setLineLabels([{
  image: caption, width: 64, height: 24,
  path: data.createLineLabelPath([
    { lng: -22, lat: -12 }, { lng: 0, lat: -15 }, { lng: 22, lat: -12 },
  ]),
}]);
```

A path label appears at the midpoint of the longest continuously visible segment on screen and turns to follow the bends in the path. Set `placement: 'fixed'` on a label to anchor it at the midpoint of the entire path you supplied. The label disappears if its center moves off screen or behind terrain. Set `rotation: 'viewport'` to keep the text horizontal with either placement.

You can display the path returned by `data.createLineLabelPath` in other views that share the same data. `setLineLabels` replaces all the path labels in that layer. Call `icons.setLineLabels([])` to clear them.

![A yellow arrow pointing right and the Japanese word for “route” following a path.](../../images/marker-and-label.png)

## Pick icons and labels

`map.pickSymbol({ x, y })` takes CSS pixels from the top left of the canvas. It returns the frontmost symbol in the last frame or `undefined`. `layerId` identifies the display. For `icon`, `id` is the point ID. For `line-label`, it is the label ID or, if omitted, the image ID. Use `sourceLayer` and `featureId` to inspect the original MVT feature.

Layers in the same `group` reserve space in descending `priority` order. The default is 0. Ties favor the top layer. Set `preferredId` to give one symbol precedence, omit it to restore normal order, or pass `null` to allow overlap.

```ts
map.setSymbolLayout('cities', { group: 'names', priority: 10 });
map.setSymbolLayout('towns', { group: 'names', preferredId: townId });
map.setSymbolLayout('towns', { group: 'names' });
map.setSymbolLayout('towns', null);
```
