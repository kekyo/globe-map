// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  createGlobeData,
  getTimelineTiles,
  type TimelineArea,
  type PointTimelineState,
  type PointTimelineDisplay,
  type PointView,
} from 'globe-map';
import { createDemoProvider } from './providers/demo-provider.ts';
import { createClient } from './providers/server-client.ts';
import { createDemoTimelineSource } from './providers/demo-source.ts';
import { attachPointerControls } from 'globe-map/controls';
import { drawTiles } from './tiles.ts';
import {
  station,
  flightId,
  positions,
  startEnd,
  scheduledTime,
  interval,
} from './server/simulator.ts';

export const openScene = async () => {
  const data = await createGlobeData();
  const points = data.addSource({ type: 'points', id: 'vehicles' });
  const osm = data.addSource({
    id: 'osm',
    type: 'raster-xyz',
    tilingScheme: 'web-mercator',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileSize: 256,
    minZoom: 0,
    maxZoom: 19,
    attributions: [
      {
        text: '© OpenStreetMap contributors',
        url: 'https://www.openstreetmap.org/copyright',
      },
    ],
  });
  const symbol = document.createElement('canvas');
  symbol.width = symbol.height = 24;
  const pen = symbol.getContext('2d')!;
  pen.beginPath();
  pen.arc(12, 12, 10, 0, Math.PI * 2);
  pen.fillStyle = '#ff22ab';
  pen.fill();
  pen.strokeStyle = '#34143e';
  pen.lineWidth = 3;
  pen.stroke();
  const image = await data.addIcon({
    id: 'vehicle',
    image: pen.getImageData(0, 0, 24, 24),
  });
  const client = createClient();
  const remote = data.createPointTimelineProvider(
    createDemoTimelineSource(client)
  );
  const custom = createDemoProvider(data, client);
  const windows = data.createPointTimelineProvider(
    createDemoTimelineSource(client),
    { windowMs: 10000, maxBytes: 1024 * 1024 }
  );
  const record = () => {
    const budget = data.createPointLiveHistoryBudget(32 * 1024 * 1024);
    const history = data.createPointLiveHistory(
      { clock: 'event', retentionMs: 180000 },
      budget
    );
    const observe = (t: number) =>
      history.accept({
        receivedUtcTimeMs: t,
        eventUtcTimeMs: t,
        points: positions(t),
      });
    for (let t = 0; t <= startEnd; t = scheduledTime(t, 'next')) observe(t);
    let end = startEnd;
    const timer = window.setInterval(
      () => observe((end += interval)),
      interval
    );
    return {
      history,
      release: () => {
        clearInterval(timer);
        history.release();
        budget.release();
      },
    };
  };
  const open = async (id: string) => {
    const canvas = document.querySelector<HTMLCanvasElement>('#' + id)!;
    const map = await data.createGlobeMap(canvas, {
      view: { ...station, z: 4000, bearing: 0 },
      // Keep both maps usable without OES_shader_multisample_interpolation.
      antialias: false,
      cameraMotion: false,
    });
    const controls = attachPointerControls(map, canvas);
    map.addLayer({ id: 'streets', type: 'raster', source: osm });
    map.addLayer({
      id: 'pins',
      type: 'icons',
      source: points,
      style: { image, mode: 'billboard', width: 16, height: 16 },
    });
    const view = map.getPointView(points);
    const output = document.getElementById(id + '-time')!;
    const show = (state: PointTimelineState) => {
      const time = state.displayedTime;
      output.textContent =
        (time === null ? '—' : new Date(time).toISOString().slice(11, 19)) +
        ' · ' +
        state.status +
        ' · ' +
        state.count +
        (state.pinned
          ? state.stale
            ? ' · pinned (changed)'
            : ' · pinned'
          : '');
    };
    let display: PointTimelineDisplay;
    const overlay = document.createElement('canvas');
    overlay.className = 'overlay';
    canvas.after(overlay);
    let scoped = false,
      boundaries = true,
      all = false,
      track = false,
      frame = 0;
    let area: TimelineArea = { tiles: [], trackedIds: [] };
    const update = () => {
      frame = 0;
      const tiles = scoped
        ? all
          ? [
              { z: 0, x: 0, y: 0 },
              { z: 0, x: 1, y: 0 },
            ]
          : getTimelineTiles(map)
        : [];
      // Ground visibility does not bound the aircraft at the horizon.
      area = { tiles, trackedIds: track ? [flightId, 49] : [flightId] };
      if (scoped) display.setInterest(area);
      drawTiles(map, overlay, boundaries && !all ? tiles : []);
    };
    const refresh = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const offView = map.on('viewchange', refresh),
      offIdle = map.on('idle', refresh);
    const setOptions = (show: boolean, global: boolean, follow: boolean) => {
      boundaries = show;
      all = global;
      track = follow;
      refresh();
    };
    return {
      map,
      setOptions,
      get tileCount() {
        return area.tiles.length;
      },
      get display() {
        return display;
      },
      bind: (input: Parameters<PointView['createTimelineDisplay']>[0]) => {
        display = view.createTimelineDisplay(input, {
          interpolation: { maxGapMs: 10000 },
        });
        display.subscribe(show);
        scoped = 'createDisplay' in input;
        cancelAnimationFrame(frame);
        update();
      },
      release: () => {
        offView();
        offIdle();
        cancelAnimationFrame(frame);
        overlay.remove();
        controls.release();
        map.release();
      },
    };
  };
  const latest = await open('latest'),
    past = await open('past');
  let local: ReturnType<typeof record> | undefined;
  const select = (mode: string, time: number) => {
    const next = mode === 'memory' ? record() : undefined;
    const input =
      next?.history ??
      (mode === 'custom' ? custom : mode === 'window' ? windows : remote);
    latest.bind(input);
    past.bind(input);
    local?.release();
    local = next;
    latest.display.followLatest();
    past.display.seek(time);
  };
  select('memory', 0);
  return {
    latest,
    select,
    client,
    past,
    release: () => {
      past.release();
      latest.release();
      local?.release();
      client.release();
      data.release();
    },
  };
};
