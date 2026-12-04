// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Direction of a time easing curve, independent of prediction mode. */
export type EasingMode = 'in' | 'out' | 'in-out';

/** Time weighting with optional preset coefficients. All coefficients must be finite.
 * @remarks Positive coefficients are required except for sigmoid.mid. */
export type InterpolationEasing =
  | {
      /** Identity curve. */
      readonly type: 'linear';
    }
  | {
      /** Power curve. */
      readonly type: 'ease';
      /** Default 3. */
      readonly power?: number;
      /** Default in-out. */
      readonly mode?: EasingMode;
    }
  | {
      /** Normalized exponential. */
      readonly type: 'exponential';
      /** Default 5. */
      readonly exponent?: number;
      /** Default in-out. */
      readonly mode?: EasingMode;
    }
  | {
      /** Fixed power. */
      readonly type: 'quadratic' | 'cubic';
      /** Default in-out. */
      readonly mode?: EasingMode;
    }
  | {
      /** Sinusoidal weighting. */
      readonly type: 'sine';
      /** Default 1; other amplitudes can jump at completion. */
      readonly amplitude?: number;
      /** Default in-out. */
      readonly mode?: EasingMode;
    }
  | {
      /** Damped oscillation. */
      readonly type: 'bounce';
      /** Rounded to at least one; default 3. */
      readonly bounces?: number;
      /** Positive, capped at 1 during evaluation; default 0.5. */
      readonly decay?: number;
    }
  | {
      /** Overshoots before arriving. */
      readonly type: 'back';
      /** Default 1.70158. */
      readonly overshoot?: number;
    }
  | {
      /** Normalized logistic curve. */
      readonly type: 'sigmoid';
      /** Positive steepness; default 10. */
      readonly k?: number;
      /** Finite center; default 0.5. */
      readonly mid?: number;
    };

/** Additive scalar path, independent of time easing. */
export interface InterpolationPath {
  /** Parabolic lift between the endpoints. */
  readonly type: 'arc';
  /** Nonnegative finite lift at the path midpoint, in the value's units. */
  readonly height: number;
}

/** Persistent settings reused by later value-only updates. */
export interface InterpolationOptions {
  /** Arrive at the input target, or predict one input delta beyond it. */
  readonly mode: 'feedback' | 'feedforward';
  /** Nonnegative finite milliseconds. Zero applies immediately and clears settings. */
  readonly durationMs: number;
  /** Time weighting; defaults to linear. */
  readonly easing?: InterpolationEasing;
  /** Optional scalar path. Positive lift uses eased progress clamped to 0..1.
   * Zero lift preserves ordinary interpolation, including easing overshoot.
   * Not supported by coupled great-circle coordinates. */
  readonly path?: InterpolationPath;
}

/** Initial value, applied immediately, with optional settings for later updates.
 * @typeParam T Value type. */
export type InitialValue<T> =
  | T
  | {
      /** Initial placement. */
      readonly value: T;
      /** Settings to retain. */
      readonly interpolation?: InterpolationOptions | null;
    };

/** Partial value/settings update; an empty object preserves the whole item.
 * @typeParam T Value type. */
export type ValueUpdate<T> =
  | T
  | {
      /** New input target; omitted for a settings-only change. */
      readonly value?: T;
      /** Settings; null clears them and immediately applies the last input target. */
      readonly interpolation?: InterpolationOptions | null;
    };

/** Immutable evaluated value and retained interpolation information.
 * @typeParam T Value type. */
export interface ValueState<T> {
  /** Effective value after range constraints. */
  readonly current: T;
  /** Last input, independent of the resolved endpoint. */
  readonly target: T;
  /** Last resolved endpoint, retained after completion. */
  readonly resolvedTarget: T;
  /** Settings retained for subsequent value-only updates. */
  readonly configuration: InterpolationOptions | undefined;
  /** Active interval, absent on completion. */
  readonly interpolation:
    | {
        /** Effective value at the command time. */
        readonly from: T;
        /** Unconstrained endpoint. */
        readonly to: T;
        /** Monotonic performance.now() time base. */
        readonly startTimeMs: number;
        /** Positive interval length in milliseconds. */
        readonly durationMs: number;
      }
    | undefined;
}
