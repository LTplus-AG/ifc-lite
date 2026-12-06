/* tslint:disable */
/* eslint-disable */

export class SemanticGraph {
    free(): void;
    [Symbol.dispose](): void;
    construct(query: string, triple_limit: number, byte_limit: number, skolem_prefix: string | null | undefined, canonicalize_numbers: boolean, accumulate: boolean, return_mode: string): string;
    is_empty(): boolean;
    len(): number;
    load(input: string, format: string, skolem_prefix: string | null | undefined, canonicalize_numbers: boolean): string;
    constructor(max_graph_triples: number, max_import_bytes: number);
    select_json(query: string, row_limit: number, byte_limit: number): string;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_semanticgraph_free: (a: number, b: number) => void;
    readonly semanticgraph_construct: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly semanticgraph_is_empty: (a: number, b: number) => void;
    readonly semanticgraph_len: (a: number, b: number) => void;
    readonly semanticgraph_load: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly semanticgraph_new: (a: number, b: number, c: number) => void;
    readonly semanticgraph_select_json: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly __wbindgen_export: (a: number) => void;
    readonly __wbindgen_export2: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export3: (a: number, b: number) => number;
    readonly __wbindgen_export4: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export5: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export6: (a: number) => void;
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
