// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  createGlobeData,
  type GlobeMap,
  type ScreenPoint,
  type GlobeQuality,
  type WasmVariant,
  type IconImage,
  type PointCoordinateBatch,
  type PointUpdate,
  type IconFeatureUpdate,
} from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';
import {
  setCompanions,
  moveCompanions,
  resizeCompanions,
  zoomSizeScale,
} from './companions.ts';
import { createTimings } from './timings.ts';
import { createFleet, station } from './movement.ts';
import { registerSymbols } from './symbols.ts';
import { transition, type Settings } from './settings.ts';

const osmCredits = [
  {
    text: '© OpenStreetMap contributors',
    url: 'https://www.openstreetmap.org/copyright',
  },
];
const startView = {
  lng: station.lng,
  lat: station.lat - 0.0198,
  z: 2200,
  bearing: 0,
  pitch: 45,
};
const milliseconds = (value: number | null) =>
  value === null ? '—' : value.toFixed(1) + ' ms';
const rotationAlignment = (settings: Settings) => {
  if (!settings.autoRotate) return 'image';
  return settings.mode === 'billboard' ? 'bearing' : 'map';
};

export const createScene = async (
  canvas: HTMLCanvasElement,
  settings: Settings,
  wasm: WasmVariant,
  antialias: boolean
) => {
  const data = await createGlobeData({ wasm });
  const raster = data.addSource({
    id: 'osm',
    type: 'raster-xyz',
    tilingScheme: 'web-mercator',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attributions: osmCredits,
  });
  const vector = data.addSource({
    id: 'shortbread',
    type: 'mvt-xyz',
    tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
    attributions: osmCredits,
  });
  const points = data.addSource({ type: 'points', id: 'vehicles' });
  let map: GlobeMap;
  try {
    map = await data.createGlobeMap(canvas, {
      view: startView,
      cameraMotion: false,
      antialias,
    });
  } catch (error) {
    data.release();
    throw error;
  }
  const gl = canvas.getContext('webgl2')!;
  const driver = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(
    gl.getParameter(driver?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  );
  const bitmap = map.addLayer({
    type: 'raster',
    source: raster,
    id: 'streets',
    visible: settings.tile === 'raster',
  });
  const cartography = map.addLayer({
    type: 'mvt',
    source: vector,
    id: 'basemap',
    visible: settings.tile !== 'raster',
    theme: settings.tile === 'vector-dark' ? 'dark' : 'light',
    buildingMode: settings.buildingHeights ? 'extruded' : 'flat',
    fallbackHeightMeters: 5,
  });
  const symbols = await registerSymbols(data);
  const icons = map.addLayer({
    type: 'icons',
    source: points,
    id: 'vehicles',
    style: {
      image: symbols.arrows[0][0],
      mode: settings.mode,
      rotationAlignment: rotationAlignment(settings),
      sizeUnit: 'meters',
      width: 55,
      height: 99,
      anchor: [0.5, 0.72],
    },
  });
  let fleet = createFleet(0),
    batch: PointCoordinateBatch | undefined;
  let records: PointUpdate[] = [],
    previousLng = new Float64Array(0),
    previousLat = new Float64Array(0);
  let time = 0,
    previousTime = performance.now(),
    running = true,
    selected: number | undefined,
    pointer = '';
  let custom: IconImage | undefined,
    fileSequence = 0,
    movementTimer = 0;
  let config = { ...settings };
  const timings = createTimings(performance.now());
  let stats = 'Waiting for frames',
    report: Record<string, unknown> | undefined,
    ready = true;
  let notice = '';
  const duration = () => (config.hz === 1 ? 1000 : 250);
  const interpolation = () =>
    transition(config.interpolation, config.easing, duration());
  const imageFor = (id: number) =>
    custom ??
    symbols.arrows[id % 5][id === selected ? 2 : config.borders ? 1 : 0];
  const rotationSettings = () =>
    transition(config.rotateMode, config.rotateEase, duration());
  const linked = () =>
    setCompanions(icons, symbols, config, fleet.ids, time, map.getView().z);
  const pointImage = (id: number) => ({ id, image: imageFor(id) });
  const updateDistanceFade = () =>
    icons.setDistanceFade(
      config.lod
        ? {
            startMeters: 4250,
            endMeters: 5000,
            features: fleet.ids.map((id) => {
              const endMeters = 5000 + ((id * 7919) % 15001);
              return { id, startMeters: endMeters * 0.85, endMeters };
            }),
          }
        : null
    );
  const resizeFleet = (count: number) => {
    batch?.release();
    batch = undefined;
    const old = fleet;
    if (count < old.ids.length) {
      if (selected !== undefined && selected >= count) {
        map.setCameraTracking(null);
        selected = undefined;
      }
      points.remove(old.ids.slice(count));
    }
    fleet = createFleet(count);
    fleet.sample(time, config.movement);
    for (let first = old.ids.length; first < count; first += 2048) {
      const ids = fleet.ids.slice(first, first + 2048);
      points.add(
        ids.map((id) => ({
          id,
          lng: { value: fleet.lng[id], interpolation: interpolation() },
          lat: { value: fleet.lat[id], interpolation: interpolation() },
          z: 0,
        }))
      );
      icons.setFeatureStyles(
        ids.map((id) => ({
          ...pointImage(id),
          rotation: config.autoRotate
            ? fleet.heading(id)
            : config.primaryRotation,
        }))
      );
    }
    batch = points.createCoordinateBatch(fleet.ids);
    records = fleet.ids.map((id) => ({
      id,
      lng: fleet.lng[id],
      lat: fleet.lat[id],
    }));
    previousLng = fleet.lng.slice();
    previousLat = fleet.lat.slice();
    linked();
    if (config.lod) updateDistanceFade();
    timings.reset(performance.now());
  };
  const updateCamera = () =>
    map.setCameraTracking(
      selected === undefined || config.tracking === 'off'
        ? null
        : {
            source: points,
            id: selected,
            ...(config.tracking === 'heading' && { headingLayer: icons }),
          }
    );
  const select = (id: number | undefined) => {
    if (selected === id) return;
    const old = selected;
    selected = id;
    if (old !== undefined) icons.setFeatureStyles([pointImage(old)]);
    if (id !== undefined) icons.setFeatureStyles([pointImage(id)]);
    updateCamera();
  };
  const stopFrame = map.on('render', () => timings.frame(performance.now()));
  const onError = map.on('error', (error) => {
    notice = error.message;
  });
  const credits = document.getElementById('credits')!;
  const updateCredits = () =>
    credits.replaceChildren(
      ...map.getAttributions().map(({ text, url }) => {
        const element = url
          ? document.createElement('a')
          : document.createElement('span');
        if (element instanceof HTMLAnchorElement) {
          element.href = url!;
          element.target = '_blank';
          element.rel = 'noopener';
        }
        element.textContent = text;
        return element;
      })
    );
  const stopCredits = map.on('attributionschange', updateCredits);
  updateCredits();
  let sizeScale = 1;
  const updateSize = (altitude: number) => {
    const meters = config.sizing === 'meters';
    const scale = zoomSizeScale(config, altitude);
    if (sizeScale !== scale) {
      sizeScale = scale;
      resizeCompanions(icons, config, fleet.ids.length, altitude);
    }
    const width = (meters ? 55 : 22) * sizeScale;
    icons.setStyle({
      mode: config.mode,
      rotationAlignment: rotationAlignment(config),
      anchor: [
        0.5,
        config.primaryAnchor === 'center'
          ? 0.5
          : config.primaryAnchor === 'tip'
            ? 0.08
            : 0.72,
      ],
      sizeUnit: meters ? 'meters' : 'pixels',
      width,
      height: width * (config.elongated ? 1.8 : 1),
    });
  };
  const stopZoom = map.on('viewchange', ({ z }) => {
    if (zoomSizeScale(config, z) !== sizeScale) updateSize(z);
  });
  const wave = () => (Math.floor(time) % 2 ? 0.4 : 1);
  const update = () => {
    const now = performance.now();
    const dt = (now - previousTime) / 1000;
    previousTime = now;
    if (!config.speed) return;
    time += dt * config.speed;
    fleet.sample(time, config.movement);
    const styles: IconFeatureUpdate[] = [];
    const rotate = rotationSettings();
    const fade = transition('feedback', config.opacityEase, duration());
    const alpha = wave();
    if (config.method === 'objects')
      for (const id of fleet.ids)
        records[id] = { id, lng: fleet.lng[id], lat: fleet.lat[id] };
    if (config.autoRotate || config.opacity === 'wave')
      for (const id of fleet.ids) {
        const lng = fleet.lng[id],
          lat = fleet.lat[id];
        const dx = (lng - previousLng[id]) * Math.cos((lat * Math.PI) / 180),
          dy = lat - previousLat[id];
        if (!dx && !dy && config.opacity !== 'wave') continue;
        styles.push({
          id,
          ...(config.autoRotate && (dx || dy)
            ? {
                rotation: {
                  value: (Math.atan2(dx, dy) * 180) / Math.PI,
                  interpolation: rotate,
                },
              }
            : {}),
          ...(config.opacity === 'wave'
            ? { opacity: { value: alpha, interpolation: fade } }
            : {}),
        });
      }
    if (config.autoRotate) {
      previousLng.set(fleet.lng);
      previousLat.set(fleet.lat);
    }
    const start = performance.now();
    if (config.method === 'batch')
      batch!.update({ lng: fleet.lng, lat: fleet.lat }, now);
    else points.updateMany(records, now);
    const stop = performance.now();
    if (styles.length) icons.setFeatureStyles(styles, now);
    if (config.opacity === 'waveAll')
      icons.setState({ opacity: { value: alpha, interpolation: fade } }, now);
    if (config.companion === 'orbit')
      moveCompanions(icons, config, time, now, 'tick');
    if (ready) timings.update(start - now, stop - start);
  };
  const restart = () => {
    clearInterval(movementTimer);
    previousTime = performance.now();
    movementTimer = window.setInterval(update, 1000 / config.hz);
  };
  const background = () => {
    const show = config.tile === 'raster';
    notice = '';
    bitmap.setState({ visible: show });
    cartography.setState({ visible: !show });
    if (!show)
      cartography.setTheme(config.tile === 'vector-dark' ? 'dark' : 'light');
    timings.reset(performance.now());
  };
  resizeFleet(config.count);
  restart();
  const change = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    const previous = config;
    config = { ...config, [key]: value };
    if (key === 'count') resizeFleet(config.count);
    if (key === 'autoRotate' && config.autoRotate) {
      icons.setFeatureStyles(
        fleet.ids.map((id) => ({ id, rotation: fleet.heading(id) }))
      );
      previousLng.set(fleet.lng);
      previousLat.set(fleet.lat);
    }
    if (key === 'tile') background();
    if (key === 'buildingHeights')
      cartography.setBuildingMode(config.buildingHeights ? 'extruded' : 'flat');
    if (key === 'tracking') updateCamera();
    if (key === 'hz' || key === 'speed') restart();
    if (
      [
        'mode',
        'autoRotate',
        'elongated',
        'sizing',
        'limited',
        'primaryAnchor',
      ].includes(key)
    )
      updateSize(map.getView().z);
    if (
      [
        'childAnchor',
        'label',
        'leader',
        'origin',
        'childMode',
        'behind',
        'sizing',
      ].includes(key) ||
      (key === 'companion' &&
        (config.companion === 'hidden' || previous.companion === 'hidden'))
    )
      linked();
    else if (
      (key === 'childSpin' || key === 'childRotation' || key === 'companion') &&
      config.companion !== 'hidden'
    )
      moveCompanions(
        icons,
        config,
        time,
        performance.now(),
        key === 'companion' ? 'placement' : 'rotation'
      );
    if (
      (key === 'primaryRotation' || key === 'autoRotate') &&
      !config.autoRotate
    )
      icons.setFeatureStyles(
        fleet.ids.map((id) => ({
          id,
          rotation: {
            value: config.primaryRotation,
            interpolation: rotationSettings(),
          },
        }))
      );
    if (key === 'visible') icons.setState({ visible: config.visible });
    if (key === 'borders') icons.setFeatureStyles(fleet.ids.map(pointImage));
    if (key === 'opacity') {
      icons.setState({ opacity: { value: 1, interpolation: null } });
      icons.setFeatureStyles(
        fleet.ids.map((id) => ({
          id,
          opacity: { value: 1, interpolation: null },
        }))
      );
    }
    if (key === 'lod') updateDistanceFade();
    if (['interpolation', 'hz', 'easing'].includes(key)) {
      const axes = {
        lng: { interpolation: interpolation() },
        lat: { interpolation: interpolation() },
      };
      points.updateMany(fleet.ids.map((id) => ({ id, ...axes })));
    }
    stats = 'Waiting for frames';
    report = undefined;
    timings.reset(performance.now());
  };
  const pointerPosition = (event: PointerEvent): ScreenPoint => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const locate = ({ x, y }: ScreenPoint) => {
    const middle = map.unproject({ x, y });
    pointer = middle
      ? middle.lng.toFixed(5) + ', ' + middle.lat.toFixed(5)
      : 'Sky';
    if (!middle || !config.visible) return undefined;
    const area = [
      middle,
      ...[-16, 16]
        .flatMap((dx) =>
          [-16, 16].map((dy) => map.unproject({ x: x + dx, y: y + dy }))
        )
        .filter((p) => p !== null),
    ];
    const candidates = fleet.nearby(
      Math.min(...area.map((p) => p.lng)),
      Math.min(...area.map((p) => p.lat)),
      Math.max(...area.map((p) => p.lng)),
      Math.max(...area.map((p) => p.lat))
    );
    let best: number | undefined,
      limit = 16 * 16;
    for (let i = 0; i < candidates.length; i += 512) {
      const states = points.getPointStates(candidates.slice(i, i + 512));
      for (const state of states) {
        if (!state) continue;
        const p = map.project(state.current);
        if (!p) continue;
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d < limit) {
          limit = d;
          best = Number(state.id);
        }
      }
    }
    return best;
  };
  const controls = attachPointerControls(map, canvas, {
    touch: { onTap: (point) => select(locate(point)) },
  });
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let down: { x: number; y: number } | undefined;
  let hoverId: number | undefined;
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch') return;
      down = { x: e.clientX, y: e.clientY };
    },
    options
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType === 'touch') return;
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4)
        select(locate(pointerPosition(e)));
      down = undefined;
    },
    options
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const point = pointerPosition(e);
      if (e.pointerType !== 'touch' && config.hover && !down)
        hoverId = locate(point);
      else {
        const p = map.unproject(point);
        pointer = p ? p.lng.toFixed(5) + ', ' + p.lat.toFixed(5) : 'Sky';
        hoverId = undefined;
      }
    },
    options
  );
  return {
    getQuality: map.getQuality,
    setQuality: (patch: Partial<GlobeQuality>) => {
      map.setQuality(patch);
      timings.reset(performance.now());
      report = undefined;
    },
    change,
    select,
    reset: () => {
      select(undefined);
      map.setView(startView);
    },
    camera: (axis: 'z' | 'pitch' | 'bearing', value: number) =>
      map.setView({ [axis]: value }),
    fit: () => {
      select(undefined);
      map.setView({ ...station, z: 6500, bearing: 0, pitch: 0 });
    },
    replaceImage: async (file: File) => {
      const seq = ++fileSequence;
      const image = await createImageBitmap(file);
      try {
        if (!running || seq !== fileSequence) return;
        const next = await data.addIcon({ id: 'custom-' + seq, image });
        if (!running || seq !== fileSequence) {
          next.release();
          return;
        }
        const old = custom;
        custom = next;
        icons.setFeatureStyles(fleet.ids.map(pointImage));
        old?.release();
      } finally {
        image.close();
      }
    },
    status: () => {
      const now = performance.now();
      const view = map.getView();
      const renderer = map.getRenderingInfo();
      const source = config.tile === 'raster' ? raster : vector;
      if (ready === source.getState().loading) {
        ready = !ready;
        timings.reset(performance.now());
      }
      const sample = ready ? timings.sample(now) : undefined;
      if (!ready) {
        stats = 'Loading tiles';
        report = undefined;
      } else if (sample) {
        stats = [
          (sample.frames / sample.elapsed).toFixed(1) + ' FPS',
          (sample.updates / sample.elapsed).toFixed(1) + ' updates/s',
          fleet.ids.length.toLocaleString() + ' points/update',
          'API ' + milliseconds(sample.apiMedianMs),
          'prepare ' + milliseconds(sample.prepareMedianMs),
          'frame p95 ' + milliseconds(sample.frameP95Ms),
        ].join(' · ');
        report = {
          ...config,
          ...sample,
          view: map.getView(),
          quality: map.getQuality(),
          renderer,
          devicePixelRatio,
          browser: navigator.userAgent,
          gpu,
        };
      }
      const point =
        selected === undefined ? undefined : points.getPointState(selected);
      const details = point
        ? 'Point ' +
          selected +
          ' · ' +
          point.current.lng.toFixed(6) +
          ', ' +
          point.current.lat.toFixed(6) +
          ' → ' +
          point.target.lng.toFixed(6) +
          ', ' +
          point.target.lat.toFixed(6) +
          ' · ' +
          (icons.getFeatureStyle(selected!)?.rotation ?? 0).toFixed(1) +
          '°'
        : 'Click or tap an arrow';
      return {
        stats,
        canSave: report !== undefined,
        details,
        pointer: pointer + (hoverId !== undefined ? ' · Point ' + hoverId : ''),
        notice: source.getState().error?.message ?? notice,
        renderer,
        view,
      };
    },
    report: () => report,
    release: () => {
      running = false;
      clearInterval(movementTimer);
      listeners.abort();
      stopCredits();
      stopZoom();
      onError();
      stopFrame();
      controls.release();
      batch?.release();
      map.release();
      data.release();
    },
  };
};
export type Scene = Awaited<ReturnType<typeof createScene>>;
