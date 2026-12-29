/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/* tslint:disable */
/* eslint-disable */

export function analyze_context_shadows(input_json: string): string;

export function certify_geodetic_controls(input_json: string): string;

export function clip_context_terrain(json: string): string;

export function compute_context_earthworks(input_json: string): string;

/**
 * Small standalone wasm boundary: one JSON description, packed views, and checked [offset,length] spans.
 */
export function decode_context_metadata(extension_json: string, bytes: Uint8Array | number[], spans_json: string): string;

export function evaluate_geoid_grid_points(grid_bytes: Uint8Array | number[], expected_sha256: string | null | undefined, points_json: string): string;

export function extrude_context_massing(input_json: string): string;

export function plan_context_corridor(input_json: string): string;

export function plan_context_coverage(request_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly analyze_context_shadows: (a: number, b: number, c: number) => void;
    readonly certify_geodetic_controls: (a: number, b: number, c: number) => void;
    readonly clip_context_terrain: (a: number, b: number, c: number) => void;
    readonly compute_context_earthworks: (a: number, b: number, c: number) => void;
    readonly decode_context_metadata: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly evaluate_geoid_grid_points: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly extrude_context_massing: (a: number, b: number, c: number) => void;
    readonly plan_context_corridor: (a: number, b: number, c: number) => void;
    readonly plan_context_coverage: (a: number, b: number, c: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
