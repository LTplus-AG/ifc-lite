# @ifc-lite/mutations

In scripts use `bim.mutate` from `@ifc-lite/sdk/headless`. This package is the overlay for your own pipeline. Property editing and mutation tracking for IFClite. Edit IFC properties, quantities, and attributes in-place via an overlay pattern — original data stays read-only, changes export back to STEP. Supports undo / redo, change-set sharing, bulk updates, and CSV import.

`MutablePropertyView.getQuantityMutation(entityId, qsetName, quantityName)` reads the current quantity override, including `unitRemoved`. It returns `undefined` when no override exists. Use this live state when retaining a source unit: an explicit removal must stay removed, including after an edit which omits its unit. A view without a quantity reader does not know which sets the file has, so after `createQuantitySet` over a set added in the session it finds only the new members. If you read the sets of the file yourself, pass `{ includeReplaced: true }` as the last argument to get the replaced edits too. The append-only mutation journal is unsuitable for current-state reads after Undo or `skipHistory` writes.

## Installation

```bash
npm install @ifc-lite/mutations
```

## Edit a property

### Property edits

In a script, `openModel` is the shortest path:

```typescript
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(bytes);
try {
  if (model.report.completeness !== 'complete') {
    throw new Error(`Incomplete IFC scan (${model.report.completeness})`);
  }
  const wall = model.bim.query().byType('IfcWall').toArray()[0];
  if (!wall) throw new Error('No IfcWall');
  model.bim.mutate.setProperty(wall.ref, 'Pset_WallCommon', 'FireRating', 'REI 120');
} finally {
  model.close();
}
```

For your own pipeline, attach the file's property reader before the first edit. A store from `parseModel` reads properties on demand, so without the reader `oldValue` is `null`:

```typescript
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';

// Start from a store returned by parseModel after report.completeness === 'complete'.
const view = new MutablePropertyView(store.properties, 'arch-model');
view.setOnDemandExtractor((id, current = view, occurrenceId = id) =>
  extractPropertiesOnDemand(store, id, current, occurrenceId),
);

const mutation = view.setProperty(
  wallExpressId,
  'Pset_WallCommon',
  'FireRating',
  'REI 120',
  PropertyValueType.Label,
);

console.log(`${mutation.oldValue} → ${mutation.newValue}`);

// Reads return the new value transparently alongside untouched file properties
view.getPropertyValue(wallExpressId, 'Pset_WallCommon', 'FireRating'); // 'REI 120'
```

### Property units and replay

A whole-number edit to a length keeps the length measure and its unit. For example, changing 42 mm to 45 still gives 45 mm. Changing the measure to mass or turning the number into text or a boolean drops the inherited length unit. Only a number takes over a unit, also when the property was empty before. A property set to `null` as a number or text stays in its unit. Supply a new unit explicitly if needed. Changing the measure does no conversion.

A renamed property can record `unitDropped: true` on its mutation when a change of kind drops the unit. A same-kind edit with `unit: null` restores the file unit. Preserve these journal fields when passing edits between views.

When an older snapshot shows a renamed length as a mass with the file's length unit, the view checks the original member, the edit and its saved rows. With intact evidence of inheritance it shows the mass without the old unit, scale or offset. Undo restores the length. Named units and uncertain histories keep their recorded metadata. Reading the snapshot leaves the saved rows and journal intact.

### Store-level edits

`StoreEditor` binds the model schema and entity index to its mutation view.
If you use a `MutablePropertyView` directly, call `view.setAttributeSource(dataStore)`
before editing or importing a journal that addresses IFC attributes by both
name and STEP slot. The latest successful write to the same attribute wins.
`getAttributeSlotNames(entityId)` provides the effective class's names in STEP
argument order when the layout is known.

For raw STEP edits — adding entities, deleting them, overriding positional
arguments on entities without symbolic attribute names — pair the view with
a `StoreEditor`:

```typescript
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';

const view = new MutablePropertyView(propertyTable, modelId);
const editor = new StoreEditor(dataStore, view);

// Add a fresh entity (e.g. an IfcRectangleProfileDef)
const profile = editor.addEntity('IfcRectangleProfileDef', [
  '.AREA.', null, '#34', 0.6, 0.4,
]);

// Override a single positional STEP arg by index (zero-based)
editor.setPositionalAttribute(profile.expressId, 3, 0.7);  // XDim → 0.7

// Tombstone an entity
editor.removeEntity(unwantedExpressId);
```

Edits accumulate in the same overlay used by `setProperty` / `setAttribute`
and materialise when you export through an exporter that holds the view:
`new StepExporter(dataStore, view).export({ schema: dataStore.schemaVersion, applyMutations: true })`
(`StepExporter` is in `@ifc-lite/export`).

For a query that needs to revisit source entities whose attributes changed,
`view.getAttributeOverrideEntityIds()` returns a snapshot of the current named,
positional and type override IDs, including edits made without history records.
It is a candidate set: use effective entity reads to check deletion, the live
type and attribute layout. Created entities are enumerated separately by
`iterateEffectiveEntityIds`.

### Compound undo records

`recordCompoundMutation(view, draft => ...)` runs a synchronous edit atomically
and records the complete earlier overlay as one operation. Write through the
supplied draft. This supports commands that replace profiles or axes and forget
entities created earlier in the session, as well as commands that create graphs.

`undoRecordedMutationOperations(view, count, revertRaw)` restores the last
`count` operations atomically. Recorded compounds restore their whole earlier
graph and journal; `revertRaw(draft, mutation)` handles other journal entries.
The result counts mutation records reverted. A thrown inverse leaves both IFC
state and compound history unchanged. Both edit and inverse callbacks must be synchronous.
Retained history stores only changed overlay entries and removed journal records;
unchanged graph and journal prefixes are not copied per operation. Allocated express IDs remain monotonic.
This in-memory history belongs to the live view and does not survive serialization.

### Whole numbers on REAL-typed attributes

ISO 10303-21 requires a REAL-typed attribute (`IfcLengthMeasure` coordinates,
profile dimensions, `IfcExtrudedAreaSolid.Depth`, …) to carry a decimal point —
`450.`, never `450`. The exporter is schema-aware: when a slot's declared type
is unambiguously REAL-backed, a whole-number value is serialized with the
decimal point automatically, so the natural call just works:

```typescript
const profile = editor.addEntity('IfcRectangleProfileDef', [
  '.AREA.', null, '#34', 0.6, 0.4,
]);

editor.setPositionalAttribute(profile.expressId, 3, 1);  // XDim → 1.  (dotted)
```

For the rare slot that a bare value genuinely can't disambiguate — a
`SELECT(IfcInteger, IfcReal)` where you specifically want the REAL member — wrap
the number in the write-only `{ real }` marker to force a REAL literal:

```typescript
const unitRef = '#34';  // STEP reference to an IfcNamedUnit

editor.addEntity('IfcQuantityLength', ['L', null, unitRef, { real: 3 }]); // → IFCLENGTHMEASURE-safe 3.
```

### Type-qualified values on SELECT attributes

ISO 10303-21 requires a SELECT member that is a defined type to be
type-QUALIFIED — `IFCBOOLEAN(.T.)`, not a bare `.T.`, in an
`IfcTranslationalStiffnessSelect` slot. The exporter auto-qualifies these when
the member is unambiguous, so the natural call just works:

```typescript
// IfcBoundaryNodeCondition: Name, TranslationalStiffnessX/Y/Z,
//                           RotationalStiffnessX/Y/Z
const condition = editor.addEntity('IfcBoundaryNodeCondition', [
  'Pinned', null, null, null, null, null, null,
]);

// TranslationalStiffnessX : SELECT(IfcBoolean, IfcLinearStiffnessMeasure)
editor.setPositionalAttribute(condition.expressId, 1, true);  // → IFCBOOLEAN(.T.)
editor.setPositionalAttribute(condition.expressId, 1, 1000);  // → IFCLINEARSTIFFNESSMEASURE(1000.)
```

When the SELECT has several members of the same primitive class (a number in
`IfcValue`, which has 100+ REAL-backed members) auto-qualification can't choose.
Use the write-only `{ typed: { type, value } }` marker to pin the exact type —
it also works for the whole `IfcValue` family (`NominalValue`, etc.) and
subsumes `{ real }`:

```typescript
// IfcPropertySingleValue: Name, Description, NominalValue (IfcValue), Unit
editor.addEntity('IfcPropertySingleValue', [
  'Length', null, { typed: { type: 'IfcLengthMeasure', value: 3 } }, null,
]); // NominalValue → IFCLENGTHMEASURE(3.)
```

## Mutation history (for undo / export)

```typescript
const mutations = view.getMutations();
//   [{ id, type: 'UPDATE_PROPERTY', entityId, psetName, propName, oldValue, newValue, ... }]

console.log(view.hasChanges(wallExpressId));  // true
console.log(view.getModifiedEntityCount());   // 1
```

The history keeps every recorded edit. When an unrecorded write (`skipHistory`,
`restoreSetOverlay` or one of the `remove…Mutation` methods) undoes an edit, its
record gets `undone: true`; a redo clears it. A host with undo and redo must make
such writes inside `view.replayRecord(record, 'undo' | 'redo', write)`, which
names the record. `replayPropertyMutation` and `replayQuantityMutation` with
`skipHistory`, and `restoreSetOverlay` with a snapshot of the record itself, name
it too. Without the name, the view compares values and can take the undo or redo
for another record with the same values. The exported history can then differ from
the session.
`applyMutations` skips undone records,
and `recordsInEffect(records)` lists the others. A rename writes two records per
element and counts as undone on that element only when both are.

Reset back to the source data:

```typescript
view.clear();
```

### Serializing history: `exportMutations` / `importMutations`

```typescript
const json = view.exportMutations();
// → ship to a teammate, persist, or replay onto another MutablePropertyView

mutationView.importMutations(json);
```

The export leaves out edits that are undone at that moment, so a replay gives
the model the session shows. Journals exported by earlier versions still import,
but they do not say which of their edits had been undone.

**`importMutations` is not a full inverse of `exportMutations` for created
entities.** A `CREATE_ENTITY` record (from `view.createEntity(...)`) carries
only the expressId in the history — not the entity's type and attributes —
so `importMutations` cannot rebuild the entity from the record alone. It
logs a `console.warn` and skips the record, and also drops every other
mutation recorded against that same entity id in the same batch (so the
round trip is lossy — the entity and its edits are both dropped — rather
than leaving an orphaned property/attribute/quantity keyed to an id that
was never created on the receiving view).

To carry a created entity across, call `restoreNewEntity()` with its
`NewEntity` payload (read via `getNewEntity`/`getNewEntities` on the source
view) **before** calling `importMutations`:

Native `createEntity()` records carry `creationId`, matching their original
`CREATE_ENTITY` mutation UUID. This is provenance metadata, not an IFC
attribute. Preserve the original token when cloning an original record for
undo or recovery. Importing a journal with a matching token retains the
creation row in its original order and reports no skipped-creation warning.
A tokenless replacement body cannot
borrow an old journal entry as identity, even if its express ID and fields match.

```typescript
const json = view.exportMutations();

const created = view.getNewEntity(expressId)!;
mutationView.restoreNewEntity(created);
mutationView.importMutations(json); // dependent property/attribute/quantity mutations now replay
```

Mutations recorded against a pre-existing (source-buffer) entity always
round-trip — this caveat is scoped to entities created via `createEntity` /
`StoreEditor.addEntity`.

### Whole-overlay snapshots: `snapshotOverlay` / `restoreOverlay`

To persist a session and get it back exactly, including created entities and
edits written with `skipHistory`, snapshot the whole overlay instead of the
journal. Both calls take a digest of every source byte, computed by the
caller. A restore onto a different source throws `OverlaySourceMismatchError`.
The destination overlay must be empty (no edits and no history); otherwise
`restoreOverlay` throws unless you pass `replace: true`, which discards them.

Snapshots preserve the effective named and positional attribute edits, including
edits that overlap only after an IFC class change. When an older snapshot's
overlap cannot be resolved safely, restore keeps both edits and logs a warning.

```typescript
import { restoreOverlay, snapshotOverlay } from '@ifc-lite/mutations';

declare const sourceContentHash: string; // e.g. a SHA-256 hex digest of the whole file

const snapshot = snapshotOverlay(view, { sourceContentHash });
restoreOverlay(mutationView, snapshot, { sourceContentHash }); // input capped at 64 MiB by default (`maxBytes`)
```

## Bulk updates

Use `@ifc-lite/rules` to evaluate property filter groups and pass the resulting Express IDs in `select.expressIds`.

Pass explicit `IfcTypeEnum` values in `select.entityTypes`: an empty `entityTypes` array (`[]`) disables the type filter. Without another active selection criterion, every eligible entity is selected. An empty `expressIds` array disables that filter in the same way, so stop when your own search found nothing.

Spatial filters (`storeys`, `buildings`, `sites`, `spaces`) use the supplied
`SpatialHierarchy` for an unchanged source model. After session edits, supply a
live container-membership reader as the seventh `BulkQueryEngine` constructor
argument. A spatial filter throws if its hierarchy is missing or an edited
session has no live reader, so a bulk edit cannot silently target a wider set.

```typescript
import { BulkQueryEngine } from '@ifc-lite/mutations';
import { IfcTypeEnum, PropertyValueType } from '@ifc-lite/data';

const engine = new BulkQueryEngine(store.entities, view);

const result = engine.execute({
  select: {
    entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcWallStandardCase],
  },
  action: {
    type: 'SET_PROPERTY',
    psetName: 'Pset_WallCommon',
    propName: 'ThermalTransmittance',
    value: 0.18,
    valueType: PropertyValueType.Real,
  },
});

console.log(`Updated ${result.affectedEntityCount} walls`);
```

Preview without applying:

```typescript
import { BulkQueryEngine, type BulkQuery } from '@ifc-lite/mutations';
import { IfcTypeEnum, PropertyValueType } from '@ifc-lite/data';

const engine = new BulkQueryEngine(store.entities, view);

// The same query the execute example above runs.
const bulkQuery: BulkQuery = {
  select: {
    entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcWallStandardCase],
  },
  action: {
    type: 'SET_PROPERTY',
    psetName: 'Pset_WallCommon',
    propName: 'ThermalTransmittance',
    value: 0.18,
    valueType: PropertyValueType.Real,
  },
};

const preview = engine.preview(bulkQuery);
console.log(`Would update ${preview.matchedCount} entities`);
```

## CSV import

Map a spreadsheet column to a pset/property in one call:

```typescript
import { CsvConnector } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';

const connector = new CsvConnector(store.entities, view);

const csvText = await file.text();  // or any string of CSV

const stats = connector.import(csvText, {
  matchStrategy: { type: 'globalId', column: 'GlobalId' },
  propertyMappings: [
    { sourceColumn: 'Fire Rating', targetPset: 'Pset_WallCommon', targetProperty: 'FireRating', valueType: PropertyValueType.String },
    { sourceColumn: 'U-Value', targetPset: 'Pset_WallCommon', targetProperty: 'ThermalTransmittance', valueType: PropertyValueType.Real },
  ],
});

console.log(`Matched ${stats.matchedRows} / ${stats.totalRows} rows, applied ${stats.mutationsCreated} mutations`);
```

## Change sets — group + share

```typescript
import { ChangeSetManager } from '@ifc-lite/mutations';

const manager = new ChangeSetManager();
const changeSet = manager.createChangeSet('Fire safety pass — round 2');

manager.addMutation(mutation1);
manager.addMutation(mutation2);

const json = manager.exportChangeSet(changeSet.id);
// → ship to a teammate or persist to disk

const restored = manager.importChangeSet(json);
```

To write a real `.ifc` file with the changes baked in, pass the view to `StepExporter` from `@ifc-lite/export`: `new StepExporter(store, view).export({ schema: store.schemaVersion, applyMutations: true })`. `schema` may also name another version (for example `'IFC4'` or `'IFC4X3'`) for a deliberate conversion (see the [Exporting Guide](https://ifclite.dev/docs/guide/exporting/)). The `exportToStep(store, options)` shortcut takes no mutation view, so it writes the source data without these edits.

## Features

- Mutation overlay on read-only IFC data
- Undo/redo support (via viewer store)
- Change sets for grouping related mutations
- Bulk query engine for updating many entities
- CSV import for spreadsheet-based updates
- **Store-level edits**: `StoreEditor` for `addEntity` / `removeEntity` /
  `setPositionalAttribute` over a parsed `IfcDataStore`
- Export modified data

## API

See the [Property Editing Guide](https://ifclite.dev/docs/guide/mutations/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litemutations).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
