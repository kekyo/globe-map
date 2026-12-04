// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { releaseMethods } from './disposal.ts';
import type { CoordinateCore } from './core.ts';
import type { PointHeightContext } from './height-context.ts';
import { encodePointHeightPolicy } from './point-height-policy.ts';
import { createPointLiveProjectionEncoder } from './point-live-projection-input.ts';
import { writeValue } from './interpolation.ts';
import { pointLiveHandle } from './point-live-handle.ts';
import { pointInputTextBytes } from './point-scalar-input.ts';
import { readPointLiveRows } from './point-live-output.ts';
import type { PointLiveSelection } from './point-live-store-types.ts';
import type { PointLiveEvaluation } from './point-live-evaluation-types.ts';
import * as L from './layout.ts';
import type {
  PointLiveApplyResult,
  PointLivePreparation,
  PointLiveProjection,
  PointLiveOperation,
  PointLivePrepareOptions,
} from './point-live-projection-types.ts';

const axes = ['lng', 'lat', 'z'] as const;
const operations = {
  remove: L.REMOVE,
  add: L.ADD,
  update: L.UPDATE,
  replace: L.REPLACE,
} as const;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Own one native live projection and release its preparations before its source.
 * @param core Shared runtime. @param context Borrowed source height-token table.
 * @param source Native destination. @param active Checks the source lifetime.
 * @param released Unregisters this projection's cleanup.
 * @returns A source-bound projection; no source values change on construction. */
export const createPointLiveProjection = (
  core: CoordinateCore,
  context: PointHeightContext,
  source: number,
  active: () => void,
  released: (dispose: () => void) => void
): PointLiveProjection => {
  active();
  const encoder = createPointLiveProjectionEncoder(context);
  const preparations = new Set<() => void>();
  const owner = core.api.gm_live_projection_create(source);
  if (!owner) throw new Error('Live projection allocation failed.');
  let disposed = false;
  const usable = (): void => {
    active();
    if (disposed) throw new Error('Live projection has been disposed.');
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const release of preparations) release();
    core.api.gm_live_projection_destroy(owner);
    released(dispose);
  };
  const settings = (options: PointLivePrepareOptions) => {
    if (
      !record(options) ||
      !record(options.interpolation) ||
      Object.keys(options).some(
        (key) =>
          ![
            'interpolation',
            'heightPolicy',
            'snapshot',
            'timestampMs',
          ].includes(key)
      ) ||
      Object.keys(options.interpolation).some(
        (key) => !axes.includes(key as (typeof axes)[number])
      ) ||
      (Object.hasOwn(options, 'snapshot') &&
        typeof options.snapshot !== 'boolean') ||
      (Object.hasOwn(options, 'heightPolicy') &&
        options.heightPolicy === undefined)
    )
      throw new RangeError('Invalid live projection options.');
    const configuration = options as PointLivePrepareOptions;
    const snapshot = configuration.snapshot ?? false;
    if (typeof snapshot !== 'boolean')
      throw new RangeError('Invalid live projection snapshot flag.');
    const time =
      configuration.timestampMs === undefined
        ? performance.now()
        : configuration.timestampMs;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0)
      throw new RangeError(
        'Live projection time must be finite and nonnegative.'
      );
    const policy = encodePointHeightPolicy(context, configuration.heightPolicy);
    const configurations = new Uint8Array(3 * L.ITEM_SIZE),
      view = new DataView(configurations.buffer);
    for (let index = 0; index < axes.length; ++index) {
      const axis = axes[index];
      if (axis in configuration.interpolation)
        writeValue(view, index * L.ITEM_SIZE, {
          interpolation: configuration.interpolation[axis],
        });
    }
    return { snapshot, time, policy, configurations };
  };
  const writeInput = (
    configurations: Uint8Array,
    input: Uint8Array | undefined
  ): number => {
    // Caller-defined option/point getters can dispose the destination while encoding.
    usable();
    const bytes = configurations.length + (input?.length ?? 0);
    const pointer = core.api.gm_live_projection_reserve(owner, bytes);
    if (!pointer) throw new Error('Live projection input allocation failed.');
    // Inputs are independent of Wasm; reserve may detach its old memory.
    const destination = new Uint8Array(core.memory.buffer, pointer, bytes);
    destination.set(configurations);
    if (input) destination.set(input, configurations.length);
    // The raw-input byte counter already includes these settings; direct native
    // selections transfer only this common configuration, without point rows.
    core.meter?.work('liveProjectionConfigurationBytes', configurations.length);
    return bytes;
  };
  const own = (
    prepared: number,
    nativeInput: boolean
  ): PointLivePreparation => {
    if (!prepared) {
      const error = core.api.gm_live_projection_error(owner);
      throw error < 0
        ? new RangeError('Invalid live projection at index ' + (-error - 1))
        : error === 2
          ? new RangeError('Live preparation identity capacity exceeded.')
          : new Error('Live projection allocation or capacity limit exceeded.');
    }
    core.meter?.work(
      'liveProjectionPreparedPoints',
      core.doubles(core.api.gm_live_projection_info(prepared), 4)[0]
    );
    let retired = false;
    const release = (): void => {
      if (retired) return;
      retired = true;
      preparations.delete(release);
      core.api.gm_live_projection_discard(prepared);
    };
    preparations.add(release);
    return Object.freeze<PointLivePreparation>({
      apply: (operation: PointLiveOperation): PointLiveApplyResult => {
        usable();
        if (retired) throw new Error('Live preparation has been disposed.');
        const code = operations[operation];
        if (typeof code !== 'number')
          throw new RangeError('Unknown live publication operation.');
        const status = core.api.gm_live_projection_apply(prepared, code);
        if (status)
          throw status < 0
            ? new RangeError('Invalid live publication order or command.')
            : status === 2
              ? new RangeError(
                  'Live preparation was superseded or point generation capacity exceeded.'
                )
              : new Error('Live publication allocation failed.');
        const info = core.doubles(
          core.api.gm_live_projection_info(prepared),
          4
        );
        const count =
          info[operation === 'remove' ? 1 : operation === 'update' ? 3 : 2];
        return Object.freeze({
          count,
          changed:
            operation === 'replace'
              ? core.api.gm_state_changes(source) !== 0
              : count > 0,
        });
      },
      commitSelected: () => {
        usable();
        if (retired) throw new Error('Live preparation has been disposed.');
        if (!nativeInput)
          throw new RangeError(
            'Raw live input has no selected result to confirm.'
          );
        const status = core.api.gm_live_projection_commit_selected(prepared);
        if (status)
          throw new RangeError(
            status === 2
              ? 'Live preparation was superseded.'
              : 'Live selection confirmation requires completed, unconfirmed native input.'
          );
      },
      ...releaseMethods(release),
    });
  };
  const prepareNative = (
    value: PointLiveSelection | PointLiveEvaluation,
    kind: 'selection' | 'evaluation',
    options: PointLivePrepareOptions
  ): PointLivePreparation => {
    usable();
    const { snapshot, time, policy, configurations } = settings(options);
    const input = pointLiveHandle(value, core, context, kind);
    if (snapshot && !input.full)
      throw new RangeError(
        'A live snapshot requires complete selection membership.'
      );
    writeInput(configurations, undefined);
    const parameters = [
      owner,
      input.pointer,
      time,
      policy.flags,
      policy.placement,
      policy.unit,
      policy.reference,
      policy.correction,
    ] as const;
    return own(
      kind === 'selection'
        ? core.api.gm_live_projection_prepare_selection(
            ...parameters,
            Number(input.full),
            Number(snapshot)
          )
        : core.api.gm_live_projection_prepare_evaluation(
            ...parameters,
            Number(snapshot)
          ),
      true
    );
  };
  return Object.freeze<PointLiveProjection>({
    prepare: (changes, options) => {
      usable();
      const { snapshot, time, policy, configurations } = settings(options);
      const input = encoder.encode(changes);
      const bytes = writeInput(configurations, input);
      core.meter?.work('liveProjectionInputPoints', changes.length);
      core.meter?.work('liveProjectionInputBytes', bytes);
      return own(
        core.api.gm_live_projection_prepare(
          owner,
          bytes,
          time,
          policy.flags,
          policy.placement,
          policy.unit,
          policy.reference,
          policy.correction,
          Number(snapshot)
        ),
        false
      );
    },
    prepareSelection: (selection, options) =>
      prepareNative(selection, 'selection', options),
    prepareEvaluation: (evaluation, options) =>
      prepareNative(evaluation, 'evaluation', options),
    getSelected: (id) => {
      usable();
      if (
        typeof id !== 'string' &&
        (typeof id !== 'number' || !Number.isFinite(id))
      )
        throw new RangeError('Invalid live selection identity.');
      const text =
        typeof id === 'string' ? pointInputTextBytes(id) : new Uint8Array();
      const pointer = text.length
        ? core.api.gm_live_projection_reserve(owner, text.length)
        : 0;
      if (text.length && !pointer)
        throw new Error('Live selection query allocation failed.');
      if (text.length)
        new Uint8Array(core.memory.buffer, pointer, text.length).set(text);
      const output = core.api.gm_live_projection_query(
        owner,
        typeof id === 'number' ? 1 : 2,
        typeof id === 'number' ? id : 0,
        pointer,
        text.length
      );
      if (!output) {
        const error = core.api.gm_live_projection_error(owner);
        if (error < 0 || error === 2)
          throw new RangeError('Invalid live selection query or output size.');
        throw new Error('Live selection query allocation failed.');
      }
      return readPointLiveRows(core, context, output, 'projection')[0];
    },
    ...releaseMethods(dispose),
  });
};
