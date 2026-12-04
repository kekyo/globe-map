// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Button from '@mui/material/Button';
import type { GlobeQuality } from 'globe-map';
import { version } from './generated/packageMetadata.ts';
import { createScene, type Scene } from './scene.ts';
import { initialSettings, type Settings } from './settings.ts';
import './style.css';

const query = new URLSearchParams(location.search);
const variant = query.get('wasm');
const antialias = query.get('antialias') === '1';
const rendererUrl = (key: string, value: string) => {
  const url = new URL(location.href);
  url.searchParams.set(key, value);
  return url.href;
};
const initial = {
  ...initialSettings,
  ...(query.has('test') ? { count: 1, speed: 0 } : {}),
};
const modes = ['feedback', 'feedforward', 'off'];
const curves = [
  'linear',
  'ease',
  'quadratic',
  'cubic',
  'sine',
  'exponential',
  'bounce',
  'back',
  'sigmoid',
  'off',
];
const angles = [-135, -90, -45, 0, 45, 90, 135, 180];
const iconModes = ['surface', 'billboard', 'billboard-perspective'];
const panel = document.getElementById('overlay')!;
const root = createRoot(panel);

const Panel = ({ scene }: { scene: Scene }) => {
  const [s, set] = useState(initial),
    [status, setStatus] = useState(() => scene.status());
  const [error, setError] = useState('');
  useEffect(() => {
    const timer = setInterval(() => setStatus(scene.status()), 220);
    return () => clearInterval(timer);
  }, [scene]);
  const change = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    try {
      scene.change(key, value);
      set((previous) => ({ ...previous, [key]: value }));
      setError('');
    } catch (e) {
      setError(String(e));
    }
  };
  const choice = <K extends keyof Settings>(
    key: K,
    title: string,
    values: readonly (string | number)[],
    labels?: readonly string[],
    id = String(key)
  ) => (
    <label>
      {title}
      <select
        id={id}
        value={String(s[key])}
        onChange={(e) =>
          change(
            key,
            (typeof s[key] === 'number'
              ? Number(e.target.value)
              : e.target.value) as Settings[K]
          )
        }
      >
        {values.map((v, i) => (
          <option key={v} value={v}>
            {labels?.[i] ?? v}
          </option>
        ))}
      </select>
    </label>
  );
  const toggle = (key: keyof Settings, title: string) => (
    <label className="toggle">
      <input
        id={key}
        type="checkbox"
        checked={!!s[key]}
        onChange={(e) => change(key, e.target.checked)}
      />
      {title}
    </label>
  );
  const quality = scene.getQuality();
  const qualityChoice = <K extends keyof GlobeQuality>(
    key: K,
    title: string,
    values: readonly GlobeQuality[K][],
    labels?: readonly string[]
  ) => (
    <label>
      {title}
      <select
        id={key}
        value={String(quality[key])}
        onChange={(event) => {
          scene.setQuality({
            [key]: values[event.currentTarget.selectedIndex],
          });
          setStatus(scene.status());
        }}
      >
        {values.map((v, i) => (
          <option key={String(v)} value={String(v)}>
            {labels?.[i] ?? String(v)}
          </option>
        ))}
      </select>
    </label>
  );
  const cameraSlider = (
    axis: 'z' | 'pitch' | 'bearing',
    title: string,
    min: number,
    max: number
  ) => (
    <label>
      {title}
      <input
        aria-label={title}
        type="range"
        min={min}
        max={max}
        step={axis === 'z' ? 10 : 1}
        value={status.view[axis]}
        onChange={(e) => {
          scene.camera(axis, Number(e.target.value));
          setStatus(scene.status());
        }}
      />
    </label>
  );
  const save = () => {
    const report = scene.report();
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'many-icons.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const controls = (
    <>
      <header>
        <h1>
          <a href="https://github.com/kekyo/globe-map/" target="_blank">
            globe-map {version} - Many icons
          </a>
        </h1>
      </header>
      <section>
        {choice(
          'tile',
          'Basemap',
          ['raster', 'vector-dark', 'vector-light'],
          ['OSM raster', 'OSM vector · dark', 'OSM vector · light'],
          'tile-type'
        )}
        {s.tile !== 'raster' &&
          toggle('buildingHeights', 'Apply building heights')}
        <label>
          Active points
          <input
            id="count"
            type="number"
            min="1"
            max="100000"
            key={s.count}
            defaultValue={s.count}
            onBlur={(e) => {
              const n = Math.round(Number(e.target.value));
              if (Number.isFinite(n) && n >= 1 && n <= 100000 && n !== s.count)
                change('count', n);
              else e.target.value = String(s.count);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </label>
        <div className="presets">
          {[1000, 10000, 50000, 100000].map((n) => (
            <button
              key={n}
              aria-pressed={s.count === n}
              onClick={() => change('count', n)}
            >
              {n / 1000}k
            </button>
          ))}
        </div>
        {choice(
          'method',
          'Position API',
          ['batch', 'objects'],
          ['Coordinate batch', 'Feature objects']
        )}
        {choice('hz', 'Update frequency', [1, 10], ['1 Hz', '10 Hz'])}
        <div className="actions">
          <Button size="small" onClick={() => scene.fit()}>
            Fit fleet
          </Button>
          <Button size="small" disabled={!status.canSave} onClick={save}>
            Save metrics
          </Button>
        </div>
      </section>
      <details open>
        <summary>Movement</summary>
        {choice(
          'movement',
          'Path',
          ['random', 'linear'],
          ['Random walk', 'Linear loop']
        )}
        {choice(
          'speed',
          'Speed',
          [0, 0.25, 0.5, 1, 1.5, 2, 3],
          ['Paused', '0.25x', '0.5x', '1x', '1.5x', '2x', '3x']
        )}
        {choice('interpolation', 'Position', modes)}
        {choice('easing', 'Position easing', curves)}
        {toggle('autoRotate', 'Face direction of travel')}
        {!s.autoRotate &&
          choice('primaryRotation', 'Arrow heading (°)', angles)}
        {choice('rotateMode', 'Rotation', modes)}
        {choice('rotateEase', 'Rotation easing', curves)}
      </details>
      <details>
        <summary>Arrow appearance</summary>
        {toggle('visible', 'Show icons')}
        {choice('mode', 'Image plane', iconModes)}
        {choice('primaryAnchor', 'Arrow anchor', ['center', 'tail', 'tip'])}
        {toggle('elongated', 'Elongated arrow')}
        {toggle('borders', 'Outline')}
        {choice('sizing', 'Size unit', ['meters', 'pixels'])}
        {toggle('limited', 'Limit size at near and far zoom')}
        {toggle('lod', 'Fade with distance')}
        {choice(
          'opacity',
          'Opacity',
          ['show', 'wave', 'waveAll'],
          ['Show', 'Wave primary', 'Wave all']
        )}
        {choice('opacityEase', 'Opacity easing', curves)}
        <label>
          Arrow image
          <input
            type="file"
            accept="image/*"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file)
                try {
                  await scene.replaceImage(file);
                } catch (ex) {
                  setError(String(ex));
                }
            }}
          />
        </label>
      </details>
      <details>
        <summary>Linked image &amp; leader line</summary>
        {choice('companion', 'Placement', [
          'hidden',
          'center',
          'shift',
          'orbit',
        ])}
        {toggle('label', 'Show point ID')}
        {choice('childMode', 'Image plane', iconModes)}
        {choice('origin', 'Parent origin', ['anchor', 'center'])}
        {toggle('leader', 'Draw leader line')}
        {toggle('behind', 'Draw behind parent')}
        {choice('childAnchor', 'Child anchor', ['center', 'left'])}
        {toggle('childSpin', 'Rotate child around its anchor')}
        {choice('childRotation', 'Child rotation offset (°)', angles)}
        {choice('bearingMode', 'Orbit angle', modes)}
        {choice('bearingEase', 'Angle easing', curves)}
        {choice('distanceMode', 'Orbit radius', modes)}
        {choice('distanceEase', 'Radius easing', curves)}
      </details>
      <details open>
        <summary>Selection &amp; camera</summary>
        <output id="details">{status.details}</output>
        {choice(
          'tracking',
          'Follow',
          ['off', 'position', 'heading'],
          ['Off', 'Position', 'Position & heading']
        )}
        <div className="actions">
          <Button
            id="select-first"
            size="small"
            onClick={() => scene.select(0)}
          >
            Select first
          </Button>
          <Button size="small" onClick={() => scene.select(undefined)}>
            Clear
          </Button>
        </div>
        {toggle('hover', 'Inspect on hover')}
        <output>{status.pointer}</output>
        {cameraSlider('z', 'Altitude (m)', 100, 15000)}
        {cameraSlider('bearing', 'Bearing (°)', -180, 180)}
        {cameraSlider('pitch', 'Pitch (°)', 0, 80)}
        <output>
          {Math.round(status.view.z)} m · {status.view.bearing.toFixed(1)}°
          bearing · {status.view.pitch.toFixed(1)}° pitch
        </output>
        <Button size="small" onClick={() => scene.reset()}>
          Reset view
        </Button>
      </details>
      <details>
        <summary>Renderer</summary>
        <label>
          Wasm
          <select
            defaultValue={variant ?? 'auto'}
            onChange={(e) =>
              location.assign(rendererUrl('wasm', e.target.value))
            }
          >
            {['auto', 'scalar', 'simd'].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        <label className="toggle">
          <input
            id="antialias"
            type="checkbox"
            checked={antialias}
            onChange={(e) =>
              location.assign(
                rendererUrl('antialias', e.target.checked ? '1' : '0')
              )
            }
          />
          Antialiasing (MSAA, reload)
        </label>
        {qualityChoice(
          'renderScale',
          'Render scale',
          [0.5, 0.75, 1, 1.5, 2],
          ['50%', '75%', '100%', '150%', '200%']
        )}
        {qualityChoice(
          'maxPixelRatio',
          'Pixel ratio limit',
          [null, 1, 1.5, 2],
          ['Device', '1x', '1.5x', '2x']
        )}
        {qualityChoice(
          'textureFiltering',
          'Raster filtering',
          ['linear', 'trilinear'],
          ['Linear', 'Trilinear']
        )}
        {qualityChoice(
          'anisotropy',
          'Anisotropy',
          [1, 2, 4, 8, 16],
          ['1x', '2x', '4x', '8x', '16x']
        )}
        <output>
          Active backend · {status.renderer.wasm} · {status.renderer.width} x{' '}
          {status.renderer.height} px · MSAA{' '}
          {status.renderer.antialias ? 'on' : 'off'} ·{' '}
          {status.renderer.anisotropy}x anisotropy
        </output>
      </details>
    </>
  );
  return (
    <>
      <aside id="controls">{controls}</aside>
      <aside id="runtime" aria-label="Runtime status">
        <div className="metrics" id="performance">
          {status.stats}
        </div>
        {error || status.notice ? (
          <p role="status">{error || status.notice}</p>
        ) : null}
      </aside>
    </>
  );
};
try {
  const scene = await createScene(
    document.querySelector('canvas')!,
    initial,
    variant === 'scalar' || variant === 'simd' ? variant : 'auto',
    antialias
  );
  root.render(<Panel scene={scene} />);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    root.unmount();
    scene.release();
  };
  window.addEventListener(
    'pagehide',
    (e) => {
      if (!e.persisted) close();
    },
    { once: true }
  );
  if (import.meta.hot) import.meta.hot.dispose(close);
} catch (e) {
  root.render(
    <p id="controls" role="alert">
      Could not open the globe. {String(e)}
      {antialias && (
        <>
          {' '}
          <a href={rendererUrl('antialias', '0')}>
            Retry with antialiasing off
          </a>
        </>
      )}
    </p>
  );
}
