// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import { scalar, simd } from '../wasm/assets.mjs';
import type { WasmVariant } from './types.ts';
import { instrumentExports } from './measurement.ts';
import type { Meter } from './measurement.ts';

/** Identifies recoverable allocation and geometry work limits in optional render detail. */
export const geometryLimit = Symbol('geometry limit');

// ABI pointers are byte offsets in this instance's memory. Recreate views after
// any allocating call; memory growth detaches every previously borrowed view.
type CoreExports = Readonly<{
  gm_vector_observe: (resetPeak: number) => number;
  gm_vector_create: (vertices: number, paths: number) => number;
  gm_vector_coordinates: (owner: number) => number;
  gm_vector_paths: (owner: number) => number;
  gm_vector_path_offsets: (owner: number) => number;
  gm_vector_project: (
    owner: number,
    z: number,
    x: number,
    y: number,
    extent: number
  ) => number;
  gm_vector_edge_flags: (owner: number) => number;
  gm_vector_metadata: (owner: number, bytes: number) => number;
  gm_vector_build: (owner: number, features: number) => number;
  gm_vector_extrusion_face: (
    owner: number,
    index: number,
    clip: number,
    output: number
  ) => number;
  gm_vector_extrusion_faces: (
    owner: number,
    first: number,
    capacity: number,
    clip: number,
    output: number
  ) => number;
  gm_vector_output_create: () => number;
  gm_vector_output_destroy: (output: number) => void;
  gm_vector_select: (
    owner: number,
    output: number,
    west: number,
    north: number,
    span: number,
    margin: number,
    mode: number
  ) => number;
  gm_vector_packet: (output: number) => number;
  gm_vector_select_fills: (
    owner: number,
    output: number,
    west: number,
    north: number,
    span: number,
    features: number
  ) => number;
  gm_vector_destroy: (owner: number) => void;
  gm_time_marks_plan: (
    start: number,
    end: number,
    width: number,
    output: number
  ) => number;
  gm_time_marks_label_width: (
    text: number,
    length: number,
    width: number,
    output: number
  ) => number;
  gm_time_marks_layout: (
    start: number,
    end: number,
    width: number,
    now: number,
    candidates: number,
    count: number,
    text: number,
    textLength: number,
    nowOffset: number,
    nowLength: number,
    output: number,
    capacity: number
  ) => number;
  gm_time_playback_start: (
    start: number,
    end: number,
    present: number,
    current: number,
    output: number
  ) => number;
  gm_time_playback_advance: (
    anchorUtc: number,
    anchorClock: number,
    now: number,
    speed: number,
    end: number,
    output: number
  ) => number;
  gm_elevation_acquisition_create: (settings: number) => number;
  gm_elevation_acquisition_update_requests: (
    owner: number,
    requests: number,
    display: number
  ) => number;
  gm_elevation_acquisition_update_tiles: (
    owner: number,
    tiles: number,
    count: number,
    limited: number
  ) => number;
  gm_elevation_acquisition_pump: (owner: number) => number;
  gm_elevation_acquisition_command: (owner: number) => number;
  gm_elevation_acquisition_start: (owner: number, id: number) => number;
  gm_elevation_acquisition_ack: (
    owner: number,
    operation: number,
    id: number
  ) => number;
  gm_elevation_acquisition_success: (
    owner: number,
    id: number,
    samples: number
  ) => number;
  gm_elevation_acquisition_missing: (owner: number, id: number) => number;
  gm_elevation_acquisition_failure: (
    owner: number,
    id: number,
    nonempty: number
  ) => number;
  gm_elevation_acquisition_settle: (owner: number, id: number) => number;
  gm_elevation_acquisition_retry: (owner: number) => number;
  gm_elevation_acquisition_create_tiles: (
    owner: number,
    previous: number,
    generation: number
  ) => number;
  gm_elevation_acquisition_info: (owner: number) => number;
  gm_elevation_acquisition_destroy: (owner: number) => void;
  gm_elevation_tiles_create: (
    previous: number,
    width: number,
    height: number,
    scheme: number,
    location: number,
    xyz: number,
    bounds: number,
    inputs: number,
    count: number
  ) => number;
  gm_elevation_tiles_step: (owner: number, maxSamples: number) => number;
  gm_elevation_tiles_info: (owner: number) => number;
  gm_elevation_tiles_tile_info: (owner: number, index: number) => number;
  gm_elevation_tiles_samples: (owner: number, index: number) => number;
  gm_elevation_tiles_clone_grid: (owner: number, index: number) => number;
  gm_elevation_tiles_destroy: (owner: number) => void;
  gm_elevation_halo_create: (slots: number) => number;
  gm_elevation_halo_step: (job: number, maxSamples: number) => number;
  gm_elevation_halo_info: (job: number) => number;
  gm_elevation_halo_take: (job: number) => number;
  gm_elevation_halo_destroy: (job: number) => void;
  gm_elevation_normalize_bounds: (
    minimum: number,
    maximum: number,
    model: number
  ) => number;
  gm_elevation_normalize_grid_create: (
    samples: number,
    width: number,
    height: number,
    scheme: number,
    location: number,
    halo: number,
    bounds: number,
    minimum: number,
    maximum: number,
    model: number
  ) => number;
  gm_elevation_model_create: (
    width: number,
    height: number,
    scheme: number,
    location: number,
    halo: number,
    bounds: number
  ) => number;
  /** Retains completed samples in a correction model without payload copy.
   * @param samples Same-heap completed samples. @param width Interior columns.
   * @param height Interior rows. @param scheme Projection enum.
   * @param location Sample-placement enum. @param halo Stored border cells.
   * @param bounds Borrowed double[4] geographic bounds.
   * @returns Owned completed model, or zero for invalid input/reference/OOM. */
  gm_elevation_model_from_samples: (
    samples: number,
    width: number,
    height: number,
    scheme: number,
    location: number,
    halo: number,
    bounds: number
  ) => number;
  gm_elevation_model_input_values: (model: number) => number;
  gm_elevation_model_input_mask: (model: number) => number;
  gm_elevation_model_step: (model: number, maxSamples: number) => number;
  gm_elevation_model_values: (model: number) => number;
  gm_elevation_model_mask: (model: number) => number;
  gm_elevation_model_info: (model: number) => number;
  gm_elevation_model_retain: (model: number) => number;
  gm_elevation_model_release: (model: number) => void;
  gm_elevation_model_compare_create: (a: number, b: number) => number;
  gm_elevation_model_compare_step: (job: number, maxSamples: number) => number;
  gm_elevation_model_compare_info: (job: number) => number;
  gm_elevation_model_compare_destroy: (job: number) => void;
  gm_elevation_model_observe: (enabled: number) => number;
  gm_elevation_model_memory: () => number;
  gm_elevation_model_reset_peaks: () => void;
  gm_elevation_normalize_create: (
    samples: number,
    minimum: number,
    maximum: number
  ) => number;
  gm_elevation_normalize_step: (job: number, maxSamples: number) => number;
  gm_elevation_normalize_info: (job: number) => number;
  gm_elevation_normalize_take: (job: number) => number;
  gm_elevation_normalize_destroy: (job: number) => void;
  gm_elevation_png_create: (
    width: number,
    height: number,
    length: number,
    encoding: number
  ) => number;
  gm_elevation_png_input: (decoder: number) => number;
  gm_elevation_png_parse_step: (decoder: number, maxBytes: number) => number;
  gm_elevation_png_idat: (decoder: number, index: number) => number;
  gm_elevation_png_encoded: (decoder: number) => number;
  gm_elevation_png_scratch: (decoder: number) => number;
  gm_elevation_png_begin_chunk: (decoder: number, length: number) => number;
  gm_elevation_png_filter_step: (
    decoder: number,
    bytes: number,
    length: number,
    maxBytes: number,
    maxSamples: number
  ) => number;
  gm_elevation_png_finish: (decoder: number) => number;
  gm_elevation_png_info: (decoder: number) => number;
  gm_elevation_png_take: (decoder: number) => number;
  gm_elevation_png_destroy: (decoder: number) => void;
  gm_elevation_json_create: (length: number) => number;
  gm_elevation_json_input: (decoder: number) => number;
  gm_elevation_json_step: (
    decoder: number,
    maxBytes: number,
    maxSamples: number
  ) => number;
  gm_elevation_json_info: (decoder: number) => number;
  gm_elevation_json_reference: (decoder: number) => number;
  gm_elevation_json_take: (decoder: number) => number;
  gm_elevation_json_destroy: (decoder: number) => void;
  gm_elevation_digest_create: (samples: number, length: number) => number;
  gm_elevation_digest_input: (job: number) => number;
  gm_elevation_digest_step: (job: number, maxBytes: number) => number;
  gm_elevation_digest_info: (job: number) => number;
  gm_elevation_digest_result: (job: number) => number;
  gm_elevation_digest_destroy: (job: number) => void;
  gm_elevation_txt_create: (
    width: number,
    height: number,
    length: number
  ) => number;
  gm_elevation_txt_input: (decoder: number) => number;
  gm_elevation_txt_step: (
    decoder: number,
    maxBytes: number,
    maxSamples: number
  ) => number;
  gm_elevation_txt_info: (decoder: number) => number;
  gm_elevation_txt_take: (decoder: number) => number;
  gm_elevation_txt_destroy: (decoder: number) => void;
  gm_elevation_samples_info: (samples: number) => number;
  gm_elevation_samples_values: (samples: number) => number;
  gm_elevation_samples_mask: (samples: number) => number;
  gm_elevation_samples_retain: (samples: number) => number;
  gm_elevation_samples_release: (samples: number) => void;
  gm_elevation_observe: (enabled: number) => number;
  gm_elevation_memory: () => number;
  gm_elevation_reset_peaks: () => void;
  gm_live_budget_create: (bytes: number) => number;
  gm_live_budget_error: (budget: number) => number;
  gm_live_budget_info: (budget: number) => number;
  gm_live_budget_drain: (budget: number) => number;
  gm_live_budget_release: (budget: number) => void;
  gm_live_history_create: (
    budget: number,
    clock: number,
    retention: number,
    bytes: number,
    tolerance: number,
    validTime: number,
    interval: number
  ) => number;
  gm_live_history_reserve: (history: number, bytes: number) => number;
  gm_live_history_accept: (
    history: number,
    bytes: number,
    flags: number
  ) => number;
  gm_live_history_error: (history: number) => number;
  gm_live_history_input_error: (history: number) => number;
  gm_live_history_budget: (history: number) => number;
  gm_live_history_clock: (history: number, clock: number) => number;
  gm_live_history_limits: (
    history: number,
    retention: number,
    bytes: number,
    validTime: number
  ) => number;
  gm_live_history_gap: (
    history: number,
    reason: number,
    length: number,
    boundary: number
  ) => number;
  gm_live_history_recording: (history: number, enabled: number) => number;
  gm_live_history_resume: (history: number) => number;
  gm_live_history_reset: (history: number) => number;
  gm_live_history_select: (
    history: number,
    age: number,
    changes: number,
    reset: number
  ) => number;
  gm_live_history_info: (history: number) => number;
  gm_live_history_summary: (history: number) => number;
  gm_live_history_generation_range: (
    history: number,
    generation: number
  ) => number;
  gm_live_history_projection_info: (history: number) => number;
  gm_live_history_evaluate: (
    history: number,
    time: number,
    age: number,
    generation: number,
    maxGap: number
  ) => number;
  gm_live_history_current: (
    history: number,
    time: number,
    age: number,
    maxGap: number
  ) => number;
  gm_live_history_pin: (
    history: number,
    time: number,
    age: number,
    generation: number,
    maxGap: number
  ) => number;
  gm_live_history_unpin: (history: number) => number;
  gm_live_history_pinned: (history: number) => number;
  gm_live_history_pin_info: (history: number) => number;
  gm_live_history_generation: (history: number) => number;
  gm_live_history_ranges: (history: number) => number;
  gm_live_history_gaps: (history: number) => number;
  gm_live_history_times: (history: number, generation: number) => number;
  gm_live_history_adjacent: (
    history: number,
    time: number,
    direction: number,
    generation: number
  ) => number;
  gm_live_history_contains: (
    history: number,
    type: number,
    value: number,
    text: number,
    length: number,
    generation: number
  ) => number;
  gm_live_history_close: (history: number) => number;
  gm_live_history_destroy: (history: number) => void;
  gm_live_history_observe: (enabled: number) => number;
  gm_live_history_memory: () => number;
  gm_live_log_observe: (enabled: number) => number;
  gm_live_log_memory: () => number;
  gm_live_snapshot_memory: () => number;
  gm_live_snapshot_observe: (enabled: number) => number;
  gm_live_times_memory: () => number;
  gm_live_times_observe: (enabled: number) => number;
  gm_live_coverage_memory: () => number;
  gm_live_coverage_observe: (enabled: number) => number;
  gm_live_evaluation_memory: () => number;
  gm_live_evaluation_observe: (enabled: number) => number;
  gm_live_evaluation_info: (evaluation: number) => number;
  gm_live_evaluation_bytes: (evaluation: number) => bigint;
  gm_live_evaluation_read: (
    evaluation: number,
    first: number,
    count: number
  ) => number;
  gm_live_evaluation_error: (evaluation: number) => number;
  gm_live_evaluation_destroy: (evaluation: number) => void;
  gm_live_store_create: (
    retention: number,
    futureTolerance: number,
    validTime: number
  ) => number;
  gm_live_store_reserve: (store: number, bytes: number) => number;
  gm_live_store_accept: (store: number, bytes: number) => number;
  gm_live_store_error: (store: number) => number;
  gm_live_store_info: (store: number) => number;
  gm_live_store_select: (
    store: number,
    clock: number,
    age: number,
    changes: number,
    reset: number
  ) => number;
  gm_live_store_query: (
    store: number,
    clock: number,
    type: number,
    value: number,
    text: number,
    length: number,
    age: number
  ) => number;
  gm_live_selection_info: (selection: number) => number;
  gm_live_selection_read: (
    selection: number,
    first: number,
    count: number
  ) => number;
  gm_live_selection_destroy: (selection: number) => void;
  gm_live_store_observe: (enabled: number) => number;
  gm_live_store_memory: () => number;
  gm_live_store_destroy: (store: number) => void;
  gm_live_projection_create: (state: number) => number;
  gm_live_projection_observe: (enabled: number) => number;
  gm_live_projection_memory: () => number;
  gm_attributes_memory: () => number;
  gm_allocation_observe: (enabled: number) => number;
  gm_allocation_reset_peaks: () => void;
  gm_live_projection_reserve: (owner: number, bytes: number) => number;
  gm_live_projection_prepare: (
    owner: number,
    bytes: number,
    time: number,
    flags: number,
    placement: number,
    unit: number,
    reference: number,
    correction: number,
    snapshot: number
  ) => number;
  gm_live_projection_error: (owner: number) => number;
  gm_live_projection_prepare_selection: (
    owner: number,
    selection: number,
    time: number,
    flags: number,
    placement: number,
    unit: number,
    reference: number,
    correction: number,
    full: number,
    snapshot: number
  ) => number;
  gm_live_projection_prepare_evaluation: (
    owner: number,
    evaluation: number,
    time: number,
    flags: number,
    placement: number,
    unit: number,
    reference: number,
    correction: number,
    snapshot: number
  ) => number;
  gm_live_projection_commit_selected: (prepared: number) => number;
  gm_live_projection_query: (
    owner: number,
    type: number,
    number: number,
    text: number,
    length: number
  ) => number;
  gm_live_projection_apply: (prepared: number, operation: number) => number;
  gm_live_projection_info: (prepared: number) => number;
  gm_live_projection_discard: (prepared: number) => void;
  gm_live_projection_destroy: (owner: number) => void;
  gm_state_history: (
    owner: number,
    frame: number,
    previous: number,
    flags: number,
    placement: number,
    unit: number,
    reference: number,
    correction: number
  ) => number;
  gm_time_schedule_create_list: (
    times: number,
    count: number,
    output: number
  ) => number;
  gm_time_schedule_create_regular: (
    start: number,
    end: number,
    step: number,
    output: number
  ) => number;
  gm_time_schedule_destroy: (schedule: number) => void;
  gm_time_schedule_observe: (enabled: number) => number;
  gm_time_schedule_memory: () => number;
  gm_time_query_create: () => number;
  gm_time_query_reserve: (query: number, count: number) => number;
  gm_time_query_adjacent: (
    query: number,
    count: number,
    time: number,
    direction: number
  ) => number;
  gm_time_query_latest: (query: number, count: number) => number;
  gm_time_query_clear: (query: number, count: number) => void;
  gm_time_query_destroy: (query: number) => void;
  gm_time_query_memory: () => number;
  gm_time_coverage_create: () => number;
  gm_time_coverage_reserve: (query: number, count: number) => number;
  gm_time_coverage_clear: (query: number, count: number) => void;
  gm_time_coverage_destroy: (query: number) => void;
  gm_time_coverage_extent: (
    query: number,
    count: number,
    mode: number
  ) => number;
  gm_time_coverage_resolve: (
    query: number,
    count: number,
    hasFixed: number,
    fixedStart: number,
    fixedEnd: number,
    now: number,
    hasSelected: number,
    selected: number
  ) => number;
  gm_time_coverage_bins: (
    query: number,
    count: number,
    start: number,
    end: number,
    width: number
  ) => number;
  gm_time_coverage_observe: (enabled: number) => number;
  gm_time_coverage_memory: () => number;
  gm_history_create: () => number;
  gm_history_reserve: (owner: number, bytes: number) => number;
  gm_history_append: (owner: number, bytes: number) => number;
  gm_history_seal: (owner: number) => number;
  gm_history_error: (owner: number) => number;
  gm_history_window: (
    owner: number,
    start: number,
    end: number,
    offsets: number,
    count: number
  ) => number;
  gm_history_info: (owner: number) => number;
  gm_history_contains: (
    owner: number,
    type: number,
    value: number,
    bytes: number,
    length: number
  ) => number;
  gm_history_times_count: (owner: number) => number;
  gm_history_times_pointer: (owner: number) => number;
  gm_history_adjacent: (
    owner: number,
    time: number,
    direction: number
  ) => number;
  gm_history_evaluate: (
    owner: number,
    time: number,
    age: number,
    gap: number,
    output: number
  ) => number;
  gm_history_frame_info: (frame: number) => number;
  gm_history_frame_read: (
    frame: number,
    first: number,
    count: number
  ) => number;
  gm_history_frame_query: (
    frame: number,
    type: number,
    value: number,
    bytes: number,
    length: number
  ) => number;
  gm_history_frame_destroy: (frame: number) => void;
  gm_history_destroy: (owner: number) => void;
  gm_history_observe: (enabled: number) => number;
  gm_history_memory: () => number;
  gm_points_observe: (enabled: number) => number;
  gm_terrain_observe: (enabled: number) => number;
  gm_terrain_summary_observe: (enabled: number) => number;
  gm_terrain_summary_memory: () => number;
  gm_terrain_summary_reset_peaks: () => void;
  /** Compare single-current-grid correction definitions without allocation.
   * @param a First live terrain. @param b Second live terrain.
   * @returns One equal, zero different, -1 for non-single-current-grid owners.
   * @remarks Includes masked values with Object.is semantics; numeric bounds
   * equate signed zeros. Shared immutable payloads skip sample inspection. */
  gm_terrain_correction_equal: (a: number, b: number) => number;
  gm_terrain_status: (
    terrain: number,
    longitude: number,
    latitude: number
  ) => number;
  gm_terrain_status_region_changed: (
    terrain: number,
    since: number,
    bounds: number
  ) => number;
  gm_points_height_bounds: (points: number) => number;
  gm_points_resolve_heights: (
    points: number,
    surface: number,
    terrain: number,
    context: number
  ) => number;
  gm_points_view_create: (source: number) => number;
  gm_points_view_sync: (view: number, source: number) => number;
  gm_points_destroy: (view: number) => void;
  gm_state_query_view_height: (
    owner: number,
    bytes: number,
    view: number
  ) => number;
  gm_state_subscribe_view: (
    owner: number,
    bytes: number,
    fields: number,
    view: number
  ) => number;
  gm_icon_styles_bind_view: (
    styles: number,
    source: number,
    drawing: number
  ) => void;
  gm_state_query_height: (owner: number, bytes: number) => number;
  gm_height_context_create: (reference: number) => number;
  gm_height_context_reinterpret: (
    context: number,
    references: number,
    count: number
  ) => number;
  gm_height_context_model_revision: (owner: number, model: number) => number;
  gm_height_context_replace: (
    owner: number,
    records: number,
    count: number
  ) => number;
  gm_height_context_sample_many: (
    owner: number,
    model: number,
    reference: number,
    input: number,
    count: number,
    output: number,
    statuses: number
  ) => number;
  gm_height_context_destroy: (owner: number) => void;
  gm_camera_bind_surface: (
    camera: number,
    surface: number,
    terrain: number,
    clearance: number
  ) => number;
  gm_surface_create: () => number;
  gm_surface_observe: (enabled: number) => number;
  gm_surface_replace: (owner: number, meshes: number, count: number) => number;
  gm_surface_clear: (owner: number) => void;
  gm_surface_destroy: (owner: number) => void;
  gm_surface_info: (owner: number) => number;
  gm_surface_raycast: (
    owner: number,
    origin: number,
    direction: number,
    minimum: number,
    maximum: number
  ) => number;
  gm_surface_sample: (
    owner: number,
    longitude: number,
    latitude: number
  ) => number;
  gm_surface_sample_cached: (
    owner: number,
    longitude: number,
    latitude: number,
    cache: number
  ) => number;
  gm_surface_location_size: () => number;
  gm_surface_location_info: (cache: number, output: number) => void;
  gm_stars_generate: (seed: number, count: number, output: number) => void;
  gm_lighting_sunlight: (utcTimeMs: number, output: number) => number;
  gm_lighting_fixed: (
    camera: number,
    x: number,
    y: number,
    z: number,
    output: number
  ) => number;
  gm_icon_images_create: () => number;
  gm_icon_images_reserve: (
    owner: number,
    width: number,
    height: number,
    textureLimit: number
  ) => number;
  gm_icon_images_commit: (owner: number) => number;
  gm_icon_images_discard: (owner: number) => void;
  gm_icon_images_error: (owner: number) => number;
  gm_icon_images_info: (owner: number, handle: number) => number;
  gm_icon_images_pixels: (owner: number, handle: number) => number;
  gm_icon_images_page: (owner: number, page: number) => number;
  gm_icon_images_texels: (owner: number, page: number) => number;
  gm_icon_images_pages: (owner: number) => number;
  gm_icon_images_page_images: (owner: number, page: number) => number;
  gm_icon_images_observe: (enabled: number) => number;
  gm_icon_images_memory: () => number;
  gm_icon_images_reset_peaks: () => void;
  gm_icon_images_reference: (
    owner: number,
    handle: number,
    delta: number
  ) => number;
  gm_icon_images_remove: (owner: number, handle: number) => number;
  gm_icon_images_can_remove: (owner: number, handle: number) => number;
  gm_icon_images_destroy: (owner: number) => void;
  gm_icon_styles_create: (
    source: number,
    values: number,
    images: number,
    clock: number
  ) => number;
  gm_icon_styles_default: (owner: number, image: number) => number;
  gm_icon_styles_set_fade: (
    owner: number,
    start: number,
    end: number,
    count: number,
    handles: number,
    ranges: number
  ) => number;
  gm_icon_styles_assign_images: (
    owner: number,
    ids: number,
    count: number,
    images: number
  ) => number;
  gm_icon_styles_buffer: (owner: number, count: number) => number;
  gm_icon_styles_apply: (
    owner: number,
    bytes: number,
    count: number,
    time: number,
    clear: number
  ) => number;
  gm_icon_styles_query: (
    owner: number,
    bytes: number,
    count: number,
    time: number,
    explicit: number
  ) => number;
  gm_icon_styles_moving: (owner: number) => number;
  gm_icon_styles_destroy: (owner: number) => void;

  gm_icons_create: (points: number, values: number, styles: number) => number;
  gm_icons_link: (
    owner: number,
    parent: number,
    center: number,
    distance: number,
    bearing: number,
    width: number,
    opacity: number
  ) => void;
  gm_icons_prepare: (
    icons: number,
    camera: number,
    mode: number,
    meters: number,
    ax: number,
    ay: number,
    terrain: number,
    rotationAlignment: number
  ) => number;
  gm_icons_destroy: (icons: number) => void;
  gm_icon_group_create: (memberCount: number) => number;
  gm_icon_group_prepare: (
    group: number,
    anchor: number,
    members: number,
    replaced: number
  ) => number;
  gm_icon_group_destroy: (group: number) => void;
  gm_interpolation_observe: (enabled: number) => number;
  gm_values_camera: (owner: number, camera: number) => void;
  gm_values_input_time: (owner: number, now: number) => number;
  gm_values_stop_fling: (owner: number, time: number) => number;
  gm_values_camera_motion: (owner: number, duration: number) => void;
  gm_values_path: (owner: number, index: number) => number;
  gm_values_gesture: (
    owner: number,
    operation: number,
    a: number,
    b: number,
    x: number,
    y: number,
    toX: number,
    toY: number,
    time: number
  ) => number;
  gm_camera_update: (
    camera: number,
    lng: number,
    lat: number,
    z: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
    fov: number
  ) => void;
  gm_camera_set_clip: (camera: number, near: number, far: number) => number;
  gm_clock_publish: (clock: number, publishing: number) => void;
  gm_scene_tick: (clock: number, time: number) => number;
  gm_state_result: (owner: number) => number;
  gm_extrusion_scale_size: () => number;
  gm_extrusion_scale_plan: (
    next: number,
    previous: number,
    command: number,
    time: number
  ) => number;
  gm_extrusion_scale_at: (value: number, time: number, state: number) => number;
  gm_values_result: (owner: number) => number;
  gm_values_create: (count: number, clock: number) => number;
  gm_values_buffer: (owner: number) => number;
  gm_values_apply: (owner: number, time: number, initial: number) => number;
  gm_values_tick: (owner: number, time: number) => number;
  gm_values_moving: (owner: number) => number;
  gm_values_read: (
    owner: number,
    time: number,
    explicit: number,
    detailed: number
  ) => number;
  gm_values_destroy: (owner: number) => void;
  gm_clock_create: () => number;
  gm_clock_tick: (clock: number, time: number) => number;
  gm_clock_destroy: (clock: number) => void;
  gm_state_bind_clock: (state: number, clock: number) => number;
  gm_layers_create: () => number;
  gm_layers_reserve: (registry: number, bytes: number) => number;
  gm_layers_access: (
    registry: number,
    bytes: number,
    operation: number
  ) => number;
  gm_layers_destroy: (registry: number) => void;
  gm_state_create: () => number;
  gm_state_symbol_epoch: (owner: number) => number;
  gm_state_symbol_id: (owner: number, slot: number, epoch: number) => number;
  gm_state_tick: (state: number, time: number) => number;
  gm_state_subscribe: (state: number, bytes: number, fields: number) => number;
  gm_state_unsubscribe: (state: number, token: number) => void;
  gm_state_drain: (state: number) => number;
  gm_state_observation_size: (state: number) => number;
  gm_state_destroy: (state: number) => void;
  gm_state_reserve: (state: number, kind: number, bytes: number) => number;
  gm_state_apply: (state: number, bytes: number) => number;
  gm_state_apply_longitudes: (
    state: number,
    count: number,
    time: number
  ) => number;
  gm_state_changes: (state: number) => number;
  gm_state_batch_create: (state: number, queryBytes: number) => number;
  gm_state_batch_reserve: (batch: number, bytes: number) => number;
  gm_state_batch_configure: (batch: number) => number;
  gm_state_batch_apply: (
    batch: number,
    count: number,
    axes: number,
    sparse: number,
    time: number,
    flags: number
  ) => number;
  gm_state_batch_destroy: (batch: number) => void;
  gm_state_query: (
    state: number,
    bytes: number,
    time: number,
    explicit: number
  ) => number;
  gm_state_count: (state: number) => number;
  gm_state_resolve: (state: number, bytes: number, count: number) => number;
  gm_state_points: (state: number) => number;
  gm_state_motion: (state: number, bytes: number, period: number) => number;
  gm_motion_create: (
    store: number,
    targets: number,
    handles: number,
    count: number,
    period: number
  ) => number;
  gm_motion_step: (motion: number, frame: number) => number;
  gm_motion_destroy: (motion: number) => void;
  gm_points_statistics: (store: number) => number;
  gm_packets_create: () => number;
  gm_packets_prepare: (
    owner: number,
    geometry: number,
    images: number,
    requests: number,
    display: number
  ) => number;
  gm_packets_token: (owner: number) => number;
  gm_packets_commit: (owner: number, token: number) => number;
  gm_packets_abort: (owner: number, token: number) => number;
  gm_packets_count: (owner: number, candidate: number) => number;
  gm_packets_rows: (owner: number, candidate: number) => number;
  gm_packets_clear: (owner: number) => void;
  gm_packets_error: (owner: number) => number;
  gm_packets_destroy: (owner: number) => void;
  gm_packets_observe: (enabled: number) => number;
  gm_packets_memory: () => number;
  gm_draw_frame_create: () => number;
  gm_draw_frame_prepare: (
    owner: number,
    camera: number,
    mode: number,
    x: number,
    y: number,
    z: number,
    utcTimeMs: number,
    ambient: number,
    softness: number
  ) => number;
  gm_draw_frame_data: (owner: number) => number;
  gm_draw_frame_destroy: (owner: number) => void;
  gm_draw_observe: (enabled: number) => number;
  gm_draw_memory: () => number;
  gm_composition_create: () => number;
  gm_composition_input: (owner: number) => number;
  gm_composition_source_add: (
    owner: number,
    id: number,
    kind: number,
    points: number
  ) => number;
  gm_composition_source_remove: (owner: number, id: number) => number;
  gm_composition_layer_add: (
    owner: number,
    id: number,
    source: number,
    before: number,
    values: number,
    styles: number
  ) => number;
  gm_composition_layer_update: (owner: number, id: number) => number;
  gm_composition_layer_move: (
    owner: number,
    id: number,
    before: number
  ) => number;
  gm_composition_layer_remove: (owner: number, id: number) => number;
  gm_composition_displayed: (owner: number, id: number) => number;
  gm_composition_referenced: (owner: number) => number;
  gm_composition_referenced_count: (owner: number) => number;
  gm_composition_referenced_data: (owner: number) => number;
  gm_composition_point_sources: (owner: number) => number;
  gm_composition_point_sources_count: (owner: number) => number;
  gm_composition_point_sources_data: (owner: number) => number;
  gm_composition_icon_groups: (owner: number) => number;
  gm_composition_icon_groups_count: (owner: number) => number;
  gm_composition_icon_groups_data: (owner: number) => number;
  gm_composition_clip: (
    owner: number,
    camera: number,
    terrain: number
  ) => number;
  gm_composition_clear: (owner: number) => void;
  gm_composition_destroy: (owner: number) => void;
  gm_composition_observe: (enabled: number) => number;
  gm_composition_memory: () => number;
  gm_controls_create: (values: number) => number;
  gm_controls_input: (owner: number) => number;
  gm_controls_point: (owner: number) => number;
  gm_controls_begin_pair: (
    owner: number,
    zoom: number,
    rotate: number,
    pitch: number,
    threshold: number
  ) => number;
  gm_controls_begin: (owner: number, mode: number) => number;
  gm_controls_move: (owner: number, time: number) => number;
  gm_controls_wheel: (
    owner: number,
    delta: number,
    deltaMode: number,
    altitudeOnly: number,
    time: number
  ) => number;
  gm_controls_sample: (owner: number, stamp: number) => void;
  gm_controls_end: (owner: number, stamp: number, time: number) => number;
  gm_controls_cancel: (owner: number) => void;
  gm_controls_destroy: (owner: number) => void;
  gm_controls_observe: (enabled: number) => number;
  gm_controls_memory: () => number;
  gm_images_create: (
    scheme: number,
    minimum: number,
    maximum: number,
    concurrent: number,
    cached: number,
    retained: number,
    context: number,
    bytes: number
  ) => number;
  gm_images_reserve: (owner: number, bytes: number) => number;
  gm_images_set_context: (
    owner: number,
    context: number,
    bytes: number
  ) => number;
  gm_images_defer_parents: (owner: number) => void;
  gm_images_priority: (owner: number, id: number) => number;
  gm_images_update_requests: (owner: number, requests: number) => number;
  gm_images_update_tiles: (
    owner: number,
    tiles: number,
    count: number
  ) => number;
  gm_images_pump: (owner: number) => number;
  gm_images_start: (owner: number, id: number) => number;
  gm_images_success: (owner: number, id: number) => number;
  gm_images_failure: (
    owner: number,
    id: number,
    now: number,
    random: number
  ) => number;
  gm_images_settle: (owner: number, id: number) => number;
  gm_images_ack: (owner: number, operation: number, id: number) => number;
  gm_images_tick: (owner: number, now: number) => number;
  gm_images_retry: (owner: number) => number;
  gm_images_invalidate: (owner: number, all: number) => number;
  gm_images_error: (owner: number) => number;
  gm_images_command_count: (owner: number) => number;
  gm_images_commands: (owner: number) => number;
  gm_images_info: (owner: number) => number;
  gm_images_prepare_usage: (owner: number, requests: number) => number;
  gm_images_prepare_display_usage: (
    owner: number,
    requests: number,
    display: number
  ) => number;
  gm_images_display_pending: (
    owner: number,
    requests: number,
    display: number
  ) => number;
  gm_images_resolve_display: (
    owner: number,
    requests: number,
    display: number
  ) => number;
  gm_images_resolve_tiles: (
    owner: number,
    tiles: number,
    count: number
  ) => number;
  gm_images_tile_count: (owner: number) => number;
  gm_images_tiles: (owner: number) => number;
  gm_images_used_count: (owner: number) => number;
  gm_images_used: (owner: number) => number;
  gm_images_destroy: (owner: number) => void;
  gm_images_observe: (enabled: number) => number;
  gm_images_memory: () => number;
  gm_requests_create: () => number;
  gm_requests_add: (owner: number) => number;
  gm_requests_reserve: (owner: number, bytes: number) => number;
  gm_requests_select: (
    owner: number,
    camera: number,
    scheme: number,
    tileSize: number,
    minZoom: number,
    maxZoom: number,
    dpr: number,
    error: number,
    density: number,
    terrain: number,
    bounds: number,
    count: number
  ) => number;
  gm_requests_select_view: CoreExports['gm_requests_select'];
  gm_requests_remove: (owner: number, id: number) => number;
  gm_requests_filter: (owner: number, count: number) => number;
  gm_requests_clear: (owner: number) => void;
  gm_requests_reset_slot_splits: (owner: number, id: number) => void;
  gm_requests_reset_splits: (owner: number) => void;
  gm_requests_error: (owner: number) => number;
  gm_requests_info: (owner: number) => number;
  gm_requests_slot_info: (owner: number, id: number) => number;
  gm_requests_tiles: (owner: number, id: number) => number;
  gm_requests_union: (owner: number) => number;
  gm_requests_destroy: (owner: number) => void;
  gm_requests_observe: (enabled: number) => number;
  gm_requests_memory: () => number;
  gm_geometry_pool_create: () => number;
  gm_geometry_pool_destroy: (pool: number) => void;
  gm_geometry_create_shared: (height: number, pool: number) => number;
  gm_geometry_create: (height: number, followsTerrain: number) => number;
  gm_geometry_select: (
    owner: number,
    camera: number,
    dpr: number,
    error: number,
    density: number,
    terrain: number
  ) => number;
  gm_geometry_prepare: (owner: number, terrain: number) => number;
  gm_geometry_info: (owner: number) => number;
  gm_geometry_patches: (owner: number) => number;
  gm_geometry_surface: (owner: number) => number;
  gm_geometry_reset_splits: (owner: number) => void;
  gm_geometry_lose: (owner: number) => void;
  gm_geometry_invalidate_surface: (owner: number) => void;
  gm_geometry_destroy: (owner: number) => void;
  gm_geometry_observe: (enabled: number) => number;
  gm_geometry_memory: () => number;
  gm_mesh_memory: () => number;
  gm_tile_location: (
    scheme: number,
    u: number,
    v: number,
    output: number
  ) => void;
  gm_select: (
    camera: number,
    scheme: number,
    size: number,
    min: number,
    max: number,
    dpr: number,
    error: number,
    density: number,
    previous: number,
    count: number,
    height: number,
    terrain: number,
    terrainSurface: number,
    bounds: number
  ) => number;
  gm_edges_create: (
    scheme: number,
    tiles: number,
    count: number,
    grid: number
  ) => number;
  gm_edges_destroy: (pointer: number) => void;
  gm_edges_create_levels: (
    scheme: number,
    tiles: number,
    count: number,
    grids: number
  ) => number;
  gm_height_grid_create: (
    width: number,
    height: number,
    scheme: number,
    location: number,
    halo: number,
    bounds: number,
    values: number,
    mask: number,
    count: number,
    status: number
  ) => number;
  /** Writes six fixed metadata doubles to caller-owned output; no sample scan. */
  gm_height_grid_info: (grid: number, output: number) => number;
  gm_height_grid_destroy: (grid: number) => void;
  gm_height_grid_from_samples: (
    samples: number,
    width: number,
    height: number,
    scheme: number,
    location: number,
    halo: number,
    bounds: number
  ) => number;
  gm_height_grid_clone_shared: (grid: number) => number;
  gm_height_grid_clone_registered: (grid: number) => number;
  gm_terrain_prepared_clone: (prepared: number) => number;
  gm_height_grid_memory: () => number;
  gm_terrain_create: () => number;
  gm_terrain_entry_key: (
    terrain: number,
    kind: number,
    z: number,
    x: number,
    y: number
  ) => number;
  gm_terrain_replace_identified_set: (
    terrain: number,
    records: number,
    bounds: number,
    identities: number,
    count: number,
    retainPrevious: number,
    minimum: number,
    maximum: number
  ) => number;
  gm_terrain_prepared_create: (tiles: number, emptyBounds: number) => number;
  gm_terrain_prepared_apply: (
    terrain: number,
    prepared: number,
    sameSource: number,
    retainPrevious: number,
    nextKey: number,
    minimum: number,
    maximum: number,
    nextKeyOut: number
  ) => number;
  gm_terrain_prepared_info: (prepared: number) => number;
  gm_terrain_prepared_destroy: (prepared: number) => void;
  gm_terrain_replace: (terrain: number, grid: number) => number;
  gm_terrain_replace_set: (
    terrain: number,
    records: number,
    bounds: number,
    count: number,
    retainPrevious: number,
    minimum: number,
    maximum: number
  ) => number;
  gm_terrain_clear: (terrain: number) => void;
  gm_terrain_destroy: (terrain: number) => void;
  gm_terrain_info: (terrain: number) => number;
  gm_terrain_region_changed: (
    terrain: number,
    since: number,
    bounds: number
  ) => number;
  gm_terrain_sample_many: (
    terrain: number,
    coordinates: number,
    count: number,
    heights: number,
    statuses: number
  ) => number;
  gm_mesh_create: (
    scheme: number,
    z: number,
    x: number,
    y: number,
    grid: number,
    edges: number,
    index: number,
    height: number,
    terrain: number
  ) => number;
  gm_mesh_uv: (
    mesh: number,
    scheme: number,
    z: number,
    x: number,
    y: number
  ) => number;
  gm_mesh_destroy: (pointer: number) => void;
  gm_mesh_retain: (pointer: number) => number;
  memory: WebAssembly.Memory;
  _initialize: () => void;
  malloc: (bytes: number) => number;
  free: (pointer: number) => void;
  gm_camera_create: (
    lng: number,
    lat: number,
    z: number,
    bearing: number,
    pitch: number,
    width: number,
    height: number,
    fov: number
  ) => number;
  gm_camera_destroy: (pointer: number) => void;
  gm_camera_local: (pointer: number, x: number, y: number, z: number) => number;
  gm_camera_project: (pointer: number, lng: number, lat: number) => number;
  gm_camera_project_line: (pointer: number, lng: number, lat: number) => number;
  gm_camera_project_anchors: (
    pointer: number,
    rows: number,
    count: number,
    changed: number,
    directions: number
  ) => number;
  gm_camera_unproject: (pointer: number, x: number, y: number) => number;
  gm_camera_pan: (
    pointer: number,
    dx: number,
    dy: number,
    x: number,
    y: number
  ) => number;
  gm_camera_zoom: (
    pointer: number,
    altitude: number,
    x: number,
    y: number,
    maxLatitude: number
  ) => number;
}>;

type LiveModule =
  | 'store'
  | 'log'
  | 'history'
  | 'snapshot'
  | 'times'
  | 'coverage'
  | 'evaluation'
  | 'projection';
type LiveCounters = Readonly<
  Record<LiveModule, Readonly<Record<string, number>>>
>;

// Keep this order aligned with GM_ALLOCATION_* in allocation-observation.h.
const allocationModules = [
  'store',
  'log',
  'history',
  'snapshot',
  'times',
  'coverage',
  'evaluation',
  'projection',
  'attributes',
] as const;
/** Current requested allocation bytes and their observed interval peak. */
export interface AllocationUsage {
  /** Currently owned bytes, including module-private headers, counted once. */
  readonly currentBytes: number;
  /** Largest owned amount in the observed interval; frozen while observation is disabled. */
  readonly peakBytes: number;
}
/** Allocation ownership for live modules and all native attributes.
 * @remarks Excludes other native owners, allocator overhead, internal realloc
 * overlap and Wasm capacity. The inherited peak is the simultaneous total. */
export interface AllocationStatistics extends AllocationUsage {
  /** Per-module current/peak pairs; module peaks do not sum to the simultaneous total peak. */
  readonly modules: Readonly<
    Record<(typeof allocationModules)[number], AllocationUsage>
  >;
}

// The order of each list follows the corresponding native live-*.h ABI.
const liveWorkNames: Readonly<Record<LiveModule, readonly string[]>> = {
  store: [
    'inputRows',
    'stagedIds',
    'arrivalOperations',
    'eventOperations',
    'identityComparisons',
    'expiryVisits',
    'selectedCopies',
    'outputRows',
  ],
  log: [
    'parsedRows',
    'stagedReceipts',
    'signatureComparisons',
    'retainedObservations',
    'retainedOperations',
  ],
  history: [
    'transactions',
    'budgetMemberVisits',
    'evictions',
    'baseOperations',
    'reconstructionChanges',
    'notificationMarks',
    'evidenceHashComparisons',
    'evidenceIndexComparisons',
    'evidenceChanges',
    'eventIndexComparisons',
    'foldedEventUnits',
    'materializedSnapshotRows',
    'reconstructedIds',
    'receiptIndexComparisons',
    'receiptQueryVisits',
    'receiptEvidenceVisits',
    'coverageSelectionVisits',
    'receiptSelectionChanges',
    'coverageGenerationSyncs',
    'coverageCandidateChanges',
    'evaluationCalls',
    'evaluationSnapshotVisits',
    'foldedEvaluationUnits',
    'lifetimeChanges',
    'materializedEvaluationRows',
    'evaluationCandidateRows',
    'dependencyFrames',
    'pinDependencyComparisons',
    'matchedDependencyEvictions',
  ],
  snapshot: ['keyComparisons', 'createdNodes', 'retainedReferences'],
  times: [
    'timeComparisons',
    'contributionComparisons',
    'queryVisits',
    'outputTimes',
    'preparedEdits',
  ],
  coverage: [
    'groupComparisons',
    'idComparisons',
    'foldedOperations',
    'fullRebuiltIds',
    'preparedEdits',
  ],
  evaluation: [
    'inputRows',
    'expiredRows',
    'interpolationAttempts',
    'interpolatedRows',
    'outputRows',
    'identityComparisons',
  ],
  projection: [
    'rawInputRows',
    'selectionInputRows',
    'evaluationInputRows',
    'identityComparisons',
    'stateLookups',
    'attributeDifferenceComparisons',
    'queryRows',
    'queryBytes',
    'removeVisitedRows',
    'removeGeneratedRows',
    'removeGeneratedBytes',
    'removeAppliedRows',
    'removeAppliedBytes',
    'addVisitedRows',
    'addGeneratedRows',
    'addGeneratedBytes',
    'addAppliedRows',
    'addAppliedBytes',
    'updateVisitedRows',
    'updateGeneratedRows',
    'updateGeneratedBytes',
    'updateAppliedRows',
    'updateAppliedBytes',
    'replaceVisitedRows',
    'replaceGeneratedRows',
    'replaceGeneratedBytes',
    'replaceAppliedRows',
    'replaceAppliedBytes',
  ],
};
const liveMemoryNames: Readonly<Record<LiveModule, readonly string[]>> = {
  store: [
    'stores',
    'storeExclusiveBytes',
    'observations',
    'observationExclusiveBytes',
    'keys',
    'keyExclusiveBytes',
    'selections',
    'selectionExclusiveBytes',
    'attributeReferenceBytes',
    'temporaryBytes',
  ],
  log: ['logs', 'logExclusiveBytes', 'frames'],
  history: [
    'budgets',
    'budgetExclusiveBytes',
    'histories',
    'historyExclusiveBytes',
    'transactionBytes',
    'evaluationTemporaryBytes',
  ],
  snapshot: ['nodes', 'nodeExclusiveBytes', 'temporaryBytes'],
  times: [
    'owners',
    'timeNodes',
    'contributionNodes',
    'exclusiveBytes',
    'temporaryBytes',
  ],
  coverage: ['owners', 'groups', 'idEntries', 'candidates', 'exclusiveBytes'],
  evaluation: [
    'evaluations',
    'rows',
    'interpolatedRows',
    'exclusiveBytes',
    'outputBytes',
  ],
  projection: [
    'owners',
    'ownerExclusiveBytes',
    'preparations',
    'preparationExclusiveBytes',
    'rows',
    'rowExclusiveBytes',
    'inputBytes',
    'outputBytes',
    'temporaryBytes',
    'comparisonRows',
    'comparisonReferenceBytes',
    'selectedRows',
    'selectedReferenceBytes',
    'partialRows',
    'partialReferenceBytes',
    'trackedRows',
    'trackedReferenceBytes',
  ],
};

const readBinary = async (url: URL): Promise<Uint8Array<ArrayBuffer>> => {
  if (url.protocol === 'file:') {
    // Kept dynamic so browser consumers need no Node polyfill.
    const module = 'node:fs/promises';
    const fs = (await import(
      /* @vite-ignore */ module
    )) as typeof import('node:fs/promises');
    return new Uint8Array(await fs.readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`Unable to load coordinate core: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

// Only original cores and facades created here may share an instance. Keep its
// raw exports separately so a new meter never wraps an earlier meter's calls.
const coreBindings = new WeakMap<
  CoordinateCore,
  { raw: CoreExports; shared: CoordinateCore }
>();

/** Creates an internal facade over an existing coordinate heap.
 * @param core An original core or a facade created by this module.
 * @param meter Boundary instrumentation for this facade, or undefined for raw calls.
 * @returns A separate API/meter/allocation facade sharing memory, backend and
 * all statistics/view getters. Native owners and observation belong to the heap.
 * @throws Error for an unregistered core, including a spread copy or prototype clone.
 * @remarks This does not initialize the heap, reset counters or disable any
 * observation. A supplied meter enables cumulative interpolation observation
 * for the shared heap, just as it does when creating an independent core. */
export const createCoreFacade = (
  core: CoordinateCore,
  meter: Meter | undefined
): CoordinateCore => {
  const binding = coreBindings.get(core);
  if (!binding) throw new Error('Invalid coordinate core.');
  const api = meter ? instrumentExports(binding.raw, meter) : binding.raw;
  const facade: CoordinateCore = {
    ...binding.shared,
    api,
    meter,
    allocate: (bytes: number): number => {
      const pointer = api.malloc(bytes);
      if (!pointer)
        throw new Error('Coordinate memory allocation failed.', {
          cause: geometryLimit,
        });
      return pointer;
    },
  };
  coreBindings.set(facade, binding);
  // A heap may have been created before an observed map existed. Enabling this
  // counter preserves its accumulated value; a plain facade must not disable it.
  if (meter) binding.raw.gm_interpolation_observe(1);
  return facade;
};

/**
 * Instantiates an independent coordinate heap.
 * @param requested - Explicit backend, or automatic SIMD detection.
 * @param meter - Optional instrumentation at the coordinate-core boundary.
 * @returns Core with fresh memory views on every borrow.
 */
export const createCore = async (
  requested: WasmVariant,
  meter?: Meter
): Promise<CoordinateCore> => {
  if (!['auto', 'scalar', 'simd'].includes(requested))
    throw new RangeError('Unknown Wasm variant.');
  let variant: 'scalar' | 'simd' = requested === 'scalar' ? 'scalar' : 'simd';
  let bytes = await readBinary(variant === 'simd' ? simd() : scalar());
  if (requested === 'auto' && !WebAssembly.validate(bytes)) {
    variant = 'scalar';
    bytes = await readBinary(scalar());
  }
  let memoryGrowths = 0;
  const { instance } = await WebAssembly.instantiate(bytes, {
    env: {
      emscripten_notify_memory_growth: () => {
        memoryGrowths++;
      },
    },
  });
  const raw = instance.exports as unknown as CoreExports;
  const api = meter ? instrumentExports(raw, meter) : raw;
  api._initialize();
  const memory = api.memory;
  const interpolationCounter = api.gm_interpolation_observe(meter ? 1 : 0);
  const surfaceCounter = raw.gm_surface_observe(0);
  const heightCounter = raw.gm_points_observe(0);
  const terrainCounter = raw.gm_terrain_observe(0);
  const historyCounter = raw.gm_history_observe(0);
  const timeQueryCounter = raw.gm_time_schedule_observe(0);
  const timeCoverageCounter = raw.gm_time_coverage_observe(0);
  const historyMemory = raw.gm_history_memory();
  const attributeMemory = raw.gm_attributes_memory();
  const allocationMemory = raw.gm_allocation_observe(0);
  const geometryCounter = raw.gm_geometry_observe(0);
  const requestCounter = raw.gm_requests_observe(0);
  const imageCounter = raw.gm_images_observe(0);
  const packetCounter = raw.gm_packets_observe(0);
  const drawCounter = raw.gm_draw_observe(0);
  const compositionCounter = raw.gm_composition_observe(0);
  const controlsCounter = raw.gm_controls_observe(0);
  const atlasCounter = raw.gm_icon_images_observe(0);
  const elevationCounter = raw.gm_elevation_observe(0);
  const liveObservers = {
    store: raw.gm_live_store_observe,
    log: raw.gm_live_log_observe,
    history: raw.gm_live_history_observe,
    snapshot: raw.gm_live_snapshot_observe,
    times: raw.gm_live_times_observe,
    coverage: raw.gm_live_coverage_observe,
    evaluation: raw.gm_live_evaluation_observe,
    projection: raw.gm_live_projection_observe,
  };
  const liveWorkPointers = Object.fromEntries(
    Object.entries(liveObservers).map(([name, observe]) => [name, observe(0)])
  ) as Record<LiveModule, number>;
  const liveMemoryPointers = {
    store: raw.gm_live_store_memory(),
    log: raw.gm_live_log_memory(),
    history: raw.gm_live_history_memory(),
    snapshot: raw.gm_live_snapshot_memory(),
    times: raw.gm_live_times_memory(),
    coverage: raw.gm_live_coverage_memory(),
    evaluation: raw.gm_live_evaluation_memory(),
    projection: raw.gm_live_projection_memory(),
  };
  const readLiveCounters = (
    pointers: Readonly<Record<LiveModule, number>>,
    groups: Readonly<Record<LiveModule, readonly string[]>>
  ): LiveCounters =>
    Object.fromEntries(
      Object.entries(groups).map(([group, names]) => {
        // Only byte offsets survive heap growth. These fixed metadata reads
        // intentionally bypass instrumented exports and allocate no native data.
        const values = new Float64Array(
          memory.buffer,
          pointers[group as LiveModule],
          names.length
        );
        return [
          group,
          Object.fromEntries(names.map((name, index) => [name, values[index]])),
        ];
      })
    ) as LiveCounters;
  const core: CoordinateCore = {
    api,
    meter,
    memory,
    variant,
    getMemoryGrowths: () => memoryGrowths,
    setTerrainSummaryObservation: (enabled: boolean): void => {
      raw.gm_terrain_summary_observe(Number(enabled));
    },
    getTerrainSummaryStatistics: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_terrain_summary_observe(-1),
        7
      );
      return {
        builtSamples: values[0],
        completedSummaries: values[1],
        querySamples: values[2],
        queryBlocks: values[3],
        allocationAttempts: values[4],
        retains: values[5],
        releases: values[6],
      };
    },
    getTerrainSummaryMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_terrain_summary_memory(),
        5
      );
      return {
        summaries: values[0],
        summaryReferences: values[1],
        referenceBytes: values[2],
        currentBytes: values[3],
        peakBytes: values[4],
      };
    },
    resetTerrainSummaryPeaks: (): void => {
      raw.gm_terrain_summary_reset_peaks();
    },
    setElevationModelObservation: (enabled: boolean): void => {
      raw.gm_elevation_model_observe(Number(enabled));
    },
    getElevationModelStatistics: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_elevation_model_observe(-1),
        6
      );
      return {
        validatedSamples: values[0],
        comparedSamples: values[1],
        completedModels: values[2],
        allocations: values[3],
        retains: values[4],
        releases: values[5],
      };
    },
    getElevationModelMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_elevation_model_memory(),
        7
      );
      return {
        models: values[0],
        modelReferences: values[1],
        comparisons: values[2],
        payloadBytes: values[3],
        ownerBytes: values[4],
        currentBytes: values[5],
        peakBytes: values[6],
      };
    },
    resetElevationModelPeaks: (): void => {
      raw.gm_elevation_model_reset_peaks();
    },
    setElevationObservation: (enabled: boolean): void => {
      raw.gm_elevation_observe(Number(enabled));
    },
    getElevationStatistics: () => {
      const values = new Float64Array(memory.buffer, elevationCounter, 11);
      return Object.fromEntries(
        [
          'acceptedInputBytes',
          'utf8Bytes',
          'txtBytes',
          'decodedSamples',
          'completedGrids',
          'allocations',
          'retains',
          'releases',
          'pngContainerBytes',
          'pngCrcBytes',
          'pngFilterBytes',
        ].map((name, index) => [name, values[index]])
      );
    },
    getElevationMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_elevation_memory(),
        8
      );
      return {
        decoders: values[0],
        sampleBlocks: values[1],
        sampleReferences: values[2],
        inputBytes: values[3],
        sampleBytes: values[4],
        metadataBytes: values[5],
        currentBytes: values[6],
        peakBytes: values[7],
      };
    },
    resetElevationPeaks: (): void => {
      raw.gm_elevation_reset_peaks();
    },
    getHeightGridMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_height_grid_memory(),
        4
      );
      return {
        descriptors: values[0],
        descriptorBytes: values[1],
        ownedPayloadBytes: values[2],
        sharedPayloadReferenceBytes: values[3],
      };
    },
    setAtlasObservation: (enabled: boolean): void => {
      raw.gm_icon_images_observe(Number(enabled));
    },
    getAtlasStatistics: () => {
      const values = new Float64Array(memory.buffer, atlasCounter, 11);
      return Object.fromEntries(
        [
          'reserveCalls',
          'commits',
          'premultipliedPixels',
          'pageVisits',
          'rectangleComparisons',
          'mergeComparisons',
          'pageGrowths',
          'createdPages',
          'descriptorRows',
          'idOutputs',
          'allocations',
        ].map((name, index) => [name, values[index]])
      );
    },
    getAtlasMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_icon_images_memory(),
        8
      );
      return {
        owners: values[0],
        images: values[1],
        pages: values[2],
        metadataBytes: values[3],
        rgbaBytes: values[4],
        pendingBytes: values[5],
        currentBytes: values[6],
        peakBytes: values[7],
      };
    },
    resetAtlasPeaks: (): void => {
      raw.gm_icon_images_reset_peaks();
    },
    setControlsObservation: (enabled: boolean): void => {
      raw.gm_controls_observe(Number(enabled));
    },
    getControlsStatistics: () => {
      const values = new Float64Array(memory.buffer, controlsCounter, 6);
      return Object.fromEntries(
        [
          'begins',
          'moves',
          'wheels',
          'positions',
          'gestures',
          'allocations',
        ].map((name, index) => [name, values[index]])
      );
    },
    getControlsMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_controls_memory(),
        2
      );
      return { owners: values[0], exclusiveBytes: values[1] };
    },
    setCompositionObservation: (enabled: boolean): void => {
      raw.gm_composition_observe(Number(enabled));
    },
    getCompositionStatistics: () => {
      const values = new Float64Array(memory.buffer, compositionCounter, 7);
      return Object.fromEntries(
        [
          'sourceVisits',
          'layerVisits',
          'shapeComparisons',
          'clipCalls',
          'pointBoundsQueries',
          'outputIds',
          'allocations',
        ].map((name, index) => [name, values[index]])
      );
    },
    getCompositionMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_composition_memory(),
        4
      );
      return {
        owners: values[0],
        sources: values[1],
        layers: values[2],
        exclusiveBytes: values[3],
      };
    },
    setDrawObservation: (enabled: boolean): void => {
      raw.gm_draw_observe(Number(enabled));
    },
    getDrawStatistics: () => {
      const values = new Float64Array(memory.buffer, drawCounter, 1);
      return { framePrepares: values[0] };
    },
    getDrawMemory: () => {
      const values = new Float64Array(memory.buffer, raw.gm_draw_memory(), 2);
      return {
        frameOwners: values[0],
        frameBytes: values[1],
      };
    },
    setPacketObservation: (enabled: boolean): void => {
      raw.gm_packets_observe(Number(enabled));
    },
    getPacketStatistics: () => {
      const values = new Float64Array(memory.buffer, packetCounter, 14);
      return Object.fromEntries(
        [
          'prepareCalls',
          'patchComparisons',
          'imageComparisons',
          'intersectionTests',
          'resourceComparisons',
          'createdResources',
          'reusedResources',
          'uvBuilds',
          'uvVertices',
          'candidateReuses',
          'unchangedPrepares',
          'commits',
          'aborts',
          'emittedRows',
        ].map((name, index) => [name, values[index]])
      );
    },
    getPacketMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_packets_memory(),
        7
      );
      return {
        owners: values[0],
        exclusiveMetadataBytes: values[1],
        uvResources: values[2],
        uvBytes: values[3],
        meshReferenceBytes: values[4],
        activeRows: values[5],
        candidateRows: values[6],
      };
    },
    setImageObservation: (enabled: boolean): void => {
      raw.gm_images_observe(Number(enabled));
    },
    getImageStatistics: () => {
      const values = new Float64Array(memory.buffer, imageCounter, 12);
      return Object.fromEntries(
        [
          'updates',
          'inputTiles',
          'wantedTiles',
          'imageLookups',
          'ancestorSteps',
          'evictionCandidates',
          'coverageChecks',
          'startedRequests',
          'abortedRequests',
          'acceptedImages',
          'releasedImages',
          'resolvedRows',
        ].map((name, index) => [name, values[index]])
      );
    },
    getImageMemory: () => {
      const values = new Float64Array(memory.buffer, raw.gm_images_memory(), 6);
      return {
        owners: values[0],
        exclusiveBytes: values[1],
        contexts: values[2],
        resourceNodes: values[3],
        pendingCommands: values[4],
        inputCapacityBytes: values[5],
      };
    },
    setRequestObservation: (enabled: boolean): void => {
      raw.gm_requests_observe(Number(enabled));
    },
    getRequestStatistics: () => {
      const values = new Float64Array(memory.buffer, requestCounter, 8);
      return Object.fromEntries(
        [
          'selectCalls',
          'selectedSlots',
          'selectedLeaves',
          'inputRows',
          'slotComparisons',
          'unionComparisons',
          'unionTiles',
          'computedBounds',
        ].map((name, index) => [name, values[index]])
      );
    },
    getRequestMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_requests_memory(),
        4
      );
      return {
        owners: values[0],
        exclusiveBytes: values[1],
        inputCapacityBytes: values[2],
        selectionBytes: values[3],
      };
    },
    setGeometryObservation: (enabled: boolean): void => {
      raw.gm_geometry_observe(Number(enabled));
    },
    getGeometryStatistics: () => {
      const values = new Float64Array(memory.buffer, geometryCounter, 11);
      return Object.fromEntries(
        [
          'selectionCalls',
          'selectedTiles',
          'edgeBuilds',
          'createdMeshes',
          'reusedMeshes',
          'unchangedPrepares',
          'surfaceReplaceCalls',
          'surfaceClearCalls',
          'patchComparisons',
          'edgeCutComparisons',
          'terrainRegionChecks',
        ].map((name, index) => [name, values[index]])
      );
    },
    getGeometryMemory: () => {
      const pointer = raw.gm_geometry_memory();
      const values = new Float64Array(memory.buffer, pointer, 4);
      return {
        owners: values[0],
        exclusiveBytes: values[1],
        cachedMeshReferenceBytes: values[2],
        surfaceAccelerationBytes: values[3],
      };
    },
    getMeshMemory: () => {
      const pointer = raw.gm_mesh_memory();
      const values = new Float64Array(memory.buffer, pointer, 2);
      return { meshes: values[0], exclusiveBytes: values[1] };
    },
    setLiveObservation: (enabled: boolean): void => {
      for (const observe of Object.values(liveObservers))
        observe(Number(enabled));
      raw.gm_allocation_observe(Number(enabled));
    },
    resetAllocationPeaks: () => raw.gm_allocation_reset_peaks(),
    getAllocationStatistics: () => {
      const values = new Float64Array(memory.buffer, allocationMemory, 20);
      return {
        currentBytes: values[0],
        peakBytes: values[1],
        modules: Object.fromEntries(
          allocationModules.map((name, index) => [
            name,
            {
              currentBytes: values[2 + index * 2],
              peakBytes: values[3 + index * 2],
            },
          ])
        ) as AllocationStatistics['modules'],
      };
    },
    getLiveStatistics: () => readLiveCounters(liveWorkPointers, liveWorkNames),
    getLiveMemory: () => readLiveCounters(liveMemoryPointers, liveMemoryNames),
    getAttributeMemory: () => {
      const values = new Float64Array(memory.buffer, attributeMemory, 2);
      return { owners: values[0], exclusiveBytes: values[1] };
    },
    setTimeQueryObservation: (enabled: boolean): void => {
      raw.gm_time_schedule_observe(Number(enabled));
    },
    getTimeQueryWork: () => {
      const values = new Float64Array(memory.buffer, timeQueryCounter, 8);
      return Object.fromEntries(
        [
          'queries',
          'sourceVisits',
          'listComparisons',
          'regularEvaluations',
          'finiteQueries',
          'liveQueries',
          'candidates',
          'outputBytes',
        ].map((name, index) => [name, values[index]])
      );
    },
    getTimeScheduleMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_time_schedule_memory(),
        4
      );
      return {
        owners: values[0],
        listValues: values[1],
        currentBytes: values[2],
        peakBytes: values[3],
      };
    },
    getTimeQueryMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_time_query_memory(),
        8
      );
      return {
        owners: values[0],
        sourceCapacity: values[1],
        descriptorBytes: values[2],
        outputBytes: values[3],
        currentBytes: values[4],
        peakBytes: values[5],
        totalCurrentBytes: values[6],
        totalPeakBytes: values[7],
      };
    },
    setTimeCoverageObservation: (enabled: boolean): void => {
      raw.gm_time_coverage_observe(Number(enabled));
    },
    getTimeCoverageWork: () => {
      const values = new Float64Array(memory.buffer, timeCoverageCounter, 10);
      return Object.fromEntries(
        [
          'queries',
          'sourceVisits',
          'gapVisits',
          'segmentVisits',
          'preparedIntervals',
          'commonCandidates',
          'coverageIntervals',
          'binWrites',
          'runs',
          'outputBytes',
        ].map((name, index) => [name, values[index]])
      );
    },
    getTimeCoverageMemory: () => {
      const values = new Float64Array(
        memory.buffer,
        raw.gm_time_coverage_memory(),
        10
      );
      return {
        owners: values[0],
        sourceCapacity: values[1],
        descriptorBytes: values[2],
        workspaceBytes: values[3],
        viewBytes: values[4],
        intervalBytes: values[5],
        binBytes: values[6],
        runBytes: values[7],
        currentBytes: values[8],
        peakBytes: values[9],
      };
    },
    setHistoryObservation: (enabled: boolean): void => {
      raw.gm_history_observe(Number(enabled));
    },
    getHistoryStatistics: () => {
      const values = new Float64Array(memory.buffer, historyCounter, 4);
      return Object.fromEntries(
        [
          'evaluatedIds',
          'searchComparisons',
          'interpolatedIds',
          'frameCopies',
        ].map((name, index) => [name, values[index]])
      );
    },
    getHistoryMemory: () => {
      const values = new Float64Array(memory.buffer, historyMemory, 6);
      return Object.fromEntries(
        [
          'histories',
          'historyExclusiveBytes',
          'frames',
          'frameExclusiveBytes',
          'historyAttributeReferenceBytes',
          'frameAttributeReferenceBytes',
        ].map((name, index) => [name, values[index]])
      );
    },
    setSurfaceObservation: (enabled: boolean): void => {
      raw.gm_surface_observe(Number(enabled));
    },
    getSurfaceStatistics: () => {
      const values = new Float64Array(memory.buffer, surfaceCounter, 29);
      return Object.fromEntries(
        [
          'searches',
          'candidatePatches',
          'nodeVisits',
          'triangleTests',
          'stationaryReuses',
          'movingTriangleReuses',
          'competitorQueries',
          'patchBuilds',
          'patchReuses',
          'builtNodes',
          'upperNodeVisits',
          'upperBuilds',
          'radialRayBuilds',
          'originValidationValues',
          'vertexValidationValues',
          'indexValidationValues',
          'boundsSourceTriangles',
          'centroidSourceComponents',
          'buildSourceCoordinateValues',
          'uncachedPatchBuilds',
          'cachedPatchBuilds',
          'budgetFallbackPatchBuilds',
          'buildScratchBytesRequested',
          'signedZeroFallbackPatchBuilds',
          'triangleInvariantEvaluations',
          'triangleInvariantBuildEvaluations',
          'retainedIdentityComparisons',
          'changedRayBoxChecks',
          'traversalBoxChecks',
        ].map((name, index) => [name, values[index]])
      );
    },
    setHeightObservation: (enabled: boolean): void => {
      raw.gm_points_observe(Number(enabled));
      raw.gm_terrain_observe(Number(enabled));
    },
    getHeightStatistics: () => {
      const points = new Float64Array(memory.buffer, heightCounter, 8);
      const terrain = new Float64Array(memory.buffer, terrainCounter, 5);
      return Object.fromEntries([
        ...[
          'heightCandidates',
          'heightEvaluations',
          'heightReuses',
          'normalBuilds',
          'boundsVisited',
          'boundsNodes',
          'dirtyEnqueues',
          'groundStatusReuses',
        ].map((name, index) => [name, points[index]]),
        ...[
          'terrainFullSamples',
          'terrainStatusQueries',
          'terrainEntryVisits',
          'gradientNodes',
          'correctionComparedSamples',
        ].map((name, index) => [name, terrain[index]]),
      ]);
    },
    /** @returns Cumulative active-interval evaluations when a meter was supplied. */
    getInterpolationEvaluations: () =>
      new Float64Array(memory.buffer, interpolationCounter, 1)[0],
    doubles: (pointer: number, count: number) =>
      new Float64Array(memory.buffer, pointer, count),
    floats: (pointer: number, count: number) =>
      new Float32Array(memory.buffer, pointer, count),
    integers: (pointer: number, count: number) =>
      new Uint32Array(memory.buffer, pointer, count),
    allocate: (bytes: number): number => {
      const pointer = api.malloc(bytes);
      if (!pointer)
        throw new Error('Coordinate memory allocation failed.', {
          cause: geometryLimit,
        });
      return pointer;
    },
  };
  coreBindings.set(core, { raw, shared: core });
  return core;
};

/** A Wasm coordinate heap facade and its borrowing API. */
export interface CoordinateCore {
  /** @param enabled Enable coverage work/peak observation. Initially disabled; enabling
   * from disabled resets peak to current bytes. Work remains cumulative. */
  readonly setTimeCoverageObservation: (enabled: boolean) => void;
  /** @returns Detached query attempts, source/gap/segment visits, prepared live intervals,
   * common candidates, coverage intervals, bin writes, runs and output bytes.
   * @remarks Reads bypass instrumentation. Failed calls include work already performed. */
  readonly getTimeCoverageWork: () => Readonly<Record<string, number>>;
  /** @returns Detached, always-current coverage ownership and simultaneous peak.
   * @remarks Reads bypass instrumentation. Workspace subsets are not added again to total
   * ownership. Borrowed input owners, allocator overhead, JS heaps and Wasm capacity are excluded. */
  readonly getTimeCoverageMemory: () => Readonly<{
    /** Live coverage workspaces, created lazily by public mixed queries. */
    owners: number;
    /** Sum of descriptor capacities, including overlapping growth candidates. */
    sourceCapacity: number;
    /** Descriptor allocation bytes. */
    descriptorBytes: number;
    /** Combined reusable view/interval/bin/run allocation, including padding. */
    workspaceBytes: number;
    /** Source-view subset of workspace bytes. */
    viewBytes: number;
    /** Live output and scratch interval subset. */
    intervalBytes: number;
    /** Visual occupancy-bin subset. */
    binBytes: number;
    /** Run output subset. */
    runBytes: number;
    /** Actual requested owner, descriptor and workspace bytes. */
    currentBytes: number;
    /** Simultaneous total peak; frozen when observation is disabled. */
    peakBytes: number;
  }>;
  /** @param enabled Enable cumulative mixed time-query work and all provider/query peaks.
   * @remarks Initially disabled. A disabled-to-enabled transition resets each peak to its
   * current ownership; counters remain cumulative. Individual history work has separate switches. */
  readonly setTimeQueryObservation: (enabled: boolean) => void;
  /** @returns Detached aggregate query attempts, source visits, list comparisons, regular
   * evaluations, finite/live queries, candidates and successful output bytes.
   * @remarks Includes both adjacent and latest aggregate queries. Latest reads fixed metadata
   * without list comparisons or regular evaluations. Reads bypass the meter. Workspace requests
   * rejected before aggregate delegation do not count as attempts. No full history times are read. */
  readonly getTimeQueryWork: () => Readonly<Record<string, number>>;
  /** @returns Provider ownership, always tracked separately from borrowed histories.
   * @remarks Reads bypass the meter; bytes exclude allocator-private overhead and Wasm capacity. */
  readonly getTimeScheduleMemory: () => Readonly<{
    /** Live immutable provider schedules. */
    owners: number;
    /** Copied discrete values; regular schedules contribute no expanded values. */
    listValues: number;
    /** Actual requested owner and list bytes. */
    currentBytes: number;
    /** Simultaneous provider allocation peak in the observation interval. */
    peakBytes: number;
  }>;
  /** @returns Query workspaces and their combined ownership with provider schedules.
   * @remarks Reads bypass the meter. Descriptor/output bytes are subsets of currentBytes;
   * borrowed histories, allocator-private overhead and Wasm capacity are excluded. */
  readonly getTimeQueryMemory: () => Readonly<{
    /** Live reusable query workspaces. */
    owners: number;
    /** Sum of allocated descriptor capacities. */
    sourceCapacity: number;
    /** Reserved descriptor bytes, including allocation overlap during growth. */
    descriptorBytes: number;
    /** Fixed result bytes belonging to the query owners. */
    outputBytes: number;
    /** Actual query owner and descriptor allocation bytes. */
    currentBytes: number;
    /** Simultaneous query allocation peak in the observation interval. */
    peakBytes: number;
    /** Current query plus provider allocation bytes. */
    totalCurrentBytes: number;
    /** Simultaneous combined allocation peak, not the sum of individual peaks. */
    totalPeakBytes: number;
  }>;
  /** @param enabled Enable terrain-summary work and physical peak observation.
   * @remarks Initially disabled. Enabling from disabled starts peak at current
   * ownership; repeated enabling preserves it. Work counters never reset. */
  readonly setTerrainSummaryObservation: (enabled: boolean) => void;
  /** @returns Detached cumulative terrain-summary work, including failed work.
   * @remarks Reads bypass the meter. Subtract snapshots around input processing
   * separately from frame deltas. Counters advance only while observation is enabled. */
  readonly getTerrainSummaryStatistics: () => Readonly<{
    /** Stored samples visited while building summaries, including missing samples. */
    builtSamples: number;
    /** Successfully completed immutable summaries. */
    completedSummaries: number;
    /** Direct query-loop node visits, not individual value/mask/neighbor reads. */
    querySamples: number;
    /** Summary block uses, including repeated visits across query intervals. */
    queryBlocks: number;
    /** Summary allocation attempts, including failed attempts. */
    allocationAttempts: number;
    /** Successful summary references, including the initial owner reference. */
    retains: number;
    /** Released summary references, including rollback and cleanup. */
    releases: number;
  }>;
  /** @returns Always-current terrain-summary ownership, including unpublished candidates.
   * @remarks Physical bytes exclude grid descriptors, sample payloads, terrain
   * owners, allocator overhead and Wasm capacity. Reads bypass the meter.
   * Reference bytes are logical charges and must not be added to physical bytes. */
  readonly getTerrainSummaryMemory: () => Readonly<{
    /** Unique live summary allocations. */
    summaries: number;
    /** Summary references, one per live grid descriptor. */
    summaryReferences: number;
    /** Full allocation bytes charged once per referencing descriptor. */
    referenceBytes: number;
    /** Unique allocated summary header and block bytes. */
    currentBytes: number;
    /** Maximum simultaneous physical bytes in the observation interval. */
    peakBytes: number;
  }>;
  /** Reset the summary peak to current ownership without changing work or observation mode.
   * @remarks Bypasses the meter; independent of grid, elevation and model ownership. */
  readonly resetTerrainSummaryPeaks: () => void;
  /** @param enabled Enable correction-model work and peak observation.
   * @remarks Initially disabled; enabling from disabled starts peak at current ownership. */
  readonly setElevationModelObservation: (enabled: boolean) => void;
  /** @returns Cumulative correction validation/comparison work; reads bypass the meter. */
  readonly getElevationModelStatistics: () => Readonly<{
    /** Cells validated, including failures and missing cells. */
    validatedSamples: number;
    /** Cells compared; metadata/identity shortcuts inspect zero cells. */
    comparedSamples: number;
    /** Successfully completed immutable models. */
    completedModels: number;
    /** Successful native allocations, including temporary owners. */
    allocations: number;
    /** Successful explicit retains, including comparison ownership. */
    retains: number;
    /** Explicit releases, including rollback and cleanup. */
    releases: number;
  }>;
  /** @returns Always-current physical model ownership, disjoint from elevation samples.
   * @remarks Includes unfinished models and comparisons, excludes allocator internals
   * and WASM capacity. Shared payloads are counted once. Reads bypass the meter. */
  readonly getElevationModelMemory: () => Readonly<{
    /** Live model owners, including unfinished input. */
    models: number;
    /** All model references, including comparisons. */
    modelReferences: number;
    /** Live comparison jobs. */
    comparisons: number;
    /** Owned Float32 values and validity bytes. */
    payloadBytes: number;
    /** Model and comparison descriptors. */
    ownerBytes: number;
    /** Payload plus owner bytes. */
    currentBytes: number;
    /** Simultaneous maximum while observation is enabled. */
    peakBytes: number;
  }>;
  /** Reset model peak to current ownership without altering work; bypasses the meter. */
  readonly resetElevationModelPeaks: () => void;
  /** @param enabled Enable elevation decoding work and peak observation; disabled initially.
   * @remarks A transition from disabled starts a peak interval at current ownership. */
  readonly setElevationObservation: (enabled: boolean) => void;
  /** @returns Cumulative accepted bytes, UTF-8/TXT/PNG work, completed samples/grids and reference operations.
   * @remarks Includes failed decoding work. Reads bypass the operation meter;
   * subtract snapshots around input processing separately from frames. */
  readonly getElevationStatistics: () => Readonly<Record<string, number>>;
  /** @returns Disjoint elevation ownership, including unpublished candidates.
   * @remarks Current values remain accurate while observation is disabled.
   * Excludes allocator internals, Wasm capacity and caller-owned encoded input. */
  readonly getElevationMemory: () => Readonly<{
    /** Live decoding jobs. */
    decoders: number;
    /** Unique sample allocations, including incomplete candidates. */
    sampleBlocks: number;
    /** Owned references; shared payloads count once in sampleBytes. */
    sampleReferences: number;
    /** Encoded input buffers and their sentinel bytes. */
    inputBytes: number;
    /** Unique Float32 values and validity arrays. */
    sampleBytes: number;
    /** Descriptors, PNG IDAT metadata, row and expanded-input scratch. */
    metadataBytes: number;
    /** Sum of the three disjoint byte categories. */
    currentBytes: number;
    /** Maximum currentBytes while observation is enabled. */
    peakBytes: number;
  }>;
  /** Reset peak to current ownership without changing work counters or observation mode. */
  readonly resetElevationPeaks: () => void;
  /** @returns Always-current grid descriptor ownership, including unpublished candidates.
   * @remarks Shared payload storage is counted once by getElevationMemory;
   * reference bytes must not be added to physical ownership. Excludes terrain
   * owners/entries, allocator overhead and Wasm capacity. Reads bypass the meter. */
  readonly getHeightGridMemory: () => Readonly<{
    /** Live descriptors, independent of terrain-internal retained references. */
    descriptors: number;
    /** Physical bytes of all live grid descriptors. */
    descriptorBytes: number;
    /** Exclusive values/masks copied from ordinary array inputs. */
    ownedPayloadBytes: number;
    /** Payload size charged once per shared descriptor; not physical storage. */
    sharedPayloadReferenceBytes: number;
  }>;
  /** @param enabled Enable atlas work and peak observation; disabled by default.
   * @remarks Enabling from disabled resets the peak to current ownership. */
  readonly setAtlasObservation: (enabled: boolean) => void;
  /** @returns Native registration, pixel, page/rectangle and descriptor work.
   * @remarks Includes attempted reserve work. Reads bypass the operation meter;
   * registrations may occur outside measured frames. */
  readonly getAtlasStatistics: () => Readonly<Record<string, number>>;
  /** @returns Disjoint native atlas ownership and its observed simultaneous peak.
   * @remarks Excludes GPU storage, decoded browser images, allocator overhead and
   * Wasm capacity. Current bytes remain accurate while observation is disabled. */
  readonly getAtlasMemory: () => Readonly<{
    /** Live atlas registries. */
    owners: number;
    /** Committed images. */
    images: number;
    /** Committed texture-page placements, excluding GPU resources. */
    pages: number;
    /** Registry, committed metadata and query capacity. */
    metadataBytes: number;
    /** Committed premultiplied source RGBA. */
    rgbaBytes: number;
    /** Candidate pixels and metadata, including transient rejected reserves. */
    pendingBytes: number;
    /** Sum of the three disjoint byte categories. */
    currentBytes: number;
    /** Maximum currentBytes while observation is enabled, retained after destruction. */
    peakBytes: number;
  }>;
  /** Resets atlas peak to current ownership without changing work or observation mode. */
  readonly resetAtlasPeaks: () => void;
  /** @param enabled Enable cumulative native pointer work. Disabled by default. */
  readonly setControlsObservation: (enabled: boolean) => void;
  /** @returns Native input calls, coordinate conversions, gesture calls and allocations.
   * @remarks Rejected gesture attempts are included. Reads bypass the operation meter; input intervals may occur outside a frame. */
  readonly getControlsStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current pointer ownership, excluding borrowed camera/values, allocator overhead and peaks. */
  readonly getControlsMemory: () => Readonly<{
    /** Live pointer owners. */
    owners: number;
    /** Fixed owner and input scratch bytes. */
    exclusiveBytes: number;
  }>;
  /** @param enabled Enable cumulative native composition work. Disabled by default. */
  readonly setCompositionObservation: (enabled: boolean) => void;
  /** @returns Actual source/layer walks, sharing comparisons, clip queries and successful allocations.
   * @remarks Reads bypass the operation meter and do not evaluate clocks. */
  readonly getCompositionStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current composition ownership; borrowed points, values and styles are excluded.
   * @remarks Includes retained output capacity; excludes allocator overhead and transient peaks. */
  readonly getCompositionMemory: () => Readonly<{
    /** Live composition owners. */
    owners: number;
    /** Registered source nodes. */
    sources: number;
    /** Registered layer nodes. */
    layers: number;
    /** Owner, settings, nodes and reserved query outputs. */
    exclusiveBytes: number;
  }>;
  /** @param enabled Enable cumulative native frame preparation work. Disabled by default. */
  readonly setDrawObservation: (enabled: boolean) => void;
  /** @returns Actual frame preparation attempts, including rejected input.
   * @remarks Reads bypass the operation meter. */
  readonly getDrawStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current independent draw ownership, excluding allocator overhead and temporary peaks. */
  readonly getDrawMemory: () => Readonly<{
    /** Common camera/lighting snapshot owners. */
    frameOwners: number;
    /** Frame owners including their float outputs. */
    frameBytes: number;
  }>;
  /** @param enabled Enable cumulative native packet work. Disabled by default. */
  readonly setPacketObservation: (enabled: boolean) => void;
  /** @returns Actual packet work including failed candidates, without counting this read. */
  readonly getPacketStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current packet metadata, unique UV allocations and referenced mesh bytes.
   * @remarks Mesh references overlap mesh memory; do not add them to physical ownership.
   * Excludes GPU resources, allocator overhead and peaks. */
  readonly getPacketMemory: () => Readonly<{
    /** Resident packet owners. */
    owners: number;
    /** Owner, input snapshots and row storage, including live scratch. */
    exclusiveMetadataBytes: number;
    /** UV resources shared by active and candidate packets. */
    uvResources: number;
    /** Physical UV allocations, counted once. */
    uvBytes: number;
    /** Logical mesh references retained by input snapshots. */
    meshReferenceBytes: number;
    /** Committed draw rows. */
    activeRows: number;
    /** Prepared but uncommitted draw rows. */
    candidateRows: number;
  }>;
  /** @param enabled Enable cumulative native image planning work. Disabled by default. */
  readonly setImageObservation: (enabled: boolean) => void;
  /** @returns Actual native image planning work, without counting this read. */
  readonly getImageStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current native ownership; input capacity is a subset of exclusive bytes.
   * Browser pixels, GPU objects, allocator overhead and peaks are excluded. */
  readonly getImageMemory: () => Readonly<{
    owners: number;
    exclusiveBytes: number;
    contexts: number;
    resourceNodes: number;
    pendingCommands: number;
    inputCapacityBytes: number;
  }>;
  /** @param enabled Enable cumulative request-selection work, disabled initially. */
  readonly setRequestObservation: (enabled: boolean) => void;
  /** @returns Cumulative request selection, union and bounds work, including failed attempts.
   * @remarks Metadata reads bypass the meter and do not advance work counters. */
  readonly getRequestStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current request ownership; input and selection bytes are subsets of exclusive bytes.
   * @remarks Excludes unpublished candidates, temporary work, allocator overhead and peaks. */
  readonly getRequestMemory: () => Readonly<{
    /** Resident source/DEM request owners. */
    owners: number;
    /** Owner, slots, descriptors, union and retained capacities. */
    exclusiveBytes: number;
    /** Reserved input storage included in exclusiveBytes. */
    inputCapacityBytes: number;
    /** Retained selections and split histories included in exclusiveBytes. */
    selectionBytes: number;
  }>;
  /** @param enabled Enable cumulative geometry work counters, disabled initially. */
  readonly setGeometryObservation: (enabled: boolean) => void;
  /** @returns Cumulative selection, mesh creation/reuse and comparison work.
   * @remarks Includes work attempted by failed preparations. Reads bypass the meter. */
  readonly getGeometryStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current geometry ownership, separately charged references and acceleration.
   * @remarks Mesh reference bytes overlap mesh memory and must not be added to it.
   * Excludes surface fixed owners, temporary work, allocator overhead and peaks. */
  readonly getGeometryMemory: () => Readonly<{
    /** Resident geometry owners. */
    owners: number;
    /** Owned geometry, selection, edges, descriptors and unique pool headers/keys. */
    exclusiveBytes: number;
    /** Referenced mesh bytes, potentially shared with other owners. */
    cachedMeshReferenceBytes: number;
    /** Acceleration retained by geometry-owned surfaces, excluding mesh storage. */
    surfaceAccelerationBytes: number;
  }>;
  /** @returns All completed native mesh objects and their uniquely owned bytes.
   * @remarks Counts each object until its final reference is released, including
   * surface/JS-only references. Excludes partial construction and temporary work. */
  readonly getMeshMemory: () => Readonly<{
    /** Completed mesh objects with live references. */
    meshes: number;
    /** Descriptors, vertices, indices and original geographic coordinates. */
    exclusiveBytes: number;
  }>;
  /** @returns Current and simultaneous peak ownership for the nine allocation modules.
   * @remarks Includes all native attributes and live modules. Other allocations,
   * allocator overhead, internal realloc overlap and Wasm capacity are excluded.
   * Current values advance while disabled; peaks resume at current ownership on
   * a disabled-to-enabled transition. Reading does not enter the meter. */
  readonly getAllocationStatistics: () => AllocationStatistics;
  /** Reset every peak to current ownership without changing work, frame recording or allocation.
   * @remarks Starts an explicit interval; the reset itself does not enter the meter. */
  readonly resetAllocationPeaks: () => void;
  /** @param enabled Enable cumulative work observation for all live-history modules and projection. */
  readonly setLiveObservation: (enabled: boolean) => void;
  /** @returns Detached cumulative work dictionaries, including failed preparation and rollback work.
   * @remarks Observation starts disabled. Reading statistics does not enter the meter. */
  readonly getLiveStatistics: () => LiveCounters;
  /** @returns Current live ownership and temporary bytes, separate from Wasm capacity.
   * @remarks Shared observations and keys are counted only by store memory. Attribute
   * and projection reference charges are not exclusive allocations and must not be
   * summed. Projection rows are counted once across its indexes; preparation bytes
   * include its arrays. Peaks and drawing-state command buffers are excluded.
   * Reading does not enter the meter. */
  readonly getLiveMemory: () => LiveCounters;
  /** @returns Current physical ownership of all native attributes, including mutable drawing values.
   * @remarks Shared references are counted once until final release. Includes partial
   * allocation successes; excludes allocator overhead and Wasm capacity. Always
   * current regardless of observation, and reading does not enter the meter. */
  readonly getAttributeMemory: () => Readonly<{
    /** Number of attribute descriptors whose final reference has not been released. */
    owners: number;
    /** Successfully allocated descriptor/data/active-array bytes, counted once per owner. */
    exclusiveBytes: number;
  }>;
  /** @param enabled Enable cumulative history work observation. */
  readonly setHistoryObservation: (enabled: boolean) => void;
  /** @returns Cumulative native finite-history work counters. */
  readonly getHistoryStatistics: () => Readonly<Record<string, number>>;
  /** @returns Current history/frame allocations; shared attribute-reference bytes must not be summed. */
  readonly getHistoryMemory: () => Readonly<Record<string, number>>;
  /** @param enabled Enable cumulative point-height and terrain work observation. */
  readonly setHeightObservation: (enabled: boolean) => void;
  /** @returns Cumulative height work counters, read using current heap views. */
  readonly getHeightStatistics: () => Readonly<Record<string, number>>;
  /** @param enabled Enable cumulative surface work observation for this heap. */
  readonly setSurfaceObservation: (enabled: boolean) => void;
  /** @returns Cumulative work across this heap's surface owners. Observation allocates fresh JS metadata only.
   * @remarks originValidationValues, vertexValidationValues and indexValidationValues count attempted
   * scalar validation checks, including rejected values, only while observation is enabled.
   * Cached metadata reads do not increment source-work fields. Cached build entries follow
   * successful scratch allocation and initialization. budgetFallbackPatchBuilds and
   * signedZeroFallbackPatchBuilds are separate subsets of uncachedPatchBuilds; discarded
   * signed-zero metadata initialization still contributes to source-work fields.
   * triangleInvariantEvaluations counts normal/opposite/area preparation after a nonzero
   * determinant, including later misses; cached margin reads add no such calculations.
   * triangleInvariantBuildEvaluations counts normal/opposite/area preparation for every new
   * original triangle, including area-zero entries and later rolled-back work. Retained
   * patches and failed margin allocations add none. Stationary and determinant-zero queries
   * add no query invariant work.
   * retainedIdentityComparisons counts each actual retained-anchor patch-identity comparison,
   * including the valid index hint and visited fallback entries, in stationary refresh and
   * moving validation. Replacement membership checks are excluded. changedRayBoxChecks
   * counts changed patch and enclosing group bounds tested against cached radial rays.
   * traversalBoxChecks counts upper and patch BVH bounds tested during hit searches.
   * All counters freeze while off.
   * buildScratchBytesRequested includes failed scratch malloc requests and is not current or
   * peak ownership. Enabling observation does not reset totals; getters use current heap views. */
  readonly getSurfaceStatistics: () => Readonly<Record<string, number>>;
  /** This facade's opt-in instrumentation, absent for raw calls. */
  readonly meter: Meter | undefined;
  /** C ABI with this facade's optional meter; pointers belong to the shared heap. */
  readonly api: CoreExports;
  /** Linear memory shared by facades of the same instance. */
  readonly memory: WebAssembly.Memory;
  /** Selected backend. */
  readonly variant: 'scalar' | 'simd';
  /** @returns Number of heap expansions. */
  readonly getMemoryGrowths: () => number;
  /** @returns Shared active-interval evaluation count, enabled when any core or facade was created with a meter. */
  readonly getInterpolationEvaluations: () => number;
  /** @param pointer Byte offset. @param count Elements. @returns Borrowed view. */
  readonly doubles: (
    pointer: number,
    count: number
  ) => Float64Array<ArrayBuffer>;
  /** @param pointer Byte offset. @param count Elements. @returns Borrowed view. */
  readonly floats: (
    pointer: number,
    count: number
  ) => Float32Array<ArrayBuffer>;
  /** @param pointer Byte offset. @param count Elements. @returns Borrowed view. */
  readonly integers: (
    pointer: number,
    count: number
  ) => Uint32Array<ArrayBuffer>;
  /** @param bytes Allocation size. @returns Owned pointer; release with api.free. */
  readonly allocate: (bytes: number) => number;
}
