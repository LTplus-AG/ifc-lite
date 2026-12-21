/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The identifier a STEP writer declares in `FILE_SCHEMA` for a schema family.
 *
 * ifc-lite names schemas by family (`'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5'`),
 * and for three of them the family name is also the file identifier. IFC4X3
 * is the exception (#5351). The attribute layouts ifc-lite writes for IFC4X3
 * are those of IFC4X3_ADD2 (ISO 16739-1:2024), but IfcOpenShell 0.8.x (and so
 * the buildingSMART Validation Service built on it) resolves the bare
 * `IFC4X3` token to a later DEVELOPMENT schema whose layouts differ:
 * `IfcTriangulatedIrregularNetwork` puts `Closed` before `Normals`,
 * `IfcMapConversion` has 10 attributes instead of 8. Standard-conformant
 * output then fails `ifcopenshell.validate` purely because of the token.
 *
 * This is the one place the TypeScript writers get that token from; the Rust
 * twin is `rust/export/src/file_schema.rs`. Readers are unaffected: every
 * reader in the repo already resolves `IFC4X3_ADD2` to the IFC4X3 family.
 *
 * Only a writer that CHOOSES the token calls this. A re-export that preserves
 * the source file's own `FILE_SCHEMA` token (round-trip header fidelity) does
 * not: it cannot know which layouts a file declared as bare `IFC4X3` carries.
 */
export function fileSchemaIdentifier(schema: string): string {
  return /^IFC4X3$/i.test(schema) ? 'IFC4X3_ADD2' : schema;
}

/** Canonical STEP export target schema family. */
export type StepTargetSchemaFamily = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

type StepDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type StepRevision = `${'ADD' | 'TC' | 'RC'}${StepDigit}`;
type StepRevisionSuffix = '' | `_${StepRevision}` | `_${StepRevision}${StepDigit}` | `_${StepRevision}_${StepRevision}`;

// Carry proof of runtime validation for arbitrary-length revision chains without
// expanding every possible digit combination in editor completions.
type ValidatedStepIdentifier<Family extends StepTargetSchemaFamily> = string & {
  readonly __validatedStepFamily: Family;
};

/** Common literal targets or a normalized identifier returned by validateStepTargetSchema. */
export type StepTargetIdentifier<Family extends StepTargetSchemaFamily = StepTargetSchemaFamily> =
  Family extends 'IFC5'
    ? 'IFC5'
    : ValidatedStepIdentifier<Family> | `${Family extends 'IFC4' ? 'IFC4' | 'IFC4X1' | 'IFC4X2' : Family}${StepRevisionSuffix}`;

type ResolvedStepTargetForFamily<F extends StepTargetSchemaFamily> = {
  /** Canonical schema family used by converters and writers. */
  readonly family: F;
  /** Trimmed ASCII-uppercase target label (`IFC4X3`, `IFC4X3_ADD2`, `IFC2X3_TC1`, ...). */
  readonly normalized: StepTargetIdentifier<F>;
  /** `FILE_SCHEMA` token declared when this export chooses the identifier (`IFC4X3` -> `IFC4X3_ADD2`). */
  readonly token: string;
};

/** Validated and normalized explicit STEP target schema. */
export type ResolvedStepTargetSchema =
  | ResolvedStepTargetForFamily<'IFC2X3'>
  | ResolvedStepTargetForFamily<'IFC4'>
  | ResolvedStepTargetForFamily<'IFC4X3'>
  | ResolvedStepTargetForFamily<'IFC5'>;

const STEP_REVISION_SUFFIX = '(?:_(?:ADD|TC|RC)[0-9]+)*';
function targetFamily<F extends Exclude<StepTargetSchemaFamily, 'IFC5'>>(
  pattern: RegExp,
  family: F,
): (label: string) => { readonly family: F; readonly normalized: ValidatedStepIdentifier<F>; readonly token: string } | undefined {
  const accepts = (label: string): label is ValidatedStepIdentifier<F> => pattern.test(label);
  return (label) => (accepts(label) ? { family, normalized: label, token: fileSchemaIdentifier(label) } : undefined);
}

const STEP_TARGET_FAMILIES: ReadonlyArray<(label: string) => ResolvedStepTargetSchema | undefined> = [
  targetFamily(new RegExp(`^IFC4X3${STEP_REVISION_SUFFIX}$`), 'IFC4X3'),
  targetFamily(new RegExp(`^IFC4(?:X[12])?${STEP_REVISION_SUFFIX}$`), 'IFC4'),
  targetFamily(new RegExp(`^IFC2X3${STEP_REVISION_SUFFIX}$`), 'IFC2X3'),
  (label) => (label === 'IFC5' ? { family: 'IFC5', normalized: 'IFC5', token: 'IFC5' } : undefined),
];

/**
 * Validate and normalize an optional explicit STEP export target schema.
 *
 * `undefined` preserves implicit re-export semantics (keep the source schema
 * and exact source `FILE_SCHEMA`). Any defined value must be an ASCII string
 * naming a supported STEP target schema family or standard `_ADD`/`_TC`/`_RC`
 * revision recognized by Rust `SchemaFamily::of_file_schema` (`IFC2X3`, `IFC4`,
 * `IFC4X1`, `IFC4X2`, `IFC4X3`, `IFC4X3_ADD2`, `IFC5`, ...). Unsupported
 * explicit targets throw before any output is produced.
 *
 * TypeScript twin of `rust/export/src/file_schema.rs::validate_target_schema`.
 */
export function validateStepTargetSchema(target: unknown): ResolvedStepTargetSchema | undefined {
  if (target === undefined) return undefined;
  if (typeof target === 'string') {
    const trimmed = target.trim();
    // ASCII-only check mirrors Rust `to_ascii_uppercase()` (avoiding Unicode folds like `ı` -> `I`, #7740).
    if (/^[A-Za-z0-9_]+$/.test(trimmed)) {
      const normalized = trimmed.toUpperCase();
      for (const resolve of STEP_TARGET_FAMILIES) {
        const resolved = resolve(normalized);
        if (resolved) return resolved;
      }
    }
  }
  throw new Error(
    `unsupported target schema ${JSON.stringify(target)}: expected IFC2X3, IFC4, IFC4X3 (or IFC4X3_ADD2), or IFC5 (standard _ADD/_TC/_RC revisions accepted)`,
  );
}
