// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type {
  ComponentPropsWithoutRef,
  DependencyList,
  ReactElement,
  ReactNode,
} from 'react';
import { createGlobeData } from './index.ts';
import type {
  GlobeData,
  GlobeDataOptions,
  GlobeMap,
  GlobeOptions,
  PointCommands,
  PointField,
  PointId,
  PointObserver,
  PointSnapshot,
  PointSource,
} from './types.ts';
import {
  attachPointerControls,
  type PointerControls,
  type PointerControlsOptions,
} from './controls.ts';
import { resolveTouchOptions } from './touch-controls.ts';
import { leaseCanvas } from './react-canvas-lease.ts';

type DataSession =
  | { readonly status: 'loading'; readonly data: undefined }
  | { readonly status: 'ready'; readonly data: GlobeData }
  | {
      readonly status: 'error';
      readonly data: undefined;
      readonly error: unknown;
    };

const dataLoading: DataSession = { status: 'loading', data: undefined };
const DataContext = createContext<DataSession | undefined>(undefined);
const useDataSession = (): DataSession => {
  const session = useContext(DataContext);
  if (!session) throw new Error('A GlobeDataProvider is required.');
  return session;
};

/** Geographic dataset supplied by the nearest provider.
 * @returns The dataset once initialized. @throws Error outside a GlobeDataProvider. */
export const useGlobeData = (): GlobeData | undefined => useDataSession().data;

/** Configures ownership and sharing for descendant globe views. */
export interface GlobeDataProviderProps {
  /** Borrow a prepared dataset. Its creator retains ownership. */
  readonly value?: GlobeData;
  /** Initial options for a dataset owned by this provider. */
  readonly initialOptions?: GlobeDataOptions;
  /** Descendant data receivers and views. */
  readonly children?: ReactNode;
}

/** Supplies an independent dataset to descendant receivers and views after mount.
 * @param props Borrowed dataset or options for an owned one, and its consumers.
 * @returns Descendants within the dataset's scope. */
export const GlobeDataProvider = ({
  value,
  initialOptions,
  children,
}: GlobeDataProviderProps): ReactElement => {
  const options = useRef(initialOptions);
  const [owned, setOwned] = useState<DataSession>(dataLoading);
  const borrowed = useMemo<DataSession | undefined>(
    () => value && { status: 'ready', data: value },
    [value]
  );
  useEffect(() => {
    setOwned(dataLoading);
    if (value) return;
    let active = true;
    let data: GlobeData | undefined;
    const initialize = async (): Promise<void> => {
      try {
        data = await createGlobeData(options.current);
        if (active) setOwned({ status: 'ready', data });
        else data.release();
      } catch (error) {
        if (active) setOwned({ status: 'error', data: undefined, error });
      }
    };
    void initialize();
    return () => {
      active = false;
      data?.release();
    };
  }, [value]);
  return (
    <DataContext.Provider value={borrowed ?? owned}>
      {children}
    </DataContext.Provider>
  );
};

/** Readiness of the nearest GlobeView. Only a ready session exposes a live map. */
export type GlobeSession =
  | {
      /** Waiting for initial creation, or released on page exit. */
      readonly status: 'loading' | 'closed';
      /** No active map. */
      readonly map: undefined;
      /** No initialization error. */
      readonly error: undefined;
    }
  | {
      /** The globe can accept commands. Tile loading has its own idle event. */
      readonly status: 'ready';
      /** Map owned by this View. */
      readonly map: GlobeMap;
      /** No initialization error. */
      readonly error: undefined;
    }
  | {
      /** Map or initial control setup failed. */
      readonly status: 'error';
      /** No active map. */
      readonly map: undefined;
      /** Original initialization failure. */
      readonly error: unknown;
    };

const loading: GlobeSession = {
  status: 'loading',
  map: undefined,
  error: undefined,
};
const closed: GlobeSession = {
  status: 'closed',
  map: undefined,
  error: undefined,
};
const SessionContext = createContext<GlobeSession | undefined>(undefined);

/** Read this View's lifetime independently of camera or feature updates.
 * @returns The current session; server rendering and initial hydration return loading.
 * @throws Error outside a GlobeView. */
export const useGlobeSession = (): GlobeSession => {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useGlobeSession requires a GlobeView.');
  return session;
};

const absent = () => undefined;
const emptyPoint: PointObserver = {
  getSnapshot: absent,
  subscribe: () => absent,
};

// A source may be replaced under the same string ID, independently of any layer.
// React compares the source object and ignores changes to other registrations.
const usePointSource = (
  data: GlobeData | undefined,
  sourceId: string
): PointSource | undefined => {
  const subscribe = useCallback(
    (notify: () => void) => data?.on('sourceschange', notify) ?? absent,
    [data]
  );
  const read = useCallback(() => {
    const source = data?.getSource(sourceId);
    return source?.type === 'points' || source?.type === 'vector'
      ? source
      : undefined;
  }, [data, sourceId]);
  return useSyncExternalStore(subscribe, read, absent);
};

/** Selected native point fields within a single View. */
export interface GlobePointObservation {
  /** Ready when the point-capable source exists, even if the point is absent. */
  readonly status: 'unprepared' | 'ready' | 'error';
  /** Original map initialization failure when status is error. */
  readonly error: unknown;
  /** Shared immutable snapshot, or undefined until the point is available. */
  readonly snapshot: PointSnapshot | undefined;
}

/** Subscribe only to selected fields of one point within the nearest GlobeView.
 * @param sourceId ID of a point or vector source.
 * @param id String or numeric point identity.
 * @param fields Nonempty selection; order and duplicate fields do not affect subscriptions.
 * @returns Source readiness and the selected snapshot. */
export const usePointState = (
  sourceId: string,
  id: PointId,
  fields: readonly PointField[]
): GlobePointObservation => {
  const session = useGlobeSession();
  const data = useGlobeData();
  const source = usePointSource(data, sourceId);
  const selection = [...new Set(fields)].sort().join(',');
  // Callers may pass a fresh array each render. Equivalent selections share
  // the observer and its native registration.
  const observer = useMemo(
    () =>
      session.map && source
        ? session.map.getPointView(source).observePoint(id, fields)
        : emptyPoint,
    [session.map, source, id, selection]
  );
  const snapshot = useSyncExternalStore(
    observer.subscribe,
    observer.getSnapshot,
    absent
  );
  return {
    status:
      session.status === 'error'
        ? 'error'
        : observer !== emptyPoint
          ? 'ready'
          : 'unprepared',
    error: session.error,
    snapshot,
  };
};

/** Connect a receiver to the current generation of a point or vector source.
 * @param sourceId Source identity within the nearest data provider.
 * @param setup Starts receiving updates through the supplied commands and returns cleanup.
 * @param dependencies Fixed-length list of values captured by setup that require a new connection.
 * @returns Nothing. Old commands become inert before receiver cleanup. */
export const usePointSourceEffect = (
  sourceId: string,
  setup: (commands: PointCommands) => () => void,
  dependencies: DependencyList
): void => {
  const source = usePointSource(useGlobeData(), sourceId);
  useEffect(() => source?.connect(setup), [source, ...dependencies]);
};

/** Initial globe configuration and HTML canvas attributes. Size the surface with CSS. */
export interface GlobeViewProps extends Omit<
  ComponentPropsWithoutRef<'canvas'>,
  'children' | 'dangerouslySetInnerHTML' | 'width' | 'height'
> {
  /** Read once per mount. Use the map API to change an existing view. */
  readonly initialOptions: GlobeOptions;
  /** Attach default or customized pointer and touch controls. Defaults to false. */
  readonly controls?: boolean | PointerControlsOptions;
  /** Receives the borrowed map on readiness and null on release. A new callback
   * receives future transitions. The View owns disposal. */
  readonly onMapChange?: (map: GlobeMap | null) => void;
  /** Descendants sharing this map, rendered alongside the canvas. */
  readonly children?: ReactNode;
}

/** Mount an independently owned globe and provide its session to descendants.
 * @param props Initial options, controls, notifications, children and canvas attributes.
 * @returns The canvas and its siblings within this map's context.
 * @remarks WebGL and Wasm initialize after mount. A persisted page retains its map. */
export const GlobeView = ({
  initialOptions,
  controls = false,
  onMapChange,
  children,
  ...attributes
}: GlobeViewProps): ReactElement => {
  const dataset = useDataSession();
  const [session, setSession] = useState<GlobeSession>(loading);
  const options = useRef(initialOptions);
  const canvas = useRef<HTMLCanvasElement>(null);
  const settings = useRef({ controls, onMapChange });
  const configure = useRef<
    ((enabled: boolean | PointerControlsOptions) => void) | undefined
  >(undefined);
  useLayoutEffect(() => {
    settings.current = { controls, onMapChange };
    configure.current?.(controls);
  }, [controls, onMapChange]);

  useEffect(() => {
    if (dataset.status !== 'ready') {
      setSession(
        dataset.status === 'error'
          ? { status: 'error', map: undefined, error: dataset.error }
          : loading
      );
      return;
    }
    const surface = canvas.current!;
    const page = surface.ownerDocument.defaultView;
    setSession(loading);
    const lease = leaseCanvas(
      surface,
      () => dataset.data.createGlobeMap(surface, options.current),
      (map) => {
        let input: PointerControls | undefined;
        let bindings: PointerControlsOptions['modifiers'];
        let touch: ReturnType<typeof resolveTouchOptions> | undefined;
        const setControls = (
          enabled: boolean | PointerControlsOptions
        ): void => {
          const options = typeof enabled === 'object' ? enabled : undefined;
          const next = options?.modifiers;
          const previous = touch;
          touch = resolveTouchOptions(options?.touch);
          if (
            input &&
            enabled &&
            previous?.mode === touch.mode &&
            previous.zoom === touch.zoom &&
            previous.rotate === touch.rotate &&
            previous.pitch === touch.pitch &&
            previous.rotationThreshold === touch.rotationThreshold &&
            previous.doubleTapZoom === touch.doubleTapZoom &&
            next?.rotateDrag === bindings?.rotateDrag &&
            next?.pitchDrag === bindings?.pitchDrag &&
            next?.altitudeWheel === bindings?.altitudeWheel
          )
            return;
          input?.release();
          input = undefined;
          if (enabled)
            input = attachPointerControls(map, surface, {
              modifiers: next,
              // Keep captures and pending taps across renders with new callback identities.
              touch: { ...touch, onTap: (point) => touch?.onTap?.(point) },
            });
          bindings = next;
        };
        setControls(settings.current.controls);
        configure.current = setControls;
        const detach = (): void => {
          configure.current = undefined;
          try {
            input?.release();
          } finally {
            settings.current.onMapChange?.(null);
          }
        };
        try {
          setSession({ status: 'ready', map, error: undefined });
          settings.current.onMapChange?.(map);
        } catch (error) {
          detach();
          throw error;
        }
        return detach;
      },
      (error) => setSession({ status: 'error', map: undefined, error })
    );
    const release = (): void => {
      try {
        lease.dispose();
      } finally {
        setSession(closed);
      }
    };
    const hide = (event: PageTransitionEvent): void => {
      // A page retained by the back/forward cache resumes with the same map.
      if (!event.persisted) release();
    };
    page?.addEventListener('pagehide', hide);
    return () => {
      page?.removeEventListener('pagehide', hide);
      release();
    };
  }, [dataset]);
  return (
    <SessionContext.Provider
      value={
        session.status === 'ready' && session.map.data !== dataset.data
          ? loading
          : session
      }
    >
      <canvas {...attributes} ref={canvas} />
      {children}
    </SessionContext.Provider>
  );
};
