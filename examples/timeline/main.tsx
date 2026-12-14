// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Button from '@mui/material/Button';
import { version } from './generated/packageMetadata.ts';
import { openScene } from './scene.ts';
import { startEnd } from './server/simulator.ts';
import './style.css';

const scene = await openScene();
document.getElementById('brand')!.textContent = 'globe-map ' + version;
const Panel = () => {
  const [time, setTime] = useState(0),
    [playing, play] = useState(false);
  const { display } = scene.past;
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
      seek(target);
      if (target >= startEnd) play(false);
      else frame = requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  const step = async (direction: 'next' | 'previous') => {
    play(false);
    const next = await display.getAdjacentRecordTime(time, direction);
    if (next !== null) seek(next);
  };
  return (
    <>
      <div className="transport">
        <span>In-memory</span>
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
          min={0}
          max={startEnd}
          step={1}
          value={time}
          onChange={(e) => {
            play(false);
            seek(Number(e.target.value));
          }}
        />
        <output>{(time / 1000).toFixed(2)} s</output>
      </div>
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
