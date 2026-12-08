/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Contract types and admission checks for host-side bounded RDF/SPARQL/SHACL
 * rule evaluation (`bim.semantic.evaluate`).
 *
 * Kept dependency-light in `@ifc-lite/sandbox` so `@ifc-lite/semantic`,
 * `@ifc-lite/sandbox`, and `apps/viewer` share one exact wire contract without
 * introducing a workspace cycle.
 */

import type { Capability } from '@ifc-lite/extensions';

export type SemanticRdfFormat = 'turtle' | 'ntriples';

export interface SemanticRdfInput {
  /** RDF document text (Turtle or N-Triples). */
  content: string;
  /** Serialization format (default: `'turtle'`). */
  format?: SemanticRdfFormat;
  /** Optional prefix used to skolemize blank nodes as `urn:skolem:<prefix>:<id>`. */
  skolemPrefix?: string;
}

export interface SemanticRuleOperation {
  /** Caller-defined operation identifier echoed in the result. */
  id: string;
  /** Read-only SPARQL CONSTRUCT query. */
  query: string;
  /** Optional skolemization prefix for constructed blank nodes (`urn:skolem:<prefix>:b<k>`). */
  skolemPrefix?: string;
  /** Insert newly constructed triples into the private graph (default: `true`). */
  accumulate?: boolean;
  /** Include N-Triples output in the step result (default: `'none'`). */
  returnTriples?: 'none' | 'added' | 'constructed';
}

export interface SemanticSelectQuery {
  /** Caller-defined query identifier echoed in the result. */
  id: string;
  /** Read-only SPARQL SELECT query executed against the final private graph. */
  query: string;
}

export interface SemanticRuleLimits {
  /** Maximum total triples in the private graph (default 20 000, ceiling 50 000). */
  maxGraphTriples?: number;
  /** Maximum constructed triples per CONSTRUCT operation (default 1 000, ceiling 5 000). */
  maxOutputTriples?: number;
  /** Maximum serialized bytes per operation or SELECT result (default 262 144, ceiling 524 288). */
  maxOutputBytes?: number;
  /** Maximum rows returned per SELECT query (default 1 000, ceiling 5 000). */
  maxRows?: number;
  /** Maximum SHACL validation findings (default 500, ceiling 1 000). */
  maxFindings?: number;
  /** WebAssembly instruction and bulk-op fuel budget (default 1 000 000 000, ceiling 2 000 000 000). */
  fuelLimit?: number;
}

export interface SemanticRuleRequest {
  /** Initial RDF inputs loaded in order into a disposable private graph. */
  inputs: SemanticRdfInput[];
  /** Ordered SPARQL CONSTRUCT rule operations. */
  operations?: SemanticRuleOperation[];
  /** Optional SHACL shapes document validated against the final graph. */
  shapes?: string;
  /** Format of `shapes` (default: `'turtle'`). */
  shapesFormat?: SemanticRdfFormat;
  /** Optional read-only SPARQL SELECT queries executed against the final graph. */
  queries?: SemanticSelectQuery[];
  /** Canonicalize `xsd:decimal` and `xsd:integer` lexical forms on load and construct. */
  canonicalizeNumbers?: boolean;
  /** Optional per-job resource caps (always clamped to host ceilings). */
  limits?: SemanticRuleLimits;
}

export interface SemanticRuleStepResult {
  id: string;
  constructed: number;
  added: number;
  durationMs: number;
  triples?: string;
}

export interface SemanticShaclFinding {
  focusNode: string;
  path?: string;
  value?: string;
  severity: 'Violation' | 'Warning' | 'Info';
  message?: string;
  sourceShape?: string;
  sourceConstraintComponent?: string;
}

export interface SemanticTerm {
  type: 'uri' | 'literal' | 'bnode';
  value: string;
  datatype?: string;
  'xml:lang'?: string;
}

export interface SemanticQueryResult {
  id: string;
  columns: string[];
  rows: Record<string, SemanticTerm>[];
  durationMs: number;
}

export interface SemanticRuleMetrics {
  durationMs: number;
  remainingFuel: number;
  wasmMemoryBytes: number;
}

export interface SemanticRuleResult {
  inputTriples: number;
  graphTriples: number;
  operations: SemanticRuleStepResult[];
  findings: SemanticShaclFinding[];
  queries: SemanticQueryResult[];
  metrics: SemanticRuleMetrics;
}

/** Host-provided executor for `bim.semantic.evaluate`. */
export type SemanticRuleRunner = (
  request: SemanticRuleRequest,
  signal?: AbortSignal,
) => Promise<SemanticRuleResult>;

export const SEMANTIC_RULE_DEFAULTS = /*#__PURE__*/ Object.freeze({
  maxGraphTriples: 20_000,
  maxImportBytes: 5 * 1024 * 1024,
  maxOutputTriples: 1_000,
  maxOutputBytes: 256 * 1024,
  maxRows: 1_000,
  maxFindings: 500,
  fuelLimit: 1_000_000_000,
  maxInputs: 64,
  maxOperations: 256,
  maxQueries: 64,
  maxTotalReturnedTripleBytes: 2 * 1024 * 1024,
  maxTotalSelectBytes: 2 * 1024 * 1024,
});

export const SEMANTIC_RULE_CEILINGS = /*#__PURE__*/ Object.freeze({
  maxGraphTriples: 50_000,
  maxImportBytes: 5 * 1024 * 1024,
  maxOutputTriples: 5_000,
  maxOutputBytes: 512 * 1024,
  maxRows: 5_000,
  maxFindings: 1_000,
  fuelLimit: 2_000_000_000,
});

export class SemanticDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SemanticDeniedError';
  }
}

/** True iff `grants` includes the explicit `semantic.evaluate` capability. */
export function hasSemanticEvaluateGrant(grants: readonly Capability[]): boolean {
  return grants.some((cap) => cap.scope === 'semantic' && cap.action === 'evaluate');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clampPositiveIntLimit(name: string, value: unknown, ceiling: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`bim.semantic.evaluate: limits.${name} must be a positive integer`);
  }
  return Math.min(value, ceiling);
}

/** Validate and normalize a caller-supplied `SemanticRuleRequest` before crossing to a host worker. */
export function validateSemanticRuleRequest(raw: unknown): SemanticRuleRequest {
  if (!isPlainObject(raw)) {
    throw new TypeError('bim.semantic.evaluate: request must be an object');
  }
  if (!Array.isArray(raw.inputs) || raw.inputs.length === 0) {
    throw new TypeError('bim.semantic.evaluate: request.inputs must be a non-empty array');
  }
  if (raw.inputs.length > SEMANTIC_RULE_DEFAULTS.maxInputs) {
    throw new RangeError(`bim.semantic.evaluate: at most ${SEMANTIC_RULE_DEFAULTS.maxInputs} inputs are permitted`);
  }
  const inputs: SemanticRdfInput[] = raw.inputs.map((item, idx) => {
    if (!isPlainObject(item) || typeof item.content !== 'string') {
      throw new TypeError(`bim.semantic.evaluate: inputs[${idx}].content must be a string`);
    }
    const format = item.format ?? 'turtle';
    if (format !== 'turtle' && format !== 'ntriples') {
      throw new TypeError(`bim.semantic.evaluate: inputs[${idx}].format must be "turtle" or "ntriples"`);
    }
    if (item.skolemPrefix !== undefined && (typeof item.skolemPrefix !== 'string' || item.skolemPrefix.length === 0)) {
      throw new TypeError(`bim.semantic.evaluate: inputs[${idx}].skolemPrefix must be a non-empty string`);
    }
    return {
      content: item.content,
      format,
      ...(item.skolemPrefix !== undefined ? { skolemPrefix: item.skolemPrefix } : {}),
    };
  });

  let operations: SemanticRuleOperation[] | undefined;
  if (raw.operations !== undefined) {
    if (!Array.isArray(raw.operations)) {
      throw new TypeError('bim.semantic.evaluate: request.operations must be an array');
    }
    if (raw.operations.length > SEMANTIC_RULE_DEFAULTS.maxOperations) {
      throw new RangeError(`bim.semantic.evaluate: at most ${SEMANTIC_RULE_DEFAULTS.maxOperations} operations are permitted`);
    }
    operations = raw.operations.map((op, idx) => {
      if (!isPlainObject(op) || typeof op.id !== 'string' || !op.id || typeof op.query !== 'string' || !op.query) {
        throw new TypeError(`bim.semantic.evaluate: operations[${idx}] requires non-empty string id and query`);
      }
      const returnTriples = op.returnTriples ?? 'none';
      if (returnTriples !== 'none' && returnTriples !== 'added' && returnTriples !== 'constructed') {
        throw new TypeError(`bim.semantic.evaluate: operations[${idx}].returnTriples must be "none", "added", or "constructed"`);
      }
      if (op.skolemPrefix !== undefined && (typeof op.skolemPrefix !== 'string' || op.skolemPrefix.length === 0)) {
        throw new TypeError(`bim.semantic.evaluate: operations[${idx}].skolemPrefix must be a non-empty string`);
      }
      if (op.accumulate !== undefined && typeof op.accumulate !== 'boolean') {
        throw new TypeError(`bim.semantic.evaluate: operations[${idx}].accumulate must be a boolean`);
      }
      return {
        id: op.id,
        query: op.query,
        accumulate: op.accumulate ?? true,
        returnTriples,
        ...(op.skolemPrefix !== undefined ? { skolemPrefix: op.skolemPrefix } : {}),
      };
    });
  }

  if (raw.shapes !== undefined && typeof raw.shapes !== 'string') {
    throw new TypeError('bim.semantic.evaluate: request.shapes must be a string');
  }
  const shapesFormat = raw.shapesFormat ?? 'turtle';
  if (shapesFormat !== 'turtle' && shapesFormat !== 'ntriples') {
    throw new TypeError('bim.semantic.evaluate: request.shapesFormat must be "turtle" or "ntriples"');
  }

  let queries: SemanticSelectQuery[] | undefined;
  if (raw.queries !== undefined) {
    if (!Array.isArray(raw.queries)) {
      throw new TypeError('bim.semantic.evaluate: request.queries must be an array');
    }
    if (raw.queries.length > SEMANTIC_RULE_DEFAULTS.maxQueries) {
      throw new RangeError(`bim.semantic.evaluate: at most ${SEMANTIC_RULE_DEFAULTS.maxQueries} queries are permitted`);
    }
    queries = raw.queries.map((q, idx) => {
      if (!isPlainObject(q) || typeof q.id !== 'string' || !q.id || typeof q.query !== 'string' || !q.query) {
        throw new TypeError(`bim.semantic.evaluate: queries[${idx}] requires non-empty string id and query`);
      }
      return { id: q.id, query: q.query };
    });
  }

  if (raw.canonicalizeNumbers !== undefined && typeof raw.canonicalizeNumbers !== 'boolean') {
    throw new TypeError('bim.semantic.evaluate: request.canonicalizeNumbers must be a boolean');
  }

  let limits: SemanticRuleLimits | undefined;
  if (raw.limits !== undefined) {
    if (!isPlainObject(raw.limits)) {
      throw new TypeError('bim.semantic.evaluate: request.limits must be an object');
    }
    limits = {
      maxGraphTriples: clampPositiveIntLimit('maxGraphTriples', raw.limits.maxGraphTriples, SEMANTIC_RULE_CEILINGS.maxGraphTriples),
      maxOutputTriples: clampPositiveIntLimit('maxOutputTriples', raw.limits.maxOutputTriples, SEMANTIC_RULE_CEILINGS.maxOutputTriples),
      maxOutputBytes: clampPositiveIntLimit('maxOutputBytes', raw.limits.maxOutputBytes, SEMANTIC_RULE_CEILINGS.maxOutputBytes),
      maxRows: clampPositiveIntLimit('maxRows', raw.limits.maxRows, SEMANTIC_RULE_CEILINGS.maxRows),
      maxFindings: clampPositiveIntLimit('maxFindings', raw.limits.maxFindings, SEMANTIC_RULE_CEILINGS.maxFindings),
      fuelLimit: clampPositiveIntLimit('fuelLimit', raw.limits.fuelLimit, SEMANTIC_RULE_CEILINGS.fuelLimit),
    };
  }

  return {
    inputs,
    ...(operations ? { operations } : {}),
    ...(raw.shapes !== undefined ? { shapes: raw.shapes, shapesFormat } : {}),
    ...(queries ? { queries } : {}),
    canonicalizeNumbers: raw.canonicalizeNumbers ?? false,
    ...(limits ? { limits } : {}),
  };
}
