# Lists and Schedules

IFClite can turn model data into configurable property tables, the BIM equivalent of door schedules and wall schedules. The `@ifc-lite/lists` package evaluates a list definition against parsed model data and produces rows you can display, group, summarise, or export as CSV.

## How It Works

A **list definition** describes what to tabulate:

- **Entity types** - Which IFC classes to include (e.g. all `IfcDoor`)
- **Columns** - Which values to pull for each entity (attributes, properties, quantities, ...)
- **Filter groups** - Optional shared Rules predicates, evaluated by the viewer before column extraction

`executeList` runs a definition with empty filter groups against a **data provider** (an adapter over your parsed model) and returns a `ListResult` with one row per matching entity. See [migrating saved v1 conditions](#migrating-saved-v1-conditions) for Rules-backed definitions.

## Quick Start

```typescript
import { executeList, listResultToCSV, LIST_PRESETS } from '@ifc-lite/lists';
import type { ListDataProvider } from '@ifc-lite/lists';

// LIST_PRESETS[0] is the Wall Schedule
const result = executeList(LIST_PRESETS[0], provider);

console.log(`${result.rows.length} walls`);

// Export as CSV
const csv = listResultToCSV(result);
```

`executeList(definition, provider, modelId?)` takes an optional third argument tagging rows with a model id (defaults to `'default'`), useful when running the same list across multiple loaded models.

## Column Sources

Each `ColumnDefinition` has a `source` that says where the value comes from:

| Source | Description | Example |
|--------|-------------|---------|
| `attribute` | Direct IFC attribute | `Name`, `GlobalId`, `ObjectType`, `Class` |
| `property` | Property from a pset | `Pset_WallCommon.FireRating` |
| `quantity` | Quantity from a qset | `Qto_WallBaseQuantities.NetSideArea` |
| `material` | Associated material names (joined with `", "`) | `Concrete, Insulation` |
| `classification` | Classification references (joined with `", "`) | `Uniclass Ss_25_10` |
| `spatial` | Containing spatial element name; `propertyName` picks the level (`Storey` (default), `Container` (the immediate container at any level), `Building`, `Site`, `Project`; matched case-insensitively) | `Level 2` |
| `model` | Source file name | `office.ifc` |
| `zone` | Location-zone assignment and per-zone volume (user-defined 3D zone boxes, viewer-computed); `psetName` holds the zone-set id, `propertyName` picks the mode — see [Zone columns](#zone-columns) | `Section A` |
| `geometry` | Triangle count when `propertyName` is `TriangleCount` (see [Triangle counts](#triangle-counts)); otherwise the world position axis `X`, `Y` or `Z` (blank means `X`, any other name gives a blank cell) | `1284` |
| `customGrouping` | The element's group in a custom grouping (in the viewer, a rule-based Lens): the first enabled rule it matches, as the `customGrouping` filter rule applies it. `propertyName` holds the grouping name, `psetName` its id hint; the provider answers through `getCustomGroup` | `Structure` |

A column looks like:

```typescript
import type { ColumnDefinition } from '@ifc-lite/lists';

const fireRating: ColumnDefinition = {
  id: 'prop-pset_doorcommon-firerating',
  source: 'property',
  psetName: 'Pset_DoorCommon',
  propertyName: 'FireRating',
  label: 'FireRating',
};
```

For `quantity` columns, `psetName` holds the quantity set name (e.g. `Qto_DoorBaseQuantities`).

### Triangle counts

Choose **Triangles** to add a numeric geometry column (`source: 'geometry'`,
`propertyName: 'TriangleCount'`). Sort it descending to find heavily triangulated
objects, or use the geometry filter to select objects above a count. Providers
implement the optional `getTriangleCount(expressId)` accessor; absent or
unavailable geometry produces a blank cell, while a known empty object reports
zero. After renderer replacement, viewer counts remain unavailable until the viewport
has supplied its complete source snapshot; a first mesh does not establish a
complete model count. Counts have no length unit.

The viewer counts each occurrence of instanced geometry and every mesh piece
belonging to an object. It also shows the model total in project information and
an object's own count in its information palette. These are geometry counts,
independent of camera position, visibility and rendering detail level.

### Zone columns

`psetName` holds the **zone-set id** (durable; the set's display name is not unique). `propertyName` is the mode:

| Mode | Cell | Notes |
|------|------|-------|
| `Zone` (default) | Zone name | A straddling element shows every touched zone, joined with `", "`. |
| `Straddles` | Boolean | Whether the element crosses a zone boundary. |
| `volume (mesh)` | Number | The element's volume inside its HOME zone. Exported as `ZONE_MODE_VOLUME`. |
| `volume breakdown (mesh)` | Text | Every zone with a share, as `Zone A: 1.2, Zone B: 0.8`. Exported as `ZONE_MODE_BREAKDOWN`. |

Three things about the volume modes are load-bearing:

- **The basis is in the mode name.** `mesh` is the as-built geometry, *after* opening cuts — the only basis whose per-zone split is measured rather than inferred. It is not a `NetVolume` and not a `GrossVolume`; a zone volume derived from a net wall and one derived from a gross wall are not comparable, so the label travels with the number rather than living in a tooltip. The declared net/gross breakdowns are shown side by side in the viewer's properties panel, where there is room for all of them.
- **They are `null` until someone asks.** Apportionment is an explicit on-demand action, never part of model load, so adding the column never triggers a model-wide clip. A cell is also `null` when the element does not straddle, or when its mesh is not a proven closed solid — in which case no volume may be stated for it at all, let alone split.
- **The unit is the model's declared volume unit.** A `volume (mesh)` column is tagged with `QuantityType.Volume`, so the shared per-column unit resolver converts and labels it exactly like a declared `NetVolume`. Use `isZoneVolumeMode(mode)` rather than comparing strings if you need to make the same decision.

```typescript
import { ZONE_MODE_VOLUME, type ColumnDefinition } from '@ifc-lite/lists';

// `psetName` is the durable zone-set id, not the set's display name.
const zoneSetId = 'a3f1c0de-...';

const zoneVolume: ColumnDefinition = {
  id: 'zone-volume',
  source: 'zone',
  psetName: zoneSetId,
  propertyName: ZONE_MODE_VOLUME,
  label: 'Volume in zone',
};
```

A provider supplies the numbers through one optional method on `ListDataProvider`:

```typescript
import type { ListDataProvider } from '@ifc-lite/lists';

type ZoneVolumeShares = NonNullable<ListDataProvider['getZoneVolumeShares']>;
//   (expressId: number, zoneSetId: string) => {
//     homeValue: number | null;
//     shares: Array<{ zoneName: string; value: number }>;
//   } | null
```

## Material layer schedules

In the Lists editor, choose **Columns → One row per material layer**. Add an element identifier such as GlobalId, then group by Material to see the layers that use each material. Click a row to select its parent element. Turn the option off for ordinary element schedules.

Filters select whole elements before expansion. An occurrence assignment takes precedence over the type. Only elements with readable layer sets contribute rows. Repeated materials stay in IFC order, and zero thickness is distinct from a missing value. Count refers to layers. Element quantities, geometry values and numeric property values stay blank on these rows, so calculate element totals in a separate list.

When a layer set contains a broken reference, readable layers still contribute to the count and thickness sum. Layer numbers keep their original positions. If the first layer is unreadable, the next layer is still number 2 in the table and workbook. A missing material definition also triggers a warning, even when no layers can be shown. The viewer marks the result as partial and warns that totals may be incomplete. This warning stays visible in grouped schedules and XLSX, PDF and CSV exports, even without the Kind column. Providers can mark a layer set with `unresolved: true` and supply a one-based `sourceIndex` on each layer after a gap. Check `result.incompleteMaterials` before using totals, including when no layers could be read.

For `@ifc-lite/lists`, set `materialLayers: true` and provide `getMaterialLayerSets(expressId)`. Each set contains an ordered `layers` array with optional `materialName`, `name` and `thickness` in metres. Columns with source `material` support `Material`, `LayerSetName`, `LayerIndex`, `LayerName` and `LayerThickness`. The viewer converts thickness from metres to the chosen display unit. Each result row carries one-based `layer.set` and `layer.index` alongside the unchanged `modelId` and `entityId`. A provider without layer support raises an error. Narrow the scope if expansion exceeds five million cells per model.

## Material component schedules

Choose **Columns → One row per material component** for a mixed model. This switches from layers only to all material assignments. Keep **Kind**, **Material set** and **Member #** visible to distinguish repeated members. A row selects the source element. Count includes both ends of a taper and any unresolved assignment rows.

| Assignment | What the schedule reports |
| --- | --- |
| Single material or material list | One row per material, preserving list order and duplicates, including one-member lists |
| Layer or layer set, including usage and offset members | Set order and nominal thickness, even for a negative direction sense. An unnamed material falls back to the member name. |
| Profile or profile set, including usage and offset members | Material profile name, referenced section name and IFC profile class. Tapered usages show Start and End separately. |
| Constituent or constituent set | Material, constituent name and declared fraction from 0 to 1. The member number identifies the source entry and implies no physical order. |
| Unreadable assignment | An Unresolved row alongside any readable members |

In Archicad exports, a door can use a material list while a wall uses a layer set. In some Revit exports, an occurrence's complex quantity with discrimination `Layer` carries a child length called `Width` or `Thickness`. A single unambiguous name match to a constituent supplies its thickness. The reader honors an explicit unit before the project unit. Duplicate matches stay blank. The element's overall width, fractions and profile dimensions never supply a material thickness.

**Material category** comes from the referenced `IfcMaterial`. It stays blank if only the profile, layer or constituent has a category.

A missing required member list also marks the schedule as incomplete. An empty list, or a missing optional constituent list, adds no rows and no warning, except at a taper endpoint, where an empty profile set is a gap. Profiles, constituents and material lists preserve the original member numbers after a broken entry, just as layers do. Document tables show the warning even when no readable rows remain.

Schedules follow IFC material relationships and their type fallback. They do not infer materials from visual styles, arbitrary property strings or solid geometry. A source without the underlying records may have less detail. Layer offsets do not change nominal thickness. No material volume is estimated.

For `@ifc-lite/lists`, use `materialLayers: 'components'` with `getMaterialComponentSets(expressId)`. Each set supplies a `kind`, an optional `name` and its ordered `members`. Additional material column keys are `MaterialKind`, `MaterialCategory`, `Fraction`, `ProfileName`, `ProfileType` and `ProfilePosition`. The layer index and name columns identify the member of each assignment.

## Export saved lists together

In **Lists → Saved lists**, choose **Export workbook**. Select lists in the desired tab order. The numbers show worksheet positions. Select a list again to remove it, then select **Download XLSX** when ready.

The viewer reruns each saved configuration against the current models. The workbook uses the saved columns, grouping, schedule view and totals with the current display units. Temporary table searches and visibility filters are local to the open results table. Each sheet uses the list name, shortened and numbered where needed for Excel. If a list fails, the export stops before downloading a partial workbook.

## Built-in Presets

`LIST_PRESETS` is an array of ready-made `ListDefinition`s:

| Preset | Entity types | Columns |
|--------|--------------|---------|
| **Wall Schedule** | IfcWall, IfcWallStandardCase | Common properties and base quantities |
| **Door Schedule** | IfcDoor | FireRating, IsExternal, AcousticRating, Width, Height, Area |
| **Window Schedule** | IfcWindow | Dimensions |
| **Space Areas** | IfcSpace | Areas and volumes |
| **Zones & Systems** | IfcSpatialZone, IfcZone, IfcSystem, IfcDistributionSystem | Names |
| **All Elements** | Walls, doors, windows, slabs, columns, beams, stairs, roofs, coverings, curtain walls, railings | Overview columns |

## Worked Example: Door Schedule to CSV

```typescript
import { executeList, listResultToCSV, LIST_PRESETS } from '@ifc-lite/lists';

// LIST_PRESETS[1] is the Door Schedule:
//   Name, Class, ObjectType,
//   Pset_DoorCommon.FireRating / IsExternal / AcousticRating,
//   Qto_DoorBaseQuantities.Width / Height / Area
const doorSchedule = LIST_PRESETS[1];

const result = executeList(doorSchedule, provider, 'office.ifc');

for (const row of result.rows) {
  console.log(row.values);
}

const csv = listResultToCSV(result);
// listResultToCSV(result, delimiter?) - default delimiter is ','
```

The first line should be
`Name,Class,ObjectType,FireRating,IsExternal,AcousticRating,Width,Height,Area`.
The CSV contains one record per result row, even when the definition groups
the display. It does not add the row’s `modelId` or `entityId` to the columns.

**Header only.** Check that the provider returns `IfcDoor` IDs. If you
started from a saved selection, check the model key as well.

**Blank width or height.** The schedule checks the occurrence quantity set,
then the type’s quantity set. For `Qto_DoorBaseQuantities` it can fall back
to the door’s `OverallWidth` and `OverallHeight` if the provider implements
`getEntityNumericAttribute`. This fallback needs a finite number and does
not infer area. An empty CSV cell can represent a missing value. Keep it
distinct from a measured zero.

### Limit a schedule to selected doors

Use the same model key when capturing the selection and running the list.
This example assumes that 42 and 57 are local door express IDs in `office.ifc`.

```typescript
import { executeList, LIST_PRESETS } from '@ifc-lite/lists';

const modelId = 'office.ifc';
const selected = {
  ...LIST_PRESETS[1],
  expressIdsByModel: { [modelId]: [42, 57, 42] },
};
const result = executeList(selected, provider, modelId);
console.log(result.rows.map(row => row.entityId)); // [42, 57] if both exist
```

An explicit `expressIdsByModel` **replaces** the class selection. Supply
only door IDs if you want a door schedule. The engine keeps the first
occurrence of each ID and drops IDs with an empty type name. A missing
model key gives no rows. Omitting the third argument looks up `default`,
so it would miss the selection above.

### CSV Safety

`listResultToCSV` guards against spreadsheet formula injection (CWE-1236): a cell that starts with `=`, `+`, `-`, `@`, tab, or carriage return is prefixed with a single quote so Excel and Google Sheets treat it as text rather than a formula. The trigger is looked for past any leading invisible characters, so a zero-width space in front of `=` does not slip through.

One exception, deliberate: a cell that is **wholly** a number (`-0.35`, `+1`, `-1.5e-3`) is left alone, so a column of negative measures still sums in a spreadsheet. Such a cell cannot carry a formula, since the accepted characters are only `+ - . e E` and the digits. Anything with a trigger and a non-numeric tail (`-0.35=cmd`) is still prefixed. The consequence to know about is that a numeric-looking *identifier* held as text — a `+`-prefixed phone number, a zero-padded code like `-007` — is now written as a number rather than preserved as text.

Standard CSV quoting (double quotes, `""` escaping) is applied on top.

## Grouping, Aggregation & Schedules

Set `grouping` on a `ListDefinition` to bucket rows by one or more columns (outermost first) and sum numeric columns per group:

```typescript
import { executeList, summariseListRows, toScheduleRows, LIST_PRESETS } from '@ifc-lite/lists';

const definition = {
  ...LIST_PRESETS[0], // Wall Schedule
  grouping: {
    columnId: 'attr-name',       // legacy single-column field, kept in sync with columnIds[0]
    columnIds: ['attr-name'],    // ordered group-by columns, outermost first
    sumColumnIds: ['quant-qto_wallbasequantities-length'],
  },
};

const result = executeList(definition, provider);

// result.groups is a flat PRE-ORDER list: each parent group is immediately
// followed by its subgroups. Every group carries a Count aggregate (`count`)
// and per-column sums (`sums`).
for (const group of result.groups ?? []) {
  console.log(group.label, group.count, group.sums);
}

// A Bonsai-style schedule/pivot table — one row per group-value tuple (the
// LEAF groups only) instead of a nested tree. `levelCount` must be the number
// of grouping columns that were ACTUALLY applied: the engine drops grouping
// ids whose column is no longer in the definition (a stale persisted grouping
// is the common case), so passing the raw `columnIds.length` can ask for a
// deeper leaf level than the groups have — and `toScheduleRows` then matches
// nothing and returns no rows.
const activeGroupIds = definition.grouping.columnIds.filter(
  (id) => definition.columns.some((c) => c.id === id),
);
const scheduleRows = toScheduleRows(result.groups, activeGroupIds.length);
for (const row of scheduleRows) {
  console.log(row.path, row.count, row.sums); // e.g. ["Wall-01"], 1, { ... }
}
```

`summariseListRows(definition, rows)` is what `executeList` calls internally to build `groups`/`summary`; call it directly when you already have rows from elsewhere (e.g. merged across federated models) and just need to re-derive the grouping.

## Lists in documents

A list can be printed inside a [document](./documents.md): **Analyze → Document → Add block → Table (from a list)** takes a copy of a saved list or a preset and prints it the way the list's own export does — unit-converted cells, group rows with count and sums or the schedule view, a totals row when something is summed — re-running it on the loaded models whenever the document is shown or printed. The block's *Edit in Lists* opens the copy in the Lists panel; saving there and *Update from saved list* on the block brings the edit back. A copy never carries a search-selection snapshot (`expressIdsByModel`), which is bound to one load of one model.

## The Data Provider

`executeList` reads model data through the `ListDataProvider` interface, so the package has no hard dependency on how you parsed the model. Required methods include `getEntitiesByType`, `getEntityName`, `getEntityGlobalId`, `getPropertySets`, and `getQuantitySets`; optional methods (`getMaterialNames`, `getClassifications`, `getStoreyName`, `getProjectName`, `getZoneAssignment`, `getZoneSetNames`, `getZoneVolumeShares`, ...) unlock the `material`, `classification`, `spatial`, `model`, and `zone` column sources, and the engine degrades gracefully when they are absent (a `zone` column simply resolves to `null` on a provider without zone data). The two volume modes go through `getZoneVolumeShares` specifically, so a provider that implements `getZoneAssignment` but not `getZoneVolumeShares` still answers `Zone` and `Straddles` and returns `null` for the volumes.

Providers can implement `getPropertySetsByName(expressId, setName)` and `getQuantitySetsByName(expressId, setName)` for inexpensive exact-name reads. Return each matching occurrence set in the same order as the corresponding full read, or `undefined` to use the full read for the row. A named property set only needs its name and members. Lists use the full-read methods when these hooks are absent, when a set name starts with `/`, or when the number of distinct names of the same kind exceeds `MAX_NAMED_SET_READ_NAMES` (four). Conditions with a pattern also use the full read.

## Discovering Columns

To build a column picker UI (or just see what a model contains), use `discoverColumns`:

```typescript
import { discoverColumns } from '@ifc-lite/lists';
import { IfcTypeEnum } from '@ifc-lite/data';

// Accepts one provider or an array of providers
const discovered = discoverColumns(provider, [IfcTypeEnum.IfcDoor]);

discovered.attributes;  // available entity attributes
discovered.properties;  // Map<psetName, propertyNames[]>
discovered.quantities;  // Map<qsetName, quantityNames[]>
```

It samples up to 50 entities per type per provider, so it stays fast on large models.

## Name Patterns

Conditions and lookups that match by name accept either an exact string or a regex literal. `compileNameMatcher(pattern)` returns a `(name: string) => boolean`:

- `/fire.*rating/i` - a `/body/flags` string compiles to a regular expression
- anything else - exact, case-sensitive match

`isNamePattern(pattern)` tells you whether a string will be treated as a regex.

## Migrating saved v1 conditions

`migrateLegacyListDefinition(definition)` converts a saved v1 definition's flat
`conditions`, and the provider-only rows lists saved before #6190, into
`groups: FilterGroup[]` before the viewer runs it. A plain property comparison
becomes a `property` rule; every other predicate becomes a `listCondition`
rule (see below), so no saved predicate changes the rows it keeps. Flat
conditions narrow every group: they are ANDed into each one, and an OR group is
split into one AND group per rule. The conversion is idempotent.

Only data no build can evaluate stays in `unreadableConditions`: a malformed
member, an unknown operator or source, or a saved rule this build does not
know. A saved list is not hidden because of one; the viewer shows each row
with a warning and a Remove button, and the list cannot run until they are
gone. `migrateLegacyListConditions(conditions)` exposes the pure condition
conversion for other v1 importers.

`executeList` is the synchronous provider-only source and column engine. First
evaluate any Rules groups, then pass an execution copy such as
`{ ...definition, groups: [], expressIdsByModel: filteredIdsByModel }`.
Passing the original definition with nonempty groups throws, even when it has
an `expressIdsByModel` snapshot, to avoid silently returning extra rows.

## Lists predicates inside Rules groups

A Lists value predicate with no canonical Rules equivalent (zone assignment and
zone volume modes, exact Container/Storey/Building/Site/Project levels,
quantity and material presence, the model file name, the Lists attributes such
as `Class`, `Type` and `GlobalId`, and properties inherited through
aggregation) can sit in a `FilterGroup` as a `listCondition` rule. Its fields
are the saved condition, verbatim, and the Lists engine answers it, so it keeps
the same rows it keeps as a list scope while composing with other rules under
AND or OR. Give each evaluated model the provider's matcher:

```ts
import { listConditionMatcher, type ListDataProvider } from '@ifc-lite/lists';
import { Rule, evaluateFilterGroupsFederated } from '@ifc-lite/rules';
import type { IfcDataStore } from '@ifc-lite/parser';

declare const store: IfcDataStore;
declare const provider: ListDataProvider;

const straddlers = await evaluateFilterGroupsFederated(
  [{ id: 'm1', store, listConditions: listConditionMatcher(provider) }],
  [{ combinator: 'OR', rules: [
    Rule.listCondition({ source: 'zone', psetName: 'zone-set-id', propertyName: 'Straddles', operator: 'equals', value: 'true' }),
    Rule.name('eq', 'Core wall'),
  ] }],
);
```

## Key Exports

`ListDefinition.capturedScope` is a durable selected or visible population captured once. It intersects the list's existing type or explicit snapshot source criteria; clearing or changing the current selection does not widen it. Unlike `expressIdsByModel`, its members are tied to a source fingerprint and the host's full-content source identity, so runtime model IDs may change after reload.

Resolve the complete scope with Rules `resolveCapturedEntityScope` before evaluating any model. A `ListDataProvider` can supply `resolveCapturedScope(scope, modelId)`, or a host can pass that model's already validated `ReadonlySet<number>` as the fourth `executeList` argument. Unsupported providers refuse a scoped definition. Missing, ambiguous, or replaced sources and missing members refuse instead of silently dropping the scope. Authored members require the original authored record creation identity; recovery that does not retain it requires a fresh capture.

| Export | Description |
|--------|-------------|
| `executeList(definition, provider, modelId?, capturedExpressIds?)` | Run a list definition, optionally with a host-validated captured population, returns `ListResult` |
| `listResultToCSV(result, delimiter?)` | CSV export with formula-injection guard |
| `summariseListRows` | Aggregate rows into group summaries (`ListGroup[]` + whole-result `ListSummary`) |
| `groupingColumnIds(grouping)` | Resolve a grouping config's ordered group-by column ids |
| `groupPathKey(path)` | A collision-free key for a group's path of group-by values |
| `toScheduleRows(groups, levelCount)` | Project grouped `ListGroup[]` to a schedule/pivot `ListScheduleRow[]` — one row per group-value tuple |
| `discoverColumns(providers, entityTypes)` | Sample available attributes/properties/quantities |
| `compileNameMatcher(pattern)` / `isNamePattern(pattern)` | Exact-or-regex name matching |
| `migrateLegacyListConditions(conditions)` | Decode saved v1 conditions into one AND `FilterGroup` and explicit unreadable rows |
| `migrateLegacyListDefinition(definition)` | Normalize a saved v1 definition to the public `groups` shape |
| `isSavedListShape(value)` | Whether a parsed value has the saved list-definition shape |
| `ZONE_MODE_VOLUME` / `ZONE_MODE_BREAKDOWN` / `isZoneVolumeMode(mode)` | Zone volume column modes |
| `listConditionMatcher(provider)` | The reader Rules' `listCondition` rules need on each evaluated model |
| `listConditionValueKind(source, propertyName)` | The kind of value the engine compares for a condition (number, boolean, text, several texts, or any), for offering matching operators |
| `LIST_PRESETS` | Built-in schedule definitions |
| `ENTITY_ATTRIBUTES` | The attribute names available to `attribute` columns |

See the [package README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/lists) and the type definitions (`ListDefinition`, `ColumnDefinition`, `PropertyCondition`, `ListDataProvider`) for the full API.

## Result source and coverage

The results header identifies the executed list and the models its native IFC
providers evaluated. It retains that identity when the current model picker or
model names change. Known targeted models without IFC table data are named as
coverage gaps; a stored result without recorded provenance reports an unknown
source rather than borrowing the current picker.
Selected snapshot entities from a removed model remain an unavailable coverage
gap. An unavailable provider outside that snapshot does not create a gap, and
the native model-tag scope still determines which snapshot members apply.

Matched entities, returned rows and currently visible rows have separate counts.
Matches absent from the returned rows remain a partial coverage gap; they are
not attributed to search or visibility filters. Search and visibility filters
keep the native result intact, and a filtered-empty table
is distinct from an explicit empty element scope. The viewer does not infer a
scanned-entity denominator from the match count. Nested and schedule tables use
the same result vocabulary, while their native grouping, units, selection and
exports remain available. Native run errors retain their existing error surface.
