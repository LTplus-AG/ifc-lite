/* tslint:disable */
/* eslint-disable */

export type IfcxParamSliceResult =
| { status: 'ok'; sourceHash: string; bakeProfileDigest: string; records: Record<string, unknown>; children: IfcxParamBakedChild[] }
| { status: 'load-error' | 'evaluation-error'; message: string; code?: string; path?: string; at?: string }
| { status: 'pending'; message: string; path: string };

export interface IfcxParamBakedChild {
    name: string;
    path: string;
    outputDigest: string;
    /** An envelope: the bake marks it invisible. */
    invisible: boolean;
    mesh: { positions: Float64Array; indices: Uint32Array };
}



/**
 * One IFCX file whose parametric occurrences are evaluated. Each definition is loaded and each
 * catalog package read once. Evaluate the occurrences in the order of their paths by UTF-16 code
 * units: once a per-file limit is exceeded, that occurrence and every later one are `pending`.
 */
export class IfcxParamFile {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Evaluates and bakes the occurrence at `path`. `definition_digest` is the digest its composed
     * `ifcxparam::ref` pins. `nodes_json` is an object with the occurrence and every node its
     * `inherits` edges reach, by path, each `{"attributes": {…}, "inherits": {…}}` with the
     * attributes and edges the node has itself.
     */
    evaluate(definition_digest: string, path: string, nodes_json: string, profile: string[]): IfcxParamSliceResult;
    /**
     * `documents` are the canonical definitions and data packages the file embeds, and `meshes` its
     * supplied meshes, each the string the file stores. A text is found under the digest of its
     * bytes only. Every mesh given is on the pin list.
     */
    constructor(documents: string[], meshes: string[]);
}

/**
 * Evaluate an ifcx-param 0.6.0 slice definition and bake the requested representations.
 * `valuesJson` is an object of stored input values. Mesh buffers are owned by JS and
 * contain flat XYZ coordinates in the occurrence frame and flat triangle indices.
 */
export function evaluateIfcxParamSlice(definition_json: string, values_json: string, profile: string[]): IfcxParamSliceResult;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_ifcxparamfile_free: (a: number, b: number) => void;
    readonly evaluateIfcxParamSlice: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly ifcxparamfile_evaluate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly ifcxparamfile_new: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number, b: number) => void;
    readonly __wbindgen_export7: (a: number) => void;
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
