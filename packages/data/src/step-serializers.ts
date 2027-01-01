/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-agnostic STEP (ISO 10303-21) serialization primitives.
 *
 * This is the SINGLE source of truth for STEP value / entity / header
 * serialization and parsing. The codegen-emitted per-schema bundles and the
 * parser runtime bundle both re-export these symbols, binding their own
 * `SCHEMA_REGISTRY` to the registry-coupled helpers (`toStepLineWithRegistry`,
 * `generateStepFileWithRegistry`). The logic therefore exists in exactly one
 * place and the per-schema `serializers.ts` files are thin, drift-proof
 * re-exports.
 */

export { parseStepValue } from './step-value-parser.js';

/**
 * STEP value types
 */
export type StepValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | StepValue[]
  | EntityRef
  | { literal: string }
  | EnumValue;

/** Quote text literally, including STEP-looking `$`, `*`, references and enums. */
export function stepString(value: string): { literal: string } {
  return { literal: value };
}

/**
 * Entity reference (#123)
 */
export interface EntityRef {
  ref: number;
}

/**
 * Enum value (.VALUE.)
 */
export interface EnumValue {
  enum: string;
}

/**
 * Base interface for serializable entities
 */
export interface StepEntity {
  /** Express ID (#123) */
  expressId: number;
  /** IFC type name */
  type: string;
  /** Attribute values */
  [key: string]: unknown;
}

/**
 * Minimal structural view of a schema registry that {@link toStepLineWithRegistry}
 * needs. The generated `SchemaRegistry` (with full entity metadata) satisfies
 * this, so callers pass their bundle's `SCHEMA_REGISTRY` directly.
 */
export interface StepSchemaRegistry {
  entities: Record<string, { allAttributes?: ReadonlyArray<{ name: string }> } | undefined>;
}

/**
 * Check if value is an entity reference
 */
export function isEntityRef(value: unknown): value is EntityRef {
  return typeof value === 'object' && value !== null && 'ref' in value;
}

/**
 * Check if value is an enum value
 */
export function isEnumValue(value: unknown): value is EnumValue {
  return typeof value === 'object' && value !== null && 'enum' in value;
}

/**
 * Create an entity reference
 */
export function ref(id: number): EntityRef {
  return { ref: id };
}

/**
 * Create an enum value
 */
export function enumVal(value: string): EnumValue {
  return { enum: value };
}

/**
 * Format a finite number as a valid ISO-10303-21 STEP REAL literal.
 *
 * A conforming REAL always carries a decimal point in its mantissa and an
 * uppercase `E` for the exponent. JavaScript's `Number.prototype.toString`
 * emits neither reliably: an integer-valued exponential prints as `5e-8`
 * (lowercase `e`, no mantissa dot) and would become an invalid token if a bare
 * `.` were appended (`5e-8.`). This rewrites the mantissa/exponent into the
 * STEP form (`5.E-8`, `1.5E-7`, `1.E+21`).
 *
 * This is the SINGLE source of the mantissa/`E` rewrite; the export package's
 * `toStepReal` / `toStepRealScaled` reuse it so the rule lives in one place.
 * Callers guard non-finite input (`serializeValue` maps it to `$`).
 */
export function formatStepReal(value: number): string {
  const s = value.toString();
  const e = s.indexOf('e');
  if (e !== -1) {
    let mantissa = s.slice(0, e);
    const exp = s.slice(e + 1);
    if (!mantissa.includes('.')) mantissa += '.';
    return `${mantissa}E${exp}`;
  }
  return s.includes('.') ? s : `${s}.`;
}

const MAX_STEP_SERIALIZE_DEPTH = 256;

/**
 * Serialize a single value to STEP format
 */
export function serializeValue(value: StepValue): string {
  return serializeValueInner(value, undefined, 0);
}

function serializeValueInner(value: StepValue, seen: Set<unknown> | undefined, depth: number): string {
  if (value && typeof value === 'object' && 'literal' in value) {
    return "'" + escapeStepString(value.literal) + "'";
  }
  // Null/undefined -> $
  if (value === null || value === undefined) {
    return '$';
  }

  // Derived value -> *
  if (value === '*') {
    return '*';
  }

  // Boolean
  if (typeof value === 'boolean') {
    return value ? '.T.' : '.F.';
  }

  // Number
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return '$';
    }
    return formatStepReal(value);
  }

  // String
  if (typeof value === 'string') {
    return "'" + escapeStepString(value) + "'";
  }

  // Entity reference
  if (isEntityRef(value)) {
    if (!Number.isSafeInteger(value.ref) || value.ref < 0) {
      throw new Error(`Invalid STEP entity reference: ${value.ref}`);
    }
    return '#' + value.ref;
  }

  // Enum value
  if (isEnumValue(value)) {
    return '.' + value.enum + '.';
  }

  // Array/List
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '()';
    }
    if (depth >= MAX_STEP_SERIALIZE_DEPTH) {
      throw new Error(`STEP list nesting depth exceeds limit (${MAX_STEP_SERIALIZE_DEPTH})`);
    }
    const active = seen ?? new Set<unknown>();
    if (active.has(value)) {
      throw new Error('Cannot serialize cyclic STEP list');
    }
    active.add(value);
    try {
      const parts: string[] = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        parts[i] = serializeValueInner(value[i] as StepValue, active, depth + 1);
      }
      return '(' + parts.join(',') + ')';
    } finally {
      active.delete(value);
    }
  }

  // Object (shouldn't happen for valid STEP values)
  return '$';
}

/**
 * Escape a string for STEP format.
 *
 * Backslash and single-quote are doubled per ISO-10303-21. Control characters
 * (CR/LF and other C0 codes plus DEL) are `\X2\00HH\X0\` directives, one per
 * character, like every other character outside 32-126: the record stays on
 * one line (no raw byte below 32 is written) and `parseStepValue` reads the
 * character back. A space, which this wrote before, lost it.
 *
 * ISO 10303-21 6.3.3.4 restricts a literal's plain-text bytes to the "basic
 * graphic" range 32-126; anything else is a control directive (`\X\HH`,
 * `\X2\HHHH\X0\`, `\X4\HHHHHHHH\X0\`), never a raw byte, and buildingSMART
 * says the same for IFC2X3/IFC4/IFC4X3. A reader decoding as ISO-8859-1 (what
 * the base standard and most consumers assume) turns raw UTF-8 into mojibake or
 * a broken parse: IfcOpenShell#699/#1016, files rejected by Solibri. The one TS
 * implementation (#3300); export re-exports it, a vector test pins Rust parity.
 */
export function escapeStepString(str: string): string {
  const escaped = str.replace(/\\/g, '\\\\').replace(/'/g, "''");
  // Reuse the native scans' printable ASCII result without rebuilding (#7363).
  if (!/[^\x20-\x7E]/.test(escaped)) return escaped;
  // Directive encoding for everything outside 32-126, one character at a time.
  // Must run AFTER backslash-doubling above: the directive's own backslashes
  // are literal syntax the reader expects undoubled.
  let out = '';
  for (const ch of escaped) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 32 && cp <= 126) {
      out += ch;
    } else if (cp <= 0xFFFF) {
      out += `\\X2\\${cp.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`;
    } else {
      out += `\\X4\\${cp.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`;
    }
  }
  return out;
}

/**
 * Serialize an entity to a STEP line, resolving its attribute order from the
 * supplied schema registry.
 */
export function toStepLineWithRegistry(registry: StepSchemaRegistry, entity: StepEntity): string {
  const schema = Object.hasOwn(registry.entities, entity.type) ? registry.entities[entity.type] : undefined;
  if (!schema) {
    throw new Error(`Unknown entity type: ${entity.type}`);
  }

  // Get all attributes in order
  const values: string[] = [];
  for (const attr of schema.allAttributes ?? []) {
    const value = entity[attr.name];
    values.push(serializeValue(value as StepValue));
  }

  return `#${entity.expressId}=${entity.type.toUpperCase()}(${values.join(',')});`;
}

/**
 * Generate STEP file header.
 *
 * `description`, `author`, and `organization` accept either a single string
 * or an array, so a round-trip export can reproduce a multi-item source
 * `FILE_DESCRIPTION` / multiple authors verbatim. `schema` is a free string so
 * exact tokens like `IFC4X3_ADD2` survive (the coarse enum would flatten them).
 * All string fields are STEP-escaped.
 *
 * An empty list is written as `('')`: ISO 10303-21 declares all three as
 * `LIST [1:?] OF STRING (256)`, so `()` is not a valid value for them.
 */
export function generateHeader(options: {
  description?: string | string[];
  implementationLevel?: string;
  author?: string | string[];
  organization?: string | string[];
  application?: string;
  schema: string;
  filename?: string;
  timeStamp?: string;
  preprocessorVersion?: string;
  originatingSystem?: string;
  authorization?: string;
}): string {
  const toList = (v: string | string[] | undefined, fallback: string[]): string[] =>
    v === undefined ? fallback : Array.isArray(v) ? v : [v];
  const quoteList = (items: string[]): string =>
    '(' + (items.length > 0 ? items : ['']).map(s => "'" + escapeStepString(s) + "'").join(',') + ')';

  const now = options.timeStamp ?? new Date().toISOString().replace(/\.\d{3}Z$/, ''); // ISO 8601 time_stamp: keep '-'/':', drop only ms+'Z'
  const description = toList(options.description, ['ViewDefinition [CoordinationView]']);
  const implementationLevel = options.implementationLevel || '2;1';
  const authors = toList(options.author, ['']);
  const orgs = toList(options.organization, ['']);
  const app = options.application || 'ifc-lite';
  const preprocessor = options.preprocessorVersion || app;
  const originatingSystem = options.originatingSystem || app;
  const authorization = options.authorization ?? '';
  const filename = options.filename || 'output.ifc';

  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(${quoteList(description)},'${escapeStepString(implementationLevel)}');
FILE_NAME('${escapeStepString(filename)}','${escapeStepString(now)}',${quoteList(authors)},${quoteList(orgs)},'${escapeStepString(preprocessor)}','${escapeStepString(originatingSystem)}','${escapeStepString(authorization)}');
FILE_SCHEMA(('${escapeStepString(options.schema)}'));
ENDSEC;
`;
}

/**
 * Generate complete STEP file content, resolving entity attribute order from
 * the supplied schema registry.
 */
export function generateStepFileWithRegistry(
  registry: StepSchemaRegistry,
  entities: StepEntity[],
  options: Parameters<typeof generateHeader>[0]
): string {
  const header = generateHeader(options);

  // Sort entities by ID for deterministic output
  const sorted = [...entities].sort((a, b) => a.expressId - b.expressId);

  const data = sorted.map(e => toStepLineWithRegistry(registry, e)).join('\n');

  return `${header}DATA;
${data}
ENDSEC;
END-ISO-10303-21;
`;
}
