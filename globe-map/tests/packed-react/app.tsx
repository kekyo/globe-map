// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import type { GlobeMap } from 'globe-map';
import {
  GlobeDataProvider,
  GlobeView,
  useGlobeSession,
  usePointState,
} from 'globe-map/react';

const Details = () => {
  const session = useGlobeSession();
  const point = usePointState('vehicles', 1, ['attributes']);
  return (
    <output>
      {session.status} {point.snapshot?.attributes?.name ?? 'waiting'}
    </output>
  );
};

export const App = ({
  onMapChange,
}: {
  onMapChange?: (map: GlobeMap | null) => void;
}) => (
  <GlobeDataProvider>
    <GlobeView
      aria-label="Live globe"
      style={{ width: 240, height: 160 }}
      initialOptions={{
        antialias: false,
        view: { lng: 0, lat: 0, z: 1000000, bearing: 0 },
      }}
      onMapChange={onMapChange}
    >
      <Details />
    </GlobeView>
  </GlobeDataProvider>
);
