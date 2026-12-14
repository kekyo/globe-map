// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Button from '@mui/material/Button';
import { version } from './generated/packageMetadata.ts';
import { openScene } from './scene.ts';
import { station, cities, startEnd, dayStart } from './server/simulator.ts';
import './style.css';

document.getElementById('brand')!.textContent =
  'globe-map ' + version + ' - Timeline';
const scene = await openScene();
const Panel = () => {
  const [time, setTime] = useState(0),
    [playing, play] = useState(false);
  const [mode, setMode] = useState('memory'),
    [stats, setStats] = useState(scene.client.stats),
    [error, setError] = useState('');
  const [show, setShow] = useState(true),
    [all, setAll] = useState(false),
    [track, setTrack] = useState(false);
  useEffect(() => {
    for (const view of [scene.latest, scene.past])
      view.setOptions(show, all, track);
  }, [show, all, track]);
  const { display } = scene.past;
  const cache = display.getCacheStats();
  const selected = display.getSelected(0);
  const simulation = scene.client.simulation;
  useEffect(() => {
    const timer = setInterval(() => setStats(scene.client.stats()), 250);
    return () => clearInterval(timer);
  }, []);
  const seek = (value: number) => {
    setTime(value);
    display.seek(value);
  };
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let start: number | undefined;
    const initial = time >= startEnd ? 0 : time;
    const next = (now: number) => {
      start ??= now;
      const target = Math.min(startEnd, initial + Math.round(now - start));
      if (display.getState().status === 'error') {
        play(false);
        return;
      }
      if (display.getState().status !== 'pending') seek(target);
      if (target >= startEnd && display.getState().requestedTime === target)
        play(false);
      else frame = requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
    return () => cancelAnimationFrame(frame);
  }, [playing, display]);
  const step = async (direction: 'next' | 'previous') => {
    play(false);
    try {
      setError('');
      const next = await display.getAdjacentRecordTime(time, direction);
      if (next !== null && scene.past.display === display) seek(next);
    } catch (reason) {
      if (scene.past.display === display) setError(String(reason));
    }
  };
  return (
    <>
      <div className="transport">
        <select
          aria-label="Provider"
          id="provider"
          value={mode}
          onChange={(e) => {
            play(false);
            setError('');
            const selection =
              e.target.value === 'memory' ? Math.max(0, time) : time;
            scene.select(e.target.value, selection);
            setTime(selection);
            setMode(e.target.value);
          }}
        >
          <option value="memory">In-memory</option>
          <option value="snapshot">External / Snapshot</option>
          <option value="window">External / Window</option>
          <option value="custom">External / Custom</option>
        </select>
        <Button id="previous" onClick={async () => await step('previous')}>
          Previous
        </Button>
        <Button id="play" variant="contained" onClick={() => play(!playing)}>
          {playing ? 'Pause' : 'Play'}
        </Button>
        <Button id="next" onClick={async () => await step('next')}>
          Next
        </Button>
        <input
          aria-label="Playback time"
          type="range"
          min={time < 0 ? dayStart : 0}
          max={Math.max(startEnd, time)}
          step={1}
          value={time}
          onChange={(e) => {
            play(false);
            seek(Number(e.target.value));
          }}
        />
        <output>{(time / 1000).toFixed(2)} s</output>
      </div>
      {mode !== 'memory' && (
        <div className="transport">
          <select
            aria-label="Playback viewpoint"
            id="viewpoint"
            defaultValue="0"
            onChange={(e) => {
              const presets = [
                { ...station, z: 4000 },
                { ...cities[0], z: 9000 },
                { ...cities[1], z: 9000 },
                { ...station, z: 18000000 },
                { ...cities[3], z: 20000 },
                { ...cities[4], z: 80000 },
                { ...station, z: 4000, pitch: 55, bearing: 70 },
              ];
              scene.past.map.setView({
                bearing: 0,
                pitch: 0,
                ...presets[Number(e.target.value)],
              });
            }}
          >
            {[
              'Nagoya',
              'Tokyo',
              'Brazil',
              'Globe',
              'Date line',
              'North pole',
              'Tilted',
            ].map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={show}
              onChange={(e) => setShow(e.target.checked)}
            />{' '}
            Tiles ({scene.latest.tileCount} / {scene.past.tileCount})
          </label>
          <label>
            <input
              id="world"
              type="checkbox"
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />{' '}
            All points
          </label>
          <label>
            <input
              type="checkbox"
              checked={track}
              onChange={(e) => setTrack(e.target.checked)}
            />{' '}
            Track Brazil
          </label>
          <Button onClick={() => scene.client.change('brazil')}>
            Move in Brazil
          </Button>
          <Button
            id="archive"
            onClick={() => {
              play(false);
              seek(dayStart + 4000);
            }}
          >
            −24 h
          </Button>
          <label>
            Delay (ms){' '}
            <input
              type="number"
              min={0}
              max={10000}
              defaultValue={simulation.delay}
              onChange={(e) => (simulation.delay = Number(e.target.value))}
            />
          </label>
          <label>
            <input
              type="checkbox"
              defaultChecked={simulation.reverse}
              onChange={(e) => (simulation.reverse = e.target.checked)}
            />
            Reorder
          </label>
          <label>
            <input
              type="checkbox"
              id="fail"
              defaultChecked={simulation.fail}
              onChange={(e) => (simulation.fail = e.target.checked)}
            />
            Fail reads
          </label>
          <label>
            <input
              type="checkbox"
              id="offline"
              defaultChecked={stats.offline}
              onChange={(e) => scene.client.setOffline(e.target.checked)}
            />{' '}
            Disconnect
          </label>
          <Button
            id="sample"
            onClick={() => {
              play(false);
              seek(2500);
            }}
          >
            2.5 s
          </Button>
          {(['late', 'correct', 'delete'] as const).map((kind) => (
            <Button
              key={kind}
              id={kind}
              onClick={() => scene.client.change(kind)}
            >
              {kind} 5 s
            </Button>
          ))}
          <Button
            id="pin"
            onClick={() => {
              play(false);
              if (display.getState().pinned) display.unpin();
              else if (display.getState().status === 'ready') display.pin();
            }}
          >
            {display.getState().pinned ? 'Unpin' : 'Pin'}
          </Button>
          <Button
            id="refresh"
            onClick={() => {
              scene.latest.display.refresh();
              display.refresh();
            }}
          >
            Refresh
          </Button>
          <output>
            {stats.subjects} subjects · {stats.updates} changes ·{' '}
            {stats.subscriptions} subscriptions · {stats.notifications}{' '}
            notifications ({stats.counts.join(' / ')}) · {stats.requests}{' '}
            requests · {stats.pending} pending · {stats.received} points ·{' '}
            {stats.bytes} B (JSON)
          </output>
          {mode !== 'custom' && (
            <output id="cache">
              Playback · {cache.reads} reads · {(cache.bytes / 1024).toFixed(1)}{' '}
              KiB cached ·{' '}
              {(
                (100 * cache.hits) /
                Math.max(1, cache.hits + cache.reads)
              ).toFixed(1)}
              % hits · {(cache.heapBytes / 1048576).toFixed(1)} MiB WASM heap
            </output>
          )}
          {selected && (
            <output id="detail">
              ID 0 · {selected.point.lng.toFixed(5)}° E · observed{' '}
              {selected.record.observedUtcTimeMs} ms
              {selected.record.interpolation &&
                ' · interpolated to ' +
                  selected.record.interpolation.endUtcTimeMs +
                  ' ms'}
            </output>
          )}
          <span role="alert">{error || display.getState().error?.message}</span>
        </div>
      )}
    </>
  );
};
const root = createRoot(document.getElementById('controls')!);
root.render(<Panel />);
const close = () => {
  root.unmount();
  scene.release();
};
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) close();
});
if (import.meta.hot) import.meta.hot.dispose(close);
