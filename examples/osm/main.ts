// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData, type Attribution, type ScreenPoint } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';
import { version } from './generated/packageMetadata.ts';
import { createMountainTerrain, mountains } from './mountain-terrain.ts';
import { terrariumCredits } from './terrarium.ts';

document.getElementById('version')!.textContent = version;
const canvas = document.querySelector<HTMLCanvasElement>('#globe')!;
const osmAttributions = [
  {
    text: '© OpenStreetMap contributors',
    url: 'https://www.openstreetmap.org/copyright',
  },
];

// Create GlobeData object
const data = await createGlobeData();

// Add raster/vector sources
const rasterSource = data.addSource({
  id: 'osm',
  type: 'raster-xyz',
  tilingScheme: 'web-mercator',
  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileSize: 256,
  minZoom: 0,
  maxZoom: 19,
  attributions: osmAttributions,
});
const vectorSource = data.addSource({
  id: 'osm-vector',
  type: 'mvt-xyz',
  tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
  // Use the OSM credit until the service supplies its TileJSON attribution.
  attributions: osmAttributions,
});

// Create GlobeMap object
const map = await data.createGlobeMap(canvas, {
  view: { lng: 120, lat: 30, z: 12_000_000, bearing: 0 },
  antialias: false,
  lighting: {
    mode: 'fixed',
    directionToLight: [-0.6, 0.6, 1],
    ambient: 0.25,
    softness: 0.2,
  },
});

// Adjust map view attributes
map.setView({ lng: 136.88515351281148, lat: 35.170400346340735 });
map.setGroundColor('#aad3df');

// Added layers
const rasterLayer = map.addLayer({
  id: 'osm-map',
  type: 'raster',
  source: rasterSource,
});
const fallbackHeightMeters = 5;
const vectorLayer = map.addLayer({
  id: 'osm-basemap',
  type: 'mvt',
  source: vectorSource,
  fallbackHeightMeters,
  fallbackHeightMode: 'density',
  visible: false, // Initially hide
});

// Setup page UI elements
const renderCredits = (
  target: HTMLElement,
  values: readonly Attribution[],
  separator: string
) => {
  target.replaceChildren();
  for (const { text, url } of values) {
    if (target.firstChild) target.append(separator);
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = text;
      link.target = '_blank';
      target.append(link);
    } else target.append(text);
  }
};
const credit = document.querySelector<HTMLElement>('#attribution')!;
const showCredits = () => renderCredits(credit, map.getAttributions(), ' ');
const stopCredits = map.on('attributionschange', showCredits);
showCredits();

const tileType = document.querySelector<HTMLSelectElement>('#tile-type')!;
const buildingOptions =
  document.querySelector<HTMLElement>('#building-options')!;
const heightNote = document.querySelector<HTMLElement>('#height-note')!;
const heights = document.querySelector<HTMLInputElement>('#building-heights')!;
const station = document.querySelector<HTMLButtonElement>('#station-view')!;
const shading = document.querySelector<HTMLInputElement>('#building-shading')!;
const overlay = document.querySelector<HTMLInputElement>('#label-overlay')!;
const shadows = document.querySelector<HTMLInputElement>('#cast-shadows')!;
const highQualityShadows = document.querySelector<HTMLInputElement>(
  '#high-quality-shadows'
)!;

const updateLighting = () => {
  map.setLabelDepthMode(overlay.checked ? 'overlay' : 'scene');
  vectorLayer.setBuildingMode(heights.checked ? 'extruded' : 'flat', {
    mode: 'feedback',
    durationMs: 500,
  });
  shading.disabled = shadows.disabled = !heights.checked;
  highQualityShadows.disabled = !heights.checked || !shadows.checked;
  map.setQuality({
    shadowQuality: highQualityShadows.checked ? 'high' : 'standard',
  });
  heightNote.textContent = heights.checked
    ? 'Missing heights use building density.'
    : 'Buildings are shown as flat footprints.';
  const lighting = map.getLighting();
  if (lighting.mode === 'none') return;
  map.setLighting({
    ...lighting,
    extrusionShading: heights.checked && shading.checked,
    shadowStrength:
      heights.checked && shadows.checked && tileType.value !== 'raster'
        ? 0.75
        : 0,
  });
};

const showTiles = () => {
  const mode = tileType.value;
  const vectorVisible = mode !== 'raster';
  buildingOptions.hidden = !vectorVisible;
  if (vectorVisible)
    vectorLayer.setTheme(mode === 'vector-dark' ? 'dark' : 'light');
  rasterLayer.setState({ visible: !vectorVisible });
  vectorLayer.setState({ visible: vectorVisible });
  updateLighting();
};

tileType.addEventListener('change', showTiles);
buildingOptions.addEventListener('change', updateLighting);
showTiles();

const listeners = new AbortController();
const events = { signal: listeners.signal };
const relief = document.querySelector<HTMLInputElement>('#terrain-heights')!;
const reliefStatus = document.querySelector<HTMLElement>('#terrain-status')!;
const reliefCredit = document.querySelector<HTMLElement>(
  '#terrain-attribution'
)!;
renderCredits(
  reliefCredit.querySelector('span')!,
  terrariumCredits.links,
  ' · '
);
const providers = reliefCredit.querySelector('ul')!;
for (const name of terrariumCredits.providers) {
  const item = document.createElement('li');
  item.textContent = name;
  providers.append(item);
}
const mountainView =
  document.querySelector<HTMLSelectElement>('#mountain-view')!;
const selection = document.querySelector<HTMLOutputElement>('#selection')!;
let mountainsInView: ReturnType<typeof createMountainTerrain> | undefined;
const showMountains = () => {
  if (!mountainsInView) {
    selection.value = selection.defaultValue;
    mountainsInView = createMountainTerrain(map, (message) => {
      if (reliefStatus.textContent !== message)
        reliefStatus.textContent = message;
    });
    relief.checked = true;
    reliefCredit.hidden = false;
  }
  return mountainsInView;
};
relief.addEventListener(
  'change',
  () => {
    if (relief.checked) showMountains();
    else {
      mountainsInView?.release();
      mountainsInView = undefined;
      selection.value = selection.defaultValue;
      mountainView.value = '';
      reliefCredit.hidden = true;
      reliefStatus.textContent = '';
    }
  },
  events
);
for (const mountain of mountains)
  mountainView.add(new Option(mountain.name, mountain.id));
mountainView.addEventListener(
  'change',
  () => {
    const mountain = mountains.find((item) => item.id === mountainView.value);
    if (!mountain) return;
    const ground = showMountains();
    map.setView(mountain.view);
    ground.prioritize(mountain.tiles);
    selection.value = selection.defaultValue;
    mountainView.value = mountain.id;
  },
  events
);
map.on('viewchange', () => {
  const preset = mountains.find((item) => item.id === mountainView.value);
  if (!preset) return;
  const target = map.getViewInterpolationState();
  if (
    target.lng.target !== preset.view.lng ||
    target.lat.target !== preset.view.lat ||
    target.z.target !== preset.view.z ||
    (target.bearing.target - preset.view.bearing) % 360 !== 0 ||
    target.pitch.target !== preset.view.pitch
  )
    mountainView.value = '';
});
station.addEventListener(
  'click',
  () =>
    map.setView({
      lng: 136.88515351281148,
      lat: 35.165800346340735,
      z: 420,
      bearing: 0,
      pitch: 48,
    }),
  events
);

const pointerPosition = (event: PointerEvent): ScreenPoint => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) * canvas.clientWidth) / rect.width,
    y: ((event.clientY - rect.top) * canvas.clientHeight) / rect.height,
  };
};
const inspect = (point: ScreenPoint) => {
  const vector = tileType.value !== 'raster';
  const symbol = vector ? map.pickSymbol(point) : undefined;
  // A station label and the building underneath can describe different features.
  const lines: string[] = [];
  if (symbol?.sourceLayer && symbol.featureId !== undefined) {
    const feature = map
      .getMvtFeatures(vectorSource)
      .getFeature(symbol.sourceLayer, symbol.featureId);
    if (feature) {
      lines.push(
        `Symbol · ${symbol.sourceLayer}`,
        `Symbol feature ID: ${symbol.featureId}`,
        JSON.stringify(
          feature.properties,
          (_, v) => (typeof v === 'bigint' ? String(v) : v),
          2
        )
      );
    }
  }
  const hit = vector ? vectorLayer.pickBuilding(point) : undefined;
  if (hit) {
    const feature = map
      .getMvtFeatures(vectorSource)
      .getFeature(hit.sourceLayer, hit.id);
    if (feature) {
      const attributes = feature.properties;
      const levels = hit.height;
      const height =
        heights.checked && levels
          ? `${Number(levels.roofMeters.toFixed(1))} m${levels.estimated ? ' (estimated)' : ''} · base ${levels.baseMeters} m`
          : 'Flat footprint';
      lines.push(
        `Building · ${hit.sourceLayer}`,
        `Footprint ID: ${hit.footprintId}`,
        `Tile feature ID: ${hit.id}`
      );
      if (feature.originalId !== undefined)
        lines.push(`Source ID: ${feature.originalId}`);
      lines.push(
        `Configured height: ${height}`,
        JSON.stringify(
          attributes,
          (_, value) => (typeof value === 'bigint' ? value.toString() : value),
          2
        )
      );
    }
  }
  vectorLayer.setBuildingHighlight(hit?.footprintId ?? null, '#fda630');
  if (lines.length) {
    selection.value = lines.join('\n');
    return;
  }
  const at = map.pickSurface(point);
  selection.value = at
    ? `Longitude ${at.lng.toFixed(5)}°\nLatitude ${at.lat.toFixed(5)}°\nSurface height ${at.z.toFixed(1)} m`
    : 'Space (no surface)';
};
// Enable mouse interactions and wait for confirmed single taps before picking.
const controls = attachPointerControls(map, canvas, {
  touch: { onTap: inspect },
});
let press: { id: number; x: number; y: number; dragged: boolean } | undefined;
const track = (event: PointerEvent) => {
  if (
    press?.id === event.pointerId &&
    Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
  )
    press.dragged = true;
};
canvas.addEventListener(
  'pointerdown',
  (event) => {
    if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0)
      press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        dragged: false,
      };
  },
  events
);
canvas.addEventListener(
  'pointermove',
  (event) => {
    for (const sample of event.getCoalescedEvents?.() ?? []) track(sample);
    track(event);
  },
  events
);
canvas.addEventListener(
  'pointerup',
  (event) => {
    if (press?.id !== event.pointerId) return;
    track(event);
    if (!press.dragged) inspect(pointerPosition(event));
    press = undefined;
  },
  { ...events, capture: true }
);
for (const type of ['pointercancel', 'lostpointercapture'] as const)
  canvas.addEventListener(
    type,
    (event) => {
      if (press?.id === event.pointerId) press = undefined;
    },
    events
  );
window.addEventListener(
  'blur',
  () => {
    press = undefined;
  },
  events
);

// Will discard globe-map related objects when page is discarded
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    listeners.abort();
    tileType.removeEventListener('change', showTiles);
    buildingOptions.removeEventListener('change', updateLighting);
    stopCredits();
    controls.release();
    mountainsInView?.release();
    map.release();
    data.release();
  }
});
