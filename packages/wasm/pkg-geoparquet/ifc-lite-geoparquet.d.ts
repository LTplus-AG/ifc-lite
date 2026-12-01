/* tslint:disable */
/* eslint-disable */

export interface GeoParquetExportJs {
    /** The GeoParquet 1.1 file: one row per entity, WKB `Footprint` column. */
    parquet: Uint8Array;
    /** `EPSG:<code>` when the footprints are in map coordinates, else null. */
    crs: string | null;
    warnings: string[];
    /** Entities with a footprint. */
    elements: number;
    /** Footprints written as a convex hull (mesh too dense to outline). */
    approximated: number;
}



/**
 * Export `content`'s entities with their plan footprints as one GeoParquet
 * file. Georeferencing that cannot be resolved is not an error: the
 * footprints are then in IFC world metres and `warnings` says why.
 */
export function exportGeoParquet(content: Uint8Array | number[]): GeoParquetExportJs;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly exportGeoParquet: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export: (a: number) => void;
    readonly __wbindgen_export2: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export3: (a: number, b: number) => number;
    readonly __wbindgen_export4: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export5: (a: number) => void;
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
