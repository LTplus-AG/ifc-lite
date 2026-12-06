/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Metered Oxigraph WebAssembly rule-evaluation engine.
 *
 * Executes ordered SPARQL CONSTRUCT operations, compiled bounded SHACL checks,
 * and final read-only SPARQL SELECT queries against one disposable private
 * graph inside the fuel-metered, memory-capped `@ifc-lite/wasm/semantic` module.
 */

import type {
  InitInput,
  InitOutput,
  SemanticGraph,
} from '@ifc-lite/wasm/semantic';
import {
  SEMANTIC_RULE_DEFAULTS,
  validateSemanticRuleRequest,
  type SemanticQueryResult,
  type SemanticRuleRequest,
  type SemanticRuleResult,
  type SemanticRuleStepResult,
  type SemanticShaclFinding,
  type SemanticTerm,
} from '@ifc-lite/sandbox';
import { assertReadOnlyQuery } from './query.js';
import { compileShaclShapes, type CompiledShaclCheck } from './shacl-compiler.js';

type MeteredOutput = InitOutput & {
  ifclite_semantic_fuel?: WebAssembly.Global<'i64'>;
};

export interface SemanticRuleEvalOptions {
  /** Optional Wasm source (`WebAssembly.Module`, bytes, URL, or fetch input). */
  wasmSource?: InitInput;
  /** Optional abort signal checked between steps (workers also terminate immediately on abort). */
  signal?: AbortSignal;
}

interface LoadSummaryJson {
  loaded: number;
  added: number;
  total: number;
}

interface ConstructSummaryJson {
  constructed: number;
  added: number;
  total: number;
  triples?: string;
}

interface SelectResultJson {
  columns: string[];
  rows: Record<string, SemanticTerm>[];
}

type SemanticWasmBindings = typeof import('@ifc-lite/wasm/semantic');

let cachedModule: WebAssembly.Module | undefined;
let cachedBindings: Promise<SemanticWasmBindings> | undefined;

async function loadSemanticWasmBindings(): Promise<SemanticWasmBindings> {
  if (!cachedBindings) {
    cachedBindings = import('@ifc-lite/wasm/semantic').catch((err) => {
      cachedBindings = undefined;
      throw err;
    });
  }
  return cachedBindings;
}

async function instantiateMeteredWasm(
  bindings: SemanticWasmBindings,
  wasmSource?: InitInput,
): Promise<MeteredOutput> {
  const { default: initSemanticWasm, initSync } = bindings;
  if (wasmSource instanceof WebAssembly.Module) {
    return initSync({ module: wasmSource }) as MeteredOutput;
  }
  if (wasmSource instanceof Uint8Array || wasmSource instanceof ArrayBuffer || ArrayBuffer.isView(wasmSource)) {
    const view = wasmSource instanceof ArrayBuffer
      ? new Uint8Array(wasmSource)
      : new Uint8Array(wasmSource.buffer, wasmSource.byteOffset, wasmSource.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    const mod = new WebAssembly.Module(copy);
    return initSync({ module: mod }) as MeteredOutput;
  }
  if (wasmSource === undefined && cachedModule) {
    return initSync({ module: cachedModule }) as MeteredOutput;
  }
  const output = (await initSemanticWasm(wasmSource ? { module_or_path: wasmSource } : undefined)) as MeteredOutput;
  return output;
}

/** Pre-compile Wasm bytes once so repeated invocations instantiate a fresh instance cleanly. */
export function setCompiledSemanticWasmModule(module: WebAssembly.Module): void {
  cachedModule = module;
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('semantic rule evaluation cancelled');
}

function normalizeWasmError(error: unknown, fuelGlobal?: WebAssembly.Global<'i64'>): Error {
  if (fuelGlobal && BigInt(fuelGlobal.value) === 0n) {
    return new Error('semantic rule evaluation exceeded WebAssembly fuel limit');
  }
  if (error instanceof Error) return error;
  return new Error(String(error));
}

function resolveLimits(request: SemanticRuleRequest) {
  return {
    maxGraphTriples: request.limits?.maxGraphTriples ?? SEMANTIC_RULE_DEFAULTS.maxGraphTriples,
    maxImportBytes: SEMANTIC_RULE_DEFAULTS.maxImportBytes,
    maxOutputTriples: request.limits?.maxOutputTriples ?? SEMANTIC_RULE_DEFAULTS.maxOutputTriples,
    maxOutputBytes: request.limits?.maxOutputBytes ?? SEMANTIC_RULE_DEFAULTS.maxOutputBytes,
    maxRows: request.limits?.maxRows ?? SEMANTIC_RULE_DEFAULTS.maxRows,
    maxFindings: request.limits?.maxFindings ?? SEMANTIC_RULE_DEFAULTS.maxFindings,
    fuelLimit: request.limits?.fuelLimit ?? SEMANTIC_RULE_DEFAULTS.fuelLimit,
  };
}

function executeCompiledCheck(
  graph: SemanticGraph,
  check: CompiledShaclCheck,
  remainingFindings: number,
  maxOutputBytes: number,
): SemanticShaclFinding[] {
  const rowCap = Math.min(remainingFindings + 1, 5_000);
  const raw = graph.select_json(check.query, rowCap, maxOutputBytes);
  const parsed = JSON.parse(raw) as SelectResultJson;
  const out: SemanticShaclFinding[] = [];
  for (const row of parsed.rows) {
    if (out.length >= remainingFindings) {
      throw new Error('SHACL report finding limit');
    }
    const focusTerm = check.isSparqlConstraint ? row.this : row.focus;
    if (!focusTerm) continue;
    const valueTerm = check.isSparqlConstraint ? row.value : (check.hasValueBinding ? row.value : undefined);
    const pathTerm = check.isSparqlConstraint ? row.path : undefined;
    const path = pathTerm?.value ?? check.path;
    out.push({
      focusNode: focusTerm.value,
      ...(path ? { path } : {}),
      ...(valueTerm ? { value: valueTerm.value } : {}),
      severity: check.severity,
      ...(check.message ? { message: check.message } : {}),
      sourceShape: check.sourceShape,
      sourceConstraintComponent: check.sourceConstraintComponent,
    });
  }
  return out;
}

/**
 * Evaluate a bounded RDF/SPARQL/SHACL rule job in a disposable, fuel-metered
 * Oxigraph WebAssembly graph.
 */
export async function evaluateSemanticRules(
  rawRequest: SemanticRuleRequest,
  options: SemanticRuleEvalOptions = {},
): Promise<SemanticRuleResult> {
  const startedAt = performance.now();
  const request = validateSemanticRuleRequest(rawRequest);
  const limits = resolveLimits(request);

  // Validate all SPARQL operations, SELECT queries, and SHACL shapes BEFORE
  // touching WebAssembly memory.
  for (const op of request.operations ?? []) {
    const kind = assertReadOnlyQuery(op.query);
    if (kind !== 'construct') {
      throw new Error(`Operation "${op.id}" must be a read-only CONSTRUCT query`);
    }
  }
  for (const q of request.queries ?? []) {
    const kind = assertReadOnlyQuery(q.query);
    if (kind !== 'select') {
      throw new Error(`Query "${q.id}" must be a read-only SELECT query`);
    }
  }
  const compiledShacl = request.shapes !== undefined
    ? compileShaclShapes(request.shapes, request.shapesFormat ?? 'turtle')
    : undefined;

  checkAborted(options.signal);
  const wasmBindings = await loadSemanticWasmBindings();
  const instance = await instantiateMeteredWasm(wasmBindings, options.wasmSource);
  const fuelGlobal = instance.ifclite_semantic_fuel;
  if (!fuelGlobal) {
    throw new Error('Semantic WebAssembly module is not fuel-metered (missing ifclite_semantic_fuel export)');
  }
  fuelGlobal.value = BigInt(limits.fuelLimit);

  const { SemanticGraph } = wasmBindings;
  let graph: SemanticGraph | undefined;
  try {
    graph = new SemanticGraph(limits.maxGraphTriples, limits.maxImportBytes);
    const canonicalize = request.canonicalizeNumbers === true;

    let inputTriples = 0;
    for (const input of request.inputs) {
      checkAborted(options.signal);
      const summary = JSON.parse(
        graph.load(input.content, input.format ?? 'turtle', input.skolemPrefix ?? null, canonicalize),
      ) as LoadSummaryJson;
      inputTriples = summary.total;
    }

    const operations: SemanticRuleStepResult[] = [];
    let returnedTripleBytes = 0;
    for (const op of request.operations ?? []) {
      checkAborted(options.signal);
      const stepStart = performance.now();
      const summary = JSON.parse(
        graph.construct(
          op.query,
          limits.maxOutputTriples,
          limits.maxOutputBytes,
          op.skolemPrefix ?? null,
          canonicalize,
          op.accumulate ?? true,
          op.returnTriples ?? 'none',
        ),
      ) as ConstructSummaryJson;
      if (summary.triples !== undefined) {
        returnedTripleBytes += new TextEncoder().encode(summary.triples).byteLength;
        if (returnedTripleBytes > SEMANTIC_RULE_DEFAULTS.maxTotalReturnedTripleBytes) {
          throw new Error('cumulative returned triples byte limit');
        }
      }
      operations.push({
        id: op.id,
        constructed: summary.constructed,
        added: summary.added,
        durationMs: performance.now() - stepStart,
        ...(summary.triples !== undefined ? { triples: summary.triples } : {}),
      });
    }

    const findings: SemanticShaclFinding[] = [];
    if (compiledShacl) {
      for (const check of compiledShacl.checks) {
        checkAborted(options.signal);
        const remaining = limits.maxFindings - findings.length;
        if (remaining <= 0) throw new Error('SHACL report finding limit');
        findings.push(...executeCompiledCheck(graph, check, remaining, limits.maxOutputBytes));
      }
    }

    const queries: SemanticQueryResult[] = [];
    for (const q of request.queries ?? []) {
      checkAborted(options.signal);
      const qStart = performance.now();
      const parsed = JSON.parse(graph.select_json(q.query, limits.maxRows, limits.maxOutputBytes)) as SelectResultJson;
      queries.push({
        id: q.id,
        columns: parsed.columns,
        rows: parsed.rows,
        durationMs: performance.now() - qStart,
      });
    }

    const graphTriples = graph.len();
    return {
      inputTriples,
      graphTriples,
      operations,
      findings,
      queries,
      metrics: {
        durationMs: performance.now() - startedAt,
        remainingFuel: Number(BigInt(fuelGlobal.value)),
        wasmMemoryBytes: instance.memory.buffer.byteLength,
      },
    };
  } catch (error) {
    throw normalizeWasmError(error, fuelGlobal);
  } finally {
    if (graph) {
      try {
        graph.free();
      } catch (freeErr) {
        // After a fuel trap, calling back into a trapped Wasm instance can throw.
        // The disposable worker is terminated immediately after returning.
        if (!fuelGlobal || BigInt(fuelGlobal.value) !== 0n) {
          console.warn('[ifc-lite/semantic] failed to free SemanticGraph:', freeErr);
        }
      }
    }
  }
}
