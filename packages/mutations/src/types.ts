/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Types for IFC mutation tracking */

import type { MutationType } from './mutation-type.js';
import type { Property, PropertyValueType, PropertySet, QuantitySet, IfcAttributeValue as CanonicalIfcAttributeValue } from '@ifc-lite/data';

/** Canonical STEP values live in data, avoiding the parser -> mutations cycle.
 * Sharing the alias also keeps write-only literal/REAL/SELECT markers in sync. */
export type IfcAttributeValue = CanonicalIfcAttributeValue;

/** Property value types supported by mutations */
export type PropertyValue = string | number | boolean | null | PropertyValue[];

/** Omit propName to address a whole IfcPropertySet. */
export interface PropertyPath { psetName: string; propName?: string }

export type { MutationType } from './mutation-type.js';

/** A single mutation operation */
export interface Mutation {
  /** Unique identifier for this mutation */
  id: string;
  /** Type of mutation */
  type: MutationType;
  /** Timestamp when mutation was created */
  timestamp: number;
  /** Model ID this mutation applies to */
  modelId: string;
  /** Entity EXPRESS ID */
  entityId: number;

  /** Domain label for a SESSION_EDIT, e.g. a retained native Room layout. */
  sessionKind?: string;

  // Property/Quantity specific fields
  /** Hint for exporters to consult the live overlay for renamed sets and members. */
  propertyRename?: boolean;
  /** Retain the source set's visibility when replaying a standalone removal. */
  renameRemoval?: PropertyMutation['renameRemoval'];
  /** On both records of a rename, the source removal and the destination
   * write: the paths it moved between, so a replay repeats the rename and keeps the source record's provenance. */
  renamedPath?: { from: PropertyPath; to: PropertyPath; operation: string };
  /** Both overlay rows of a rename, or of an edit of a renamed property, for undo and redo; not in an exported journal. */
  rows?: Record<'before' | 'after', PropertyMutation | null>;
  /** Property set or quantity set name */
  psetName?: string;
  setGlobalId?: string; // Restricts a set deletion to this source GlobalId (#13829).
  besidePredefined?: true; // This set deletion keeps a predefined set of the name, also when replayed (#14924).
  setExpressId?: number; // Native record pinned at detachment.
  /** Property or quantity name */
  propName?: string;
  /** Previous value (for undo) */
  oldValue?: PropertyValue;
  /** New value */
  newValue?: PropertyValue;
  /** Value type */
  valueType?: PropertyValueType;
  /** Explicit IFC value/measure dataType (e.g. `"IfcText"`, `"IFCLENGTHMEASURE"`) declared on a property edit or preserved on DELETE_PROPERTY for undo */
  dataType?: string;
  /** The property was the file's own, without an earlier edit: an undo lets it show again. */
  oldFromFile?: true;
  /** The property's value type before an UPDATE_PROPERTY, for undo; absent in older histories. */
  oldValueType?: PropertyValueType;
  /** The edited property's own explicit dataType before an UPDATE_PROPERTY, for undo; absent when it had none. */
  oldDataType?: string;
  oldValueCleared?: true; // The positional slot had been cleared: its `oldValue` null is a value, not "never edited".
  /** The same IFC slot's previous override, when written with the other spelling. */
  displacedAttribute?: { name: string; value: string } | { index: number; value: IfcAttributeValue };
  /** Quantity type (Length, Area, Volume, etc.) — for CREATE/UPDATE_QUANTITY */
  quantityType?: number;
  /** Previous quantity class; absent in older history entries. */ oldQuantityType?: number;
  /** The quantity was deleted before this CREATE_QUANTITY: an undo deletes it again. */ oldDeleted?: true;
  /** Previous unit; null records an explicitly absent unit of a quantity, and for a property that no edit had set one. */
  oldUnit?: string | null;
  /** No edit named or removed the unit before (or by) this write: the file's own applies, with its symbol in `oldUnit` (or `unit`), or is `'unused'` by this kind (#14755). */
  oldUnitFromFile?: true | 'unused';
  unitFromFile?: true | 'unused'; oldUnitSiScale?: number; unitSiScale?: number; // SI factor of `oldUnit` and `unit`, when that is the file's unit.
  oldUnitRemoved?: true; // An edit had removed the unit before this write.
  unit?: string; // Unit (for quantities)
  /** Explicitly removed unit in a quantity or property edit; absent in older histories. */
  unitRemoved?: boolean;
  /** Attribute name (IFC entity attributes like Name, Description, ObjectType, Tag, etc.) */
  attributeName?: string;
  /** New IFC class keyword for UPDATE_ENTITY_TYPE (canonical PascalCase, e.g. "IfcColumn"). */
  entityType?: string;
  /** Optional PredefinedType to set on the retyped entity. Validated against the
   * target class's enum domain at export; an unknown value falls back to
   * USERDEFINED + ObjectType (mirrors IfcOpenShell's reassign_class). */
  predefinedType?: string | null;

  /**
   * The touched set's overlay state right before and right after a whole-set
   * edit (`CREATE_PROPERTY_SET`, `DELETE_PROPERTY_SET`, whole-set
   * `CREATE_QUANTITY`, `DELETE_QUANTITY_SET`, `DELETE_QUANTITY`). These edits
   * rewrite several overlay rows at once and carry no per-row old value, so
   * undo restores `before` and redo restores `after` via
   * `MutablePropertyView.restoreSetOverlay` (#5965). An edit replayed onto other
   * content keeps both sides as first recorded, for a further replay (#14584).
   */
  setOverlay?: Record<'before' | 'after', SetOverlaySnapshot> & { recorded?: Record<'before' | 'after', SetOverlaySnapshot> };
  undone?: true; // Undone and not redone, or the deletion of an added element (#14640): left out of an exported journal and a replay.
}

/** Every overlay row one property or quantity set owns on one entity, captured
 * verbatim. Base (file) data is immutable and not part of it. */
export type SetOverlaySnapshot = {
  entityId: number;
  setName: string;
  masked: boolean; // A base set of this name is masked by a whole-set deletion.
  detachedGlobalIds?: string[];
  detachedRecords?: Array<[globalId: string, expressId: number]>;
  /** All `entries` belong to this set. Without it, an earlier version wrote the record: some may be rows of `Q:Extra` rather than `Q`. */
  ownRows?: true;
  otherSets?: Array<[key: string, row: QuantityMutation]>; // Those that such a version knew of (#14841).
} & (
  | {
    kind: 'property';
    /** Per-property overlay rows under this set, keyed by `propertyKey`. */
    entries: Array<[key: string, mutation: PropertyMutation]>;
    /** The in-session set of this name, if one exists. */
    created: PropertySet | null;
  }
  | {
    kind: 'quantity';
    /** Per-quantity overlay rows under this set, keyed by `quantityKey`. */
    entries: Array<[key: string, mutation: QuantityMutation]>;
    /** The in-session set of this name, if one exists. */
    created: QuantitySet | null;
  }
);

/**
 * A collection of related mutations
 */
export interface ChangeSet {
  /** Unique identifier */
  id: string;
  /** User-provided name */
  name: string;
  /** Creation timestamp */
  createdAt: number;
  /** Mutations in this change set */
  mutations: Mutation[];
  /** Whether this change set has been applied */
  applied: boolean;
}

/**
 * Property mutation for overlay tracking
 */
export interface PropertyMutation {
  /** A move masks only its member, even when it vacated the visible set. */
  renameRemoval?: 'member' | 'vacated';
  /** Native member hidden by this removal, independent of subsequent Name edits. */
  removedId?: number;
  /** Native member ids hidden when multiple distinct members are rename-removed at one key. */
  removedIds?: number[];
  /** Plain delete at a key, carried onto subsequent SET rows (including a move into a plainly deleted slot): hides every base member at the key; any removed ids are preserved. */
  deleteAll?: true;
  /** Marks a rename/move destination independently of native provenance, protecting its key from colon collisions. */
  renameDestination?: true;
  /** Original path and effective row. Edited values reuse source metadata, never the old value. */
  renamedFrom?: { psetName: string; sourceId?: number; property: Property; edited?: boolean; unitChanged?: boolean };
  /** Operation type */
  operation: 'SET' | 'DELETE';
  /** New value (for SET operations) */
  value?: PropertyValue;
  /** Value type (for SET operations) */
  valueType?: PropertyValueType;
  /** Unit (optional) */
  unit?: string;
  /**
   * IFC measure dataType (e.g. `"IFCLENGTHMEASURE"`) this value was
   * scaled against at write time, when the caller knows one (e.g. the
   * IDS correction dialog, which resolves it from the existing property
   * or the IDS facet, #3929/#3943). A read-side overlay that needs to
   * convert this value into a different unit frame — see
   * `@ifc-lite/ids/bridge`'s `PropertyOverride.dataType` — has nowhere
   * else to read it from, since this is the frame boundary between the
   * two packages.
   */
  dataType?: string;
}

/**
 * Quantity mutation for overlay tracking
 */
export interface QuantityMutation {
  operation: 'SET' | 'DELETE';
  value?: number;
  quantityType?: number; // Quantity type (Length, Area, Volume, etc.)
  unit?: string;
  unitRemoved?: boolean; // Explicitly clear an inherited source unit rather than retaining it.
  /** Recorded SI scale of `unit` when the current file cannot supply it (#15109). */
  unitSiScale?: number;
  /** Deferred file-unit check recorded before a quantity source was connected (#15109). */
  pendingUnit?: { symbol: string | null | undefined; siScale?: number; named?: boolean };
}

/**
 * Attribute mutation for overlay tracking
 */
export interface AttributeMutation {
  /** Attribute name (IFC entity attributes like Name, Description, ObjectType, Tag, etc.) */
  attribute: string;
  /** New value */
  value: string;
  /** Previous value (for undo) */
  oldValue?: string;
}

/**
 * Entity-type (retype) mutation for overlay tracking.
 *
 * Records an intent to change an entity's IFC class in place, materialized by
 * the STEP exporter. The entity keeps its expressId, so geometry / placement /
 * representation and every `IfcRel*` reference (all keyed by `#id`) carry over
 * unchanged. Attribute values are re-laid-out by NAME against the target
 * class's declared attribute list at export.
 */
export interface EntityTypeMutation {
  /** Target IFC class (canonical PascalCase, e.g. "IfcColumn"). */
  newType: string;
  /** Source IFC class at the time of the edit (for undo / display). */
  oldType?: string;
  /** Optional PredefinedType to apply to the target class. */
  predefinedType?: string | null;
}

/**
 * In-memory record for an entity created via the overlay.
 *
 * `attributes` is the positional STEP argument list for the entity, in the
 * same shape that `EntityExtractor.extractEntity()` produces. Numbers become
 * STEP integer/REAL literals; strings/booleans/null are emitted literally;
 * nested arrays are emitted as STEP lists. Use a string `"#42"` for entity
 * references, `".AREA."` for enums, `"$"` for explicit unset.
 */
export interface NewEntity {
  expressId: number;
  type: string;
  attributes: IfcAttributeValue[];
  /** Native creation provenance, not an IFC attribute. Preserve when cloning
   * an original authored record; absent on legacy/tokenless recovered bodies. */
  creationId?: string;
}

/**
 * Kind of an {@link EffectiveChange} — mirrors the overlay sources
 * `MutablePropertyView.getEffectiveChanges()` reads.
 */
export type EffectiveChangeKind =
  | 'attribute'
  | 'property'
  | 'quantity'
  | 'pset-added'
  | 'pset-deleted'
  | 'qset-added'
  | 'qset-deleted'
  | 'type'
  | 'entity-added'
  | 'entity-deleted';

/**
 * One change as the overlay CURRENTLY stands, for `getEffectiveChanges()`.
 *
 * Unlike a {@link Mutation} from `mutationHistory` (append-only — undo does
 * not pop it, see `MutablePropertyView.getMutations()`), this is derived
 * fresh from the live overlay maps every call, so it always agrees with
 * `hasPendingChanges()` / `getModifiedEntityCount()` — including after an
 * undo→redo cycle.
 */
export interface EffectiveChange {
  /** Entity EXPRESS ID the change applies to. */
  entityId: number;
  /** What kind of overlay entry this is. */
  kind: EffectiveChangeKind;
  /** Pset/Qset name, for 'property' | 'quantity' | 'pset-added' | 'pset-deleted' | 'qset-added' | 'qset-deleted'. */
  setName?: string;
  setGlobalId?: string;
  setExpressId?: number; // Native record pinned at detachment.
  /** Attribute / property / quantity name, where applicable. */
  name?: string;
  /**
   * Previous value, stringified. Derived from the base data (property table /
   * on-demand extractor / attribute extractor) — NEVER from `mutationHistory`
   * — so it stays correct across undo→redo. Absent when the base value can't
   * be resolved (e.g. no extractor registered, or the property/attribute did
   * not exist before this session).
   */
  previousValue?: string;
  /**
   * New value, stringified. Absent both for a DELETE-operation
   * property/quantity AND for a SET whose stored value is `null` (`null` is
   * a legitimate, present-but-empty value — e.g. an unset Boolean added from
   * bSDD, issue #1107 — not an absence). `deleted` below is the only
   * reliable signal for telling those two apart; do not infer "deleted" from
   * `newValue === undefined` alone.
   */
  newValue?: string;
  /**
   * `true` only for a `kind: 'property' | 'quantity'` row backed by a DELETE
   * mutation (the property/quantity is actually removed on export).
   * Undefined/`false` for every other row, including a SET whose value
   * happens to stringify to `undefined` (a `null` value) — that row still
   * carries a value, just an empty one, and must not render as deleted.
   */
  deleted?: boolean;
}

/**
 * Minimal `EntityRef` shape consumed by `StoreEditor`. Structurally compatible
 * with `@ifc-lite/parser`'s `EntityRef`.
 */
export interface MutationEntityRef {
  expressId: number;
  type: string;
  byteOffset: number;
  byteLength: number;
  lineNumber: number;
}

/**
 * Minimal entity-by-id index shape. Compatible with `Map<number, EntityRef>`
 * and the parser's `CompactEntityIndex`. Only the read methods are required
 * — the overlay never mutates the underlying index.
 */
export interface MutationEntityByIdIndex {
  get(expressId: number): MutationEntityRef | undefined;
  has(expressId: number): boolean;
  readonly size: number;
  keys(): IterableIterator<number>;
}

/**
 * Minimal `IfcDataStore` shape consumed by `StoreEditor`.
 */
export interface MutationStoreShape {
  /** Bounded reads from a resident or paged source; never requires materialization. */
  source?: { readonly byteLength: number; slice(start: number, end: number): Uint8Array } | null;
  /** IFC schema identifier of the loaded model, when the source provides it. */
  schemaVersion?: string;
  entityIndex: {
    byId: MutationEntityByIdIndex;
  };
  /**
   * Secondary index of property atoms the parser deferred out of `byId` on
   * huge files (`deferPropertyAtomIndex`). These still occupy express ids in
   * the source, so the overlay id allocator must clear them too — otherwise a
   * deferred atom sitting above `max(byId)` gets its id reused for a new
   * overlay entity, producing a duplicate `#ID=` definition once the exporter
   * emits both. See @ifc-lite/export `getCompleteEntityIndex`.
   */
  deferredEntityIndex?: MutationEntityByIdIndex;
  /**
   * The columnar entity table. IFCX-origin and reconstructed collab-room
   * stores leave `entityIndex.byId` empty and carry their membership only
   * here, so the overlay id allocator must clear these ids too — otherwise
   * the first overlay entity is handed express id 1, which the base store
   * already owns (#5008).
   */
  entities?: { expressId: ArrayLike<number>; getTypeName?(expressId: number): string };
}

/**
 * Generate a unique ID for mutations
 */
export function generateMutationId(): string {
  return `mut_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Generate a unique ID for change sets
 */
export function generateChangeSetId(): string {
  return `cs_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * The text of a property row in a record; the overlay itself uses `overlayRowKey`
 */
export function propertyKey(entityId: number, psetName: string, propName: string): string {
  return `${entityId}:${psetName}:${propName}`;
}

/**
 * The text of a quantity row in a record; the overlay itself uses `overlayRowKey`
 */
export function quantityKey(entityId: number, qsetName: string, quantName: string): string {
  return `${entityId}:${qsetName}:${quantName}`;
}

/**
 * Create a mutation key for attribute lookup
 */
export function attributeKey(entityId: number, attributeName: string): string {
  return `${entityId}:attr:${attributeName}`;
}
