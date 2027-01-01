/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `RelatingPropertyDefinition` of a decoded record. A module of its own, so that the georeference reader, which the
 * viewer starts with, does not load the byte reader in `property-definition-refs.ts`.
 */

import { isDecodedTyped } from './decoded-step-kind.js';

export const DEFINITION_SET = 'IFCPROPERTYSETDEFINITIONSET';

function numericRef(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The read of `property-definition-refs.ts` over an already DECODED attribute value, for the readers that
 * hold `entity.attributes[5]` rather than record bytes. A decoded typed value
 * is `[NAME, value]` (`EntityExtractor` mirrors the Rust tokenizer), so the
 * rule is the byte reader's: unwrap `[IFCPROPERTYSETDEFINITIONSET, [set]]` to
 * the set and `[IFCPROPERTYSETDEFINITIONSET, ref]` to the reference, read no
 * reference from any other typed value, outside or inside the definition set
 * (#14169), and otherwise keep the direct members; skip anything that is not
 * a reference.
 *
 * `readRef` says what a reference looks like in the caller's values: the
 * default accepts the parsed numeric ids; a caller whose records also carry
 * authored `'#123'` tokens passes its own reader. Written order, repeats kept.
 *
 * Known divergence: a decoded reference is a bare number, so the default
 * `readRef` cannot tell `#1500` from a stray `1500` (`(#20,1.5E3,#22)` reads
 * as `[20,1500,22]`; the byte reader and Rust give `[20,22]`). A caller whose
 * values may hold such scalars passes a `readRef` that also checks the number
 * names an entity, as `current-type-quantities.ts` does.
 *
 * EntityExtractor preserves the STEP kind of ambiguous pairs (#14169).
 * Caller-built or copied arrays without that provenance retain the IFC name
 * convention, so only the original decoded arrays distinguish every wrapper
 * from a list starting with the same text.
 */
export function propertyDefinitionRefsOfValue(
    value: unknown,
    readRef: (member: unknown) => number | null = numericRef,
): number[] {
    const single = readRef(value);
    if (single !== null) return [single];
    if (!Array.isArray(value)) return [];
    let members: unknown[] = value;
    if (isDecodedTyped(value)) {
        // A typed value: only the definition set names references, and not
        // through another typed value inside it (#14169).
        const inner = value[1];
        if (value[0].toUpperCase() !== DEFINITION_SET || isDecodedTyped(inner)) return [];
        members = Array.isArray(inner) ? inner : [inner];
    }
    const ids: number[] = [];
    for (const member of members) {
        const id = readRef(member);
        if (id !== null) ids.push(id);
    }
    return ids;
}
