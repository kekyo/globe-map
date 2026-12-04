// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import {
  GlobeDataProvider,
  GlobeView,
  useGlobeSession,
  usePointState,
  usePointSourceEffect,
} from '../src/react.tsx';

it('renders independently labelled canvases and adjacent loading children on the server', () => {
  const notify = vi.fn();
  const options = { view: { lng: 5, lat: 10, z: 5000, bearing: 0 } };
  const Status = () => <output>{useGlobeSession().status}</output>;
  const html = renderToString(
    <GlobeDataProvider>
      <GlobeView
        initialOptions={options}
        aria-label="Detail"
        controls
        onMapChange={notify}
      >
        <Status />
      </GlobeView>
      <GlobeView initialOptions={options} aria-label="Overview">
        <Status />
      </GlobeView>
    </GlobeDataProvider>
  );
  expect(html).toContain(
    '<canvas aria-label="Detail"></canvas><output>loading</output>'
  );
  expect(html).toContain(
    '<canvas aria-label="Overview"></canvas><output>loading</output>'
  );
  expect(notify).not.toHaveBeenCalled();
});

it('renders a point observer as unprepared without connecting an input during SSR', () => {
  const setup = vi.fn(() => () => {});
  const Details = () => {
    usePointSourceEffect('vehicles', setup, []);
    const result = usePointState('vehicles', 'car', ['current']);
    return <output>{result.status}</output>;
  };
  const html = renderToString(
    <GlobeDataProvider>
      <GlobeView
        initialOptions={{ view: { lng: 0, lat: 0, z: 5000, bearing: 0 } }}
      >
        <Details />
      </GlobeView>
    </GlobeDataProvider>
  );
  expect(html).toContain('<output>unprepared</output>');
  expect(setup).not.toHaveBeenCalled();
});

it('requires a data provider even for a single view', () => {
  expect(() =>
    renderToString(
      <GlobeView
        initialOptions={{ view: { lng: 0, lat: 0, z: 5000, bearing: 0 } }}
      />
    )
  ).toThrow(/GlobeDataProvider/);
});
