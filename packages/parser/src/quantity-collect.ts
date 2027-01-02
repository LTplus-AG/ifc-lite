/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared reader for an `IfcElementQuantity.Quantities` list (#3254).
 *
 * The instance path (`ColumnarParser.extractQuantitiesOnDemand`) and the type
 * path (`extractQsetsFromIds`) both walk that list, and each used to inline its
 * own copy of the walk — two copies that would disagree the moment either was
 * touched. The walk lives here and both call it.
 */

import { QuantityType } from '@ifc-lite/data';
import type { EntityRef } from './types.js';
import type { EntityExtractor } from './entity-extractor.js';
import { QUANTITY_TYPE_MAP } from './columnar-parser-indexes.js';
import { isUnrepresentableNumericValue, strictRef } from './attribute-helpers.js';
import { resolveUnitByRef } from './project-units.js';
import { QUANTITY_UNIT_TYPE } from './quantity-scale.js';

export { projectUnitSiScale, quantitySiScale } from './quantity-scale.js';

/** Point records supplied by the native overlay path; source collection shares the same rules. */
export interface QuantityEntityRecord {
    expressId: number;
    type: string;
    attributes: readonly unknown[];
}
export type QuantityUnitResolver = (expressId: number) => ReturnType<typeof resolveUnitByRef>;
/** The quantity set a complex group was read from, so callers can apply set-level edits and dedup. */
export interface ComplexSource { setId: number; name: string; globalId?: string }
/** Keep complex children out of the flat result and charge them to the same native read budget. */
export type ComplexVisitor = (name: string, children: CollectedQuantity[], source: ComplexSource, discrimination?: unknown, groupId?: number) => void;
// Related sets compete by identity before their children consume any read budget.
export type GroupReader = (source: ComplexSource, publish: (visit?: ComplexVisitor) => void) => void;
export class MissingQuantityChild extends Error {}
export const MAX_QUANTITY_REFERENCES = 4_096;

export interface QuantityReadContext {
    childRefs: (refs: unknown[], groupId?: number) => unknown[];
    sourceGroups?: Map<number, QuantityEntityRecord | null>;
    sourceReadable?: Map<number, boolean>;
    onMissingMember?: (id?: number, reason?: string) => void;
    onIncompleteSet?: (source: ComplexSource, reason?: string) => void;
    onComplexInvalid?: () => void;
}

export const SOURCE_CHILD_BUDGET_FAILURE = 'Source complex quantity references exceed the read limit';

/** Source complex child refs to ids; string `'#id'` tokens are never refs here. */
export function sourceChildIds(refs: readonly unknown[]): number[] {
    const ids: number[] = [];
    for (const ref of refs) {
        const id = strictRef(ref, false);
        if (id === null) throw new MissingQuantityChild('Source quantity child is unavailable');
        ids.push(id);
    }
    return ids;
}

export function sourceQuantityRead(onMissingMember?: (id?: number) => void): QuantityReadContext {
    let remaining = MAX_QUANTITY_REFERENCES;
    return {
        sourceGroups: new Map(), sourceReadable: new Map(), onMissingMember,
        childRefs(refs) {
            remaining -= refs.length;
            if (remaining < 0) throw new MissingQuantityChild(SOURCE_CHILD_BUDGET_FAILURE);
            return sourceChildIds(refs);
        },
    };
}
export type QuantityEntityReader = (expressId: number) => QuantityEntityRecord | null;

// Keep the shared zero fallback and record shape; readers needing a measured value check missingMeasurements or the symbol (#13363).
const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');
export const missingMeasurements = new WeakSet<CollectedQuantity>();
/** The `Unit` record of each quantity it could not be resolved for, for a reader that refuses such a unit. */
export const unresolvedUnitRefs = new WeakMap<CollectedQuantity, number>();

/** One extracted quantity, in the shape both call sites report. */
export interface CollectedQuantity {
    name: string;
    type: number;
    value: number;
    /** SI factor of explicit `Unit` when declared; omitted inherits project unit. */
    explicitUnitSiScale?: number;
    /** A present member Unit could not be resolved; never inherit project SI silently. */
    explicitUnitUnresolved?: true;
    /** Display symbol of that explicit `Unit` (`mm`, `m²`), when it resolves. */
    explicitUnit?: string;
}

/**
 * The part of `IfcDataStore` this walk needs, declared structurally so the
 * module need not import `IfcDataStore` from `columnar-parser.ts`, which
 * imports this file back.
 */
export interface QuantityLookupStore {
    entityIndex: { byId: { get(id: number): EntityRef | undefined } };
    deferredEntityIndex?: { get(id: number): EntityRef | undefined };
}

function sourceEntityRef(store: QuantityLookupStore, id: number): EntityRef | undefined {
    // @raw-entity-enumeration-ok quantity parsing follows one source member reference in the supplied set
    return store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
}

/**
 * `IfcPhysicalComplexQuantity` groups other quantities instead of carrying a
 * value of its own (`packages/codegen/schemas/IFC4_ADD2_TC1.exp`, identically
 * in `IFC4X3.exp`):
 *
 *     ENTITY IfcPhysicalComplexQuantity
 *      SUBTYPE OF (IfcPhysicalQuantity);
 *         HasQuantities : SET [1:?] OF IfcPhysicalQuantity;
 *         Discrimination : IfcLabel;
 *         Quality : OPTIONAL IfcLabel;
 *         Usage : OPTIONAL IfcLabel;
 *
 * With `Name` and `Description` inherited from `IfcPhysicalQuantity`, the
 * flattened slots are HasQuantities[2], Discrimination[3], Quality[4],
 * Usage[5]. Slot 3 — where every `IfcPhysicalSimpleQuantity` subtype keeps its
 * measure — therefore holds a label here.
 */
const COMPLEX_QUANTITY_TYPE = 'IFCPHYSICALCOMPLEXQUANTITY';

/**
 * Value slot on every `IfcPhysicalSimpleQuantity` subtype: Name[0],
 * Description[1], Unit[2], *Value[3].
 */
const SIMPLE_QUANTITY_VALUE_SLOT = 3;

/**
 * Read an `IfcElementQuantity.Quantities` list into flat quantity records.
 *
 * An `IfcPhysicalComplexQuantity` is skipped: it has no measure to report, and
 * a `{name, type, value}` triple has nowhere to put its `HasQuantities`
 * children. Before #3254 it fell through the simple-quantity path and surfaced
 * as a phantom `Count = 0` — a row that satisfied IDS existence requirements,
 * counted as "has quantities" in `validate`, entered the compare fingerprints
 * and rendered as a bogus quantity card. Skipping matches what the legacy
 * `quantity-extractor.ts` already does for a type it does not recognise, so all
 * three quantity readers now agree.
 *
 * A read-only visitor may inspect complex members separately (for example,
 * constituent widths). Their children must stay out of the flat result:
 * property write-back would otherwise re-emit them as siblings and destroy
 * the original grouping. A complex-only set still yields no flat rows.
 *
 * An entity of a type absent from {@link QUANTITY_TYPE_MAP} still reports as a
 * `Count`, keeping its value under a wrong label rather than vanishing. No
 * `IfcPhysicalSimpleQuantity` subtype relies on that fallback today —
 * `IfcQuantityNumber` (IFC4X3) did until #3266 gave it `QuantityType.Number`,
 * and `test/quantity-type-map-coverage.test.ts` now reds if a schema declares a
 * subtype the map has not gained. That test guards the OTHER hand-written set
 * too: `PROPERTY_ENTITY_TYPES` in `columnar-parser-indexes.ts` decides whether
 * the entity is retained at all, so a subtype missing THERE never reaches this
 * map and the quantity does not exist rather than being mislabelled.
 */
function collectQuantitiesFromRefs(
    store: QuantityLookupStore,
    extractor: EntityExtractor,
    refs: unknown,
    readEntity?: QuantityEntityReader,
    resolveCurrentUnit?: QuantityUnitResolver,
    { visitComplex, context, directChild = false }: {
        context?: QuantityReadContext;
        visitComplex?: (group: QuantityEntityRecord) => void;
        directChild?: boolean;
    } = {},
): CollectedQuantity[] {
    const quantities: CollectedQuantity[] = [];
    if (!Array.isArray(refs)) { context?.onMissingMember?.(); return quantities; }

    for (const qtyRef of refs) {
        if (typeof qtyRef !== 'number') {
            if (directChild && !readEntity) throw new MissingQuantityChild('Source quantity child is unavailable');
            context?.onMissingMember?.();
            continue;
        }

        const qtyEntityRef = sourceEntityRef(store, qtyRef);
        // Related sets buffer visits before any child budget is charged. Decode
        // each source group once, then validate or visit every occurrence through
        // the same reader; plain flat reads and retries skip complex decoding.
        if (!readEntity && !directChild && qtyEntityRef?.type.toUpperCase() === COMPLEX_QUANTITY_TYPE) {
            if (!visitComplex) continue;
            let group = context?.sourceGroups?.get(qtyRef);
            if (group === undefined) {
                group = extractor.extractEntity(qtyEntityRef);
                context?.sourceGroups?.set(qtyRef, group);
            }
            if (group) visitComplex(group);
            else { context?.onComplexInvalid?.(); context?.onMissingMember?.(qtyRef); }
            continue;
        }
        const qtyEntity = readEntity ? readEntity(qtyRef) : qtyEntityRef ? extractor.extractEntity(qtyEntityRef) : null;
        if (!qtyEntity) {
            if (directChild && !readEntity) throw new MissingQuantityChild('Source quantity child is unavailable');
            context?.onMissingMember?.(qtyRef);
            continue;
        }

        const qtyTypeUpper = qtyEntity.type.toUpperCase();
        if (qtyTypeUpper === COMPLEX_QUANTITY_TYPE) {
            visitComplex?.(qtyEntity);
            continue;
        }

        const qtyAttrs = qtyEntity.attributes || [];
        const qtyName = typeof qtyAttrs[0] === 'string' ? qtyAttrs[0] : '';
        if (!qtyName) continue;

        const qtyType = QUANTITY_TYPE_MAP[qtyTypeUpper] ?? QuantityType.Count;
        // `IfcPhysicalSimpleQuantity.Unit` is optional, but it overrides the
        // project assignment when present. Preserve its scale on the record so
        // every downstream reader of this shared collection uses the same
        // physical value rather than silently treating (say) 2000 mm as 2000 m.
        const unitRef = qtyAttrs[2];
        const resolvedUnit = typeof unitRef === 'number'
            ? resolveCurrentUnit ? resolveCurrentUnit(unitRef) : resolveUnitByRef(extractor, store.entityIndex, unitRef)
            : null;
        // A weight in kN is no mass, so its factor would make a wrong number of kilograms (#14926).
        const expectedUnitType = QUANTITY_UNIT_TYPE[qtyType];
        const unit = resolvedUnit && (!expectedUnitType || resolvedUnit.unitType === expectedUnitType)
            && Number.isFinite(resolvedUnit.resolved.siScale) && resolvedUnit.resolved.siScale > 0
            ? resolvedUnit : null;
        const rawValue = qtyAttrs[SIMPLE_QUANTITY_VALUE_SLOT];

        // Out-of-range numbers are dropped with a diagnostic. For absent or
        // nonnumeric values the flat API keeps a zero placeholder so the
        // member remains editable. Readers that need a measured value must
        // check missingMeasurements before treating that zero as real.
        //
        // The diagnostic is per occurrence, deliberately. Each line names a
        // different entity id and quantity name, so it is the list of what was
        // dropped rather than one message repeated. A once-per-file flag would
        // have to live in module scope, which outlives a file in the viewer's
        // long-lived worker and would then silence the *next* file's first
        // warning. No `console.warn` in this package is throttled today. The cost is bounded by how
        // corrupt the file is, and a file with thousands of unrepresentable
        // measures has a louder problem than its console output.
        if (isUnrepresentableNumericValue(rawValue)) {
            console.warn(
                `[quantity-collect] ${qtyEntity.type} #${qtyEntity.expressId} "${qtyName}" ` +
                `has a value outside the IEEE-754 double range (${String(rawValue)}); ` +
                `dropping the quantity rather than reporting it as 0.`,
            );
            // Keep a NaN sentinel for direct complex children so width visitors
            // see the declared slot and refuse instead of falling back to type widths.
            if (directChild) quantities.push({ name: qtyName, type: qtyType, value: Number.NaN });
            continue;
        }

        const quantity: CollectedQuantity = {
            name: qtyName,
            type: qtyType,
            value: typeof rawValue === 'number' ? rawValue : 0,
            ...(unit ? { explicitUnitSiScale: unit.resolved.siScale, explicitUnit: unit.resolved.symbol }
                : unitRef !== null && unitRef !== undefined ? { explicitUnitUnresolved: true as const } : {}),
        };
        if (typeof rawValue !== 'number') {
            missingMeasurements.add(quantity); Object.defineProperty(quantity, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
        }
        if (!unit && typeof unitRef === 'number') unresolvedUnitRefs.set(quantity, unitRef);
        quantities.push(quantity);
    }

    return quantities;
}

/**
 * `Quantities` slot on `IfcElementQuantity`: GlobalId[0], OwnerHistory[1],
 * Name[2], Description[3] inherited from `IfcRoot`, then MethodOfMeasurement[4]
 * and Quantities[5]. GlobalId[0] is the identity of the `IfcElementQuantity`
 * instance itself, not any of its quantities.
 */
const QUANTITIES_SLOT = 5;

/** One extracted quantity set, in the shape both call sites report. */
export interface CollectedQuantitySet {
    name: string;
    /** `GlobalId` of the source `IfcElementQuantity` instance, when read as a string. */
    globalId?: string;
    quantities: CollectedQuantity[];
}

/**
 * Read one `IfcElementQuantity` into a reportable quantity set, or `null` when
 * it carries nothing worth reporting.
 *
 * `IFC4_ADD2_TC1.exp` (identically `IFC4X3.exp`):
 *
 *     ENTITY IfcElementQuantity
 *      SUBTYPE OF (IfcQuantitySet);
 *         MethodOfMeasurement : OPTIONAL IfcLabel;
 *         Quantities : SET [1:?] OF IfcPhysicalQuantity;
 *
 * `SET [1:?]` admits no empty set, so a set that walks to zero quantities —
 * written empty, or filled only with members this reader cannot report, such as
 * an unresolvable reference, an `IfcPhysicalComplexQuantity` (#3254), or a
 * measure outside the IEEE-754 double range — is non-conformant data. Reporting it anyway would assert "this element has
 * quantities" on the strength of a name alone, and the consumers act on exactly
 * that: `validate` counts the element as quantified in its quantity-completeness
 * figure, an IDS quantity-set existence check passes, and the viewer's fallback
 * to the element's TYPE quantities is suppressed by the phantom occurrence set,
 * hiding the real numbers the type carries. So it is dropped (#3259).
 *
 * That applies unchanged when every member was dropped for being
 * unrepresentable: the set then vanishes rather than surviving empty. Keeping
 * an empty shell would make exactly the claim #3259 removed — "this element is
 * quantified" — while carrying no number to back it, and it would still
 * suppress the type-quantity fallback. The reason each quantity went is on the
 * console; the reason the set went is that nothing in it survived.
 *
 * The instance path and the type path both go through here, so the drop cannot
 * come apart between them again: it used to be inlined at each site, and the
 * type site dropped while the instance site kept.
 */
export function readQuantitySet(
    store: QuantityLookupStore,
    extractor: EntityExtractor,
    qsetRef: EntityRef,
    onComplex?: GroupReader,
    context?: QuantityReadContext,
): CollectedQuantitySet | null {
    const qsetEntity = extractor.extractEntity(qsetRef);
    if (!qsetEntity) {
        if (context?.onIncompleteSet) context.onIncompleteSet({ setId: qsetRef.expressId, name: '' });
        else context?.onMissingMember?.(qsetRef.expressId);
        return null;
    }
    return readQuantitySetRecord(store, extractor, qsetEntity, undefined, undefined, onComplex, context);
}

function checkSourceChildren(
    store: QuantityLookupStore,
    extractor: EntityExtractor,
    refs: unknown[],
    context?: QuantityReadContext,
): void {
    for (const ref of refs) {
        const id = strictRef(ref, false);
        if (id === null) throw new MissingQuantityChild('Source quantity child is unavailable');
        let readable = context?.sourceReadable?.get(id);
        if (readable === undefined) {
            const entityRef = sourceEntityRef(store, id);
            readable = Boolean(entityRef && extractor.extractEntity(entityRef));
            context?.sourceReadable?.set(id, readable);
        }
        if (!readable) throw new MissingQuantityChild('Source quantity child is unavailable');
    }
}

/** Shared collection for one effective native quantity-set record (#7353). */
export function readQuantitySetRecord(
    store: QuantityLookupStore,
    extractor: EntityExtractor,
    qsetEntity: QuantityEntityRecord,
    readEntity?: QuantityEntityReader,
    resolveCurrentUnit?: QuantityUnitResolver,
    onComplex?: GroupReader,
    context?: QuantityReadContext,
): CollectedQuantitySet | null {
    const qsetAttrs = qsetEntity.attributes || [];
    // Left empty rather than a fabricated `QuantitySet #<id>` when the source
    // declared no Name: this is `store.getQuantities()`'s answer, consumed
    // verbatim downstream (MCP tool responses, `bim.quantities()`) as though
    // the model had genuinely declared that name (#3530 census).
    const qsetName = typeof qsetAttrs[2] === 'string' ? qsetAttrs[2] : '';
    const qsetGlobalId = typeof qsetAttrs[0] === 'string' ? qsetAttrs[0] : undefined;
    const source = { setId: qsetEntity.expressId, name: qsetName, globalId: qsetGlobalId };
    // Related sets report missing members only after the merge chooses that set.
    const report = context?.onIncompleteSet;
    const members = context && report ? { ...context, onMissingMember: (_id?: number, reason?: string) => report(source, reason) } : context;
    // Receivers are idempotent per set, so repeated complex members need no guard.
    const visitComplex = onComplex && ((group: QuantityEntityRecord) => {
        const [name, , refs, discrimination] = group.attributes || [];
        if (typeof name !== 'string' || !Array.isArray(refs) || refs.length === 0) {
            members?.onComplexInvalid?.();
            members?.onMissingMember?.();
            return;
        }
        onComplex(source, visit => {
            const children = context ? context.childRefs(refs, group.expressId) : refs;
            if (!visit) {
                if (!readEntity) checkSourceChildren(store, extractor, children, context);
                return;
            }
            // Stop at direct children even if the model contains cyclic groups.
            visit(name, collectQuantitiesFromRefs(store, extractor, children, readEntity, resolveCurrentUnit, { directChild: true }), source, discrimination, group.expressId);
        });
    });
    const quantities = collectQuantitiesFromRefs(store, extractor, qsetAttrs[QUANTITIES_SLOT], readEntity, resolveCurrentUnit, { visitComplex, context: members });

    if (quantities.length === 0) return null;
    return Object.defineProperty({ name: qsetName, globalId: qsetGlobalId, quantities }, 'expressId', { value: qsetEntity.expressId });
}
