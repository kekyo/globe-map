// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { createGlobeData, type PointTimelineState } from 'globe-map';
import { attachPointerControls } from 'globe-map/controls';
import { station, positions, startEnd, interval } from './server/simulator.ts';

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
  for (let t = 0; t <= startEnd; t += interval) observe(t);
  let end = startEnd;
  const timer = window.setInterval(() => observe((end += interval)), interval);
  const open = async (id: string) => {
    const canvas = document.querySelector<HTMLCanvasElement>('#' + id)!;
    const map = await data.createGlobeMap(canvas, {
      view: { ...station, z: 4000, bearing: 0 },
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
        state.count;
    };
    const display = view.createTimelineDisplay(history, {
      interpolation: { maxGapMs: 2000 },
    });
    display.subscribe(show);
    return {
      map,
      display,
      release: () => {
        controls.release();
        map.release();
      },
    };
  };
  const latest = await open('latest'),
    past = await open('past');
  latest.display.followLatest();
  past.display.seek(0);
  return {
    latest,
    past,
    release: () => {
      clearInterval(timer);
      past.release();
      latest.release();
      data.release();
    },
  };
};
