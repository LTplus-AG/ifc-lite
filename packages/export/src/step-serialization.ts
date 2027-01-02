/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure STEP format serialization utilities.
 *
 * All functions in this module are pure (no side-effects, no external state)
 * and deal exclusively with converting data to ISO 10303-21 STEP format strings.
 *
 * Three neighbours are deliberately NOT here, because none turns a value into
 * a token and each has rules of its own worth finding on its own:
 *   - `step-argument-parser.ts` reads a record's arguments back OUT of a line
 *     and writes one slot by index (`splitTopLevelListItems`, `replaceStepArgument`,
 *     `splitTopLevelStepArguments`);
 *   - `step-file-assembly.ts` joins a finished header and finished entity lines
 *     into the delivered file (`assembleStepBytes`, `assembleStepBlob`);
 *   - `property-value-serialization.ts` (split out by #3184) is the IFC
 *     property `NominalValue` token for a `PropertyValueType`
 *     (`serializePropertyValue`) — the property-TYPE-NAME mapping table, not a
 *     generic STEP token, and worth reading on its own.
 */

import type { NoteWhole } from './rounded-records.js';
import { serializeValue, type IfcAttributeValue, type SchemaRegistry } from '@ifc-lite/parser';
import { ifc4Registry } from './ifc4-registry.js';
import { QuantityType, formatStepReal, escapeStepString, isCompleteStepNumericLiteral, largeIntegerDigits } from '@ifc-lite/data';
import { serializeBinaryInner, serializeBinarySlotValue } from './step-binary.js';

/**
 * Re-exported so every existing `import { escapeStepString } from
 * './step-serialization.js'` call site keeps working. The implementation
 * lives once, in `@ifc-lite/data` (#3300) — this package used to keep its
 * own byte-identical copy.
 */
export { escapeStepString };

/** EXPRESS base primitives a defined type ultimately resolves to. */
const EXPRESS_PRIMITIVES = new Set(['BOOLEAN', 'LOGICAL', 'INTEGER', 'REAL', 'NUMBER', 'STRING', 'BINARY']);

/** Per-registry `IFC…` token → registry key, for {@link canonicalTypeName}. */
const TYPE_KEYS_BY_TOKEN = new WeakMap<SchemaRegistry['types'], Map<string, string>>();

/**
 * The registry key a type name spells, matched the way the written token is:
 * `IFCLENGTHMEASURE`, `LengthMeasure` and `IfcLengthMeasure` all write
 * `IFCLENGTHMEASURE`, so all resolve to `IfcLengthMeasure`. A `Map`, not an
 * object, so no inherited name can match. A caller's registry may gain a type
 * after the first lookup, so a miss rebuilds the map before giving up.
 */
function canonicalTypeName(typeName: string, types: SchemaRegistry['types']): string {
  if (Object.prototype.hasOwnProperty.call(types, typeName)) return typeName;
  let token = typeName.toUpperCase();
  if (!token.startsWith('IFC')) token = `IFC${token}`;
  let key = TYPE_KEYS_BY_TOKEN.get(types)?.get(token);
  if (key === undefined) {
    const keys = new Map(Object.keys(types).map((k) => [k.toUpperCase(), k]));
    TYPE_KEYS_BY_TOKEN.set(types, keys);
    key = keys.get(token);
  }
  return key ?? typeName;
}

/**
 * Resolve an IFC defined type (`IfcLengthMeasure`, `IfcPositiveLengthMeasure`,
 * `IfcBoolean`, …) to its underlying EXPRESS primitive (`REAL`, `BOOLEAN`, …)
 * by walking the schema registry's `types` alias chain. Returns `null` for a
 * type the registry doesn't know or one that bottoms out in an entity/select.
 * The name is matched case-insensitively, with the `Ifc` prefix optional
 * (#8312). `registry` defaults to the parser's IFC4 pin.
 */
export function resolveExpressBase(typeName: string, registry: SchemaRegistry = ifc4Registry()): string | null {
  let cursor: string | undefined = canonicalTypeName(typeName, registry.types);
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    // Own-property, not bare bracket access: SCHEMA_REGISTRY.types is a plain
    // object literal, so `types['constructor']` reaches Object.prototype and
    // hands back the Object CONSTRUCTOR. That is truthy, so the `!underlying`
    // check below passes it through and `.replace()` on the next line throws
    // `TypeError: underlying.replace is not a function` from a function whose
    // contract is to return null for a type it does not know. Sibling of #3063.
    const underlying: string | undefined = Object.prototype.hasOwnProperty.call(registry.types, cursor)
      ? registry.types[cursor]
      : undefined;
    if (!underlying) return null;
    // Strip width qualifiers like `STRING(255)` before the primitive test.
    const head = underlying.replace(/\(.*$/, '').trim().toUpperCase();
    if (EXPRESS_PRIMITIVES.has(head)) return head;
    cursor = underlying; // nested alias, e.g. IfcPositiveLengthMeasure -> IfcLengthMeasure
  }
  return null;
}

/**
 * Interpret a `{ typed }` marker's boolean/logical inner value. The marker
 * accepts `string | number | boolean`, so a caller may copy a value straight
 * from the parser as a STEP token string (`'.T.'`/`'.F.'`/`'.U.'`) or a word
 * (`'true'`). A plain JS truthiness test would corrupt these — `'.F.'` is a
 * truthy string — so normalize to a tri-state: `true` / `false` / `null`
 * (unknown, valid only for LOGICAL).
 */
function coerceLogical(value: string | number | boolean): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const t = value.trim().toUpperCase();
  if (t === 'TRUE' || t === '.T.' || t === 'T' || t === '1') return true;
  if (t === 'FALSE' || t === '.F.' || t === 'F' || t === '0') return false;
  return null;
}

/** The digits written for a value where only a whole number can stand: rounded, halves up. `null`: there are none. */
export function stepIntegerDigits(value: unknown): string | null {
  return largeIntegerDigits(value) ?? toStepInteger(Math.round(Number(value)));
}

/**
 * Serialize the inner value of a type-qualified token according to the resolved
 * EXPRESS primitive of its declared type. REAL/NUMBER always carry a decimal
 * point; BOOLEAN/LOGICAL emit `.T.`/`.F.`/`.U.`; STRING/BINARY are quoted.
 * An unresolved base falls back to inferring from the JS value.
 */
function serializeInnerByBase(value: string | number | boolean, base: string | null, note?: NoteWhole): string {
  switch (base) {
    case 'REAL':
      return toStepReal(Number(value));
    case 'NUMBER':
      return largeIntegerDigits(value) ?? toStepReal(Number(value));
    case 'INTEGER': {
      // Rounded as a property is, and noted for `rounded-records.ts` (#14819).
      const digits = stepIntegerDigits(value);
      if (digits === null) throw new Error(`Cannot write ${Number(value)} as a STEP INTEGER: it is not a finite value below 1e21`);
      note?.(value, digits);
      return digits;
    }
    case 'BOOLEAN':
      // A BOOLEAN has no unknown state; an unrecognized token coerces to `.F.`.
      return coerceLogical(value) === true ? '.T.' : '.F.';
    case 'LOGICAL': {
      const logical = coerceLogical(value);
      return logical === true ? '.T.' : logical === false ? '.F.' : '.U.';
    }
    case 'STRING':
      return `'${escapeStepString(String(value))}'`;
    case 'BINARY':
      return serializeBinaryInner(value);
    default:
      if (typeof value === 'boolean') return value ? '.T.' : '.F.';
      if (typeof value === 'number') return Number.isInteger(value) ? integralToken(value) : toStepReal(value);
      return `'${escapeStepString(String(value))}'`;
  }
}

/**
 * Serialize a type-qualified STEP value `IFC<TYPE>(<inner>)` — the form a SELECT
 * member that is a defined type requires (`IFCBOOLEAN(.T.)`,
 * `IFCLENGTHMEASURE(3.)`). `type` is the IFC type name (`'IfcBoolean'`); the
 * inner value is serialized to match that type's underlying primitive.
 */
export function serializeTypedMarker(type: string, value: string | number | boolean | number[], form: SlotForm = {}): string {
  let token = type.toUpperCase();
  if (!token.startsWith('IFC')) token = `IFC${token}`;
  // The token is written bare, outside any string quotes: a `(`, `;` or newline
  // in an untrusted `typed.type` would close the attribute list and inject whole
  // records into DATA (the class-name guard of EXPORT-STEP-26).
  if (!/^IFC[A-Z][A-Z0-9_]*$/.test(token)) {
    throw new Error(`Cannot write ${JSON.stringify(type)} as a STEP type name: it is not an IFC identifier`);
  }
  if (Array.isArray(value)) {
    // IFC4 indexed segments are defined aggregate SELECT members (#8447).
    const validLength = token === 'IFCLINEINDEX' ? value.length >= 2
      : token === 'IFCARCINDEX' && value.length === 3;
    if (!validLength || !value.every((index) => Number.isSafeInteger(index) && index > 0)) {
      throw new Error(`Cannot write ${token}: expected positive integer segment indices`);
    }
    return `${token}((${value.join(',')}))`;
  }
  const base = (form.registry && resolveExpressBase(type, form.registry)) ?? resolveExpressBase(type);
  return `${token}(${serializeInnerByBase(value, base, form.note)})`;
}

/**
 * Convert a number to a valid STEP REAL literal.
 *
 * Delegates the mantissa/`E` rewrite to the shared {@link formatStepReal} so
 * exponential magnitudes serialize as valid STEP (`5e-8` -> `5.E-8`, `1e21` ->
 * `1.E+21`, `1.5e-7` -> `1.5E-7`) rather than the invalid `5e-8.` /
 * lowercase-`e` forms a bare decimal-point append produced.
 *
 * A non-finite value THROWS (#7679). It used to be written as a made-up `0.`,
 * which turned a NaN measure into a real zero. `$` ("omitted") is the reading
 * only a caller that owns a whole optional attribute or property value can
 * give, so those callers test `Number.isFinite` first; every other slot is
 * refused here. The Rust writer (`jsval.rs::to_step_real`) refuses identically.
 */
export function toStepReal(v: number): string {
  if (!Number.isFinite(v)) throw new Error(`Cannot write ${v} as a STEP REAL: it has no finite value`);
  return formatStepReal(v);
}

/**
 * The digits of a finite integral number below 1e21, or `null`.
 * `String(1e21)` is `1e+21`, which is not a STEP INTEGER (#7679). Not 2^53:
 * the digits of a value between 2^53 and 1e21 are still a valid STEP INTEGER.
 */
export function toStepInteger(v: number): string | null {
  return Number.isFinite(v) && Math.abs(v) < 1e21 ? String(v === 0 ? 0 : v) : null;
}

/** An integral finite number as a token: INTEGER digits below 1e21, the REAL form from there up. */
function integralToken(v: number): string {
  return toStepInteger(v) ?? formatStepReal(v);
}

/**
 * Map QuantityType enum to IFC STEP entity type name.
 */
export function quantityTypeToIfcType(type: QuantityType): string {
  switch (type) {
    case QuantityType.Length: return 'IFCQUANTITYLENGTH';
    case QuantityType.Area: return 'IFCQUANTITYAREA';
    case QuantityType.Volume: return 'IFCQUANTITYVOLUME';
    case QuantityType.Count: return 'IFCQUANTITYCOUNT';
    case QuantityType.Weight: return 'IFCQUANTITYWEIGHT';
    case QuantityType.Time: return 'IFCQUANTITYTIME';
    case QuantityType.Number: return 'IFCQUANTITYNUMBER';
    default: return 'IFCQUANTITYCOUNT';
  }
}

/**
 * True when a STEP source token is a REAL literal — a numeric token carrying a
 * decimal point or an exponent (`0.4`, `+0.4`, `1.5E-7`, `4.`). Used to
 * preserve REAL-ness when a positional edit replaces such a value with a whole
 * number, so `1` written over `0.4` re-emits as `1.` rather than a bare INTEGER.
 * A leading `+` is a valid ISO 10303-21 sign, so it is accepted alongside `-`.
 */
export function tokenIsRealLiteral(token: string): boolean {
  const t = token.trim();
  return /^[+-]?\d+(?:\.\d*)?(?:E[+-]?\d+)?$/i.test(t) && (t.includes('.') || /E/i.test(t));
}

/**
 * A named-edit value the georeferencing writer has decided is TEXT, whatever it looks like (`$`, `*`, `#12`). It is a
 * distinct object, not a spelling inside a string: no user string can be one, and no string is ever inspected for a
 * prefix to tell.
 */
export class TextEditValue extends String {}

/**
 * A CRS text value as an in-place edit: text is text (`$`, `*`, `#12` stay quoted strings, as on the create path)
 * and only an empty value clears the slot, with the `$` token the create path writes for it.
 */
export function textEdit(value: unknown): string {
  const text = String(value);
  // Typed as `string` to fit the shared attribute maps; `serializeStringSlot` recognises the object with `instanceof`.
  return text === '' ? '$' : (new TextEditValue(text) as string);
}

/** Serialize a root attribute value for STEP, inferring the format from the existing token. */
export function serializeAttributeValue(value: string, currentToken: string, note?: NoteWhole): string {
  const trimmed = value.trim();
  const current = currentToken.trim();

  // A source attribute already written as a quoted STEP string stays one: user
  // free-text is emitted as a properly quoted+escaped string and NEVER
  // reinterpreted as a typed token. Otherwise a Name of `#12` would silently
  // become an entity reference, `$`/`*` a null/derived marker, `.FOO.` an enum,
  // and an apostrophe-bearing value would break the record — corrupting the file.
  if (current.length >= 2 && current.startsWith("'") && current.endsWith("'")) {
    if (value === '') return '$';
    return `'${escapeStepString(value)}'`;
  }

  if (value === '') return '$';
  if (trimmed === '$' || trimmed === '*') return trimmed;
  if (/^#\d+$/.test(trimmed)) return trimmed.replace(/^#0+(?=\d)/, '#');

  if (/^(?:\.T\.|\.F\.|\.U\.)$/i.test(current)) {
    const normalized = trimmed.toLowerCase();
    return normalized === 'true' || normalized === '.t.' ? '.T.' : normalized === 'false' || normalized === '.f.' ? '.F.' : '.U.';
  }
  if (/^\.[A-Z0-9_]+\.$/i.test(current) || /^\.[A-Z0-9_]+\.$/i.test(trimmed)) {
    const bare = trimmed.replace(/^\./, '').replace(/\.$/, '');
    if (!/^[A-Z][A-Z0-9_]*$/i.test(bare)) throw new Error(`Invalid STEP enum literal: ${JSON.stringify(value)}`);
    return `.${bare.toUpperCase()}.`;
  }

  // The one STEP numeric grammar (core's `step_numeric_literal_len`): `.5`,
  // `+1`, `1.E5`, `+1.` and `-0.` are numbers too. The regex this was refused
  // them, so such a slot was rewritten as a quoted string (F4 M-export-a).
  if (isCompleteStepNumericLiteral(trimmed) && isCompleteStepNumericLiteral(current)) {
    const numberValue = Number(trimmed);
    if (!Number.isFinite(numberValue)) return '$';
    if (current.includes('.') || /E/i.test(current) || !Number.isInteger(numberValue)) return toStepReal(numberValue);
    const token = integralToken(numberValue);
    if (toStepInteger(numberValue) !== null) note?.(value, token);
    return token;
  }

  return serializeValue(value);
}

/**
 * Serialize a single STEP attribute value to its on-disk token.
 *
 * - `null` / `undefined` → `$`
 * - booleans → `.T.` / `.F.`
 * - numbers → STEP integer or REAL literal
 * - strings starting with `#`, `.ENUM.`, `$`, `*` pass through unchanged
 *   (callers tag references as the string `"#42"` or via `entityRef(42)`)
 * - other strings are emitted as quoted STEP strings
 * - arrays are emitted as STEP lists `(a,b,c)`, recursing on each element
 *
 * `forceReal` makes whole numbers serialize as REAL literals (`450.`, not
 * `450`) and propagates into nested lists — used by the schema-aware export
 * path for attribute slots statically known to be REAL-backed (coordinates,
 * `IfcLengthMeasure` dimensions, …), where a bare INTEGER literal is an ISO
 * 10303-21 type violation strict validators reject (LTplus-AG/ifc-lite#1839).
 * It never overrides the explicit `{ real }` marker, which is always REAL.
 */
export function serializeStepValue(value: IfcAttributeValue, forceReal = false): string {
  return serializeSlotValue(value, { real: forceReal });
}

/** How a slot is written: REAL, whole, count, or BINARY depth; `reject` is told of an invalid slot value (#15069). */
export interface SlotForm { real?: boolean; whole?: boolean; number?: boolean; binaryDepth?: number; note?: NoteWhole; registry?: SchemaRegistry; reject?: (value: unknown) => void }

/** Serialize one STEP value; non-finite numbers become `$` at top level and throw in lists (#5217). */
export function serializeSlotValue(value: IfcAttributeValue, form: SlotForm, inList = false): string {
  if (form.binaryDepth !== undefined) return serializeBinarySlotValue(value, form.binaryDepth, form.reject, inList);
  const numeric = Boolean(form.real || form.whole || form.number);
  if (value === null || value === undefined) { if (numeric && inList) form.reject?.(null); return '$'; }
  if (typeof value === 'boolean') {
    if (numeric) { form.reject?.(value); return '$'; }
    return value ? '.T.' : '.F.';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      if (inList) {
        throw new Error(`Cannot write ${value} as a STEP list member: '$' omits a whole attribute and is not a legal list element`);
      }
      form.note?.(value, null);
      return '$';
    }
    if (form.real) return toStepReal(value);
    if (form.whole) return serializeInnerByBase(value, 'INTEGER', form.note);
    return Number.isInteger(value) ? integralToken(value) : toStepReal(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const v of value) {
      let bad = false;
      const part = serializeSlotValue(v, numeric ? { ...form, reject: (x) => { bad = true; form.reject?.(x); } } : form, true);
      if (bad) return '$';
      parts.push(part);
    }
    return `(${parts.join(',')})`;
  }
  if (typeof value === 'object' && 'real' in value) return toStepReal(value.real);
  if (typeof value === 'object' && 'typed' in value) return serializeTypedMarker(value.typed.type, value.typed.value, form);
  if (typeof value === 'object' && 'literal' in value) {
    if (numeric) { form.reject?.(value.literal); return '$'; }
    return serializeValue(value);
  }
  const trimmed = String(value).trim();
  if ((trimmed === '$' || trimmed === '*') && !(numeric && inList)) return trimmed;
  if (numeric) {
    if (isCompleteStepNumericLiteral(trimmed)) {
      if (form.whole) return serializeInnerByBase(trimmed, 'INTEGER', form.note);
      const large = form.number ? largeIntegerDigits(trimmed) : null;
      if (large !== null) return large;
      const n = Number(trimmed);
      if (Number.isFinite(n)) return toStepReal(n);
    }
    form.reject?.(typeof value === 'string' ? value : String(value));
    return '$';
  }
  if (/^#\d+$/.test(trimmed)) return trimmed.replace(/^#0+(?=\d)/, '#');
  if (/^\.[A-Z0-9_]+\.$/i.test(trimmed)) return trimmed.toUpperCase();
  return `'${escapeStepString(String(value))}'`;
}

/** Tag a number as a STEP entity reference (`#N`) for `serializeStepValue`. */
export function entityRef(expressId: number): string {
  return `#${expressId}`;
}

/**
 * Tag a number as a STEP REAL for `serializeStepValue`, forcing a decimal
 * point even for whole numbers (`5.` not `5`). Required for typed measures
 * (`IfcLengthMeasure` coordinates and friends) where an integer literal is a
 * STEP type violation.
 */
export function stepReal(value: number): { real: number } {
  return { real: value };
}
