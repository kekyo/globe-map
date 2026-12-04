// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { StrictMode, useLayoutEffect } from 'react';
import type { PointerControlsOptions } from 'globe-map/controls';
import { createRoot } from 'react-dom/client';
import {
  createGlobeData,
  type GlobeData,
  type GlobeMap,
  type PointCommands,
} from 'globe-map';
import {
  GlobeDataProvider,
  GlobeView,
  useGlobeSession,
  useGlobeData,
  usePointState,
  usePointSourceEffect,
} from 'globe-map/react';

const root = createRoot(document.querySelector('#root')!);
const maps: Record<string, GlobeMap | null> = {};
const changes: string[] = [];
const mismatchedScopes: string[] = [];
const clicks: string[] = [];
const commands: Record<string, PointCommands> = {};
const commits: Record<string, number> = {};
let version = 0,
  nestedOwned = false;
let external: GlobeData | undefined;
const shared = new URLSearchParams(location.search).has('shared');
const receiverStarts: Record<string, number> = {};
const receiverStops: Record<string, number> = {};
const Receiver = ({ name }: { name: string }) => {
  usePointSourceEffect(
    'vehicles',
    (input) => {
      receiverStarts[name] = (receiverStarts[name] ?? 0) + 1;
      commands[name] = input;
      return () => {
        receiverStops[name] = (receiverStops[name] ?? 0) + 1;
        delete commands[name];
      };
    },
    [version]
  );
  return null;
};
const PointValue = ({
  name,
  field,
}: {
  name: string;
  field: 'current' | 'attributes' | 'height';
}) => {
  const { status, snapshot } = usePointState('vehicles', 'car', [field]);
  const key = name + ' ' + field;
  useLayoutEffect(() => {
    commits[key] = (commits[key] ?? 0) + 1;
  });
  const value =
    field === 'current'
      ? snapshot?.current?.lng
      : field === 'height'
        ? snapshot?.height?.status
        : snapshot?.attributes?.label;
  return (
    <output>
      {key} {status} {String(value ?? 'missing')}
    </output>
  );
};
const Status = ({ name }: { name: string }) => {
  const session = useGlobeSession();
  const data = useGlobeData();
  useLayoutEffect(() => {
    if (session.map && session.map.data !== data) mismatchedScopes.push(name);
  }, [session.map, data, name]);
  return (
    <output>
      {name} {session.status}
    </output>
  );
};
let mode: 'initial' | 'hidden' | 'invalid' | 'again' = 'initial';
let interactive: boolean | PointerControlsOptions = true;
const render = () => {
  const view = (name: string, longitude: number) => (
    <GlobeView
      key={name === 'detail' ? mode : name}
      className="embedded-map"
      aria-label={name}
      onClick={(event) => clicks.push(name + ':' + event.currentTarget.tagName)}
      style={{ width: 200, height: 150 }}
      initialOptions={{
        antialias: false,
        verticalReference: shared && name === 'overview' ? 'fleet' : 'sphere',
        view: { lng: longitude, lat: 10, z: 800000, bearing: 0 },
      }}
      controls={name === 'detail' && interactive}
      onMapChange={(map) => {
        maps[name] = map;
        changes.push(name + (map ? ' ready' : ' closed'));
      }}
    >
      <Status name={name} />
      {!shared && <Receiver name={name} />}
      {shared && <PointValue name={name} field="height" />}
      <PointValue name={name} field="current" />
      <PointValue name={name} field="attributes" />
    </GlobeView>
  );
  root.render(
    <StrictMode>
      {shared ? (
        <GlobeDataProvider>
          <Receiver name="outer" />
          {mode !== 'hidden' && view('detail', 30)}
          {view('overview', 90)}
          <GlobeDataProvider value={nestedOwned ? undefined : external}>
            <Receiver name="inner" />
            {view('comparison', 0)}
          </GlobeDataProvider>
        </GlobeDataProvider>
      ) : (
        <>
          {mode !== 'hidden' && (
            <GlobeDataProvider key={mode}>
              {view('detail', mode === 'invalid' ? NaN : 30)}
            </GlobeDataProvider>
          )}
          <GlobeDataProvider>{view('overview', 90)}</GlobeDataProvider>
        </>
      )}
    </StrictMode>
  );
};
Object.assign(window, {
  scene: {
    maps,
    changes,
    clicks,
    commits,
    mismatchedScopes,
    receiverStarts,
    receiverStops,
    unmount: () => root.unmount(),
    ownNested: (owned: boolean) => {
      nestedOwned = owned;
      render();
    },
    commands,
    reconnect: () => {
      version++;
      render();
    },
    mode: (next: typeof mode) => {
      mode = next;
      render();
    },
    controls: (enabled: boolean | PointerControlsOptions) => {
      interactive = enabled;
      render();
    },
    wheel: (name: string, altKey = false) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        'canvas[aria-label="' + name + '"]'
      )!;
      const rect = canvas.getBoundingClientRect();
      const event = new WheelEvent('wheel', {
        cancelable: true,
        deltaY: -100,
        altKey,
        clientX: rect.left + rect.width * (altKey ? 0.8 : 0.5),
        clientY: rect.top + rect.height / 2,
      });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    },
  },
});
if (shared) external = await createGlobeData();
render();
