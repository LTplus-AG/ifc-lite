/* tslint:disable */
/* eslint-disable */

export class DiffModel {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Explicit internal batch; no retained input or implicit cache.
     */
    static buildFingerprintBatch(bytes: Uint8Array | number[]): Uint8Array;
    /**
     * One result buffer preserves absent fields and every UTF-16 code unit.
     */
    comparePacked(head: DiffModel, options: any): Uint8Array;
    /**
     * Compare this base model with a head model, returning row-index records.
     * No JS reference is serialized, cloned, or retained inside WASM.
     */
    compare(head: DiffModel, options: any): any;
    /**
     * Private facade constructor: one UTF-16 dictionary buffer, no per-string host reads.
     */
    static fromPacked(strings: Uint8Array | number[], fields: Uint32Array | number[], flags: Uint8Array | number[], boxes: Float64Array | number[], volumes: Float64Array | number[], component_offsets: Uint32Array | number[], component_pairs: Uint32Array | number[]): DiffModel;
    /**
     * Create an owned model from columnar buffers. Call free() when finished;
     * a model may participate in any number of comparisons before that.
     */
    constructor(strings: any, fields: Uint32Array | number[], flags: Uint8Array | number[], boxes: Float64Array | number[], volumes: Float64Array | number[], component_offsets: Uint32Array | number[], component_pairs: Uint32Array | number[]);
    readonly entityCount: number;
}

/**
 * Component hashes share the canonical Rust attribute projection.
 */
export function diffBuildComponentFingerprints(input: any): any;

/**
 * Hash adapter data directly in Rust without a JSON text round trip.
 */
export function diffBuildDataFingerprint(input: any): string;

/**
 * Facade ordering (#8114): the engine string-length checks of collections the
 * facade has just projected, run where the oracle sorts and hashes them and so
 * before the facade reads the adapter's next field. Never a fingerprint.
 */
export function diffCheckFingerprintCollections(input: any, components: boolean): void;

/**
 * Normalize, deduplicate and validate an identity or lineage sidecar.
 */
export function diffCreateSidecar(text: string, lineage: boolean): string;

export function diffCreateSidecarValue(value: any, lineage: boolean): any;

/**
 * Derive only committed one-to-one content identities, preserving input order.
 */
export function diffIdentityMapFromContentMatches(value: any): any;

/**
 * Derive identities only from explicitly accepted successor suggestions.
 */
export function diffIdentityMapFromSuccessors(value: any): any;

/**
 * Return head/base pairs in JavaScript Map insertion order.
 */
export function diffKeyAliasesFromLineage(value: any): any;

export function diffKeyAliasesFromSidecarValue(value: any): [string, string][];

/**
 * Return ordered conflict diagnostics for caller-supplied lineage entries.
 */
export function diffLineageConflicts(value: any): string[];

/**
 * Assemble lineage with the same native logic used for native comparisons.
 */
export function diffLineageOfDiff(value: any, accepted: any, reasons: any, relations: any): any;

/**
 * Rust owns normalization; the facade retains host warning/String fallback.
 */
export function diffNormalizeValue(value: any): string | number | boolean | null;

/**
 * Migrate keys while observing only the selected entries and policy fields.
 */
export function diffRekeyByLineage(keys: any, value: any, deleted: any, policy: string): any;

/**
 * Emit JSON.stringify-compatible pretty bytes and the trailing newline.
 */
export function diffSerializeSidecar(text: string): string;

/**
 * Host JSON observations preserve toJSON, unsupported values, and exceptions;
 * Rust owns the public operation's spacing and trailing-newline contract.
 */
export function diffSerializeSidecarValue(value: any): string;

export function diffSidecarValueMismatches(pinned: any, models: any, lineage: boolean): string[];

/**
 * Raw code units preserve JS strings that cannot be represented as Rust UTF-8.
 */
export function diffStableHash(units: Uint16Array | number[]): string;

/**
 * Host decoding preserves lone UTF-16 units even inside conflict diagnostics.
 */
export function diffValidateSidecar(text: string, lineage: boolean): string[];

export function diffValidateSidecarValue(value: any, lineage: boolean): string[];

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_diffmodel_free: (a: number, b: number) => void;
    readonly diffBuildComponentFingerprints: (a: number, b: any) => void;
    readonly diffBuildDataFingerprint: (a: number, b: any) => void;
    readonly diffCheckFingerprintCollections: (a: number, b: any, c: number) => void;
    readonly diffCreateSidecar: (a: number, b: any, c: number) => void;
    readonly diffCreateSidecarValue: (a: number, b: any, c: number) => void;
    readonly diffIdentityMapFromContentMatches: (a: number, b: any) => void;
    readonly diffIdentityMapFromSuccessors: (a: number, b: any) => void;
    readonly diffKeyAliasesFromLineage: (a: number, b: any) => void;
    readonly diffKeyAliasesFromSidecarValue: (a: number, b: any) => void;
    readonly diffLineageConflicts: (a: number, b: any) => void;
    readonly diffLineageOfDiff: (a: number, b: any, c: any, d: any, e: any) => void;
    readonly diffNormalizeValue: (a: number, b: any) => void;
    readonly diffRekeyByLineage: (a: number, b: any, c: any, d: any, e: number, f: number) => void;
    readonly diffSerializeSidecar: (a: number, b: any) => void;
    readonly diffSerializeSidecarValue: (a: number, b: any) => void;
    readonly diffSidecarValueMismatches: (a: number, b: any, c: any, d: number) => void;
    readonly diffStableHash: (a: number, b: number, c: number) => void;
    readonly diffValidateSidecar: (a: number, b: any, c: number) => void;
    readonly diffValidateSidecarValue: (a: number, b: any, c: number) => void;
    readonly diffmodel_buildFingerprintBatch: (a: number, b: number, c: number) => void;
    readonly diffmodel_compare: (a: number, b: number, c: number, d: any) => void;
    readonly diffmodel_comparePacked: (a: number, b: number, c: number, d: any) => void;
    readonly diffmodel_entityCount: (a: number) => number;
    readonly diffmodel_fromPacked: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => void;
    readonly diffmodel_new: (a: number, b: any, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_export6: (a: number, b: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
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
